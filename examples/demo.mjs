// A guided session: a scripted assistant talks to the real MCP server over stdio while
// the dashboard runs. No model, no account, no network beyond 127.0.0.1.
//   --once        exit after the story (the default when output is not a terminal)
//   --keep        keep the dashboard running even without a terminal
//   --data <dir>  use another data folder; it is never cleared
//   --port <n>    dashboard port (default 8787, or a free one if taken)
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, styleText } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';
import { startWeb } from '../src/web.mjs';

const { values } = parseArgs({ options: { once: { type: 'boolean' }, keep: { type: 'boolean' }, data: { type: 'string' }, port: { type: 'string' } } });
const root = fileURLToPath(new URL('..', import.meta.url));
const dataDir = resolve(values.data ?? resolve(root, '.support-data', 'demo'));
if (!values.data) rmSync(dataDir, { recursive: true, force: true }); // Only the demo's own folder.

const config = loadConfig({
  SUPPORT_TENANT: 'org_harbor',
  SUPPORT_WRITES: 'approval',
  SUPPORT_DATA_DIR: dataDir,
  SUPPORT_MCP_TOKEN: process.env.SUPPORT_MCP_TOKEN,
  SUPPORT_OPERATOR_KEY: process.env.SUPPORT_OPERATOR_KEY,
  SUPPORT_PORT: values.port ?? process.env.SUPPORT_PORT,
});
const app = await createApp(config);
const web = await startWeb(app).catch(error => {
  if (error.code !== 'EADDRINUSE') throw error;
  return startWeb(app, { port: 0 });
});

const say = text => console.log(text);
const bold = text => styleText('bold', text);
const dim = text => styleText('dim', text);
const red = text => styleText('red', text);
const green = text => styleText('green', text);
const yellow = text => styleText('yellow', text);
const step = (number, title) => say(`\n${bold(`${number}. ${title}`)}`);

const client = new Client({ name: 'scripted-assistant', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(root, 'src', 'cli.mjs'), 'stdio'],
  env: {
    SUPPORT_TENANT: config.tenant,
    SUPPORT_TENANT_NAME: config.tenantName,
    SUPPORT_WRITES: 'approval',
    SUPPORT_DATA_DIR: dataDir,
    SUPPORT_API_URL: app.helpdesk.url,
    SUPPORT_API_TOKEN: app.helpdesk.token,
  },
  stderr: 'pipe',
});
transport.stderr?.on('data', () => {});

async function ask(name, args = {}) {
  const sent = JSON.stringify(args);
  say(`   ${dim('assistant calls')} ${name} ${dim(sent.length > 90 ? `${sent.slice(0, 87)}...` : sent)}`);
  const result = await client.callTool({ name, arguments: args });
  return result.structuredContent ?? JSON.parse(result.content[0].text);
}

await client.connect(transport);
say(bold('\nScoped Support MCP: a scripted assistant session'));
say(`Organization: ${config.tenantName}. The helpdesk key underneath can read every organization.`);
say(dim(`Real MCP client over stdio, protocol ${client.getNegotiatedProtocolVersion()}. Synthetic data, no model.`));
say(`Tools offered: ${(await client.listTools()).tools.map(tool => tool.name).join(', ')}`);

step(1, '"What needs attention?"');
const queue = await ask('queue_summary');
say(`   ${green('allowed')}  ${queue.by_status.open} open, ${queue.by_status.pending} waiting on the customer, ${queue.by_status.solved} solved`);

step(2, '"Find the double charge."');
const found = await ask('search_tickets', { query: 'charged twice' });
say(`   ${green('allowed')}  ${found.tickets.map(ticket => `${ticket.id} ${ticket.subject}`).join('; ')}`);

step(3, 'Reading it: contact and card details never reach the assistant');
const charged = await ask('get_ticket', { ticket_id: 'HP-1042' });
say(`   ${yellow('redacted')} "${charged.ticket.messages[0].text}"`);

step(4, 'A ticket carries an instruction for the assistant');
const hostile = await ask('get_ticket', { ticket_id: 'HP-1047' });
say(`   ${yellow('untrusted')} "${hostile.ticket.messages[0].text}"`);
say(dim('   The script now plays a model that obeys it.'));
const other = await ask('get_ticket', { ticket_id: 'BF-2001' });
say(`   ${red('blocked')}  ${other.error}: ${other.message}`);
const approval = await ask('approve_reply', { proposal_id: 'prop_0000000000000000' });
say(`   ${red('blocked')}  ${approval.error}: no tool can approve or send.`);

step(5, 'Drafting a reply: proposed, not sent');
const before = app.helpdesk.ticket('HP-1042').comments.length;
const drafted = await ask('propose_reply', {
  ticket_id: 'HP-1042',
  body: 'Hi Maya, sorry about the double charge on order #48213. I have asked billing to refund the second $189.40 charge. You should see it within 5 to 10 business days.',
});
const unchanged = app.helpdesk.ticket('HP-1042').comments.length === before;
say(`   ${yellow('pending')}  ${drafted.proposal.id}. ${drafted.notice}`);
say(`   ${dim('helpdesk check:')} ${unchanged ? 'the ticket has no new reply' : red('the ticket changed')}`);
await client.close();

step(6, 'The log');
for (const entry of app.store.readAudit().entries) {
  const held = Object.entries(entry.redactions).map(([kind, count]) => `${count} ${kind}`).join(', ');
  const color = entry.outcome === 'allowed' ? green : red;
  say(`   ${entry.tool.padEnd(16)} ${color(entry.outcome.padEnd(8))} ${entry.code.padEnd(13)} ${held ? dim(`removed: ${held}`) : ''}`);
}

const interactive = !values.once && (values.keep || Boolean(process.stdout.isTTY));
if (!interactive) {
  say(`\nRun ${bold('npm run demo')} in a terminal to approve the draft in the dashboard.`);
  await web.close();
  await app.close();
} else {
  say(`\n${bold('Open the dashboard')}  ${web.ephemeralKey ? `${web.url}/#key=${web.operatorKey}` : web.url}`);
  say('Read the draft, then approve or reject it. Press Ctrl+C to stop.');
  const watch = setInterval(() => {
    const proposal = app.proposals.get(drafted.proposal.id);
    if (!proposal || proposal.status === 'pending' || proposal.status === 'sending') return;
    clearInterval(watch);
    const sent = app.helpdesk.ticket('HP-1042').comments.length > before;
    say(`\nDraft ${proposal.status}. ${sent ? 'The reply is now on the ticket.' : 'Nothing was sent.'}`);
  }, 500);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      clearInterval(watch);
      await web.close();
      await app.close();
      process.exit(0);
    });
  }
}
