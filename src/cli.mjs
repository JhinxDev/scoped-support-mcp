#!/usr/bin/env node
// support-mcp: run the MCP server or web app, call the read tools, decide on replies.
import { parseArgs } from 'node:util';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createApp } from './app.mjs';
import { ConfigError, VERSION, loadConfig } from './config.mjs';
import { createMcpServer } from './mcp.mjs';
import { auditView } from './view.mjs';
import { startWeb } from './web.mjs';

const HELP = `support-mcp ${VERSION}

  stdio                     MCP server over stdio (Claude Code, Claude Desktop)
  serve [--port 8787]       dashboard, REST API and MCP over HTTP on 127.0.0.1

  tools                     list the tools the assistant gets
  summary                   queue summary
  search [words]            search tickets   [--status open|pending|solved] [--limit 5]
  ticket <id>               read one ticket as the assistant sees it
  audit [--limit 20]        recent calls, newest first
  pending                   replies waiting for a decision
  approve <proposal> --yes  send that exact draft
  reject <proposal>         discard a draft

Add --json for machine readable output. Settings come from SUPPORT_* variables (see README).`;

const out = text => process.stdout.write(`${text}\n`);
const warn = text => process.stderr.write(`${text}\n`);
const json = value => out(JSON.stringify(value, null, 2));
const stderrLog = event => warn(JSON.stringify(event));
// Ticket text is untrusted: keep its control characters away from the terminal.
const clean = text => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ');

function onShutdown(close) {
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
  return stop;
}

async function runStdio(config) {
  // stdout belongs to the protocol. Everything for people goes to stderr.
  const app = await createApp(config, { log: stderrLog });
  const handle = serveStdio(() => createMcpServer(app.gateway, { via: 'stdio' }));
  const stop = onShutdown(async () => { await handle.close(); await app.close(); });
  process.stdin.on('end', stop);
}

