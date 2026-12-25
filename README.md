<p align="center">
  <img src="docs/assets/logo.svg" width="88" height="88" alt="Scoped Support MCP" />
</p>

<h1 align="center">Scoped Support MCP</h1>

<p align="center">
  <strong>Expose a small support API through two read-only MCP tools, with tested tenant and data boundaries.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-E11D48?style=flat-square" alt="License: MIT" /></a>
  <a href="https://github.com/JhinxDev/scoped-support-mcp/releases/latest"><img src="https://img.shields.io/github/v/release/JhinxDev/scoped-support-mcp?style=flat-square&color=A855F7" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-38BDF8?style=flat-square" alt="Node.js 24 or newer" />
  <img src="https://img.shields.io/badge/MCP-stdio-7C3AED?style=flat-square" alt="MCP stdio" />
  <a href="https://github.com/JhinxDev/scoped-support-mcp/actions/workflows/ci.yml"><img src="https://github.com/JhinxDev/scoped-support-mcp/actions/workflows/ci.yml/badge.svg" alt="Verify example" /></a>
</p>

<p align="center">
  <a href="#run-it">Run It</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#explore-the-implementation">Code Tour</a> ·
  <a href="#scope">Scope</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

**Scoped Support MCP** is an example MCP server for a support assistant that needs ticket status without receiving customer email or another organization's records. It makes the allowed operations explicit and demonstrates successful reads, denied reads and upstream failures. It uses synthetic local fixtures, with no external accounts, paid APIs or real customer data at runtime. Built by a solo developer; report edge cases or bugs on [GitHub Issues](https://github.com/JhinxDev/scoped-support-mcp/issues).

## Run it

Requires Node.js 24 or newer, loopback networking and subprocess permissions.

```sh
git clone https://github.com/JhinxDev/scoped-support-mcp.git
cd scoped-support-mcp
npm ci --ignore-scripts
npm run check
npm test
npm run demo
```

The demo discovers both tools, reads an allowed ticket, denies another tenant's ticket, and returns a deliberately hostile note as untrusted data. Fifteen tests cover the adapter and real SDK stdio calls. `npm start` starts a protocol server waiting for input; use `npm run demo` for readable output. Installation and dependency audits contact npm.

## How it works

```mermaid
flowchart LR
  C[SDK client] -->|MCP stdio| M[Two read-only tools]
  M --> V[Validate arguments]
  V -->|Loopback HTTP and ephemeral token| A[Synthetic API]
  A --> F[Check tenant and allowlist fields]
  F --> C
```

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_tickets` | Optional status: open, closed, all; limit: 1 to 10 | Bounded list for configured tenant |
| `get_ticket` | Ticket ID such as A-101 | Allowed ticket or NOT_FOUND |

Unknown arguments and write operations are rejected. Results contain only ID, status, title and note. An independent adapter filter still enforces the configured tenant if the fixture returns mixed records.

## Explore the implementation

- [Service policy and HTTP handling](src/service.mjs)
- [MCP server](src/server.mjs)
- [Fictional upstream and fault modes](fixtures/support-api.mjs)
- [Executable acceptance tests](test/service.test.mjs)
- [Case study](docs/case-study.md), [verification](docs/verification.md), [security boundaries](SECURITY.md), [provenance](PROVENANCE.md)

## Scope

The operator selects `DEMO_TENANT=alpha` or `beta`. This is demo configuration, not authenticated user identity. The code does not implement production OAuth, remote HTTP MCP, vendor pagination or a real helpdesk integration. No AI host UI was tested. Preserving hostile text as data does not prove a model will ignore it.

The SDK client and server are pinned to version 2.3.0. Tests exercise negotiated protocol revisions 2025-11-25 and 2026-07-28; compatibility with other hosts remains unverified. GitHub Actions runs these checks on Windows and Ubuntu; the badge above links to current results.

MIT licensed. See [LICENSE](LICENSE) and [PROVENANCE.md](PROVENANCE.md) for scope and dependency notices.

Download the versioned source from [Releases](https://github.com/JhinxDev/scoped-support-mcp/releases). For a short presentation outline, see the [walkthrough](docs/walkthrough.md).
