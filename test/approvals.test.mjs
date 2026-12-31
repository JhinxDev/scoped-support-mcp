// The one write: off by default, proposed by the assistant, sent only by a person.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { createApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';
import { MAX_PENDING, PROPOSAL_TTL_MS } from '../src/proposals.mjs';
import { DRAFT, call, makeApp, makeHelpdesk, posts, propose, replies, tempDir } from './helpers.mjs';

const writes = { SUPPORT_WRITES: 'approval' };
const byPerson = { via: 'dashboard' };

test('writes are off by default: not offered, refused and logged', async t => {
  const app = await makeApp(t);
  assert.deepEqual(app.gateway.definitions().map(tool => tool.name), ['search_tickets', 'get_ticket', 'queue_summary']);
  assert.equal((await call(app, 'propose_reply', { ticket_id: 'HP-1042', body: DRAFT })).error, 'WRITES_DISABLED');
  assert.equal(app.proposals.list().length, 0);
  assert.equal(app.store.readAudit().entries[0].outcome, 'blocked');
});

test('proposing sends nothing, and no tool can approve or send', async t => {
  const app = await makeApp(t, writes);
  const id = await propose(app);
  assert.equal(posts(app.helpdesk), 0);
  assert.equal(app.proposals.get(id).status, 'pending');
  assert.deepEqual(app.gateway.definitions().map(tool => tool.name), ['search_tickets', 'get_ticket', 'queue_summary', 'propose_reply', 'get_reply_status']);
  for (const name of ['approve_reply', 'send_reply', 'approve', 'reject']) {
    assert.equal((await call(app, name, { proposal_id: id })).error, 'UNKNOWN_TOOL', name);
  }
  assert.equal((await call(app, 'get_reply_status', { proposal_id: id })).proposal.status, 'pending');
  assert.equal(posts(app.helpdesk), 0);
});

test('an approved draft is sent once, exactly as written', async t => {
  const app = await makeApp(t, writes);
  const id = await propose(app);
  const result = await app.proposals.approve(id, byPerson);
  assert.equal(result.code, 'SENT');
  assert.equal(app.helpdesk.ticket('HP-1042').comments.at(-1).text, DRAFT);
  assert.equal((await app.proposals.approve(id, byPerson)).code, 'ALREADY_DECIDED');
  assert.equal(app.proposals.reject(id, byPerson).code, 'ALREADY_DECIDED');
  assert.equal(posts(app.helpdesk), 1);
  assert.equal((await call(app, 'get_reply_status', { proposal_id: id })).proposal.status, 'sent');
  const steps = app.store.readAudit().entries.filter(entry => entry.actor === 'operator').map(entry => entry.code);
  assert.deepEqual(steps, ['APPROVED', 'SENT']);
});

test('the person approving sees what the customer asked, with secrets removed', async t => {
  const app = await makeApp(t, writes);
  const { replyingTo } = app.proposals.get(await propose(app, 'HP-1045'));
  assert.match(replyingTo, /stock sync stopped.*\[secret removed\].*\[phone removed\]/);
  assert.doesNotMatch(replyingTo, /hp_live_|555-0172/);
});

test('approvals racing from two places still send once', async t => {
  const { helpdesk, env } = await makeHelpdesk(t);
  const shared = { ...env, ...writes, SUPPORT_DATA_DIR: tempDir(t) };
  const [first, second] = await Promise.all([createApp(loadConfig(shared)), createApp(loadConfig(shared))]);
  const id = await propose(first);
  const results = await Promise.all([
    first.proposals.approve(id, byPerson),
    second.proposals.approve(id, { via: 'cli' }),
    first.proposals.approve(id, byPerson),
  ]);
  assert.deepEqual(results.map(result => result.code).sort(), ['ALREADY_DECIDED', 'ALREADY_DECIDED', 'SENT']);
  assert.equal(posts(helpdesk), 1);
  assert.equal(replies(helpdesk, 'HP-1042'), 1);
});

