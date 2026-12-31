# Security

This is a worked example with synthetic data, not a certified security product. Report problems on GitHub Issues, and leave real credentials and customer records out of the report.

## What protects what

| Risk | Control |
| --- | --- |
| The assistant reaches another organization | The organization is fixed by server configuration. Every record is checked after the helpdesk answers, and again at send time. Tool arguments cannot name one. |
| The assistant sees private data | Results are built from a field list and parsed against a strict schema. Patterns remove card numbers, email addresses, phone numbers, keys and passwords from free text. |
| The assistant, or text in a ticket, sends something | No tool sends or approves. Writes are off by default. Approval needs the operator key, or the command line on the server's machine. |
| A reply is sent twice or out of date | An exclusive claim file per draft, a check that the ticket has not changed, a 24 hour expiry and an idempotency key. An unknown outcome is reported as unknown and not retried. |
| Another web page drives the dashboard | Loopback only, `Host` and `Origin` checks, a bearer key that browsers do not attach by themselves, JSON content type on writes and a strict content security policy. |
| Ticket text runs as code on the dashboard | The dashboard builds text nodes only. |
| A helpdesk misbehaves | 3 second deadline, 512 KB response limit, no redirects, shape validation and short error codes. |
| A call leaves no trace | The result is returned only after the audit entry is written. |

Secrets come from the environment. `SUPPORT_MCP_TOKEN` and `SUPPORT_OPERATOR_KEY` need at least 16 characters and must differ. Without a `SUPPORT_OPERATOR_KEY`, a random one is made at each start and printed in the dashboard link.

## Limits

- Redaction is pattern matching and will miss things, names and addresses among them.
- Anything that can run commands as the server's user can approve drafts and read or change the data folder. Treat the approval step as a boundary only when the assistant has no route to the server except MCP over HTTP.
- There is no end-user authentication and no OAuth.
- The data folder holds redacted ticket text, drafts and the audit log. Protect it like the tickets themselves. Files are created owner-only where the operating system honours that.
- The audit log is not tamper proof and is not rotated. Failed logins, and requests the MCP SDK rejects before they become a tool call, are not in it.
- The rate limit applies per process.
- Text in tickets can still influence a model. Test your own host and prompts.

Before real use you would need authenticated identity, an authorization review, protected transport, secret rotation, a logging policy and acceptance testing against your own helpdesk.
