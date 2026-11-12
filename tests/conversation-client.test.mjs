import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelChatCommand, chatCommand, ChatCommandRejected, createPendingChatCommands, lookupChatCommand, observeConversation, recoverChatCommand, recoverQueuedCommand, submitChatCommand } from '../lib/client/conversationClient.ts';

const command = () => chatCommand({ conversationId: 'chat-a', message: { content: 'A real user intention', attachments: [] } });
const acknowledgement = c => ({ accepted: true, commandId: c.id, conversationId: c.conversationId, runId: 'run-a', status: 'running' });
const options = (send, extra = {}) => ({ signal: new AbortController().signal, event: () => assert.fail('No SSE event expected'), send, ...extra });

test('an accepted request with a lost response resolves by its UUID without a second POST', async () => {
  const c = command(), requests = []; let accepted = 0;
  await submitChatCommand(c, options(async (url, init) => {
    requests.push({ url, init });
    if (init.method === 'POST') throw new Error('Lost response after commit');
    return Response.json(acknowledgement(c));
  }, { accepted: () => accepted++ }));
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 1);
  assert.match(requests[1].url, new RegExp(c.id)); assert.equal(accepted, 1);
});

test('retry after an unaccepted request reuses the exact immutable UUID and body', async () => {
  const c = command(), bodies = []; let accepted = 0;
  await submitChatCommand(c, options(async (_url, init) => {
    if (init.method !== 'POST') return new Response('', { status: 404 });
    bodies.push(init.body);
    if (bodies.length === 1) throw new Error('Network unavailable');
    return Response.json({ ...acknowledgement(c), duplicate: true });
  }, { accepted: () => accepted++ }));
  assert.deepEqual(bodies, [c.body, c.body]); assert.equal(accepted, 1);
});

test('HTTP refusal is not an executed failed task and malformed acknowledgements are never accepted', async () => {
  const c = command(); let accepted = 0;
  await assert.rejects(submitChatCommand(c, options(async () => Response.json({ error: 'Already running', code: 'active_run' }, { status: 409 }), { accepted: () => accepted++ })), error => error instanceof ChatCommandRejected && error.code === 'active_run');
  assert.equal(accepted, 0);
  await assert.rejects(lookupChatCommand(c, undefined, async () => Response.json({ ...acknowledgement(c), conversationId: 'other-chat' })), /did not match/);
});

test('EOF preserves real stream events and never invents a done or error event', async () => {
  const events = [], c = command();
  await submitChatCommand(c, options(async () => new Response('data: {"type":"delta","text":"partial"}\n\n', { headers: { 'content-type': 'text/event-stream' } }), { event: event => events.push(event) }));
  assert.deepEqual(events, [{ type: 'delta', text: 'partial' }]);
});

test('pending commands survive reload until an exact acknowledgement, isolating different chats', async () => {
  const saved = new Map(), storage = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) };
  const first = createPendingChatCommands(storage), a = command(), b = chatCommand({ conversationId: 'chat-b' });
  first.remember(a); first.remember(b);
  assert.throws(() => first.remember(command()), /previous request/);
  const reloaded = createPendingChatCommands(storage);
  assert.deepEqual(reloaded.get('chat-a'), a); assert.deepEqual(reloaded.get('chat-b'), b);
  reloaded.finish({ ...a, id: 'stale-ack' }); assert.deepEqual(reloaded.get('chat-a'), a);
  const bodies = [];
  await recoverChatCommand(a, new AbortController().signal, async (_url, init) => {
    if (init.method !== 'POST') return new Response('', { status: 404 });
    bodies.push(init.body); return Response.json(acknowledgement(a));
  });
  reloaded.finish(a); assert.deepEqual(bodies, [a.body]); assert.equal(reloaded.get('chat-a'), undefined); assert.deepEqual(reloaded.get('chat-b'), b);
  reloaded.finish(b); assert.equal(saved.size, 0, 'Accepted payloads are removed from temporary storage');
});

