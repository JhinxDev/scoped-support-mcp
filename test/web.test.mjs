// The dashboard server: who can do what, and what a browser is allowed to do with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { startWeb } from '../src/web.mjs';
import { DRAFT, makeApp, posts, propose, root, testSecret } from './helpers.mjs';

const TOKEN = testSecret('mcp');
const KEY = testSecret('operator');

async function start(t, env = {}) {
  const app = await makeApp(t, { SUPPORT_MCP_TOKEN: TOKEN, SUPPORT_OPERATOR_KEY: KEY, SUPPORT_WRITES: 'approval', ...env });
  const web = await startWeb(app, { port: 0 });
  t.after(web.close);
  return { app, web };
}

/** node:http, because fetch does not let a test forge Host. */
function send(web, path, { method = 'GET', key, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(`${web.url}${path}`, {
      method,
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the log and approvals need the operator key; the MCP token is not enough', async t => {
  const { app, web } = await start(t);
  const id = await propose(app);
  for (const [method, path] of [['GET', '/api/state'], ['GET', '/api/audit'], ['GET', '/api/proposals'], ['POST', `/api/proposals/${id}/approve`], ['POST', `/api/proposals/${id}/reject`]]) {
    const body = method === 'POST' ? '{}' : undefined;
    for (const key of [undefined, TOKEN, testSecret('wrong')]) {
      assert.equal((await send(web, path, { method, key, body })).status, 401, `${method} ${path} ${key}`);
    }
  }
  assert.equal(posts(app.helpdesk), 0);
  const state = (await send(web, '/api/state', { key: KEY })).json();
  assert.equal(state.stats.pending, 1);
  assert.equal(state.proposals[0].body, DRAFT);
});

test('REST tool calls accept either key, pass the same gateway and are logged', async t => {
  const { app, web } = await start(t);
  assert.equal((await send(web, '/api/tools', { key: TOKEN })).json().tools.length, 5);
  const result = (await send(web, '/api/tools/get_ticket', { method: 'POST', key: TOKEN, body: JSON.stringify({ arguments: { ticket_id: 'HP-1042' } }) })).json();
  assert.match(result.content[0].text, /\[card removed\]/);
  const refused = (await send(web, '/api/tools/get_ticket', { method: 'POST', key: KEY, body: JSON.stringify({ arguments: { ticket_id: 'BF-2001' } }) })).json();
  assert.equal(refused.isError, true);
  assert.deepEqual(app.store.readAudit().entries.map(entry => [entry.via, entry.actor, entry.outcome]), [['rest', 'assistant', 'allowed'], ['rest', 'operator', 'blocked']]);
  assert.equal((await send(web, '/api/tools/get_ticket', { method: 'POST', body: '{}' })).status, 401);
});

test('approving over the API sends once', async t => {
  const { app, web } = await start(t);
  const id = await propose(app);
  const approve = () => send(web, `/api/proposals/${id}/approve`, { method: 'POST', key: KEY, body: '{}', headers: { Origin: web.url } });
  const first = await approve();
  assert.equal(first.status, 200);
  assert.equal(first.json().code, 'SENT');
  assert.equal((await approve()).status, 409);
  assert.equal(posts(app.helpdesk), 1);
  assert.equal((await send(web, '/api/proposals/prop_0000000000000000/approve', { method: 'POST', key: KEY, body: '{}' })).status, 404);
});

test('other web pages and rebound host names are turned away', async t => {
  const { app, web } = await start(t);
  const id = await propose(app);
  const path = `/api/proposals/${id}/approve`;
  const attempt = headers => send(web, path, { method: 'POST', key: KEY, body: '{}', headers });
  assert.equal((await attempt({ Origin: 'https://evil.example' })).status, 403);
  assert.equal((await attempt({ Origin: 'null' })).status, 403);
  assert.equal((await attempt({ Host: 'evil.example' })).status, 403);
  assert.equal((await attempt({ 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await send(web, '/mcp', { method: 'POST', key: TOKEN, body: '{}', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await send(web, '/', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await send(web, '/api/state', { key: KEY, headers: { Host: `localhost:${new URL(web.url).port}` } })).status, 200);
  assert.equal(posts(app.helpdesk), 0);
  assert.equal((await send(web, '/api/state', { key: KEY })).headers['access-control-allow-origin'], undefined);
});

test('bad, oversized and unknown requests are refused', async t => {
  const { web } = await start(t);
  const big = JSON.stringify({ arguments: { query: 'x'.repeat(70_000) } });
  assert.equal((await send(web, '/api/tools/search_tickets', { method: 'POST', key: TOKEN, body: big })).status, 413);
  assert.equal((await send(web, '/mcp', { method: 'POST', key: TOKEN, body: big })).status, 413);
  assert.equal((await send(web, '/api/tools/search_tickets', { method: 'POST', key: TOKEN, body: '{' })).status, 400);
  assert.equal((await send(web, '/api/audit?limit=100000', { key: KEY })).status, 400);
  assert.equal((await send(web, '/api/proposals/a/approve/more', { method: 'POST', key: KEY, body: '{}' })).status, 404);
  assert.equal((await send(web, '/../package.json')).status, 404);
  assert.equal((await send(web, '/fixtures/data.mjs')).status, 404);
});

test('it listens on loopback only', async t => {
  const { web } = await start(t);
  assert.equal(new URL(web.url).hostname, '127.0.0.1');
  const outside = Object.values(networkInterfaces()).flat().find(item => item.family === 'IPv4' && !item.internal);
  if (!outside) return t.diagnostic('no non-loopback interface to probe');
  const reached = await new Promise(resolve => {
    const socket = connect({ host: outside.address, port: Number(new URL(web.url).port), timeout: 1000 });
    const done = value => { socket.destroy(); resolve(value); };
    socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false));
  });
  assert.equal(reached, false);
});

test('the dashboard loads nothing from outside and never turns ticket text into markup', async t => {
  const { web } = await start(t);
  const page = await send(web, '/');
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  for (const [path, type] of [['/app.js', 'javascript'], ['/styles.css', 'css'], ['/logo.svg', 'svg']]) {
    const file = await send(web, path);
    assert.equal(file.status, 200, path);
    assert.match(file.headers['content-type'], new RegExp(type));
  }
  const source = name => readFileSync(join(root, 'src', 'dashboard', name), 'utf8');
  assert.doesNotMatch(source('app.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  // The SVG namespace is an identifier, not an address anything is loaded from.
  for (const name of ['index.html', 'app.js', 'styles.css']) assert.doesNotMatch(source(name), /https?:\/\/(?!www\.w3\.org\/2000\/svg)|@import/, name);
  assert.doesNotMatch(source('index.html'), /<script(?![^>]*\bsrc=)|\son\w+=|style=/);
});
