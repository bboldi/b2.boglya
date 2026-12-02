# One SQLite file, Records as JSON keyed by stable Field IDs

All platform data and every App's Records live in a single SQLite database. Records are JSON documents in one shared table, keyed by stable Field IDs, rather than real tables per Entity. Structural changes are applied instantly and versioned (rename = label change, removed Field = hidden but kept, lossy type change = new Field). That only works if a change never rewrites a table, and keeping it in one file keeps permission checks and writes in one transaction with one backup snapshot.

## Considered Options

- **One SQLite file per App**: rejected. You get physical isolation, but at the cost of cross-file transactions, N-file consistent backups and N migrations, which is little gain for a trusted Circle.
- **Real table per Entity**: rejected. Every structural change becomes a SQLite schema migration (often a table rebuild), which conflicts with instant, versioned changes.
- **Postgres**: rejected for v1. It's a second service to run and back up, with no need at Circle scale.

## Consequences

Queried Fields need expression indexes on `json_extract`. Typing is enforced by the App Spec validator, not the database. Per-App export and delete are application features.