test('observer retries a failed snapshot and abort prevents further refreshes', async () => {
  const controller = new AbortController(); let refreshes = 0, failures = 0;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Observer did not recover')), 1000);
    observeConversation({ interval: 1, signal: controller.signal, failed: () => failures++, refresh: async () => {
      refreshes++; if (refreshes === 1) throw new Error('Temporary connection loss');
      controller.abort(); clearTimeout(timeout); resolve();
    } });
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(refreshes, 2); assert.equal(failures, 1);
});

test('a consumed queued command is acknowledged without restoring or sending its text again', async () => {
  const c = command(); let requests = 0;
  const item = await recoverQueuedCommand(c, undefined, async (_url, init) => {
    requests++; assert.notEqual(init.method, 'POST');
    return Response.json({ accepted: true, queued: { id: c.id, runId: 'run-a', content: '', state: 'consumed' } });
  });
  assert.equal(requests, 1); assert.equal(item.state, 'consumed'); assert.equal(item.content, '');
  const bodies = [];
  await recoverQueuedCommand(c, undefined, async (_url, init) => {
    if (init.method !== 'POST') return new Response('', { status: 404 });
    bodies.push(init.body); return Response.json({ queued: { id: c.id, runId: 'run-a', content: 'kept', state: 'retained' } });
  });
  assert.deepEqual(bodies, [c.body]);
});

test('committed attachment failure acknowledges the original command even with HTTP 500', async () => {
  const c = command(); let accepted = 0, posts = 0;
  const send = async (_url, init) => {
    posts++; assert.equal(init.method, 'POST'); assert.equal(init.body, c.body);
    return Response.json({ ...acknowledgement(c), status: 'failed', error: 'Attachment projection failed after commit' }, { status: 500 });
  };
  await submitChatCommand(c, options(send, { accepted: () => accepted++ }));
  assert.equal(accepted, 1); assert.equal(posts, 1);
  await recoverChatCommand(c, new AbortController().signal, async (url, init) => init.method === 'POST' ? send(url, init) : new Response('', { status: 404 }));
  assert.equal(posts, 2, 'Recovery acknowledges the committed failed run rather than rejecting its send');
});

test('ambiguous server errors resolve through lookup, never a second POST or a new UUID', async () => {
  const c = command(), urls = []; let accepted = 0;
  await submitChatCommand(c, options(async (url, init) => {
    urls.push(url);
    if (init.method === 'POST') return Response.json({ error: 'Response failed after commit' }, { status: 502 });
    return Response.json(acknowledgement(c));
  }, { accepted: () => accepted++ }));
  assert.equal(accepted, 1); assert.equal(urls.filter(url => url === '/api/chat').length, 1);
  assert.match(urls[1], new RegExp(c.id));
});

test('unconfirmed 5xx retains pending payload and is not a definitive task rejection', async () => {
  for (const lookupStatus of [404, 503]) {
    const c = command(), inbox = createPendingChatCommands(), requests = [];
    inbox.remember(c);
    await assert.rejects(submitChatCommand(c, options(async (url, init) => {
      requests.push({ url, init });
      return Response.json({ error: 'Temporary service failure' }, { status: init.method === 'POST' ? 500 : lookupStatus });
    }, { accepted: () => inbox.finish(c) })), error => !(error instanceof ChatCommandRejected));
    assert.equal(inbox.get(c.conversationId), c);
    assert.equal(requests.filter(request => request.init.method === 'POST').length, 1);
  }
});

test('HTTP status cannot legitimize a mismatched accepted envelope or an unrelated success page', async () => {
  const c = command(); let accepted = 0;
  await assert.rejects(submitChatCommand(c, options(async () => Response.json({ ...acknowledgement(c), commandId: 'different-command' }, { status: 500 }), { accepted: () => accepted++ })), error => !(error instanceof ChatCommandRejected) && /did not match/.test(error.message));
  await assert.rejects(submitChatCommand(c, options(async (_url, init) => init.method === 'POST'
    ? new Response('<html>Proxy page</html>', { headers: { 'content-type': 'text/html' } }) : new Response('', { status: 404 }), { accepted: () => accepted++ })), error => !(error instanceof ChatCommandRejected));
  assert.equal(accepted, 0);
});

