// A stand-in for a vendor helpdesk API, on loopback only. Like many real API keys, its
// token can read every organization. Keeping an assistant inside one organization is the
// job of the server in src/, not of this API.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hasBearer } from '../src/secrets.mjs';
import { seedTickets } from './data.mjs';

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32_768) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

/**
 * @param {object} [options]
 * @param {string} [options.statePath] keep tickets in this file so several processes agree
 * @param {object} [options.fault] test-only failure switches, mutable at runtime
 */
export async function startHelpdesk({ statePath, token = randomBytes(32).toString('hex'), now = () => Date.now(), fault = {} } = {}) {
  let memory = { tickets: seedTickets(now()), sent: {} };

  const save = state => {
    if (!statePath) { memory = state; return; }
    const temporary = `${statePath}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporary, statePath);
  };
  const load = () => {
    if (!statePath) return memory;
    if (!existsSync(statePath)) {
      mkdirSync(dirname(statePath), { recursive: true });
      try { writeFileSync(statePath, JSON.stringify(memory), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return JSON.parse(readFileSync(statePath, 'utf8'));
  };
  load();

  const requests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: req.method, path: url.pathname });
    if (!hasBearer(req.headers.authorization, token)) return json(res, 401, { error: 'unauthorized' });

    const mode = fault[req.method === 'GET' ? 'read' : 'write'];
    if (mode === '429') return json(res, 429, { error: 'rate_limited' }, { 'Retry-After': '7' });
    if (mode === '503') return json(res, 503, { error: 'unavailable' });
    if (mode === '422') return json(res, 422, { error: 'rejected: internal detail that must not reach the assistant' });
    if (mode === 'redirect') return json(res, 302, {}, { Location: 'https://example.com/elsewhere' });
    if (mode === 'timeout') return; // Never answers; the connection is closed at teardown.
    if (mode === 'oversized') return json(res, 200, { padding: 'x'.repeat(600_000) });
    if (mode === 'malformed') return json(res, 200, { tickets: [{ ref: 42 }], ticket: { ref: 42 } });
    if (mode === 'not-json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('<html>'); }

    const state = load();
    const parts = url.pathname.split('/').filter(Boolean); // v1, tickets, :ref, replies
    if (parts[0] !== 'v1' || parts[1] !== 'tickets') return json(res, 404, { error: 'not_found' });

    if (parts.length === 2 && req.method === 'GET') {
      const organization = url.searchParams.get('organization_id');
      const query = (url.searchParams.get('q') ?? '').toLowerCase();
      // "leaky" imitates a wrong or ignored filter, a common integration bug.
      let tickets = mode === 'leaky' ? state.tickets : state.tickets.filter(t => t.organization_id === organization);
      // Vendor search matches every field, including ones the assistant must never see.
      if (query) tickets = tickets.filter(t => query.split(/\s+/).every(word => JSON.stringify(t).toLowerCase().includes(word)));
      return json(res, 200, { tickets, has_more: mode === 'paged' });
    }

    const ticket = state.tickets.find(t => t.ref === decodeURIComponent(parts[2] ?? ''));
    if (!ticket) return json(res, 404, { error: 'not_found' });
    if (parts.length === 3 && req.method === 'GET') return json(res, 200, { ticket });

    if (parts.length === 4 && parts[3] === 'replies' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body?.text !== 'string' || !body.text.trim()) return json(res, 422, { error: 'text_required' });
      const key = req.headers['idempotency-key'];
      if (key && state.sent[key]) return json(res, 200, { reply: { id: state.sent[key] } });
      const id = `reply-${randomBytes(4).toString('hex')}`;
      const createdAt = new Date(now()).toISOString();
      ticket.comments.push({ id, created_at: createdAt, author_role: 'agent', text: body.text });
      ticket.updated_at = createdAt;
      ticket.state = 'pending';
      if (key) state.sent[key] = id;
      save(state);
      if (mode === 'drop') return req.socket.destroy(); // Stored, but the answer is lost.
      return json(res, 201, { reply: { id } });
    }
    return json(res, 405, { error: 'method_not_allowed' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    fault,
    requests,
    ticket: ref => load().tickets.find(t => t.ref === ref),
    /** Test helper: change a ticket behind the server's back, as a customer or agent would. */
    change(ref, edit) {
      const state = load();
      const ticket = state.tickets.find(t => t.ref === ref);
      edit(ticket);
      save(state);
    },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
