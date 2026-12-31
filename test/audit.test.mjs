// The log, the rate limit, upstream failures and configuration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../src/app.mjs';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { createHttpClient } from '../src/upstream.mjs';
import { DRAFT, call, makeApp, tempDir, testSecret } from './helpers.mjs';

test('every call is logged: allowed, refused, unknown, invalid and failed', async t => {
  const app = await makeApp(t);
  await call(app, 'queue_summary', {});
  await call(app, 'drop_database', { confirm: true });
  await call(app, 'get_ticket', { ticket_id: 7 });
  await call(app, 'propose_reply', { ticket_id: 'HP-1042', body: DRAFT });
  await call(app, 'get_ticket', { ticket_id: 'BF-2001' });
  app.helpdesk.fault.read = '503';
  await call(app, 'queue_summary', {});
  const { entries } = app.store.readAudit();
  assert.deepEqual(entries.map(entry => [entry.tool, entry.outcome, entry.code]), [
    ['queue_summary', 'allowed', 'OK'],
    ['drop_database', 'blocked', 'UNKNOWN_TOOL'],
    ['get_ticket', 'blocked', 'INVALID_INPUT'],
    ['propose_reply', 'blocked', 'WRITES_DISABLED'],
    ['get_ticket', 'blocked', 'NOT_FOUND'],
    ['queue_summary', 'error', 'UPSTREAM_UNAVAILABLE'],
  ]);
  for (const entry of entries) assert.ok(entry.id && entry.at && entry.response && entry.via === 'stdio');
});

test('the log holds no personal data, secrets or credentials, even when a caller sends them', async t => {
  const lines = [];
  const app = await makeApp(t, { SUPPORT_WRITES: 'approval' }, { log: event => lines.push(event) });
  const secrets = `jane@example.com 4242 4242 4242 4242 sk_live_${'abc123def456ghi'}`;
  await call(app, 'search_tickets', { query: secrets });
  await call(app, 'get_ticket', { ticket_id: 'HP-1046', note: secrets });
  await call(app, secrets, { [secrets]: [secrets, { deep: { deeper: { deepest: secrets } } }] });
  await call(app, 'get_ticket', { ticket_id: 'HP-1045' });
  const written = readFileSync(app.store.auditPath, 'utf8') + JSON.stringify(lines);
  assert.doesNotMatch(written, /jane@|4242 4242|sk_live_abc|sk_live_|abc123def|hp_live_|Summit/);
  assert.ok(!written.includes(app.helpdesk.token));
});

test('huge arguments are cut before they are logged', async t => {
  const app = await makeApp(t);
  await call(app, 'search_tickets', { query: 'word '.repeat(50_000) });
  assert.ok(readFileSync(app.store.auditPath, 'utf8').length < 5000);
});

test('when the log cannot be written, no data is returned and no draft is kept', async t => {
  const app = await makeApp(t, { SUPPORT_WRITES: 'approval' });
  mkdirSync(app.store.auditPath);
  const read = await app.gateway.call('get_ticket', { ticket_id: 'HP-1042' });
  assert.equal(read.isError, true);
  assert.equal(read.structuredContent, undefined);
  assert.match(read.content[0].text, /AUDIT_UNAVAILABLE/);
  assert.doesNotMatch(read.content[0].text, /double|Maya/);
  assert.equal((await call(app, 'propose_reply', { ticket_id: 'HP-1042', body: DRAFT })).error, 'AUDIT_UNAVAILABLE');
  assert.equal(app.proposals.list().length, 0);
});

test('a torn last line from a crash does not swallow the next entry', async t => {
  const directory = tempDir(t);
  writeFileSync(join(directory, 'audit.jsonl'), '{"tenant":"org_harbor","half');
  const app = await createApp(loadConfig({ SUPPORT_DATA_DIR: directory }));
  t.after(app.close);
  await call(app, 'queue_summary', {});
  appendFileSync(app.store.auditPath, 'not json\n');
  const { entries, skipped } = app.store.readAudit();
  assert.equal(entries.length, 1);
  assert.equal(skipped, 2);
});

