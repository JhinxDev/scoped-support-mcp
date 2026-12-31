# Changelog

## Unreleased

## 1.0.0 (2026-12-30)

The two-tool example is now a support server that an assistant can use while a person keeps the send button.

### Added

- `search_tickets`, `get_ticket` with the conversation, and `queue_summary`.
- Draft replies with `propose_reply` and `get_reply_status`, off unless `SUPPORT_WRITES=approval`. A person approves in the dashboard, the command line or the REST API. A draft is sent once, and not at all if the ticket changed or it expired.
- Removal of card numbers, email addresses, phone numbers, keys and passwords typed into ticket text.
- An audit log of every tool call, including refused and failed ones.
- A local dashboard showing what the assistant asked, what it received and what was held back.
- Streamable HTTP with a bearer token next to stdio, a JSON API and a command line with `--json`.
- One adapter file to connect a real API, client configuration examples and a guided demo.

### Changed

- Breaking: `list_tickets` is replaced by `search_tickets`, ticket and organization IDs are new, and `DEMO_TENANT` is replaced by `SUPPORT_TENANT`.
- The MCP SDK client and server moved from 2.3.0 to 2.6.0.
- Updated `zod` to 4.6.7 and the bundled `cross-spawn` to a patched version, which closes two published security advisories.
- Centered README header with a project logo.

### Removed

- The case study, verification and walkthrough documents. The README and the tests replace them.

## 0.1.0 (2026-10-03)

Initial portfolio release with a runnable synthetic demonstration, documented boundaries, automated acceptance tests and Windows/Ubuntu CI.