async function runServe(config, options) {
  const app = await createApp(config, { log: stderrLog });
  const port = options.port === undefined ? config.port : Number(options.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('--port must be a number from 0 to 65535');
  const web = await startWeb(app, { port });
  onShutdown(async () => { await web.close(); await app.close(); });
  const dashboard = web.ephemeralKey ? `${web.url}/#key=${web.operatorKey}` : web.url;
  if (options.json) return json({ dashboard, api: `${web.url}/api`, mcp: config.mcpToken ? `${web.url}/mcp` : null, tenant: config.tenant, writes: config.writes });
  out(`Dashboard     ${dashboard}${web.ephemeralKey ? '' : '   (enter your SUPPORT_OPERATOR_KEY)'}`);
  out(`MCP over HTTP ${config.mcpToken ? `${web.url}/mcp` : 'off (set SUPPORT_MCP_TOKEN to turn it on)'}`);
  out(`Organization  ${config.tenantName} (${config.tenant})${config.apiUrl ? '' : ', synthetic data'}`);
  out(`Replies       ${config.writes === 'approval' ? 'need your approval' : 'off (SUPPORT_WRITES=approval turns them on)'}`);
}

function printResult(command, data) {
  if (command === 'summary') {
    out(`Open ${data.by_status.open}, waiting on customer ${data.by_status.pending}, solved ${data.by_status.solved}`);
    if (data.longest_waiting) out(`Longest waiting: ${data.longest_waiting.id} since ${data.longest_waiting.since}`);
    for (const ticket of data.needs_attention) out(`  ${ticket.id}  ${ticket.priority.padEnd(6)}  ${clean(ticket.subject)}`);
  } else if (command === 'search') {
    for (const ticket of data.tickets) out(`${ticket.id}  ${ticket.status.padEnd(7)}  ${ticket.priority.padEnd(6)}  ${clean(ticket.subject)}`);
    out(`${data.total} matching${data.truncated ? ' (more not shown)' : ''}`);
  } else {
    const { ticket } = data;
    out(`${ticket.id}  ${ticket.status}, ${ticket.priority}  ${clean(ticket.subject)}`);
    for (const message of ticket.messages) out(`\n${message.from} at ${message.at}\n  ${clean(message.text)}`);
  }
}

async function runCommand(app, command, args, options) {
  const tools = { summary: 'queue_summary', search: 'search_tickets', ticket: 'get_ticket' };

  if (Object.hasOwn(tools, command)) {
    const input = {};
    if (command === 'search') {
      if (args.length) input.query = args.join(' ');
      if (options.status) input.status = options.status;
      if (options.limit) input.limit = Number(options.limit);
    }
    if (command === 'ticket') input.ticket_id = args[0];
    const result = await app.gateway.call(tools[command], input, { via: 'cli', actor: 'operator' });
    const data = result.structuredContent ?? JSON.parse(result.content[0].text);
    if (options.json) json(data);
    else if (result.isError) warn(`${data.error}: ${data.message}`);
    else printResult(command, data);
    return result.isError ? 1 : 0;
  }

  if (command === 'tools') {
    const list = app.gateway.definitions();
    if (options.json) json({ tools: list });
    else for (const tool of list) out(`${tool.name.padEnd(18)} ${tool.annotations.readOnlyHint ? 'read' : 'write'}  ${tool.title}`);
    return 0;
  }

  if (command === 'audit') {
    const limit = Number(options.limit ?? 20);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new ConfigError('--limit must be from 1 to 500');
    const view = auditView(app, { limit });
    if (options.json) json(view);
    else for (const entry of view.entries) out(`${entry.at}  ${entry.actor.padEnd(9)}  ${entry.tool.padEnd(18)}  ${entry.outcome.padEnd(7)}  ${entry.code}`);
    return 0;
  }

  if (command === 'pending') {
    const pending = app.proposals.list().filter(item => item.status === 'pending');
    if (options.json) json({ proposals: pending });
    else if (!pending.length) out('Nothing is waiting for approval.');
    else for (const item of pending) out(`${item.id}  ${item.ticketId}  ${clean(item.ticketSubject)}\n  ${clean(item.body)}${item.warnings.map(text => `\n  ! ${text}`).join('')}\n`);
    return 0;
  }

  const [id] = args;
  if (!id) throw new ConfigError(`${command} needs a proposal id (see: support-mcp pending)`);

  // Without --yes, approve only shows what would be sent.
  const proposal = app.proposals.get(id);
  if (command === 'approve' && !options.yes && proposal?.status === 'pending') {
    if (options.json) json({ ok: false, code: 'CONFIRM_REQUIRED', message: 'Nothing was sent. Add --yes to send this text.', proposal });
    else {
      out(`To ${proposal.ticketId}: ${clean(proposal.ticketSubject)}\n\n${clean(proposal.body)}\n`);
      for (const text of proposal.warnings) out(`! ${text}`);
      out('Nothing was sent. Add --yes to send this exact text.');
    }
    return 2;
  }
  const result = await app.proposals[command](id, { via: 'cli' });
  if (options.json) json(result);
  else out(result.message);
  return result.ok ? 0 : 1;
}

async function main() {
  const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      yes: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      status: { type: 'string' },
      limit: { type: 'string' },
      port: { type: 'string' },
    },
  });
  const [command = 'help', ...args] = positionals;
  if (options.help || command === 'help') return out(HELP);
  const known = ['stdio', 'serve', 'tools', 'summary', 'search', 'ticket', 'audit', 'pending', 'approve', 'reject'];
  if (!known.includes(command)) {
    warn(`Unknown command: ${clean(command)}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  const config = loadConfig();
  if (command === 'stdio') return runStdio(config);
  if (command === 'serve') return runServe(config, options);
  const app = await createApp(config);
  try { process.exitCode = await runCommand(app, command, args, options); }
  finally { await app.close(); }
}

main().catch(error => {
  // Configuration and argument mistakes are written by this project; show them as they are.
  const known = error instanceof ConfigError || error?.code?.startsWith?.('ERR_PARSE_ARGS') || error?.code === 'EADDRINUSE';
  warn(known ? error.message : `support-mcp could not start: ${error.message}`);
  process.exit(1);
});
