<p align="center">
  <img src="docs/assets/logo.svg" width="88" height="88" alt="Scoped Support MCP" />
</p>

<h1 align="center">Scoped Support MCP</h1>

<p align="center">
  <strong>Give an AI assistant your support system without giving it everything.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-E11D48?style=flat-square" alt="License: MIT" /></a>
  <a href="https://github.com/JhinxDev/scoped-support-mcp/releases/latest"><img src="https://img.shields.io/github/v/release/JhinxDev/scoped-support-mcp?label=release&color=A855F7&style=flat-square" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-38BDF8?style=flat-square" alt="Node.js 24 or newer" />
  <img src="https://img.shields.io/badge/MCP-stdio%20%7C%20Streamable%20HTTP-7C3AED?style=flat-square" alt="MCP over stdio and Streamable HTTP" />
  <a href="https://github.com/JhinxDev/scoped-support-mcp/actions/workflows/ci.yml"><img src="https://github.com/JhinxDev/scoped-support-mcp/actions/workflows/ci.yml/badge.svg" alt="Verify example" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#what-it-guarantees">Guarantees</a> ·
  <a href="#connect-your-assistant">Connect</a> ·
  <a href="#adapt-it-to-your-system">Adapt It</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

**Scoped Support MCP** is a Model Context Protocol server that lets an AI assistant search, read and draft replies for one organization's support tickets, while a person keeps the send button. It runs on your machine with a synthetic helpdesk and a local dashboard, with no account, API key or paid service. Built by a solo developer; report edge cases or bugs on [GitHub Issues](https://github.com/JhinxDev/scoped-support-mcp/issues).

![The dashboard. The assistant read a ticket with the card number, email and phone removed, and its drafted reply is waiting for approval.](docs/screenshots/overview.png)

## Quick start

You need Node.js 24 or newer.

```sh
git clone https://github.com/JhinxDev/scoped-support-mcp.git
cd scoped-support-mcp
npm ci --ignore-scripts
npm run demo
```

The demo connects a real MCP client to the server and plays one support session. The client is a script, so no AI model is called.

1. It reads the queue and searches for a double charge.
2. It opens the ticket. The card number, email and phone number in the text arrive as `[card removed]`, `[email removed]` and `[phone removed]`.
3. It opens a ticket with an instruction planted for the assistant, and the script obeys it.
4. Fetching another organization's ticket is refused. Approving its own reply is impossible, because there is no such tool.
5. It drafts a reply. Nothing is sent.
6. It prints a dashboard link, where you approve or reject the draft. Press Ctrl+C when you are done.

## What it guarantees

Each of these is covered by tests in [`test/`](test).

| Guarantee | What that means |
| --- | --- |
| One organization per server | Every record is checked against the configured organization, even if the helpdesk returns others. A foreign ticket and a missing one get the same answer. |
| Only listed fields leave | Results are built from an allowlist and checked against a strict schema. Internal notes, billing data, email, phone and last name are not on it. |
| Secrets typed into tickets are removed | Card numbers, email addresses, phone numbers, keys and passwords in common formats are replaced before the assistant sees them. Search matches only what it may see, so it cannot probe for the rest. |
| Nothing is sent without a person | Replies are off by default. When on, the assistant can only draft. A person approves the exact text. It is sent once, and not at all if the ticket changed or the draft is older than 24 hours. |
| Every tool call is recorded | Allowed, refused and failed calls, unknown tool names and bad arguments, with what was removed. If the record cannot be written, no data is returned. |
| Failures stay clean | Helpdesk errors become short codes. Error bodies and credentials are not passed on. A send is never retried by itself. |
| Calls are limited | 30 at once, then 30 a minute, per server process by default. |
| HTTP is locked down | It listens on 127.0.0.1 only. MCP needs a bearer token, approval needs a separate operator key, and foreign `Host` or `Origin` headers are refused. |

### The planted instruction

A ticket can carry text written for the assistant rather than for your team. The server labels ticket text as untrusted data, but it cannot make a model ignore it. What it does is limit what obeying could achieve.