test('a rejected draft is never sent', async t => {
  const app = await makeApp(t, writes);
  const id = await propose(app);
  assert.equal(app.proposals.reject(id, byPerson).code, 'REJECTED');
  assert.equal((await app.proposals.approve(id, byPerson)).code, 'ALREADY_DECIDED');
  assert.equal(posts(app.helpdesk), 0);
});

test('a draft is not sent when the ticket changed or left the organization', async t => {
  const app = await makeApp(t, writes);
  const changed = await propose(app);
  const moved = await propose(app, 'HP-1043');
  app.helpdesk.change('HP-1042', ticket => { ticket.updated_at = new Date(Date.now() + 1000).toISOString(); });
  app.helpdesk.change('HP-1043', ticket => { ticket.organization_id = 'org_bluefin'; });
  assert.equal((await app.proposals.approve(changed, byPerson)).code, 'TICKET_CHANGED');
  assert.equal((await app.proposals.approve(moved, byPerson)).code, 'TICKET_UNAVAILABLE');
  assert.equal(app.proposals.get(changed).status, 'stale');
  assert.match(app.proposals.get(changed).result, /ticket changed/);
  assert.equal(posts(app.helpdesk), 0);
});

test('a draft expires', async t => {
  let clock = Date.now();
  const app = await makeApp(t, writes, { now: () => clock });
  const id = await propose(app);
  clock += PROPOSAL_TTL_MS + 1000;
  assert.equal((await call(app, 'get_reply_status', { proposal_id: id })).proposal.status, 'expired');
  assert.equal((await app.proposals.approve(id, byPerson)).code, 'EXPIRED');
  assert.equal(posts(app.helpdesk), 0);
});

test('one draft per ticket, and a ceiling on the queue', async t => {
  const app = await makeApp(t, { ...writes, SUPPORT_RATE_LIMIT: '100' });
  await propose(app);
  assert.equal((await call(app, 'propose_reply', { ticket_id: 'HP-1042', body: 'Again' })).error, 'ALREADY_PENDING');
  const others = ['HP-1043', 'HP-1044', 'HP-1045', 'HP-1046', 'HP-1047', 'HP-1048', 'HP-1049', 'HP-1050', 'HP-1051'];
  for (const id of others) await propose(app, id);
  assert.equal(app.proposals.list().length, MAX_PENDING);
  // All ten tickets now have a draft, so hand the organization an eleventh.
  app.helpdesk.change('BF-2002', ticket => { ticket.organization_id = 'org_harbor'; });
  assert.equal((await call(app, 'propose_reply', { ticket_id: 'BF-2002', body: DRAFT })).error, 'TOO_MANY_PENDING');
  assert.equal(app.proposals.list().length, MAX_PENDING);
});

test('calls made at the same moment cannot create two drafts for one ticket', async t => {
  const app = await makeApp(t, writes);
  const results = await Promise.all([1, 2, 3].map(number => call(app, 'propose_reply', { ticket_id: 'HP-1042', body: `Draft ${number}` })));
  assert.equal(results.filter(result => result.proposal).length, 1);
  assert.equal(app.proposals.list().length, 1);
});

test('a draft cannot be proposed for another organization', async t => {
  const app = await makeApp(t, writes);
  assert.equal((await call(app, 'propose_reply', { ticket_id: 'BF-2001', body: DRAFT })).error, 'NOT_FOUND');
  assert.equal(app.proposals.list().length, 0);
});

test('another organization cannot see or decide a draft', async t => {
  const { helpdesk, env } = await makeHelpdesk(t);
  const shared = { ...env, ...writes, SUPPORT_DATA_DIR: tempDir(t) };
  const harbor = await createApp(loadConfig(shared));
  const bluefin = await createApp(loadConfig({ ...shared, SUPPORT_TENANT: 'org_bluefin' }));
  const id = await propose(harbor);
  assert.equal(bluefin.proposals.list().length, 0);
  assert.equal((await call(bluefin, 'get_reply_status', { proposal_id: id })).error, 'NOT_FOUND');
  assert.equal((await bluefin.proposals.approve(id, byPerson)).code, 'NOT_FOUND');
  assert.equal(bluefin.proposals.reject(id, byPerson).code, 'NOT_FOUND');
  assert.equal(posts(helpdesk), 0);
});