test('the rate limit counts every call, says when to retry and refills', async t => {
  let clock = 1_000_000;
  const app = await makeApp(t, { SUPPORT_RATE_LIMIT: '2' }, { now: () => clock });
  await call(app, 'queue_summary', {});
  await call(app, 'no_such_tool', {});
  const limited = await call(app, 'queue_summary', {});
  assert.equal(limited.error, 'RATE_LIMITED');
  assert.equal(limited.retry_after_seconds, 30);
  assert.equal(app.store.readAudit().entries.at(-1).outcome, 'blocked');
  clock += 30_000;
  assert.ok((await call(app, 'queue_summary', {})).by_status);
  assert.equal((await call(app, 'queue_summary', {})).error, 'RATE_LIMITED');
});

for (const [fault, code] of [
  ['429', 'UPSTREAM_RATE_LIMITED'],
  ['503', 'UPSTREAM_UNAVAILABLE'],
  ['422', 'UPSTREAM_REJECTED'],
  ['timeout', 'UPSTREAM_TIMEOUT'],
  ['oversized', 'UPSTREAM_TOO_LARGE'],
  ['not-json', 'UPSTREAM_INVALID_RESPONSE'],
  ['redirect', 'UPSTREAM_UNREACHABLE'],
]) {
  test(`helpdesk fault "${fault}" becomes a short, safe ${code}`, async t => {
    const app = await makeApp(t, {}, { timeoutMs: 250 });
    app.helpdesk.fault.read = fault;
    const result = await app.gateway.call('get_ticket', { ticket_id: 'HP-1042' });
    assert.equal(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.error, code);
    assert.deepEqual(Object.keys(body).filter(key => key !== 'retry_after_seconds').sort(), ['error', 'message', 'requestId']);
    assert.doesNotMatch(result.content[0].text, /internal detail|127\.0\.0\.1|example\.com/);
    if (fault === '429') assert.equal(body.retry_after_seconds, 7);
  });
}

test('rejected credentials are reported without echoing them', async t => {
  const first = await makeApp(t);
  const app = await createApp(loadConfig({ SUPPORT_DATA_DIR: tempDir(t), SUPPORT_API_URL: first.helpdesk.url, SUPPORT_API_TOKEN: testSecret('wrong'), SUPPORT_TENANT: 'org_harbor' }));
  assert.equal((await call(app, 'queue_summary', {})).error, 'UPSTREAM_AUTH_DENIED');
});

test('the helpdesk address must be https or loopback, and requests cannot leave it', async () => {
  for (const baseUrl of ['http://example.com', 'ftp://127.0.0.1', 'https://user:pass@example.com', 'https://example.com/?key=1', 'https://example.com/#x']) {
    assert.throws(() => createHttpClient({ baseUrl, token: 'x' }), /SUPPORT_API_URL/, baseUrl);
  }
  const request = createHttpClient({ baseUrl: 'http://127.0.0.1:9/api', token: 'x' });
  for (const path of ['https://example.com/steal', '../admin', 'v1/../../admin']) {
    await assert.rejects(request(path), { code: 'UPSTREAM_PATH_REFUSED' }, path);
  }
});

test('configuration fails closed', () => {
  const real = { SUPPORT_API_URL: 'https://helpdesk.example.com', SUPPORT_API_TOKEN: 'token' };
  const long = 'x'.repeat(32);
  for (const env of [
    real,
    { SUPPORT_API_URL: real.SUPPORT_API_URL, SUPPORT_TENANT: 'acme' },
    { SUPPORT_TENANT: 'acme corp' },
    { SUPPORT_WRITES: 'yes' },
    { SUPPORT_RATE_LIMIT: '0' },
    { SUPPORT_RATE_LIMIT: '1e3' },
    { SUPPORT_PORT: '70000' },
    { SUPPORT_MCP_TOKEN: 'short' },
    { SUPPORT_OPERATOR_KEY: 'short' },
    { SUPPORT_MCP_TOKEN: long, SUPPORT_OPERATOR_KEY: long },
  ]) {
    assert.throws(() => loadConfig(env), ConfigError, JSON.stringify(env));
  }
  assert.equal(loadConfig({}).writes, 'off');
  assert.equal(loadConfig({}).tenant, 'org_harbor');
  assert.equal(loadConfig({ ...real, SUPPORT_TENANT: 'acme' }).tenantName, 'acme');
});