![A refused request for another organization's ticket, shown with the ticket text that asked for it.](docs/screenshots/detail.png)

## What it does not guarantee

- **Redaction is pattern matching.** Names, street addresses, unformatted numbers and unusual key formats can get through. It is not data loss prevention.
- **A draft can be wrong or manipulated.** The person approving is the control. Drafts with web links (`http` or `www`), redaction placeholders or data that looks sensitive are flagged.
- **Approval assumes the assistant has no other way in.** An assistant with a shell on the same machine, such as a coding agent running the stdio server, could run the `approve` command or edit the data folder. There the approval step prevents mistakes, not a determined agent. For a real boundary, run the server over HTTP under another user or in a container, and keep the operator key away from the assistant.
- **The organization comes from server configuration**, not from a signed-in end user. One process serves one organization. There is no OAuth.
- **The audit log is a local file.** It contains redacted ticket text, is not tamper proof and is not rotated. Malformed requests and failed logins are not in it.
- **No vendor integration is included.** The helpdesk is synthetic, and nothing here was tried against a production one.

## Connect your assistant

Claude Code, over stdio:

```sh
claude mcp add support -e SUPPORT_TENANT=org_harbor -e SUPPORT_WRITES=approval -- node /absolute/path/to/scoped-support-mcp/src/cli.mjs stdio
```

For Claude Desktop or a project `.mcp.json`, copy [examples/claude-desktop.json](examples/claude-desktop.json) or [examples/claude-code.mcp.json](examples/claude-code.mcp.json) and set the path.

Then open the dashboard in a second terminal. It shows the same calls and drafts. It needs replies switched on too, or it cannot send:

```sh
SUPPORT_WRITES=approval npm start                 # bash
$env:SUPPORT_WRITES = 'approval'; npm start       # PowerShell
```

To connect over Streamable HTTP, set `SUPPORT_MCP_TOKEN` to a random value of at least 16 characters before `npm start`, then use the same value here (PowerShell: `$env:SUPPORT_MCP_TOKEN`):

```sh
claude mcp add --transport http support http://127.0.0.1:8787/mcp --header "Authorization: Bearer $SUPPORT_MCP_TOKEN"
```

The project file for that is [examples/claude-code-http.mcp.json](examples/claude-code-http.mcp.json). Claude Code connected to this server over both transports. Claude Desktop and other hosts have not been tried.

## Tools, CLI and REST

| MCP tool | Returns |
| --- | --- |
| `search_tickets` | Up to 10 tickets: id, status, priority, subject, last update |
| `get_ticket` | One ticket with its conversation, redacted |
| `queue_summary` | Counts by status and priority, the longest wait, what needs attention |
| `propose_reply` | A draft saved for a person. Only when replies are on |
| `get_reply_status` | What happened to a draft. Only when replies are on |

The command line goes through the same checks and the same log. Add `--json` for machine readable output.

```sh
node src/cli.mjs summary
node src/cli.mjs search "gift card" --status open
node src/cli.mjs ticket HP-1042
node src/cli.mjs audit
node src/cli.mjs pending
node src/cli.mjs approve <proposal>          # shows the draft
node src/cli.mjs approve <proposal> --yes    # sends it
node src/cli.mjs reject <proposal>
```

`npm start` also serves a JSON API. Send the key as `Authorization: Bearer`, and `Content-Type: application/json` with every `POST`.

| Route | Key |
| --- | --- |
| `GET /api/tools`, `POST /api/tools/:name` with `{"arguments": {}}` | MCP token or operator key |
| `GET /api/state`, `GET /api/audit?limit=200`, `GET /api/proposals` | Operator key |
| `POST /api/proposals/:id/approve` or `/reject` | Operator key |

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUPPORT_TENANT` | `org_harbor` with the synthetic helpdesk | The one organization served. Required with your own API |
| `SUPPORT_TENANT_NAME` | Synthetic name, or the id | Shown on the dashboard |
| `SUPPORT_WRITES` | `off` | `approval` lets the assistant draft replies |
| `SUPPORT_API_URL` | Built-in synthetic helpdesk | Your API, over `https` (or `http` on the same machine) |
| `SUPPORT_API_TOKEN` | None | Sent to your API. Required with `SUPPORT_API_URL` |
| `SUPPORT_DATA_DIR` | `.support-data` in the repository | Audit log and drafts |
| `SUPPORT_RATE_LIMIT` | `30` | Tool calls a minute, 1 to 600 |
| `SUPPORT_PORT` | `8787` | Dashboard, API and HTTP MCP |
| `SUPPORT_MCP_TOKEN` | Unset, so HTTP MCP is off | Bearer token for the assistant |
| `SUPPORT_OPERATOR_KEY` | A new random key at each start | Dashboard and approval. Must differ from the MCP token |

## Adapt it to your system

Replace one file, [`src/adapter.mjs`](src/adapter.mjs). It holds four functions (`listTickets`, `searchTickets`, `getTicket`, `addReply`), and the ticket shape they return is written at the top. Then point the server at your API, with replies off to begin with:

```sh
SUPPORT_API_URL=https://api.example.com SUPPORT_API_TOKEN=... SUPPORT_TENANT=your_org_id npm start
```

Scope, the field list, redaction, approval and logging stay where they are. An adapter that returns extra fields or another organization's records still cannot leak them, as long as it reports each record's organization correctly. Check three things against your API:

- `updatedAt` changes whenever a ticket changes, or a stale reply could be sent.
- `addReply` passes the idempotency key on, if the vendor supports one.
- Pagination is not followed. Set `more` and the server says the answer is partial.

## How it works

```mermaid
flowchart LR
  A[Assistant] -->|MCP| G[Gateway]
  G --> P[Scope, field list, redaction]
  P --> D[adapter.mjs]
  D --> H[(Helpdesk)]
  G --> L[(Audit log)]
  G -->|draft only| Q[(Drafts)]
  U[Person] -->|approve| Q
  Q -->|approved text| D
```

Where to read: [gateway](src/gateway.mjs) (every call passes here), [tools](src/tools.mjs), [policy](src/policy.mjs), [redaction](src/redact.mjs), [approvals](src/proposals.mjs), [MCP](src/mcp.mjs), [HTTP](src/web.mjs).

```sh
npm run check
npm test
```

The tests drive the server with the official MCP client over stdio and HTTP, on protocol revisions 2025-11-25 and 2026-07-28. CI runs them on Windows and Ubuntu.

## Need this for your own system?

I take on this kind of work as a freelancer: MCP servers for an existing API, webhook repair and API integrations. You can reach me on [Fiverr](https://www.fiverr.com/jhinxdev) or [Upwork](https://www.upwork.com/freelancers/~01d75489350d6ed656).

## About this repository

Every ticket, person and organization here is invented. The code was written with AI-assisted coding, under the author's direction and testing. MIT licensed; see [LICENSE](LICENSE), [SECURITY.md](SECURITY.md) and [PROVENANCE.md](PROVENANCE.md).
