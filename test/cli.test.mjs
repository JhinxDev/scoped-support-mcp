// The command line, the guided demo and the copy-paste configuration files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DRAFT, cliPath, makeHelpdesk, posts, root, tempDir } from './helpers.mjs';

// Asynchronous on purpose: the helpdesk the commands talk to runs in this process.
const run = (args, env, script = cliPath) => new Promise(resolve => {
  execFile(process.execPath, [script, ...args], { env: { ...process.env, ...env }, timeout: 20_000 }, (error, stdout, stderr) => {
    resolve({ code: error ? error.code : 0, stdout, stderr });
  });
});

async function setup(t) {
  const { helpdesk, env } = await makeHelpdesk(t);
  const shared = { ...env, SUPPORT_DATA_DIR: tempDir(t), SUPPORT_WRITES: 'approval' };
  const cli = (...args) => run(args, shared);
  const json = async (...args) => JSON.parse((await cli(...args, '--json')).stdout);
  return { helpdesk, shared, cli, json };
}

async function proposeByRest(shared) {
  const { createApp } = await import('../src/app.mjs');
  const { loadConfig } = await import('../src/config.mjs');
  const app = await createApp(loadConfig(shared));
  return (await app.gateway.call('propose_reply', { ticket_id: 'HP-1042', body: DRAFT })).structuredContent.proposal.id;
}

test('read commands answer in JSON with the same scope and redaction, and are logged', async t => {
  const { cli, json } = await setup(t);
  assert.equal((await json('summary')).by_status.open, 6);
  assert.equal((await json('search', 'gift', 'card')).tickets[0].id, 'HP-1043');
  assert.match((await json('ticket', 'HP-1042')).ticket.messages[0].text, /\[card removed\]/);
  const foreign = await cli('ticket', 'BF-2001', '--json');
  assert.equal(foreign.code, 1);
  assert.equal(JSON.parse(foreign.stdout).error, 'NOT_FOUND');
  assert.equal((await json('tools')).tools.length, 5);
  const audit = await json('audit');
  assert.equal(audit.stats.blocked, 0, 'operator calls are not counted as the assistant');
  assert.deepEqual(audit.entries.map(entry => entry.via), ['cli', 'cli', 'cli', 'cli']);
  const human = await cli('search', 'gift card');
  assert.match(human.stdout, /HP-1043 +open +high +Gift card/);
});

test('approve only shows the draft until --yes is given', async t => {
  const { helpdesk, shared, cli, json } = await setup(t);
  const id = await proposeByRest(shared);
  assert.equal((await json('pending')).proposals[0].id, id);
  const preview = await cli('approve', id);
  assert.equal(preview.code, 2);
  assert.ok(preview.stdout.includes(DRAFT));
  assert.match(preview.stdout, /Nothing was sent/);
  assert.equal(posts(helpdesk), 0);

  const sent = await json('approve', id, '--yes');
  assert.equal(sent.code, 'SENT');
  assert.equal(posts(helpdesk), 1);
  assert.equal((await cli('approve', id, '--yes')).code, 1);
  assert.equal(posts(helpdesk), 1);
});

test('two processes approving together send once', async t => {
  const { helpdesk, shared, json } = await setup(t);
  const id = await proposeByRest(shared);
  const results = await Promise.all([json('approve', id, '--yes'), json('approve', id, '--yes'), json('approve', id, '--yes')]);
  assert.deepEqual(results.map(result => result.code).sort(), ['ALREADY_DECIDED', 'ALREADY_DECIDED', 'SENT']);
  assert.equal(posts(helpdesk), 1);
});

test('reject discards a draft', async t => {
  const { helpdesk, shared, json } = await setup(t);
  const id = await proposeByRest(shared);
  assert.equal((await json('reject', id)).code, 'REJECTED');
  assert.equal(posts(helpdesk), 0);
});

test('mistakes end with a clear message and a non-zero code', async t => {
  const { cli, shared } = await setup(t);
  assert.equal((await cli('frobnicate')).code, 2);
  assert.match((await cli('approve')).stderr, /needs a proposal id/);
  assert.equal((await cli('summary', '--nope')).code, 1);
  const badConfig = await run(['stdio'], { ...shared, SUPPORT_WRITES: 'always' });
  assert.equal(badConfig.code, 1);
  assert.equal(badConfig.stdout, '', 'stdout stays clean for the protocol');
  assert.match(badConfig.stderr, /SUPPORT_WRITES must be/);
  assert.match((await cli('--help')).stdout, /approve <proposal> --yes/);
});

test('the guided demo runs to the end and shows the story', async t => {
  const directory = tempDir(t);
  const demo = await run(['--once', '--port', '0', '--data', directory], { SUPPORT_MCP_TOKEN: '', SUPPORT_OPERATOR_KEY: '', NO_COLOR: '1' }, join(root, 'examples', 'demo.mjs'));
  assert.equal(demo.code, 0, demo.stderr);
  for (const expected of [/Card \[card removed\]/, /blocked +NOT_FOUND/, /approve_reply +blocked +UNKNOWN_TOOL/, /Nothing has been sent/, /the ticket has no new reply/]) {
    assert.match(demo.stdout, expected);
  }
});

test('the client configuration examples are valid and point at real files', () => {
  for (const name of ['claude-desktop.json', 'claude-code.mcp.json', 'claude-code-http.mcp.json']) {
    const config = JSON.parse(readFileSync(join(root, 'examples', name), 'utf8'));
    const [server] = Object.values(config.mcpServers);
    if (server.command) {
      assert.equal(server.command, 'node');
      const script = server.args[0].replace(/^.*scoped-support-mcp\//, '');
      assert.ok(existsSync(join(root, script)), `${name}: ${script}`);
      assert.equal(server.args[1], 'stdio');
    } else {
      assert.equal(server.type, 'http');
      assert.match(server.url, /^http:\/\/127\.0\.0\.1:8787\/mcp$/);
      assert.match(server.headers.Authorization, /^Bearer \$\{SUPPORT_MCP_TOKEN\}$/, 'no token is written into the file');
    }
  }
});
