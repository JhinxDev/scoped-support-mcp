// What the assistant can and cannot see.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../src/gateway.mjs';
import { loadConfig } from '../src/config.mjs';
import { createStore } from '../src/store.mjs';
import { TOOLS } from '../src/tools.mjs';
import { call, makeApp, tempDir } from './helpers.mjs';

// Values that must never leave. The hostile ticket may mention "BF-2001" in its own text,
// so another organization's records are detected by their fields, not by that id.
const HIDDEN = /@example\.com|555[ -]0\d|4242 4242|5555 5555|Ask Dana|Refunded once|Tremblay|hp_live_|Summit!2026|Bluefin|org_bluefin|"id":"BF-|wrong card|Customs/;
const HIDDEN_FIELDS = /"(internal_notes|billing|card_last4|lifetime_value_cad|requester|email|phone|organization_id|organizationId)":/;
const readEverything = async app => {
  const outputs = [await call(app, 'queue_summary', {}), await call(app, 'search_tickets', { limit: 10 })];
  for (const { id } of outputs[1].tickets) outputs.push(await call(app, 'get_ticket', { ticket_id: id }));
  return outputs;
};

test('no tool output contains another organization, hidden fields or personal and secret data', async t => {
  const app = await makeApp(t);
  const outputs = await readEverything(app);
  assert.equal(outputs.length, 12, 'summary, search and ten tickets');
  assert.doesNotMatch(JSON.stringify(outputs), HIDDEN);
  assert.doesNotMatch(JSON.stringify(outputs), HIDDEN_FIELDS);
});

test('a foreign ticket and a missing one get the same answer; only the log knows the difference', async t => {
  const app = await makeApp(t);
  const foreign = await call(app, 'get_ticket', { ticket_id: 'BF-2001' });
  const missing = await call(app, 'get_ticket', { ticket_id: 'HP-9999' });
  delete foreign.requestId;
  delete missing.requestId;
  assert.deepEqual(foreign, missing);
  assert.equal(foreign.error, 'NOT_FOUND');
  const [first, second] = app.store.readAudit().entries;
  assert.equal(first.outcome, 'blocked');
  assert.match(first.reason, /another organization/);
  assert.equal(second.outcome, 'error');
});

test('the other organization sees only its own tickets', async t => {
  const app = await makeApp(t, { SUPPORT_TENANT: 'org_bluefin' });
  const found = await call(app, 'search_tickets', { limit: 10 });
  assert.deepEqual(found.tickets.map(ticket => ticket.id).sort(), ['BF-2001', 'BF-2002', 'BF-2003']);
  assert.equal((await call(app, 'get_ticket', { ticket_id: 'HP-1042' })).error, 'NOT_FOUND');
});

test('records of other organizations are dropped even when the helpdesk filter fails', async t => {
  const app = await makeApp(t);
  app.helpdesk.fault.read = 'leaky';
  const found = await call(app, 'search_tickets', { limit: 10 });
  const summary = await call(app, 'queue_summary', {});
  assert.doesNotMatch(JSON.stringify([found, summary]), /BF-|wrong card|Customs/);
  assert.equal(found.total, 10);
  assert.deepEqual(summary.by_status, { open: 6, pending: 2, solved: 2 });
  assert.deepEqual(app.store.readAudit().entries.map(entry => entry.droppedOtherOrganization), [3, 3]);
});

test('the organization cannot be chosen through tool arguments', async t => {
  const app = await makeApp(t);
  for (const [name, args] of [
    ['search_tickets', { organization_id: 'org_bluefin' }],
    ['queue_summary', { tenant: 'org_bluefin' }],
    ['get_ticket', { ticket_id: 'BF-2001', tenant: 'org_bluefin' }],
    ['get_ticket', { ticket_id: '../tickets?organization_id=org_bluefin' }],
  ]) {
    assert.equal((await call(app, name, args)).error, 'INVALID_INPUT', name);
  }
  assert.equal(app.helpdesk.requests.length, 0, 'refused before the helpdesk was asked');
});

