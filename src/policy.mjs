// What may leave the server. Records are validated, scoped to one organization,
// rebuilt field by field, and their free text is redacted before any size cap.
import * as z from 'zod';
import { addCounts, redact } from './redact.mjs';

export const MAX_MESSAGES = 20;
export const MAX_TEXT = 2000;

export const ticketId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);
const timestamp = z.iso.datetime({ offset: true });
const status = z.enum(['open', 'pending', 'solved']);
const priority = z.enum(['low', 'normal', 'high', 'urgent']);

// Loose objects: unknown fields are accepted here so their names can be reported as
// withheld. They can never be disclosed, because the views below copy named fields.
const recordSchema = z.looseObject({
  id: ticketId,
  organizationId: z.string().min(1).max(64),
  subject: z.string().max(500),
  status,
  priority,
  createdAt: timestamp,
  updatedAt: timestamp,
  requester: z.looseObject({ name: z.string().max(200).optional() }).optional(),
  messages: z.array(z.looseObject({ at: timestamp, from: z.enum(['customer', 'agent']), body: z.string().max(20_000) })).max(500).default([]),
});

export class InvalidRecordError extends Error {
  constructor() {
    super('UPSTREAM_INVALID_RESPONSE');
    this.code = 'UPSTREAM_INVALID_RESPONSE';
  }
}

export function parseRecord(value) {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new InvalidRecordError();
  return parsed.data;
}

export function parseList(value) {
  if (!Array.isArray(value?.tickets) || value.tickets.length > 500) throw new InvalidRecordError();
  return { tickets: value.tickets.map(parseRecord), more: value.more === true };
}

/** Drops records of other organizations and counts them. */
export function scope(records, organizationId, report) {
  const own = records.filter(record => record.organizationId === organizationId);
  report.otherOrganization += records.length - own.length;
  return own;
}

const EXPOSED = ['id', 'subject', 'status', 'priority', 'createdAt', 'updatedAt', 'messages'];
const EXPOSED_MESSAGE = ['at', 'from', 'body'];

/** Names (never values) of what the record holds and the assistant does not get. */
export function noteWithheld(record, report) {
  for (const key of Object.keys(record)) {
    if (!EXPOSED.includes(key) && key !== 'organizationId' && key !== 'requester') report.withheld.add(key);
  }
  for (const key of Object.keys(record.requester ?? {})) {
    if (key !== 'name') report.withheld.add(`requester.${key}`);
    else if (/\s/.test(record.requester.name?.trim() ?? '')) report.withheld.add('requester.last_name');
  }
  for (const message of record.messages) {
    for (const key of Object.keys(message)) if (!EXPOSED_MESSAGE.includes(key)) report.withheld.add(`messages.${key}`);
  }
}

// Redact first, cut second: a cap applied first could split a card number in two.
function publicText(value, report, limit = MAX_TEXT) {
  const { text, counts } = redact(value);
  addCounts(report.redactions, counts);
  return text.length > limit ? `${text.slice(0, limit)} (cut)` : text;
}

export function summaryView(record, report) {
  return {
    id: record.id,
    status: record.status,
    priority: record.priority,
    subject: publicText(record.subject, report, 200),
    updated_at: record.updatedAt,
  };
}

export function detailView(record, report) {
  const first = record.requester?.name?.trim().split(/\s+/)[0];
  const recent = record.messages.slice(-MAX_MESSAGES);
  return {
    ...summaryView(record, report),
    created_at: record.createdAt,
    customer_first_name: first ? publicText(first, report, 40) : null,
    messages: recent.map(message => ({ at: message.at, from: message.from, text: publicText(message.body, report) })),
    older_messages_omitted: record.messages.length - recent.length,
  };
}

/**
 * Search matches only subject and message text after redaction. Matching hidden or
 * redacted values would let a caller guess them one query at a time.
 */
export function matchesVisible(record, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = [record.id, record.subject, ...record.messages.map(message => message.body)]
    .map(value => redact(value).text.replace(/\[[a-z]+ removed\]/g, ' '))
    .join('\n')
    .toLowerCase();
  return words.every(word => visible.includes(word));
}
