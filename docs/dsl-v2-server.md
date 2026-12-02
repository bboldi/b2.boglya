# App Specs on the server

What the server does with an App, and the HTTP shapes the Runtime uses. Since 2026-11-12 the App Spec is dslVersion 2 only. The App Spec rules are in [`packages/app-spec/README.md`](../packages/app-spec/README.md); terms are as in [`CONTEXT.md`](../CONTEXT.md). The reasons are in the [ADRs](./adr/).

## 1. One version

- The server accepts only `"dslVersion": "2"`: `app_create`, `app_update_spec`, `spec_validate` and `PUT /api/apps/:id` answer any other value with one `VALIDATION_ERROR`. There is no deployment flag.
- MCP offers the same surface on every deployment: 19 tools (with `action_run`, `record_history`, `app_settings_update` and `records_update_many`), the inputs `brief` and `expand`, the guide at `boglya://guide`, and the resources `boglya://schema/app-spec.json`, `boglya://schema/brief.json`, `boglya://blocks`, `boglya://recipes` and `boglya://recipes/<name>`.
- The server enables `SLICE4_FEATURES`: slice 3 plus `computed`. File Fields stay off.
- Migration `008_remove_dsl_v1.ts` deleted the dslVersion 1 Apps that existed, with all their data.
- The App Spec accepts icon names that match the schema pattern. For an unknown or omitted App icon, the Runtime shows a letter tile using the first character of the trimmed App name, uppercased.

## 2. Storage

Migration `007_dsl_v2.sql`:

- `app_spec_version.brief`: the Brief of that version. Every version has one (a version saved before dslVersion 2 had none, and migration 008 deleted those Apps); `app_spec_restore` brings back the Brief of the restored version.
- `record_event.action_id`, `action_key`, `run_id`: set on every Record History event an Action writes. `action_id` is the permanent id, `action_key` the Key at that time, `run_id` the run. An undo writes events with the Action's id and Key and no `run_id`.
- `action_run`: undo receipts of runs from web sessions (§5).

Records, Trash, History, Reminders, live updates and quotas are the same code for every App. A Reminder is not sent while the Field's `remind.unless` holds for the Record (README §3.4); it is reconciled whenever the Record or the App Spec changes.

## 3. Rollup Fields and aggregates

- A Rollup Field is returned in `values` wherever a full Record is returned (`records_query`, `records_get`, the HTTP Record routes, and the results of writes), like any Field. It is omitted when its expression is empty or a query projection excludes it. The Trash listing does not compute it.
- It is read-only. Block and `records_query` filters, sorts, aggregates and grouping can read it through the bounded query path below.
- **Visibility.** An aggregate counts the Records `records_query` would return to the same reader: live Records the reader may see (Shared, their own Private ones, and for an Owner all). Nobody observes another person's Private Record through a count, a Control state or a Rollup Field.
- **Batching.** Each `agg` node is one grouped query for the whole page, whatever the page size. A `{"this": key}` value in its `where` is compared in SQL with the page's Record, so it does not cost a query per row.
- **Page limits** (`BUDGETS`): an Entity with Rollup Fields, and a Block with inline aggregates, page at most 50 Records (a larger `limit` is rejected, not capped); a `where` target of an Action step matches at most 50 Records. These limits also apply under the shared request budget below.
- `sum`, `avg` and `min`/`max` read the matching values of a page in one query and combine them with `combineValues` (app-spec): empty values are skipped, a decimal sums and averages exactly (6 places, half away from zero) and keeps its string form; `sum` of nothing is 0, `avg`/`min`/`max` of nothing are empty. An aggregated Rollup Field of `from` is computed first for those Records (chains).
- `streak` reads the days of the matching Records within the look-back (400 periods, App timezone) in one query per page and counts with `streakLength`.

### Bounded derived queries

`domain/derived-query.ts` prepares exactly the Rollup Fields used in filters, sorts, aggregate Fields and group keys for both Runtime Blocks and MCP. It selects live parents under `visibleSql`, retaining safe non-Rollup restrictions, with `LIMIT min(remaining, DERIVED_QUERY_LIMIT) + 1`; `DERIVED_QUERY_LIMIT = 500` sits next to `EVALUATION_LIMITS`. AND restrictions narrow candidates; an OR with an unconstrained derived branch and NOT of a derived predicate cannot. The overflow sentinel fails the entire read with `DERIVED_QUERY_LIMIT_EXCEEDED` (HTTP 422), a Spec Field label and an instruction to narrow the view. Page size never caps evaluation or totals.

The existing batched evaluator computes requested Rollups with the same reader, request clock and EvaluationBudget, including all nested child reads. Invisible children are neither evaluated nor charged. The request-local map supplies `record_expression` through `expressionQuery`; a visibility CASE guards scalar evaluation. The normal SQL compiler then performs the full filter and exact decimal sort before keyset paging, or combines the full filtered aggregate. A read transaction pins the Spec, membership, candidates, child evaluation, revisions and presentation to one SQLite snapshot; nested reads join an existing transaction. Nothing is materialised. Existing acyclic chains of up to three aggregates remain bounded by shared work/deadline limits; nested aggregate/streak/Action `where` predicates still reject Rollups. Spec validation does not guess an Entity's expected size.

