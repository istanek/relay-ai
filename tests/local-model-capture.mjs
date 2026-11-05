// Opt-in diagnostic for isolated live tests only. Never reads the user's profile
// or forwards credentials; the only upstream is the test's local llama server.
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
import { once } from 'node:events';

export async function captureLocalModel(path) {
  const allowed = new Set(['/v1/chat/completions', '/v1/models', '/props', '/slots', '/health', '/apply-template']);
  let requestId = 0;
  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      if (!allowed.has(req.url) || !['GET', 'POST'].includes(req.method)) {
        res.writeHead(404); res.end(); return;
      }
      const chunks = []; let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 32 * 1024 * 1024) throw new Error('Isolated capture request too large');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (req.method === 'POST') appendFileSync(path, JSON.stringify({
        at: new Date().toISOString(), requestId: ++requestId, path: req.url, body: JSON.parse(body.toString('utf8')),
      }) + '\n');
      const upstream = await fetch(`http://127.0.0.1:8080${req.url}`, {
        method: req.method, headers: { 'content-type': 'application/json' },
        ...(req.method === 'POST' ? { body } : {}), signal: controller.signal,
      });
      res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
      for await (const chunk of upstream.body) if (!res.write(chunk)) await once(res, 'drain', { signal: controller.signal });
      res.end();
    } catch (error) {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(error));
    }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close: async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  } };
}