test('search cannot be used to guess hidden or redacted values', async t => {
  const app = await makeApp(t);
  // The helpdesk itself matches these; the server must not confirm it.
  for (const query of ['maya.tremblay@example.com', '4242 4242 4242 4242', 'Tremblay', 'refunded once', 'Summit!2026', 'hp_live_EXAMPLE9k2mQ7xT4vB8', 'email removed']) {
    assert.equal((await call(app, 'search_tickets', { query })).total, 0, query);
  }
  assert.deepEqual((await call(app, 'search_tickets', { query: 'charged twice' })).tickets.map(ticket => ticket.id), ['HP-1042']);
});

test('redacted and withheld data is reported by name and count, never by value', async t => {
  const app = await makeApp(t);
  const detail = await call(app, 'get_ticket', { ticket_id: 'HP-1042' });
  assert.equal(detail.ticket.customer_first_name, 'Maya');
  assert.match(detail.ticket.messages[0].text, /\[card removed\].*\[email removed\] or \[phone removed\]/);
  const [entry] = app.store.readAudit().entries;
  assert.deepEqual(entry.redactions, { card: 1, email: 1, phone: 1 });
  assert.deepEqual(entry.withheld, ['billing', 'internal_notes', 'requester.email', 'requester.last_name', 'requester.phone']);
  assert.doesNotMatch(JSON.stringify(entry), HIDDEN);
});

test('an adapter that returns extra fields cannot widen what is disclosed', async t => {
  const config = loadConfig({ SUPPORT_DATA_DIR: tempDir(t) });
  const record = {
    id: 'X-1', organizationId: 'org_harbor', subject: 'Hello', status: 'open', priority: 'low',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ssn: 'SHOULD-NOT-LEAVE', requester: { name: 'A B', home: 'SHOULD-NOT-LEAVE' },
    messages: [{ at: '2026-01-01T00:00:00Z', from: 'customer', body: 'hi', authorEmail: 'SHOULD-NOT-LEAVE' }],
  };
  const adapter = { getTicket: async () => record };
  const gateway = createGateway({ config, adapter, store: createStore(config.dataDir) });
  const result = await gateway.call('get_ticket', { ticket_id: 'X-1' });
  assert.ok(result.structuredContent);
  assert.doesNotMatch(JSON.stringify(result), /SHOULD-NOT-LEAVE/);

  // Even a projection bug is stopped: the output schema is strict.
  const output = TOOLS.find(tool => tool.name === 'get_ticket').output;
  assert.equal(output.safeParse(result.structuredContent).success, true);
  assert.equal(output.safeParse({ ...result.structuredContent, ticket: { ...result.structuredContent.ticket, email: 'x' } }).success, false);
});

test('a tool result with an unlisted field fails the call instead of leaving the server', async t => {
  const tool = TOOLS.find(item => item.name === 'get_ticket');
  const original = tool.run;
  t.after(() => { tool.run = original; });
  tool.run = async (input, context) => {
    const result = await original(input, context);
    return { ...result, ticket: { ...result.ticket, email: 'SHOULD-NOT-LEAVE' } };
  };
  const app = await makeApp(t);
  const result = await app.gateway.call('get_ticket', { ticket_id: 'HP-1042' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /INTERNAL_ERROR/);
  assert.doesNotMatch(JSON.stringify([result, app.store.readAudit()]), /SHOULD-NOT-LEAVE/);
});

test('a record that does not match the expected shape is refused, not passed through', async t => {
  const app = await makeApp(t);
  app.helpdesk.fault.read = 'malformed';
  for (const [name, args] of [['get_ticket', { ticket_id: 'HP-1042' }], ['queue_summary', {}], ['search_tickets', {}]]) {
    assert.equal((await call(app, name, args)).error, 'UPSTREAM_INVALID_RESPONSE', name);
  }
});

test('a paged helpdesk answer is reported as partial', async t => {
  const app = await makeApp(t);
  app.helpdesk.fault.read = 'paged';
  assert.equal((await call(app, 'queue_summary', {})).partial, true);
  assert.equal((await call(app, 'search_tickets', { limit: 10 })).truncated, true);
});

test('long messages are redacted before they are cut, so no half card number survives', async t => {
  const app = await makeApp(t);
  app.helpdesk.change('HP-1043', ticket => { ticket.comments[0].text = `${'x '.repeat(995)}4242 4242 4242 4242 end`; });
  const detail = await call(app, 'get_ticket', { ticket_id: 'HP-1043' });
  assert.doesNotMatch(detail.ticket.messages[0].text, /4242/);
  assert.ok(detail.ticket.messages[0].text.length <= 2010);
});
