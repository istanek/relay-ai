// Standalone CLI only. Relay's database handle and provider configuration are process-wide.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

let active = false;

function below(parent, path) {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

function isolatedDirectory(dir) {
  if (!isAbsolute(dir) || !lstatSync(dir).isDirectory()) throw new Error('Provide an absolute temporary directory.');
  const path = realpathSync(dir);
  const roots = [realpathSync(process.cwd()), process.env.OneDrive, process.env.OneDriveCommercial, process.env.OneDriveConsumer];
  if (roots.some(root => root && below(root, path)) || /[\\/]OneDrive(?: - [^\\/]+)?(?:[\\/]|$)/i.test(path) ||
      readdirSync(path).length) throw new Error('Use an empty temporary directory outside the working tree and OneDrive.');
  return path;
}

export function savedConnection(profile, connection) {
  const prefixOf = id => 'LLM_' + id.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_';
  const prefix = prefixOf(connection);
  let config = process.env;
  if (!config.LLM_ENDPOINTS) {
    const file = config.SPARK_CHAT_CONFIG_FILE || (profile && join(profile, 'config.env'));
    if (!file || !existsSync(file)) throw new Error('Missing local Relay connections.');
    // Read only the chosen address and settings. Do not load the profile as a dotenv file.
    config = Object.create(null);
    const fields = new Set(['LLM_ENDPOINTS', 'LLM_CONTEXT_TOKENS', 'LLM_MAX_TOKENS',
      ...['URL', 'TYPE', 'LABEL', 'EXTRA_URLS', 'CONTEXT_TOKENS'].map(field => prefix + field)]);
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const split = line.indexOf('=');
      const key = line.slice(0, split).trim();
      if (split > 0 && fields.has(key)) config[key] = line.slice(split + 1).trim();
    }
  }
  const ids = (config.LLM_ENDPOINTS || '').split(',').map(id => id.trim());
  if (!ids.includes(connection) || ids.filter(id => prefixOf(id) === prefix).length !== 1 ||
      config[prefix + 'EXTRA_URLS']?.trim()) throw new Error('Choose a single saved Relay address.');
  const baseUrl = config[prefix + 'URL']?.replace(/\/$/, '');
  const url = URL.parse(baseUrl);
  if (!url || url.href.replace(/\/$/, '') !== baseUrl || url.username || url.password || /[?#]/.test(baseUrl)) {
    throw new Error('Invalid local Relay address.');
  }
  return { prefix, baseUrl, type: config[prefix + 'TYPE'] || 'openai', label: config[prefix + 'LABEL'] || connection,
    context: config[prefix + 'CONTEXT_TOKENS'], globalContext: config.LLM_CONTEXT_TOKENS, output: config.LLM_MAX_TOKENS };
}

async function tokenSettings(profile, saved) {
  const file = process.env.SPARK_CHAT_DB || (profile && join(profile, 'spark-chat.db'));
  let limits;
  if ((!process.env.LLM_CONTEXT_TOKENS || !process.env.LLM_MAX_TOKENS) && file && file !== ':memory:' && existsSync(file)) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      limits = db.prepare("SELECT json_extract(value,'$.contextTokens') AS contextTokens, json_extract(value,'$.maxOutputTokens') AS maxOutputTokens FROM settings WHERE key='harness.settings'").get();
    } finally { db.close(); }
  }
  return {
    LLM_CONTEXT_TOKENS: process.env.LLM_CONTEXT_TOKENS || limits?.contextTokens || saved.globalContext,
    LLM_MAX_TOKENS: process.env.LLM_MAX_TOKENS || limits?.maxOutputTokens || saved.output,
  };
}

function setEnv(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = String(value);
}

