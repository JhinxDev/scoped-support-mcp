// ============================================================================
//  REPLACE THIS FILE to connect your own helpdesk, CRM or ticket API.
//
//  It is the only place that knows what the vendor API looks like. Implement the
//  four functions below and keep the returned shape. Everything they return is
//  checked again afterwards: the server enforces the organization scope, the
//  field allowlist, redaction and size limits, so a mistake here does not widen
//  what the assistant can see.
//
//  `http` (see upstream.mjs) already sends your SUPPORT_API_TOKEN to
//  SUPPORT_API_URL with a deadline, a size cap and safe errors.
//
//  Ticket shape returned to the server:
//    { id, organizationId, subject, status: 'open'|'pending'|'solved',
//      priority: 'low'|'normal'|'high'|'urgent', createdAt, updatedAt,
//      requester: { name, ... }, messages: [{ at, from: 'customer'|'agent', body }],
//      ...anything else your API sends (it is withheld from the assistant) }
//
//  As written, "open" means waiting on your team and "pending" means waiting on
//  the customer. `updatedAt` must change whenever the ticket changes: an approved
//  reply is not sent if the ticket moved while it was waiting.
// ============================================================================

export function createAdapter({ http }) {
  // Vendor field names on the left, the server's names on the right.
  const toTicket = ({ ref, organization_id, state, created_at, updated_at, comments, ...rest }) => ({
    ...rest, // subject, priority, requester and everything the server will withhold
    id: ref,
    organizationId: organization_id,
    status: state,
    createdAt: created_at,
    updatedAt: updated_at,
    messages: comments?.map(comment => ({ at: comment.created_at, from: comment.author_role, body: comment.text })),
  });

  const list = async query => {
    const data = await http('v1/tickets', { query });
    return { tickets: data.tickets.map(toTicket), more: data.has_more === true };
  };

  return {
    /** Every ticket of one organization. Set `more` if the API has further pages. */
    listTickets: ({ organizationId }) => list({ organization_id: organizationId }),

    /** Candidates for a text search. The server re-filters them on what the assistant may see. */
    searchTickets: ({ organizationId, query }) => list({ organization_id: organizationId, q: query }),

    /** One ticket by id, or null. It may belong to any organization: the server checks. */
    async getTicket({ id }) {
      try {
        const data = await http(`v1/tickets/${encodeURIComponent(id)}`);
        return toTicket(data.ticket);
      } catch (error) {
        if (error.code === 'UPSTREAM_NOT_FOUND') return null;
        throw error;
      }
    },

    /** The one write. It runs only after a person approves the exact text. */
    async addReply({ id, body, idempotencyKey }) {
      const data = await http(`v1/tickets/${encodeURIComponent(id)}/replies`, {
        method: 'POST',
        body: { text: body },
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      return { replyId: String(data.reply.id) };
    },
  };
}
