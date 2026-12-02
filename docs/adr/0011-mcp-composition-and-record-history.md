# Programmatic MCP composition and Record History descriptors

`startServer` can build an MCP handler through `mcpFactory` using the same database, auth and config as the web API. A supplied `opts.mcp` takes precedence. `mcpHandler` uses `builtInRegistry` by default. A caller can extend that registry or supply a replacement. Each tool is declared through the shared `add` wrapper and has exactly one Agent Grant entry. Handler creation rejects tools with missing grants and grants with missing tools. The MCP SDK returns a protocol error for unknown incoming tool names.

Every registry uses the same Host and Origin checks, bearer resolution and live recheck, and Agent Grant preflight. The shared tool wrapper applies the connection's rate limit and maps tool errors. The same MCP transport and failure logging apply to all registries.

`startServer(cfg, { historyDescriptors })` shares a descriptor source between HTTP and the built-in MCP `record_history` tool and uses it to label removed choice options on current Records. The default `specVersionDescriptors` is exported so a composition can extend it. Another source can describe the Entity and Fields at an event, including stable Field and choice option identities, Keys, labels and types. Record History still applies current and historical visibility rules and uses the current App Spec for restore eligibility.

Destructive schema tools and the Imperative Arm's undo journal belong in the research repository. The product exposes these programmatic interfaces and continues to serve the built-in registry and App Spec Version-backed Record History by default.

## Considered Options

- A separate research server would duplicate authentication, Agent Grant checks and transport handling.
- Requiring old App Spec Versions for every Record History read would tie historical presentation to the storage of restorable App Spec Versions.