For a derived page, the cursor hash includes reader identity, role, query, Spec sequence, Settings, a digest of the prepared candidates (ID, visibility, `updatedAt`) and their reader-specific Rollup values, and the reader's latest membership-history revision. The Rollup values already fold in every visible dependency, so the digest needs no extra scan and stays within the 500-candidate bound; changes outside the candidates and their dependencies leave the cursor valid. Hidden Private mutations never affect it. Changes that alter the candidates, their values or access reject the cursor with `INVALID_CURSOR` (HTTP 409), asking for a restart; no partial page or total is returned. The first page's clock remains pinned, including across App midnight. Ordinary queries keep their existing cursor contract.

### Record projection

`records_query`, `POST /api/apps/:id/records/query` and `GET /api/apps/:id/records` accept optional `fields`: an array of at most 50 distinct known Field Keys. Omit it for full output, or use `[]` for title-only. GET accepts exactly one JSON-encoded `fields` parameter; repeated or malformed values fail validation. The response adds `fields`, the effective Keys including the title in Spec order. Normal Record metadata stays; `values` and `flags.grandfathered` cover only emitted Fields. Metadata names cannot be requested as Fields. Aggregate mode rejects projection.

Presentation evaluates only selected/title Computed and Rollup roots with their transitive dependencies, including only the needed child derived Field in nested aggregates. Unrelated Relations are not resolved. Filter/sort preparation remains independent of projection. Existing candidate/page/budget limits, snapshots and clock pinning still apply; canonical projection is part of cursor identity. Runtime Relation options, including refinement, use title-only queries. Other Blocks and Record details keep full reads.

MCP Record mutation responses load receipt IDs in order under one context and present them as one batch. Initial mutation results use `storedOnly` when discarded. Receipt replay authorizes explicit live/trashed Records through metadata under one context, without derived presentation or scanning all Trash. Presentation failure still rolls back a Record mutation and its receipt; Action presentation remains post-commit.

### Shared evaluation budget

`EvaluationBudget` (`domain/evaluationBudget.ts`) is shared through the Record context, recursive Rollup presentation, row aggregates, streaks and whole-Entity aggregates. Each HTTP read or Block query and each MCP `records_query`/`records_get` starts one budget. An Action run and its refreshed result use the same budget, including on an MCP replay. A subsequent page request starts a new budget.

- `EVALUATION_LIMITS` beside `AGGREGATE_LIMITS` sets the defaults: **100 000 visible rows read per request and a 5 000 ms deadline**. The constructor accepts lower limits for callers and tests. Repeated reads, visible Relation lookups and the paging lookahead row each consume allowance; a Record need not be distinct to count. Spec, membership and History metadata are outside the row allowance.
- Every aggregate scan uses SQL `LIMIT min(remaining, aggregate limit) + 1` before allocating an array. Counts group a subquery with that limit and charge the number of input rows, rather than the number of groups. Rollup chains and their child pages never reset the budget. Top-level pages also bound their read by the remaining allowance, before slicing off the lookahead.
- Visibility and filters apply in SQL before the limit. Other people's Private Records neither consume row allowance nor affect the result or error; their unreadable Relation targets do not consume allowance either. An Owner's visible Private Records count normally. No error includes hidden identifiers or counts.
- Streak scans use the exact look-back through the end of today, and heatmaps scan only their displayed Monday-to-today window, **before** aggregation. Local-midnight boundaries use the App timezone, including DST for dateTime Fields. Empty dates, older history and future days are excluded in SQL.
- Exhaustion fails the whole read with **`EVALUATION_BUDGET_EXCEEDED`**, HTTP 422 or MCP `isError`, and a human message asking for a narrower filter or fewer Records. No partial Records, counts or aggregate values are returned. The Runtime translates the error into English or Hungarian. The deadline uses a monotonic clock, checked around queries and presentation/combining; synchronous SQLite statements cannot be interrupted mid-statement.
- HTTP Record creation and PATCH share one budget with their post-commit response read. If only that read exhausts the budget, PATCH returns `{ id, undo, presentation: { available: false, code, message } }`; creation returns `{ records: [], changes: { created: [id] }, presentation: { available: false, code, message } }`, still HTTP 200/201. The write and idempotency receipt remain committed; retries reauthorize and do not repeat it. IDs are checked against current visibility before degrading presentation. Direct Undo can similarly return `{ id, presentation }`.
- Ordinary Record writes evaluate their response inside their transaction, so exhaustion there rolls back the write. MCP Record writes include the re-read of their result in that transaction and share one budget across every returned Record, including replay reads. Action steps skip Rollup presentation while writing. Exhaustion before an Action commits rolls back every step. Exhaustion while refreshing an already committed Action returns the success described in §6; it must never invite a retry of the write.

## Same-record Computed Fields and assertions

Computed Fields keep the existing `type: "computed"`, `resultType` and `expression` contract. The server derives them on read, including write responses and Action subjects. No derived values enter JSON storage or Record History. Spec and App Setting changes take effect on the next read. Text results can supply Record/Relation titles. Trash listings, like Rollups, return stored Fields only.

**Query strategy (a): SQL scalar evaluation, no materialisation.** `record_expression(r.id, r.data, fieldKey, context)` executes the shared app-spec evaluator inside SQLite. The context is an immutable, safely encoded SQL literal containing the Entity, current App Settings and one request clock/App day; it contains no reader state. This avoids a second implementation of exact arithmetic, Unicode text operations, empty propagation or calendar arithmetic in SQL. The SQL predicate/sort runs before paging and the usual aggregate combiner consumes its values. `decimal_order` supplies an exact lexicographic key for decimal comparisons, sorts and cursors; there is no REAL conversion. Generated JS/SQL parity tests include empty inputs, decimal overflow and DST clocks.

