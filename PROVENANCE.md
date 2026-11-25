# Provenance and scope

This repository is an engineering sample demonstrating a read-only Model Context Protocol (MCP) server with tenant isolation, schema validation, and explicit upstream failure boundaries.

- All ticket records and upstream API responses are synthetic local fixtures (`example.invalid`) with no customer exports, live credentials, or external services.
- Original source code and documentation are published under the [MIT License](LICENSE).
- Third-party dependencies (`@modelcontextprotocol/client`, `@modelcontextprotocol/server`, and `zod`) retain their respective upstream licenses as recorded in `package-lock.json`.
