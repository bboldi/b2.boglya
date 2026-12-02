# Recovery

Record History is available in each Record's detail, including Field values before and after a change, its person, time, Agent client and Action. App settings links Owners and Editors to App History, with person, Entity and time filters; the same App History is readable by every App Member through the API, filtered like any History. Agents use `record_history` with a read grant, for a Record or the App. History includes Records in Trash and removed Entities; permanent purge also removes their History.

A reader needs current Record visibility and visibility at the event. Membership/role boundaries use event sequence numbers, so changes in the same millisecond stay ordered. Becoming an App Member or an Owner grants no new access to earlier events. A formerly Private Record's private-period events remain hidden from people who could not see it then. Relation values resolve under the reader's current permissions; hidden target ids and titles never leave the server.

Events recorded before migration 009 have no reliable membership timeline. They are available only to their creator and current Owners. The server does not invent past membership or visibility transitions. Labels for such events use the last Spec at their timestamp. New events store their exact App Spec Version and client display name. Visibility transitions store both visibilities, and Trash/restore events include the stored values. Spec conversions also produce History events in the Spec transaction. An edit that changes nothing still writes nothing.

“Restore previous value” and “Restore this value” change only that Field, by permanent Field identity, through the ordinary write service. The Record must be live and editable by this person; Owners cannot change someone else's Private Record. Restore creates a new History event. A removed Field, removed choice option, invalid value or inaccessible Relation target produces a clear validation message. A Record in Trash must first be restored from Trash.

## App archive

The Operator retains technical access to Private Records through the database, including imported data.

An Owner downloads an archive from App settings after a warning that it contains other people's Private Records and History. A Builder imports it from Home. Import creates a new App owned by the importer; it never updates an existing App or imports membership, credentials, sessions, Agent connections or undo receipts.

The file is uncompressed UTF-8 JSON, conventionally `*.boglya.json`, with `boglyaArchive: 1` and these entries:

| Entry | Content |
|---|---|
| `exportedAt`, `app` | Export instant; name, timezone and current Spec sequence |
| `versions` | Every stored Spec, Brief, summary, actor reference, client display name and timestamp |
| `records` | All stored Records, including Trash, hidden Fields and Records of removed Entities |
| `history` | Every retained event, values by stable Field id, visibility, person/client references and Action/run metadata |
| `people` | Referenced person ids and display names; no emails or credentials |
| `members` | Person references and former roles for context; never activated as memberships |
| `settings`, `settingHistory` | App Setting values by stable Setting id with their type, and every Setting change (optional: absent in archives from before App Settings). Person values become Historical Identities like person Fields |

This format has no archive paths, compression or external entries: nothing is extracted and there is no expansion beyond the input byte count. File Fields are not supported by this deployment. A later file-capable archive format needs its own version and containment/expansion rules; silently dropping files is not allowed.

Both directions have a 20 MiB UTF-8 limit, 50,000 Records, 200,000 events, 500 Spec Versions and 10,000 people/member references. Import also limits nesting to 40 and the parsed document to one million values. The HTTP reader counts streamed bytes even without Content-Length. Each Spec/Brief passes the same checks as `spec_validate`, using deployment limits. Data checks include unique identities, stable Field types/Entity ownership, references, required values and stored value validation. Grandfathered values are accepted when valid under a retained Spec Version; they are never coerced to current rules. Dangling Relations remain dangling and get fresh ids, so they cannot accidentally link to another App's Records.

All imported people become App-scoped, non-login Historical Identities, including people whose names happen to match a local Circle member. Names never establish identity. Creators and History actors always keep these identities; Private Records stay private, readable by the new Owners and editable by nobody until a future explicit ownership-transfer feature exists. The importer can optionally map source people to active Circle members **for current Assignee values only**. Mapping grants no membership or visibility and does not rewrite History. Historical names are returned only for visible Records (Owners can inspect all references).

Record, Historical Identity, connection-reference and run ids are renewed. Spec element identities remain stable within the new App. Typed person and Relation literals in Spec filters are remapped too; ordinary text is preserved. History is reinserted in sequence order with the original times and attribution, without creating any live Agent connection. The importing Owner receives the History as part of the import; later members do not acquire access to those past events. Quotas, inserts and activation run in one transaction. A failure leaves no partial App. Imports reconcile Reminders through the ordinary service; normal membership and Record visibility checks still apply to delivery.

App export is a portable product archive, not a deployment backup. It cannot recover accounts or operational settings. Use the manifest-backed backups and the off-host restore rehearsal in [operator.md](operator.md) for that.