Computed filters/sorts can inspect more candidates than the returned page. `expressionQuery` shares the request budget with SQLite, charges each visible candidate once per statement (including rejected candidates), and checks the monotonic deadline inside expression chains. Ordinary result reads are charged too. SQL `CASE` guards ensure invisible Records never reach the evaluator. Exhaustion returns the existing complete-read error. Setting values join the cursor hash so a changed Setting rejects an old cursor; the cursor's request clock fixes `today`/`now` across pages. Computed expressions get no persistent indexes because time and Settings may change.

Entity `assert` runs after normalization/defaults in the shared Record write service, including each Action step and Undo. False and empty fail with Spec messages and expanded stored dependency keys. An unrelated edit preserves an old violation; an explicit write to a dependency (even the same value) must satisfy the current assertion. Assertions without stored dependencies run on every update. Spec/Setting changes and Trash/restore never revalidate old Records. All related changes belong in one update step; failing any step rolls back the entire Action. The web places one-Field messages beside that input and other messages at form level, without evaluating assertions in the browser. No new platform UI strings are needed; English/Hungarian messages come directly from the Spec.

Contact text `format` (email/phone/url) and numeric `display: rating` preserve the Field identity and stored JSON type. `normalizeInput` from app-spec enforces the same shape/range rules on HTTP, MCP, defaults and Action writes. Invalid contact/rating values return `VALIDATION_ERROR` with `{field, label, format}` details and a clear message in the actor's saved en/hu locale. The web maps the format to its current UI language. A rating is an integer 1–5 with explicit bounds; a bound rating Control uses the existing idempotent absolute-value Record PATCH and conditional Undo. Numeric increment validation applies rating bounds to the result, not the delta. New formats grandfather existing values; unrelated edits preserve them and replacements validate normally. No new database schema, evaluator or Brief rules are needed.

## 3a. Aggregates over an Entity (`domain/aggregate.ts`)

`records_query` with `aggregate` (`{"agg": "count"}`, or `sum`/`avg`/`min`/`max` with a `field`) and optional `groupBy` (`{"field", "bucket"?}`) answers `{ value, records, asOf }` or `{ groups, truncated, omitted?, asOf }` instead of a page of Records. The same engine serves number Blocks, calendar day markers and full-query board/table totals.

- Same filter rules as a page (literal values; Rollup filters, aggregate Fields and group keys use the 500-candidate query below). Only Records the reader may see; never Records in Trash. `fields`, `sort`, `limit` and `cursor` are refused with an aggregate.
- `sum`/`avg` need a number or decimal Field; `min`/`max` also a date or dateTime Field. A decimal result pads to its Field's scale ("7.50"), preserving further significant places, including Rollups over Computed values.
- `groupBy.field` is a choice, boolean, person, relation, date or dateTime Field, or any Computed Field; `bucket` (`day`, `week` from Monday, `month`, `year`, App timezone) is required for the dated ones and refused otherwise. Numeric Computed groups use exact canonical strings as keys; text groups use their text, boolean groups use booleans and date groups use bucket days. A group is `{ key, label, value, records }`: `key` an option key, `true`/`false`, a person id, a Record id (a target the reader cannot see joins the empty group), or the first day of a bucket; `null` for empty. Order: options in Spec order, yes then no, people and Records by label, buckets by time, empty last. At most 100 groups (`truncated`; for buckets the latest 100).
- At most 100 000 Records are read for one aggregate, also subject to the shared request allowance above. More is `EVALUATION_BUDGET_EXCEEDED`, asking for a narrower filter.

## 4. Actions

`runAction` (HTTP route below, MCP `action_run`):