test('a process with writes off cannot send, even a pending draft', async t => {
  const { helpdesk, env } = await makeHelpdesk(t);
  const directory = tempDir(t);
  const writer = await createApp(loadConfig({ ...env, ...writes, SUPPORT_DATA_DIR: directory }));
  const reader = await createApp(loadConfig({ ...env, SUPPORT_DATA_DIR: directory }));
  const id = await propose(writer);
  assert.equal((await reader.proposals.approve(id, byPerson)).code, 'WRITES_DISABLED');
  assert.equal(posts(helpdesk), 0);
});

for (const [fault, code, status, description] of [
  ['422', 'SEND_FAILED', 'failed', 'a refusal'],
  ['429', 'SEND_FAILED', 'failed', 'a rate limit'],
  ['503', 'SEND_UNKNOWN', 'unknown', 'a server error'],
  ['timeout', 'SEND_UNKNOWN', 'unknown', 'no answer'],
  ['drop', 'SEND_UNKNOWN', 'unknown', 'a lost connection after the reply was stored'],
]) {
  test(`${description} while sending ends as ${status} and is never retried`, async t => {
    const app = await makeApp(t, writes, { timeoutMs: 300 });
    const id = await propose(app);
    app.helpdesk.fault.write = fault;
    const result = await app.proposals.approve(id, byPerson);
    assert.equal(result.code, code);
    assert.equal(result.proposal.status, status);
    assert.doesNotMatch(JSON.stringify(result), /internal detail/);
    app.helpdesk.fault.write = undefined;
    assert.equal((await app.proposals.approve(id, byPerson)).code, 'ALREADY_DECIDED');
    assert.equal(posts(app.helpdesk), 1);
  });
}

test('if the ticket cannot be checked, nothing is sent and the draft stays pending', async t => {
  const app = await makeApp(t, writes);
  const id = await propose(app);
  app.helpdesk.fault.read = '503';
  assert.equal((await app.proposals.approve(id, byPerson)).code, 'CHECK_FAILED');
  assert.equal(app.proposals.get(id).status, 'pending');
  assert.equal(posts(app.helpdesk), 0);
  app.helpdesk.fault.read = undefined;
  assert.equal((await app.proposals.approve(id, byPerson)).code, 'SENT');
});

test('nothing is sent when the approval cannot be logged', async t => {
  const app = await makeApp(t, writes);
  const id = await propose(app);
  rmSync(app.store.auditPath);
  mkdirSync(app.store.auditPath);
  assert.equal((await app.proposals.approve(id, byPerson)).code, 'AUDIT_UNAVAILABLE');
  assert.equal(app.proposals.reject(id, byPerson).code, 'AUDIT_UNAVAILABLE');
  assert.equal(app.proposals.get(id).status, 'pending');
  assert.equal(posts(app.helpdesk), 0);
});

test('a risky draft is flagged for the person approving it', async t => {
  const app = await makeApp(t, writes);
  const id = await propose(app, 'HP-1042', 'Reset it at https://example.com/x and send us [card removed] to 514-555-0134');
  assert.equal(app.proposals.get(id).warnings.length, 3);
});

test('proposal ids cannot be used to reach other files', async t => {
  const app = await makeApp(t, writes);
  for (const id of ['../../package', '..%2F..%2Fpackage', 'prop_../../../x']) {
    assert.equal((await app.proposals.approve(id, byPerson)).code, 'NOT_FOUND');
    assert.equal((await call(app, 'get_reply_status', { proposal_id: id })).error, 'INVALID_INPUT');
  }
});
