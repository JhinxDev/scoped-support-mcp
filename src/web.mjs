// Local web server: the dashboard, a JSON REST API and MCP over Streamable HTTP.
// It listens on 127.0.0.1 only. Two separate secrets: the MCP token can call tools,
// the operator key can read the log and decide on replies.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createMcpServer } from './mcp.mjs';
import { hasBearer } from './secrets.mjs';
import { auditView, stateView } from './view.mjs';

const MAX_BODY = 64 * 1024;
const asset = (path, type) => ({ type, body: readFileSync(new URL(path, import.meta.url)) });

const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
};
const denied = (res, status, code, message, headers) => send(res, status, { error: code, message }, headers);

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function startWeb(app, { port = app.config.port } = {}) {
  const { config, gateway, proposals } = app;
  const operatorKey = config.operatorKey || randomBytes(24).toString('base64url');
  const assets = {
    '/': asset('./dashboard/index.html', 'text/html; charset=utf-8'),
    '/app.js': asset('./dashboard/app.js', 'text/javascript; charset=utf-8'),
    '/styles.css': asset('./dashboard/styles.css', 'text/css; charset=utf-8'),
    '/logo.svg': asset('../docs/assets/logo.svg', 'image/svg+xml'),
  };
  const mcp = createMcpHandler(() => createMcpServer(gateway, { via: 'http' }), { maxRequestBodySize: MAX_BODY });
  let hosts = [];

  async function handleMcp(req, res) {
    if (!config.mcpToken) return denied(res, 503, 'MCP_HTTP_OFF', 'Set SUPPORT_MCP_TOKEN to enable MCP over HTTP.');
    if (!hasBearer(req.headers.authorization, config.mcpToken)) {
      return denied(res, 401, 'UNAUTHORIZED', 'A valid bearer token is required.', { 'WWW-Authenticate': 'Bearer' });
    }
    const body = req.method === 'POST' ? await readBody(req) : undefined;
    if (body === null) return denied(res, 413, 'TOO_LARGE', 'Request body is too large.', { Connection: 'close' });

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (name !== 'authorization' && typeof value === 'string') headers.set(name, value);
    }
    const response = await mcp.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body, signal: abort.signal }));
    res.writeHead(response.status, { ...Object.fromEntries(response.headers), 'X-Content-Type-Options': 'nosniff' });
    for await (const chunk of response.body ?? []) res.write(chunk);
    res.end();
  }

  async function handleApi(req, res, url) {
    const operator = hasBearer(req.headers.authorization, operatorKey);
    const [, resource, name, action, extra] = url.pathname.split('/').filter(Boolean); // api/resource/name/action
    // Tools may be called with either secret; everything else is for the operator.
    const allowed = resource === 'tools' ? operator || hasBearer(req.headers.authorization, config.mcpToken) : operator;
    if (!allowed) return denied(res, 401, 'UNAUTHORIZED', 'A valid key is required.', { 'WWW-Authenticate': 'Bearer' });
    if (extra !== undefined) return denied(res, 404, 'NOT_FOUND', 'No such route.');

    if (req.method === 'GET' && !action) {
      if (resource === 'state' && !name) return send(res, 200, stateView(app));
      if (resource === 'proposals' && !name) return send(res, 200, { proposals: proposals.list() });
      if (resource === 'tools' && !name) return send(res, 200, { tools: gateway.definitions() });
      if (resource === 'audit' && !name) {
        const limit = Number(url.searchParams.get('limit') ?? 50);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) return denied(res, 400, 'INVALID_INPUT', 'limit must be from 1 to 500.');
        return send(res, 200, auditView(app, { limit }));
      }
    }

    if (req.method === 'POST') {
      // A JSON content type cannot be sent across sites without a preflight, which is never granted.
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
        return denied(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
      }
      const raw = await readBody(req);
      if (raw === null) return denied(res, 413, 'TOO_LARGE', 'Request body is too large.', { Connection: 'close' });
      let body;
      try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; }
      catch { return denied(res, 400, 'INVALID_JSON', 'The body is not valid JSON.'); }

      if (resource === 'tools' && name && !action) {
        const result = await gateway.call(name, body?.arguments, { via: 'rest', actor: operator ? 'operator' : 'assistant' });
        return send(res, 200, result);
      }
      if (resource === 'proposals' && name && (action === 'approve' || action === 'reject')) {
        const result = await proposals[action](name, { via: 'dashboard' });
        const status = result.ok ? 200 : result.code === 'NOT_FOUND' ? 404 : 409;
        return send(res, status, result);
      }
    }
    return denied(res, 404, 'NOT_FOUND', 'No such route.');
  }

  const server = createServer(async (req, res) => {
    try {
      // The Host check stops DNS rebinding; the Origin check stops other web pages.
      if (!hosts.includes(req.headers.host)) return denied(res, 403, 'BAD_HOST', 'Unexpected Host header.');
      const { origin } = req.headers;
      if (origin && !hosts.some(host => origin === `http://${host}`)) return denied(res, 403, 'BAD_ORIGIN', 'Unexpected Origin header.');

      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/mcp') return await handleMcp(req, res);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      const file = req.method === 'GET' && assets[url.pathname];
      if (!file) return denied(res, 404, 'NOT_FOUND', 'No such page.');
      res.writeHead(200, { ...HEADERS, 'Content-Type': file.type });
      res.end(file.body);
    } catch {
      if (!res.headersSent) denied(res, 500, 'INTERNAL_ERROR', 'The request could not be completed.');
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const bound = server.address().port;
  hosts = [`127.0.0.1:${bound}`, `localhost:${bound}`];

  return {
    url: `http://127.0.0.1:${bound}`,
    operatorKey,
    /** True when the key was generated for this run and may be shown to the person who started it. */
    ephemeralKey: !config.operatorKey,
    async close() {
      await mcp.close();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
