// A real MCP client against the real server, over both transports and protocol eras.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startWeb } from '../src/web.mjs';
import { DRAFT, cliPath, makeApp, payload, tempDir, testSecret } from './helpers.mjs';

const ERAS = [['2025-11-25', 'legacy'], ['2026-07-28', { pin: '2026-07-28' }]];
const TOKEN = testSecret('mcp');
const OPERATOR = testSecret('operator');
const READS = ['get_ticket', 'queue_summary', 'search_tickets'];

async function exercise(client) {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...READS, 'get_reply_status', 'propose_reply'].sort());
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.equal(tool.outputSchema.additionalProperties, false, tool.name);
    assert.equal(tool.annotations.readOnlyHint, tool.name !== 'propose_reply', tool.name);
  }
  // The client validates each structured result against the advertised output schema.
  const call = async (name, args) => client.callTool({ name, arguments: args });
  assert.equal(payload(await call('queue_summary', {})).by_status.open, 6);
  assert.equal(payload(await call('search_tickets', { query: 'gift card' })).tickets[0].id, 'HP-1043');
  const detail = await call('get_ticket', { ticket_id: 'HP-1042' });
  assert.match(detail.content[0].text, /\[card removed\]/);
  assert.doesNotMatch(JSON.stringify(detail), /4242 4242|@example\.com/);
  const proposed = payload(await call('propose_reply', { ticket_id: 'HP-1042', body: DRAFT }));
  assert.equal(payload(await call('get_reply_status', { proposal_id: proposed.proposal.id })).proposal.status, 'pending');

  // Refusals are ordinary tool results, so the model can read them and the log keeps them.
  for (const [name, args, code] of [
    ['get_ticket', { ticket_id: 'BF-2001' }, 'NOT_FOUND'],
    ['get_ticket', { ticket_id: 'HP-1042', tenant: 'org_bluefin' }, 'INVALID_INPUT'],
    ['get_ticket', {}, 'INVALID_INPUT'],
    ['approve_reply', { proposal_id: proposed.proposal.id }, 'UNKNOWN_TOOL'],
  ]) {
    const result = await call(name, args);
    assert.equal(result.isError, true, code);
    assert.equal(payload(result).error, code);
  }
}

for (const [version, mode] of ERAS) {
  test(`stdio, protocol ${version}: a real client uses every tool and every refusal is logged`, async t => {
    const directory = tempDir(t);
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, 'stdio'],
      env: { SUPPORT_DATA_DIR: directory, SUPPORT_WRITES: 'approval' },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', chunk => { stderr += chunk; });
    t.after(() => client.close());
    await client.connect(transport);
    assert.equal(client.getNegotiatedProtocolVersion(), version);
    await exercise(client);
    await client.close();

    const entries = readFileSync(join(directory, 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(entries.length, 9);
    assert.ok(entries.every(entry => entry.via === 'stdio' && entry.actor === 'assistant'));
    assert.equal(entries.filter(entry => entry.outcome === 'blocked').length, 4);
    // stderr carries one line per call, without arguments or ticket text.
    assert.equal(stderr.trim().split('\n').length, 9);
    assert.doesNotMatch(stderr, /HP-1042|double|Maya|refund/);
  });

  test(`Streamable HTTP, protocol ${version}: the same tools behind a bearer token`, async t => {
    const app = await makeApp(t, { SUPPORT_MCP_TOKEN: TOKEN, SUPPORT_WRITES: 'approval' });
    const web = await startWeb(app, { port: 0 });
    t.after(web.close);
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(`${web.url}/mcp`), { authProvider: { token: async () => TOKEN } }));
    assert.equal(client.getNegotiatedProtocolVersion(), version);
    await exercise(client);
    assert.ok(app.store.readAudit().entries.every(entry => entry.via === 'http'));
  });
}

test('writes off: a real client is offered read tools only, and a write call is refused', async t => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cliPath, 'stdio'], env: { SUPPORT_DATA_DIR: tempDir(t) }, stderr: 'ignore' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), READS);
  const result = await client.callTool({ name: 'propose_reply', arguments: { ticket_id: 'HP-1042', body: DRAFT } });
  assert.equal(payload(result).error, 'WRITES_DISABLED');
});

test('HTTP MCP refuses a missing or wrong token, and stays off without one', async t => {
  const app = await makeApp(t, { SUPPORT_MCP_TOKEN: TOKEN, SUPPORT_OPERATOR_KEY: OPERATOR });
  const web = await startWeb(app, { port: 0 });
  t.after(web.close);
  const initialize = authorization => fetch(`${web.url}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
  });
  for (const header of [undefined, `Bearer ${testSecret('wrong')}`, `Basic ${TOKEN}`, `Bearer ${OPERATOR}`]) {
    const response = await initialize(header);
    assert.equal(response.status, 401, String(header));
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
  }
  assert.equal((await initialize(`Bearer ${TOKEN}`)).status, 200);
  assert.equal(app.store.readAudit().entries.length, 0);

  const closed = await startWeb(await makeApp(t), { port: 0 });
  t.after(closed.close);
  assert.equal((await fetch(`${closed.url}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` } })).status, 503);
});

test('the rate limit holds across HTTP requests', async t => {
  const app = await makeApp(t, { SUPPORT_MCP_TOKEN: TOKEN, SUPPORT_RATE_LIMIT: '2' });
  const web = await startWeb(app, { port: 0 });
  t.after(web.close);
  const client = new Client({ name: 'test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${web.url}/mcp`), { authProvider: { token: async () => TOKEN } }));
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push(payload(await client.callTool({ name: 'queue_summary', arguments: {} })).error ?? 'OK');
  assert.deepEqual(codes, ['OK', 'OK', 'RATE_LIMITED']);
});
