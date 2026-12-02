# App Spec elements have a server `id` and an Agent-facing `key`

Every Entity, Field, choice option and View carries two identifiers. The server-assigned `id` is immutable and never reused; Record values are stored by it. The `key` is a readable name that Agents use in tool calls, filters and references inside the App Spec, and it can be renamed. With one identifier, either Agents would have to write opaque IDs in every call and reference, or storage identity would change on rename. The second case breaks history, and it breaks "a type change creates a new Field that keeps the familiar name". Two identifiers avoid both.

## Consequences

The server maps keys to ids on every call. A submitted element is matched by `id` first, then by `key` among active elements. A removed element's key can be reused by a new element with a new id, so history and exports must always reference ids.