1. The App must be visible (`NOT_FOUND` otherwise), and the Entity and Action must exist.
2. The actor's role and Agent Grant must allow every step kind (`record.create` for `create`; `record.write` for `update` and `trash`), before anything runs: `FORBIDDEN`. An Action with only `open` or `navigate` needs no write permission.
3. `recordId` must be a live Record of that Entity the actor can see (`NOT_FOUND`). It is required when the Action uses its Record.
4. `context` must hold a value for every entry of the Action's `needs` and nothing else: a `day` as `"YYYY-MM-DD"`, a `period` as `{"start", "end"}` (days, end excluded), a `person` as an App Member id, an `option` as an option key, a `record` as the id of a visible Record of that Entity, `text` as a string of at most 200 characters.
5. The steps run in order in one transaction through the same code as `records_create`, `records_update` and `records_delete`: same validation, Record privacy, Record History, reminders, quotas and live-update events. Any failure rolls everything back and no event is sent. A validation message is prefixed with `Action "key", step n:`.
6. Each step sees what the steps before it did. A value that evaluates to empty leaves the Field to its default in a `create` and clears it in an `update`.
7. A `where` selects among the Records the actor can see. More than 50 matches is an error; no match is not. `"pick": "latest"` takes the most recently created match. A match the actor can see but not change (an Owner and someone's Private Record) fails the run with `FORBIDDEN`, as a batch move to Trash does.
8. `open` and `navigate` are returned as `instruction`; the server opens nothing.

## 5. Undo

Action undo is a web-only Data Change. When an Action changes Records in the Runtime, the person receives an undo `receipt`. The server requires a web session to redeem it. [Action undo authorization](../packages/server/src/domain/actions.ts#L235)

Undo restores what the run moved to Trash, moves what it created to Trash and puts changed values back, in reverse order, through Trash and Record History (each undo step is a History event). It is all or nothing, and answers:

- `NOT_FOUND`: no such receipt for this person and App.
- `CONFLICT`: already undone; more than 60 seconds old; the App Spec changed since; or any Record the run touched has a later History event or is gone. Nothing is changed.
- `FORBIDDEN`: the person may no longer make those Record changes.

Direct Record edits (bound check/switch/counter, board move and form Field edits) also offer conditional Undo. A successful PATCH returns `undo: { revision, specSeq }`, or `null` for a no-op. `revision` is the edit's Record History sequence, not its timestamp. `POST /api/apps/:id/records/:rid/undo` takes that token and restores the event's stored `before` values through `revertUpdate`, including Fields that were previously empty. It checks the current Record visibility and edit permission, the event's person (web only, no Action event), the same App Spec version, a 60-second lifetime, and that this is still the Record's latest event. Any intervening event refuses Undo with `CONFLICT`, even a change to another Field or a change back to the same value. The Runtime reports “Changed by someone else since; not undone” (en/hu). Expiry or an App Spec change uses the general Undo conflict message. No new table or timestamp precision is needed.

**Decision:** use the existing History sequence for a conservative Record-wide precondition. Undo reverses the server's actual write, so a counter never restores a stale value calculated by the phone. A second Undo cannot apply the inverse twice. The ordinary Undo bar is shown for 8 seconds (pauses during interaction); the server's 60-second limit still applies.

## 6. HTTP routes for the Runtime

All are session routes with the CSRF rules of the other `/api` routes. Errors have the usual shape `{ "error": { "code", "message", "details"? } }`.

### Write identity and retries

`POST /api/apps/:id/records`, `POST /api/apps/:id/actions/run`, `PATCH /api/apps/:id/records/:rid`, and direct Record Undo accept an `Idempotency-Key` header: 1–200 characters, not blank. It is optional for compatibility; the Runtime supplies it for these writes. The existing MCP `idempotency` store is reused with scope `web:<personId>` plus the operation kind, separate from Agent connection ids. A new browser session can retry the person's intent. The payload hash includes the App and Record path ids and the JSON body (object key order is immaterial). Same key with a different payload returns `422 VALIDATION_ERROR`.

The mutation and the operation's identity/result commit in one transaction. Results store affected ids and Undo tokens/Action receipts, not presented Record values. Replay never reruns the mutation, rechecks current operation permissions and Record visibility/edit rights, and re-reads Record values through current authorization. Action replay also rechecks the affected Records; a currently invisible or uneditable effect refuses replay. An Action's receipt keeps its original expiry; replay does not renew Undo. Keys expire after 24 hours, under the same maintenance rules as MCP. These guarantees survive server restarts; after expiry the key no longer identifies its old operation.

The Runtime creates a random key per intent, retains it after a failed/uncertain response (network error, timeout, interrupted JSON response or server error), and uses it again when that payload is retried. A confirmed success or a changed payload starts a new intent/key. Creation keys live alongside the existing in-memory drafts, surviving in-app navigation and quick-add expansion; discard, sign-out and access loss clear them. Control/edit intents live with their mounted UI. There is no offline write queue or automatic background replay, and no intent survives closing/reloading the tab.

### Record PATCH and atomic deltas

```jsonc
// PATCH /api/apps/:id/records/:rid (choose one form)
{ "values": { "done": true } }
{ "op": "increment", "field": "quantity", "by": 1 }
{ "op": "increment", "field": "amount", "by": "0.20" }
// response 200: the ordinary Record, plus
{ "undo": { "revision": 123, "specSeq": 3 } } // null when nothing changed
// POST /api/apps/:id/records/:rid/undo
{ "revision": 123, "specSeq": 3 } // response 200: the restored Record
```

The server reads the latest stored value, adds the delta and writes under `BEGIN IMMEDIATE`. The result passes the usual Record validation, permissions, History, Reminder and live-update paths. Concurrent increments both count. `by` follows the Field's type: finite number (whole if `integer: true`), or decimal string with the Field's scale. Min/max constrain the result, not the delta. Decimal addition uses scaled integers, never floating point, and rejects overflow or excess scale without rounding. Mixing `values` and `op` is an error. MCP `records_update` accepts the same `op`/`field`/`by` alternative and its existing optional `idempotencyKey`.

**Decision:** an increment of an empty numeric Field starts from zero (a counter's first tap on a new Record gives 1); min/max check the result. This is only for increments: a missing value is never read as zero elsewhere. The Runtime's bound counters still operate on number Fields and send one `+1`/`-1` delta per accepted tap, disabling the Control while it waits. Decimal deltas are available through the API/MCP without changing the App Spec's Control grammar.

### Bulk Record PATCH

`PATCH /api/apps/:id/records` sets Field values on 1 to 100 distinct Records in the App. Supply one optional `Idempotency-Key` header for the whole batch.

```json
{
  "items": [
    { "recordId": "r_first", "values": { "quantity": 4 }, "ifValues": { "quantity": 1 } },
    { "recordId": "r_second", "values": { "bought": true }, "ifValues": { "bought": false } }
  ]
}
```

Each item uses the ordinary Record permissions, Field validation and Recurrence rules. Optional `ifValues` checks previously read Field values just as in a single-Record PATCH. For Recurrence completion include the linked date in `ifValues`. An item failure rolls back the entire batch. Item errors include a JSON Pointer in `details.path`, such as `/items/1/ifValues` for a mismatch. An invisible Private Record gives the same `NOT_FOUND` response as a missing Record at that index.

HTTP 200 returns `{ records: [...] }` in input order, including per-Record Undo and any Recurrence effect. Each changed Record adds its ordinary Record History event and emits its ordinary live invalidation after the batch commits. One Evaluation Budget covers the batch, including the refreshed Records. MCP `records_update_many` takes `appId`, the same `items` and an optional `idempotencyKey`. It requires the `read+write` Agent Grant and returns `records` and a `link`.

### Run: `POST /api/apps/:id/actions/run`

```jsonc
// request
{ "entity": "habit", "action": "log_day", "recordId": "r_…", "context": { "day": "2026-11-12" } }
// response 200
{ "subject": Record | null, "created": [Record], "updated": [Record], "trashed": ["r_…"],
  "changes": { "created": ["r_…"], "updated": [], "trashed": [] },
  "presentation": { "available": true },
  "instruction": null | { "open": "form" | "detail", "recordId": "r_…" } | { "navigate": "viewKey" },
  "receipt": null | { "id": "u_…", "expiresAt": "2026-11-12T10:01:00.000Z" } }
```

`Record` is the shape of the Record routes. `recordId` and `context` are left out when the Action needs none. `receipt` is null when the run changed nothing. `subject` is the refreshed `recordId`, with Rollups evaluated for this reader, separately from the directly changed Records. It is null when no subject was supplied, it was trashed, or it is no longer visible. MCP `action_run` returns the same `subject` without a receipt. A replay reads it again under current permissions.

`changes` is the write receipt as Record IDs (created/updated IDs are checked against current visibility on every response, including a replay). If the refreshed Records exceed the budget **after commit**, HTTP still returns **200**, and MCP `action_run` still succeeds:

```jsonc
{ "subject": null, "created": [], "updated": [], "trashed": [],
  "changes": { "created": [], "updated": ["r_…"], "trashed": [] },
  "presentation": { "available": false, "code": "EVALUATION_BUDGET_EXCEEDED", "message": "…" },
  "instruction": null, "receipt": { "id": "u_…", "expiresAt": "…" } }
```

`subject` is null and both refreshed arrays are empty when unavailable, so callers never receive a partly refreshed result. `changes`, `instruction` and the web undo `receipt` remain available. The Runtime says the change was saved and keeps Undo. Read again with a fresh budget to refresh; do not rerun the Action for presentation. MCP has the same `changes` and `presentation`, without an undo receipt. An idempotent replay refreshes the presentation rather than caching the unavailable status.

### Undo: `POST /api/apps/:id/actions/undo`

```jsonc
{ "receipt": "u_…" }            // request
{ "recordIds": ["r_…"] }        // response 200: the Records that were put back
```

### Block: `POST /api/apps/:id/blocks/query`

Evaluates one Block of a View for the current person.

```jsonc
// request
{ "view": "today",                       // View Key; a default View's Key is its Entity's Key
  "block": "/blocks/1",                  // JSON Pointer inside the View; "/blocks/1/blocks/0" in a section
  "variables": { "day": "2026-11-12" },  // View Variables by name, in the forms of §4 rule 4
  "filter": { … },                       // optional: a further filter with literal values (the rules of records_query), ANDed
  "sort": [{ "field": "title", "direction": "desc" }], // optional, only for a Block with "refine": true: the person's own order, in place of the Block's
  "drop": ["done"],                      // optional, only for a Block with "refine": true: Field Keys of the Block's own conditions the person turned off
  "search": "alma",                      // optional, only for a refinable Block: literal accent- and case-insensitive title substring
  "calendar": { "day": "2026-11-12", "start": "2026-11-13", "month": "2026-11-01" }, // optional; calendar Blocks only
  "limit": 50, "cursor": "…", "asOf": "…" } // optional, as in records_query
// response 200 for a metric: { …, "metric": { "value": "35.15", "records": 3, "compare": { "label": "Last month", "value": "7.50" } } }
// for a chart: { …, "chart": { "groups": [Group], "truncated": false } }; for a heatmap: { …, "heatmap": { "from": "2026-05-18", "to": "2026-11-13", "days": [{ "day", "count" }] } }
// response 200 for a data Block (list, cards, table, board, calendar)
{ "seq": 3, "asOf": "…",
  "variables": { "day": "2026-11-12" },   // the values used; null when unset
  "block": { "visible": true, "emphasis": "neutral" },
  "can": { "create": true, "actions": { "log_day": true, "unlog_day": true } },
  "records": [Record], "nextCursor": null,
  "rows": [ { "id": "r_…", "editable": true, "emphasis": "success",
              "leading": Part, "supporting": [Part], "trailing": Part,
              "fields": { "due": { "visible": true, "emphasis": "danger" } } } ] }
// Part
{ "visible": true, "emphasis": "neutral", "state": true, "target": 7 }
```

- `rows` is in the order of `records`. `leading`, `supporting` and `trailing` are present when the Block declares them, in declaration order. A Part for a Field reference has only `visible` and `emphasis` (the value is in the Record). A Part for a Control adds `state` (boolean or number; for a Control bound to a Field, that Field's value; null when empty) and `target` when it has one. `fields` holds only the Field references of `fields` that carry `visibleWhen` or `emphasis`.
- `emphasis` on a row is `rowEmphasis`. `block` is the Block's own `visibleWhen` and `emphasis`.
- `can.actions[key]` includes Actions referenced by Controls and swipe items and says whether this person's role may run every step of that Action; the Runtime hides the event otherwise. `can.create` is for `create` and `quickAdd`. `editable` says whether this person may change this Record (a Control bound to a Field is read-only otherwise).
- A View Variable that is left out starts as README.md §4 says: a `day` as its `default` (else today), a `period` as the current one, a `person` as the current person, the others unset. An unset variable does not restrict a filter. A name the View does not declare is an error.
- A date/dateTime filter may read `{"var":"view.month","offset":-1}` to select the preceding calendar period using the View Variable's declared week/month/year unit. When a variable is used with an offset anywhere in the View, every Block request requires one complete aligned period; misalignment and date underflow/overflow return `VALIDATION_ERROR`. Offset-free variables retain arbitrary ranges, and Action period needs remain unitless and offset-free. Local half-open bounds use the existing timezone-aware query path. A metric comparison replaces its whole filter, including person and parent restrictions.
- The Records are those of the Block's `filter` and `sort` (default: creation order), 50 per page by default; at most 50 when the Block has inline aggregates or its Entity has Rollup Fields, else 200.
- A calendar additionally returns `calendar: { day, from, to, days: [{ day, count }] }`, with half-open `[from,to)` and ascending date order for its page. `calendar.day` is the tab selection unless the Block binds a day variable, which takes precedence. `calendar.start` moves the agenda range independently (default today); the Spec bounds its length to 1–90 days. `calendar.month` is a date in the visible picker month. One grouped count scans the union of the calendar window, the selected day’s strip window (six days either side), and the picker month with seven padding days on either side, under the Block filter, caller filter and reader visibility. The union holds at most 148 day buckets (bounded to 150 groups). DateTime bounds use local midnight at each end, never an elapsed 24-hour offset. Markers cover the whole query, not the page, and share its EvaluationBudget. Invalid dates/ranges fail validation. No `calendar` input is accepted on other data Blocks.
- A board additionally returns `board: { groups: [Group] }`: one full-query grouped count, or the optional numeric `sum` with each group's `records` count. Optional request `board: {column: "doing"}` restricts card paging to a current `groupBy` option Key; `column: null` selects Not set, including missing and removed-option values. Omission pages all columns; other Block types reject `board`. Counts and sums apply the complete Block/caller filters before the column restriction; pages keep those filters and visibility too. All share the request budget. The restriction is part of cursor identity. The Runtime renders absent options as zero only after a complete successful response.
- A table with `totals: {amount: "sum", hours: "avg"}` additionally returns `totals: {amount: {agg: "sum", value: "35.15", records: 3, display: {scale: 2, currency: "EUR"}}, …}`. Keys name displayed numeric stored/Computed/Rollup columns. `records` counts all matching visible Records; column `count` counts only nonempty values and has `display: {}`. Other operations carry `fieldDisplay` metadata, including Setting references resolved by the Runtime. Empty sums/counts are zero; empty avg/min/max are null. Each total reuses `aggregateOf`, under the same bound and caller filters (including refinement/drop), SQLite snapshot, page/cursor clock and EvaluationBudget. It is independent of paging/order. Rollup totals, even column counts, use `prepareDerived` and its 500-candidate limit. Totals run after page validation, so invalid caller filters never bypass query validation. Any failure discards the whole Block result. The Runtime replaces stale totals with the error; desktop uses a nonsticky footer labelled “Total”, and phone rows and summary keep the same mounted cells.
- Charts with date buckets fill the bounded span between the first and last observations, with zeros for count/sum and nulls for avg/min/max. Empty charts stay empty. A truncated grouped result includes `omitted` (the exact number of groups not returned); time charts retain the latest 100 buckets. The Runtime draws signed bars, explains invalid pies and keeps missing observations as gaps.
- **The person's refinement** (README.md §5.2 rule 7). The Runtime never sends a filter the App Spec holds. For a `list`, `cards` or `table` Block with `"refine": true` it sends what the person chose in "Filter and sort": `filter` (their further conditions), `sort` (their order; it replaces the Block's `sort`, an empty list keeps it) and `drop` (the Block's own conditions they turned off or replaced).
  - `drop` is a list of at most 50 different Field Keys. Each must name a Field of the Block's Entity for which the Block's own `filter` has exactly one top-level condition (the filter itself, or a member of its top-level `and`), and that condition must be `eq`. Anything else is a `VALIDATION_ERROR`: a condition with another operator, inside a group, on `$createdBy` or another special field, or one of two conditions on the same Field always applies.
  - `sort` follows the rules of `records_query` (at most 3 keys; no Relation; Rollups use the bounded query).
  - `search` takes at most 100 Unicode code points as a string, trimmed; empty disables it. Every non-refinable Block rejects it. It matches only the title Field: stored/Computed text, current/historical choice label, canonical date or Record-ID fallback. The shared internal predicate applies before pagination and full-query totals, narrowing candidates before the existing derived-query/evaluation limits. SQLite deterministically folds NFD accents/combining marks and Unicode case, and uses literal substring matching; ordinary `contains` is unchanged. Declared text-variable conditions remain additional conditions. The Runtime stores it as `search.0` beside `refine.0` (same nested Block numbering), replaces the URL after 250 ms or immediately on Enter, cancels stale requests and resets paging. Clearing search preserves filters/sort; Reset clears both; validated View origins preserve both.
  - `sort` or `drop` sent for any other Block is a `VALIDATION_ERROR`, so the App Spec decides where a person may refine. `filter` is accepted for every data Block, as before.
  - Dropping a condition never widens what the reader may see. A Block filter is presentation; the Records of a page are always the live Records this person may see (`visibleSql`), whatever is dropped. Someone else's Private Record stays invisible.
  - A cursor belongs to one refinement: with another `filter`, `sort`, `drop` or effective title search it is refused.
- A `control` Block returns `seq`, `asOf`, `variables`, `can`, `block` (the Control as a Part, evaluated with the selected Record) and `"control": { "recordId": "r_…" | null, "editable": false }`. Any other Block returns `block` only.
- The Runtime writes a Control bound to a Field, a board move, `create` and `quickAdd` through the existing Record routes.
- **Live updates.** An Action sends the ordinary Record events. There is no event for "an aggregate changed": on any Record event of the App, query the visible Blocks again. The Runtime includes the current App-local day in each Block query cache key, wakes its shared clock at minute boundaries and on visibility changes, and starts fresh pages after a day boundary. This refreshes relative filters, default variables, Controls and number Blocks without replacing explicit selections.

### Swipe row actions

`list` and `calendar` day/agenda Blocks may declare `swipe: {start?: SwipeItem[], end?: SwipeItem[]}`. Each side has 1–3 items `{action, icon?, label?, tone?, full?}` in edge-inward order. The Action belongs to the Block's Entity; its View Variable needs follow button Control validation. An Action need not read its Record. Tones reuse `neutral`, `success`, `warning`, `danger`. Only item 0 may set `full: true`, and an Action containing any `trash` step cannot do so. Unsupported Block types, invalid Action references, missing/mismatched variables, duplicate same-side Actions and bounds produce ordinary Spec issues with JSON Pointers. Blocks and swipe items have no IDs; reconciliation preserves them as parts of their View. Brief activity traceability, unused-Action advice, primary-activity detection and the backfill question recognize swipe items.

The Block response keeps its existing shape; `can.actions` now includes swipe references as well as Control events. No Action endpoint change is needed. The web uses the stored declaration, `can.actions`, row `editable`, and resolved `variables`. Revealed buttons, full swipe and the visible row actions menu call the same runner as button Controls: `POST /actions/run` with the row's `recordId`, the Action's Entity/Key and required context, through the existing idempotent write path. Refresh, errors, navigation and snackbar Undo receipts are shared. Viewers see no swipe items. Logical edges mirror in RTL; gesture locking preserves vertical scrolling and ignores browser edges/horizontal scrollers. Full swipe commits on release past 70% of the row width (at least 160px), with brief confirmed feedback and a reduced-motion equivalent. `apps_describe` with `expand: true` adds one `controls` sentence per item at its `/views/.../blocks/.../swipe/<side>/<index>` pointer.

### Detail: `GET /api/apps/:id/records/:rid/detail`

The conditional presentation of a Record's detail for the current person (added with the Runtime, so that the browser evaluates no expression).

```jsonc
// response 200
{ "seq": 3, "fields": { "due": { "visible": true, "emphasis": "danger" } } }
```

- `fields` holds only the Field references of the Entity's `detail` that carry `visibleWhen` or `emphasis`, by Field key. The values are in the Record (`GET /api/apps/:id/records/:rid`).
- Errors are those of the Record route (`NOT_FOUND` for a Record the person cannot see).

### App: `GET /api/apps/:id` and `PUT /api/apps/:id`

`GET` returns `brief`, and with `?expand=true` also `expanded` (`{ "spec", "derived" }`: the Spec with the defaults of README.md §14 filled in, including inherited currency/unit on derived Fields, and the JSON Pointers of the derived parts) and `controls` (`[{ "path", "view", "line" }]`: one sentence per Control and swipe item). `PUT` takes an optional `brief` next to `baseSeq` and `spec`.

The optional top-level `navigation` (`menu` or `tabs`) is stored and versioned with the Spec, returned in both ordinary and expanded Specs, and listed in metadata change summaries. Omission means menu in the Runtime. Device overrides belong only to localStorage; no server setting or permission is involved. Navigation raises no Brief question.

## 7. The Brief gate

- **Create.** A Spec needs a Brief that passes `validateBrief`: all six answers, traceable activities, and a decision for every open question. Without a Brief the error carries `details.questions` (`fixed` and `open`); with a failing one, `details.briefIssues` (paths into the Brief).
- **Update.** A Brief that is sent must pass in full and replaces the stored one. With none, the stored Brief stays and the change is stopped only by what the change introduces: an activity whose target the new Spec no longer has, or an open question key the current Spec did not raise and the Brief has not decided.
- `spec_validate` keeps `ok` about App Spec validity and returns `issues` on failure. After schema success, independent `advice` and `questions` (each with `decided`) accompany semantic or feature errors too; broken or ambiguous prerequisites skip a rule. Only a valid App Spec returns `spec` and, when a Brief is given, full `briefIssues`.

## 8. Recovery

See [recovery.md](recovery.md) for visibility, migration boundaries, the archive format and Historical Identity decisions. Migration `009_recovery.sql` adds membership sequence boundaries, event visibility-after/Spec/client snapshots, version client names and App-scoped Historical Identities. Record capture includes Trash values, visibility transitions and stored value conversions from Spec changes, in the same transaction.

- `GET /api/apps/:id/records/:rid/history`: any reader of this Record, live or in Trash.
- `GET /api/apps/:id/history`: Owners and Editors in the web app. MCP `record_history` uses the same engine for any App Member with a read grant.
- Both take optional `personId` (event actor), `entity` (Key or stable id, including removed Entities), `from` (inclusive ISO instant), `to` (exclusive), `limit` (1–200, default 50) and `cursor`. Results are `{ events, nextCursor }`, newest first by immutable event sequence. Every page rechecks current and historical access. Cursors bind the reader, App and filters. Record routes fix `recordId` to the path; MCP accepts it optionally.
- Events include `seq`, `recordId`, current `title`, `entity`, `entityLabel`, `kind`, `at`, `actor` (`personId`, `name`, `connectionId`, `clientName`), `action`, both visibilities, and `changes` (`fieldId`, `key`, `label`, `type`, `before`, `after`, `restorable`). Choice values use historical labels; people use `{ id, name }`; Relations resolve under current reader visibility. `restorable` covers current edit rights and Field presence, with validation checked at write time.
- `POST /api/apps/:id/records/:rid/history/restore`: `{ seq, fieldId, side?: "before" | "after" }`, default before. Calls the ordinary Record update service and returns the refreshed Record. Missing/invisible events return NOT_FOUND; lack of edit rights returns FORBIDDEN; invalid/removed Fields and values return a clear VALIDATION_ERROR. No separate Agent restore tool: an Agent can use the visible History with `records_update`.
- `GET /api/apps/:id/export`: session Owner only, one JSON archive attachment, no-store.
- `POST /api/apps/import`: session Builder only; body is the raw archive (20 MiB streamed limit), optional `assignees` query parameter is a JSON map of archive person ids to Circle member ids. Session/Builder status is rechecked after receiving the body. Success: 201 `{ appId, slug }` for the new App.
- `apps_describe` and HTTP App reads include `historicalIdentities` (`personId`, `name`) for visible imported person references; these are not App Members and cannot sign in.

The Runtime adds History to Record detail, an App History link in Owner/Editor settings, export in Owner settings, and import on a Builder's Home. These are platform screens; Specs, Blocks, Recipes and Templates need no recovery Controls.

## 9. App Setting data

Migration `010_app_settings.sql` adds `app_setting_values` and `app_setting_event`, separate from App Spec Versions and Records. Values use permanent Setting IDs and type tags, and choice values use option IDs. Events use the Record History convention of actor, optional Agent connection, timestamp and before/after maps, plus the declaration's `spec_seq`. All Settings are shared data; current App membership gates reads and history. Removed declarations retain their data. A type change resets to the new default; a Spec restore never rewrites values/history and reads a stored value of another type as empty. App purge cascades to both tables. App export carries both tables (values, including removed declarations, and history) and import restores them under the archive's Setting ids; Templates include only declarations/defaults.

App reads (`apps_describe`, `GET /api/apps/:id`) include `settings: {revision, values}`. Values are keyed by current Setting Key. `PATCH /api/apps/:id/settings` and MCP `app_settings_update` accept `{values, baseRevision, baseSeq}`; both revisions must match. Patches are atomic, normalize through Field value rules, permit null even for required Settings, and add no event for no-ops. Only Owner/Editor may write; the Agent also needs read and write data. `GET /api/apps/:id/settings/history` returns the last 100 events to any current App Member. No value write creates an App Spec Version.

`app.*` is supplied in the common evaluator context for Rollups, aggregate filters, Controls, presentation, Block queries and Actions, and resolved for Field defaults on Record creation. Empty Setting filter operands match nothing; an empty View Variable still drops its condition. Reminder suppression filters also accept Settings, so Setting writes reconcile Reminders. The SSE `settings` event contains only `{}`; clients re-read the normal App route and invalidate Record/Block data. The web form follows untouched remote values, asks Use theirs / Keep mine for conflicts, and sends both revision preconditions.

## Explicit creation context

Data Block responses include `create: { values, relations: [{ field, id, title }], missing: [entityKey], writable }`. These come only from the Block's `create.values`. A missing record variable returns an empty page with `can.create: false`; this is a selection state, not an empty query result. Record variables support `selectFirst`: only omitted input defaults, using the first selecting Block's filtered/sorted visible query. Explicit null/empty stays empty. An unavailable selection reads as empty; a malformed or wrong-Entity value is still invalid.

`POST /api/apps/:id/records` optionally carries `source: { view, block, seq, variables }`, captured from the Block response when the person opens creation. The server loads that exact creation site in the current Spec, checks `seq`, revalidates every supplied variable, resolves the declared values, and requires each Relation target to be live, visible and writable. It merges defaults before typed values and fixes the context Relations afterwards. It does not default a missing record variable during a write. Replays also reauthorise the context. The same rules apply to quick add. MCP plain Record creation still takes explicit Field values and follows the ordinary Relation validation rules.

The web carries the captured source through form links and Relation-creation detours; source identity is part of the memory-only draft/retry key. Calendar day prefill is preserved too. Changing selection never changes a draft's parent, and changing the Spec requires reopening creation. Conditional presentation includes optional `labels` on shown parts and rows: every matching reason in rule order, while `emphasis` still uses the first matching tone.
