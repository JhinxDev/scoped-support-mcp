// Proposed replies and the person's decision on them. No tool reaches approve():
// it is called by the dashboard and the operator CLI only.
import { randomBytes, randomUUID } from 'node:crypto';
import { parseRecord } from './policy.mjs';
import { redact } from './redact.mjs';
import { UpstreamError } from './upstream.mjs';

export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_PENDING = 10;

export const statusOf = (proposal, now) =>
  proposal.status === 'pending' && now > Date.parse(proposal.expiresAt) ? 'expired' : proposal.status;

export function draftWarnings(body) {
  const warnings = [];
  if (/https?:\/\/|www\./i.test(body)) warnings.push('Contains a link. Check where it goes.');
  if (/\[(?:secret|password|card|email|phone) removed\]/i.test(body)) warnings.push('Contains a redaction placeholder.');
  if (Object.keys(redact(body).counts).length) warnings.push('Looks like it contains contact, card or secret data.');
  return warnings;
}

export function newProposal({ tenant, record, body, now }) {
  // What the person approving needs to see, redacted like everything else on screen.
  const asked = record.messages.findLast(message => message.from === 'customer');
  return {
    id: `prop_${randomBytes(8).toString('hex')}`,
    tenant,
    ticketId: record.id,
    ticketSubject: redact(record.subject).text.slice(0, 200),
    replyingTo: asked ? redact(asked.body).text.slice(0, 400) : null,
    ticketUpdatedAt: record.updatedAt,
    body,
    warnings: draftWarnings(body),
    status: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PROPOSAL_TTL_MS).toISOString(),
  };
}

const MESSAGES = {
  SENT: 'Reply sent.',
  REJECTED: 'Draft rejected. Nothing was sent.',
  NOT_FOUND: 'No such proposal for this organization.',
  WRITES_DISABLED: 'Writes are off. Start this process with SUPPORT_WRITES=approval to approve replies.',
  ALREADY_DECIDED: 'This proposal has already been decided.',
  EXPIRED: 'The draft expired before it was approved. Nothing was sent.',
  TICKET_CHANGED: 'The ticket changed after this draft was written. Nothing was sent.',
  TICKET_UNAVAILABLE: 'The ticket is no longer visible to this organization. Nothing was sent.',
  SEND_FAILED: 'The helpdesk refused the reply. Nothing was sent.',
  SEND_UNKNOWN: 'The reply may or may not have been sent. Check the ticket before writing another.',
  CHECK_FAILED: 'The ticket could not be checked, so nothing was sent. The draft is still waiting.',
  AUDIT_UNAVAILABLE: 'The audit log cannot be written, so nothing was sent.',
};

export function createProposals({ config, adapter, store, now = Date.now }) {
  const find = id => {
    const proposal = store.getProposal(id);
    return proposal?.tenant === config.tenant ? proposal : null;
  };
  const view = proposal => ({
    ...proposal,
    status: statusOf(proposal, now()),
    ...(proposal.resultCode ? { result: MESSAGES[proposal.resultCode] } : {}),
  });
  const reply = (code, proposal, ok = false) => ({ ok, code, message: MESSAGES[code], proposal: proposal ? view(proposal) : null });

  const record = (proposal, via, outcome, code, step) => store.appendAudit({
    id: randomUUID(),
    at: new Date(now()).toISOString(),
    tenant: config.tenant,
    actor: 'operator',
    via,
    tool: step,
    args: { proposal_id: proposal.id, ticket_id: proposal.ticketId },
    outcome,
    code,
    reason: MESSAGES[code] ?? 'Approved by a person.',
    proposalId: proposal.id,
  });

  // resultCode is kept so the dashboard can say why a draft ended the way it did.
  const settle = (proposal, status, resultCode, via) => {
    const next = { ...proposal, status, resultCode, decidedAt: new Date(now()).toISOString(), decidedVia: via };
    store.saveProposal(next);
    return next;
  };

  /** Takes the proposal for one decision. Returns the reason when that is not possible. */
  const take = id => {
    const found = find(id);
    if (!found) return { refused: reply('NOT_FOUND') };
    if (found.status !== 'pending') return { refused: reply('ALREADY_DECIDED', found) };
    if (!store.claim(id)) return { refused: reply('ALREADY_DECIDED', found) };
    const proposal = find(id); // Re-read now that no one else can decide.
    if (proposal.status !== 'pending') return { refused: reply('ALREADY_DECIDED', proposal) };
    return { proposal };
  };

  return {
    list: () => store.listProposals().filter(proposal => proposal.tenant === config.tenant).map(view),

    get(id) {
      const proposal = find(id);
      return proposal ? view(proposal) : null;
    },

    async approve(id, { via }) {
      if (config.writes !== 'approval') return reply('WRITES_DISABLED', find(id));
      const { proposal, refused } = take(id);
      if (refused) return refused;

      if (statusOf(proposal, now()) === 'expired') {
        record(proposal, via, 'blocked', 'EXPIRED', 'approve');
        return reply('EXPIRED', settle(proposal, 'expired', 'EXPIRED', via));
      }

      // Nothing is sent without a log line first.
      try { record(proposal, via, 'allowed', 'APPROVED', 'approve'); }
      catch { store.release(id); return reply('AUDIT_UNAVAILABLE', proposal); }

      let ticket;
      try {
        const raw = await adapter.getTicket({ id: proposal.ticketId });
        ticket = raw ? parseRecord(raw) : null;
      } catch (error) {
        record(proposal, via, 'error', 'CHECK_FAILED', 'send');
        store.release(id); // Certainly not sent: the person may try again.
        return { ...reply('CHECK_FAILED', proposal), upstream: error.code };
      }
      if (!ticket || ticket.organizationId !== config.tenant || ticket.id !== proposal.ticketId) {
        record(proposal, via, 'blocked', 'TICKET_UNAVAILABLE', 'send');
        return reply('TICKET_UNAVAILABLE', settle(proposal, 'stale', 'TICKET_UNAVAILABLE', via));
      }
      if (ticket.updatedAt !== proposal.ticketUpdatedAt) {
        record(proposal, via, 'blocked', 'TICKET_CHANGED', 'send');
        return reply('TICKET_CHANGED', settle(proposal, 'stale', 'TICKET_CHANGED', via));
      }

      // "sending" is on disk before the request, so a crash here is never retried.
      const sending = settle(proposal, 'sending', 'SEND_UNKNOWN', via);
      let code = 'SENT';
      try {
        await adapter.addReply({ id: proposal.ticketId, body: proposal.body, idempotencyKey: proposal.id });
      } catch (error) {
        code = error instanceof UpstreamError && error.notSent ? 'SEND_FAILED' : 'SEND_UNKNOWN';
      }
      const status = { SENT: 'sent', SEND_FAILED: 'failed', SEND_UNKNOWN: 'unknown' }[code];
      const done = settle(sending, status, code, via);
      record(done, via, code === 'SENT' ? 'allowed' : 'error', code, 'send');
      return reply(code, done, code === 'SENT');
    },

    reject(id, { via }) {
      const { proposal, refused } = take(id);
      if (refused) return refused;
      try { record(proposal, via, 'blocked', 'REJECTED', 'reject'); }
      catch { store.release(id); return reply('AUDIT_UNAVAILABLE', proposal); }
      return reply('REJECTED', settle(proposal, 'rejected', 'REJECTED', via), true);
    },
  };
}
