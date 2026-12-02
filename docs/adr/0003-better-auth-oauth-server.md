# Better Auth is the login and MCP OAuth server; CIMD on, DCR off by default

Boglya acts as its own OAuth authorization server for MCP, and it uses Better Auth (`@better-auth/oauth-provider`, `@better-auth/cimd`, `@better-auth/mcp`, MIT, pinned to exact versions) for that and for passkey/password login. It was the only researched TypeScript option that covers CIMD, port-agnostic loopback redirects (which Claude Code needs), RFC 9207 `iss` (which ChatGPT needs), RFC 9728/8707 and refresh rotation out of the box. CIMD is enabled by default and covers claude.ai, Claude Code and ChatGPT. Dynamic Client Registration is deprecated in MCP 2026-07-28 and is off unless the Operator enables it.

## Considered Options

- **oidc-provider**: rejected. It is mature, but its CIMD support is experimental, and it ignores loopback ports only for clients marked `native`, which Claude Code's metadata does not set. It would also need a separate login and passkey library.
- **The MCP TypeScript SDK's authorization-server helpers**: rejected. They are frozen as legacy and have no CIMD.

## Consequences

The plugins are young (Dec 2025 – Apr 2026). Versions are pinned, and the M1 spike must prove them against all three hosts before the main build. Better Auth's reject-legacy-protocol mode stays off until every host speaks MCP 2026-07-28. The spike passed live against all three hosts on 2026-11-05; ChatGPT authenticates with `private_key_jwt` and never asks for `offline_access`, so Boglya adds that scope at the authorize endpoint.
