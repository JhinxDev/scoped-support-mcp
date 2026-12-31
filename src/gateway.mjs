// The single door. Every tool call, from any transport, goes through call():
// rate limit, known tool, write switch, input check, run, output check, audit.
import { randomUUID } from 'node:crypto';
import * as z from 'zod';
import { redact } from './redact.mjs';
import { Refusal, TOOLS } from './tools.mjs';

const UPSTREAM_MESSAGES = {
  UPSTREAM_RATE_LIMITED: 'The helpdesk is rate limiting requests. Try again later.',
  UPSTREAM_AUTH_DENIED: 'The helpdesk refused the server credentials. Tell the operator.',
  UPSTREAM_UNAVAILABLE: 'The helpdesk is unavailable. Try again later.',
  UPSTREAM_UNREACHABLE: 'The helpdesk cannot be reached. Try again later.',
  UPSTREAM_TIMEOUT: 'The helpdesk took too long to answer. Try again later.',
  UPSTREAM_TOO_LARGE: 'The helpdesk answer was larger than the server accepts.',
  UPSTREAM_REJECTED: 'The helpdesk rejected the request.',
  UPSTREAM_NOT_FOUND: 'The helpdesk does not have that resource.',
  UPSTREAM_PATH_REFUSED: 'The server refused to build that request.',
  UPSTREAM_INVALID_RESPONSE: 'The helpdesk sent data the server does not accept.',
};

export function createRateLimiter({ perMinute, now = Date.now }) {
  let tokens = perMinute;
  let last = now();
  return () => {
    const time = now();
    tokens = Math.min(perMinute, tokens + Math.max(0, time - last) * (perMinute / 60_000));
    last = time;
    if (tokens >= 1) { tokens -= 1; return 0; }
    return Math.ceil((1 - tokens) * (60 / perMinute));
  };
}

/** Arguments as they may be written to the log: redacted first, then bounded. */
export function loggable(value, depth = 0) {
  if (typeof value === 'string') {
    const { text } = redact(value.slice(0, 20_000));
    return text.length > 2000 ? `${text.slice(0, 2000)} (cut)` : text;
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object' || depth >= 3) return '(not logged)';
  if (Array.isArray(value)) return value.slice(0, 20).map(item => loggable(item, depth + 1));
  return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => [loggable(key.slice(0, 64)), loggable(item, depth + 1)]));
}

const safeName = name => redact(String(name).slice(0, 200)).text.replace(/[^A-Za-z0-9_.:-]/g, '?').slice(0, 64);

const toolResult = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
const errorResult = data => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(data) }] });

export function createGateway({ config, adapter, store, now = Date.now, log = () => {} }) {
  const limit = createRateLimiter({ perMinute: config.rateLimit, now });
  const tools = new Map(TOOLS.map(tool => [tool.name, tool]));
  const enabled = tool => !tool.write || config.writes === 'approval';
  const offered = TOOLS.filter(enabled);
  // The JSON form, for the REST API. MCP derives its own from the same schemas.
  const definitions = offered.map(tool => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: z.toJSONSchema(tool.input, { io: 'input' }),
    outputSchema: z.toJSONSchema(tool.output),
    annotations: tool.annotations,
  }));

  async function call(name, args = {}, { via = 'stdio', actor = 'assistant' } = {}) {
    const id = randomUUID();
    const started = performance.now();
    const report = { redactions: {}, withheld: new Set(), otherOrganization: 0 };
    let created = null;
    let outcome = 'allowed';
    let code = 'OK';
    let reason;
    let data;
    let failure;

    try {
      const wait = limit();
      if (wait) {
        throw new Refusal('RATE_LIMITED', `Too many calls. Try again in ${wait} seconds.`, { blocked: true, extra: { retry_after_seconds: wait } });
      }
      const tool = tools.get(name);
      if (!tool) throw new Refusal('UNKNOWN_TOOL', 'No such tool. Only the listed tools exist.', { blocked: true });
      if (!enabled(tool)) throw new Refusal('WRITES_DISABLED', 'This server is read only. Replies cannot be proposed.', { blocked: true });
      const input = tool.input.safeParse(args ?? {});
      if (!input.success) {
        const issues = input.error.issues.map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ');
        throw new Refusal('INVALID_INPUT', redact(`Invalid arguments. ${issues}`).text.slice(0, 300), { blocked: true });
      }
      const output = await tool.run(input.data, { config, adapter, store, report, now, created: value => { created = value; } });
      data = tool.output.parse(output); // A field outside the schema fails the call.
    } catch (error) {
      if (error instanceof Refusal) {
        outcome = error.blocked ? 'blocked' : 'error';
        ({ code, reason } = error);
        failure = { error: code, message: error.message, ...error.extra };
      } else {
        // Only known codes leave; the text of an unexpected error never does.
        outcome = 'error';
        code = Object.hasOwn(UPSTREAM_MESSAGES, error?.code) ? error.code : 'INTERNAL_ERROR';
        reason = UPSTREAM_MESSAGES[code] ?? 'The server could not complete this call.';
        failure = { error: code, message: reason };
        if (error?.retryAfterSeconds) failure.retry_after_seconds = error.retryAfterSeconds;
      }
      data = undefined;
    }

    const tool = safeName(name);
    const response = data ?? { ...failure, requestId: id };
    const entry = {
      id,
      at: new Date(now()).toISOString(),
      tenant: config.tenant,
      actor,
      via,
      tool,
      args: loggable(args),
      outcome,
      code,
      ...(reason ? { reason } : {}),
      redactions: report.redactions,
      withheld: [...report.withheld].sort().slice(0, 30),
      droppedOtherOrganization: report.otherOrganization,
      ...(created ? { proposalId: created } : {}),
      response,
      ms: Math.round(performance.now() - started),
    };
    try {
      store.appendAudit(entry);
    } catch {
      // No record, no answer: take back anything this call created.
      if (created) store.removeProposal(created);
      log({ requestId: id, tool, outcome: 'error', code: 'AUDIT_UNAVAILABLE' });
      return errorResult({ error: 'AUDIT_UNAVAILABLE', message: 'The audit log cannot be written, so nothing is returned. Tell the operator.', requestId: id });
    }
    log({ requestId: id, tool, outcome, code });
    return data ? toolResult(data) : errorResult(response);
  }

  return { call, tools: () => offered, definitions: () => definitions };
}