// The caller owns dir, including cleanup after errors. close(true) marks a successful run.
export async function photoSession({ source, dir, connection, model, mode }) {
  if (active || globalThis.sparkChatDb) throw new Error('Use a dedicated Relay photo process.');
  if (typeof connection !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(connection) ||
      typeof model !== 'string' || !model || model.trim() !== model || model.length > 512 || /\p{Cc}/u.test(model)) {
    throw new Error('Specify the local connection and model explicitly.');
  }
  if (!['interior', 'exterior', 'photo'].includes(mode)) throw new Error('Choose a photo extraction mode.');
  if (!isAbsolute(source) || !/^\.(?:jpe?g|png|webp|gif)$/i.test(extname(source))) throw new Error('Provide an absolute photo path.');
  const file = lstatSync(source);
  if (!file.isFile() || !file.size || file.size > 24 * 1024 * 1024) throw new Error('Invalid photo or size.');
  dir = isolatedDirectory(dir);
  const sourcePath = 'reference' + extname(source).toLowerCase();
  const original = process.env.SPARK_CHAT_PROFILE || (process.env.APPDATA && join(process.env.APPDATA, 'spark-chat'));
  const saved = savedConnection(original, connection);
  const { prefix, baseUrl, type, label } = saved;
  const reviewer = { RELAY_SCENE_REVIEW_CONNECTION: connection, RELAY_SCENE_REVIEW_MODEL: model,
    RELAY_SCENE_REVIEW_URL: baseUrl, RELAY_SCENE_REVIEW_VISION_VERIFIED: '1' };
  const profile = join(dir, '.relay');
  const previous = new Map();
  let db, run, closed = false;
  function close(ok) {
    if (closed) return;
    closed = true;
    try {
      if (run) db.finishRun(run.run.id, ok ? 'completed' : 'failed');
    } finally {
      try { run?.dispose(); } finally {
        try { db?.closeDb(); } finally {
          for (const [key, value] of previous) setEnv(key, value);
          active = false;
        }
      }
    }
  }

  active = true;
  try {
    if (typeof __webpack_require__ === 'undefined') {
      const { register } = await import('node:module');
      register('./photo-register.mjs', import.meta.url);
    }
    const { sceneReviewer } = await import('../lib/review/sceneReviewer.ts');
    sceneReviewer([{ id: connection, baseUrl, type }], reviewer);
    const env = {
      ...reviewer, ...await tokenSettings(original, saved),
      SPARK_CHAT_DB: ':memory:', SPARK_LOG_DIR: profile, SPARK_CHAT_PROFILE: profile,
      SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'),
      SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', SPARK_PORTABLE_FIXER: '0',
      AGENT_WORKSPACE: dir, AGENT_NOBODY_ANSWERS: '1', AGENT_AUTO_LEARN: 'false',
      TYPESAFE_ENABLED: 'false', OLLAMA_LAN_DISCOVERY: 'false',
      LLM_ENDPOINTS: connection, LLM_MODEL: model, LLM_API_KEY: undefined,
      [prefix + 'URL']: baseUrl, [prefix + 'TYPE']: type, [prefix + 'LABEL']: label,
      [prefix + 'CONTEXT_TOKENS']: saved.context, [prefix + 'MODEL']: model,
      [prefix + 'KEY']: undefined, [prefix + 'EXTRA_URLS']: undefined,
    };
    for (const [key, value] of Object.entries(env)) {
      previous.set(key, process.env[key]);
      setEnv(key, value);
    }
    mkdirSync(profile, { mode: 0o700 });
    db = await import('../lib/storage/db.ts');
    const api = await import('../lib/models/provider.ts');
    const { beginRun } = await import('../lib/agent/runs.ts');
    const { withTaskUsageContext } = await import('../lib/team/taskUsageContext.ts');
    const { executeTool } = await import('../lib/tools/tools.ts');
    const { endpoints } = api.readConfig();
    const choice = sceneReviewer(endpoints);
    if (endpoints.length !== 1 || choice?.endpoint.id !== connection || choice.model !== model ||
        choice.endpoint.baseUrl !== baseUrl || choice.endpoint.type !== type || choice.endpoint.apiKey !== 'not-needed') {
      throw new Error('The active Relay route does not match the selected local connection.');
    }
    const endpoint = choice.endpoint;
    const bytes = readFileSync(source);
    const digest = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(dir, sourcePath), bytes, { flag: 'wx', mode: 0o600 });
    const conversation = db.createConversation('Local photo reconstruction');
    run = beginRun(conversation.id, dir, connection, model);
    const ctx = { conversationId: conversation.id, workspace: dir, runId: run.run.id,
      endpoint: connection, model, signal: run.controller.signal };
    function act(fn) {
      if (closed) throw new Error('Photo session already closed.');
      return withTaskUsageContext(ctx.runId, fn);
    }
    async function view({ path, scene_extract }) {
      const args = scene_extract ? { path, scene_extract } : { path };
      const res = await act(() => executeTool('view_image', args, ctx));
      if (res.result?.error) throw new Error(String(res.result.error).slice(0, 200));
      db.addMessage(conversation.id, 'tool', JSON.stringify(res.result), { runId: ctx.runId, name: 'view_image' });
      return res;
    }
    const { result } = await view({ path: sourcePath, scene_extract: mode });
    if (result.source?.sha256 !== digest || result.features?.sha256 !== digest) throw new Error('Photo identity changed during extraction.');
    return { api, endpoint, model, act, view, features: result.features, dir, sourcePath, close };
  } catch (error) {
    close(false);
    throw error;
  }
}