const cancelled = c => ({ accepted: false, cancelled: true, commandId: c.id, conversationId: c.conversationId });
test('a persisted Stop survives reload and only retries cancellation, never the original message', async () => {
  const saved = new Map(), storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
  const inbox = createPendingChatCommands(storage), c = command();
  inbox.remember(c); inbox.cancel(c);
  assert.equal(inbox.finish(c), false, 'A late acceptance cannot erase Stop');
  const restored = createPendingChatCommands(storage), pending = restored.get(c.conversationId);
  assert.equal(pending.cancelRequested, true); assert.equal(pending.body, c.body);
  const requests = [];
  await assert.rejects(recoverChatCommand(pending, new AbortController().signal, async url => { requests.push(url); throw new Error('Offline'); }), /Offline/);
  assert.equal(restored.get(c.conversationId), pending);
  const result = await recoverChatCommand(pending, new AbortController().signal, async (url, init) => {
    requests.push(url); assert.deepEqual(JSON.parse(init.body), { conversationId: c.conversationId, commandId: c.id });
    return Response.json(cancelled(c));
  });
  assert.deepEqual(requests, ['/api/chat/cancel', '/api/chat/cancel']);
  assert.equal(result.cancelled, true); assert.equal(restored.finish(pending, true), true);
  assert.equal(restored.finish(pending, true), false, 'Concurrent cancellation acknowledgements are applied once');
  assert.equal(saved.size, 0);
});

test('Stop while lookup is pending fences its later 404 before any recovery POST', async () => {
  const c = command(), inbox = createPendingChatCommands(), requests = [];
  inbox.remember(c);
  let release, started;
  const lookupStarted = new Promise(resolve => { started = resolve; });
  const recovery = recoverChatCommand(c, new AbortController().signal, async (url, init) => {
    requests.push(url);
    if (url === '/api/chat/cancel') return Response.json(cancelled(c));
    assert.notEqual(init.method, 'POST'); started();
    return new Promise(resolve => { release = resolve; });
  });
  await lookupStarted; inbox.cancel(c); release(new Response('', { status: 404 }));
  assert.equal((await recovery).cancelled, true);
  assert.equal(requests.length, 2); assert.equal(requests[1], '/api/chat/cancel');
});

test('server Stop tombstone is definitive and does not trigger recovery POST after reload', async () => {
  const c = command(), requests = [];
  await assert.rejects(recoverChatCommand(c, new AbortController().signal, async (url, init) => {
    requests.push(url); assert.notEqual(init.method, 'POST'); return Response.json(cancelled(c));
  }), error => error instanceof ChatCommandRejected && error.code === 'command_cancelled');
  assert.equal(requests.length, 1);
  await assert.rejects(lookupChatCommand(c, undefined, async () => Response.json({ ...cancelled(c), conversationId: 'other-chat' })), error => !(error instanceof ChatCommandRejected) && /did not match/.test(error.message));
});

test('Stop resolves accepted runs and terminal races without inventing cancellation or accepting another command', async () => {
  const c = command();
  for (const stopped of [true, false]) {
    const result = await cancelChatCommand(c, undefined, async () => Response.json({ accepted: true, cancelled: stopped, commandId: c.id, conversationId: c.conversationId, runId: 'actual-run' }));
    assert.equal(result.cancelled, stopped); assert.equal(result.runId, 'actual-run');
  }
  await assert.rejects(cancelChatCommand(c, undefined, async () => Response.json({ ...cancelled(c), commandId: 'other-command' })), /confirm Stop/);
});

test('an already requested Stop never resubmits a command and preserves an accepted run rather than inventing refusal', async () => {
  const c = command(), inbox = createPendingChatCommands(); let accepted = 0;
  inbox.remember(c); inbox.cancel(c);
  await submitChatCommand(c, options(async url => {
    assert.equal(url, '/api/chat/cancel');
    return Response.json({ ...cancelled(c), accepted: true, runId: 'accepted-then-stopped' });
  }, { accepted: () => { accepted++; inbox.finish(c); } }));
  assert.equal(accepted, 1); assert.equal(inbox.get(c.conversationId).cancelRequested, true);
});
