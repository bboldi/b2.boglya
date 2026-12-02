# Boglya: Product Requirements Document

**Status:** Final, implementation baseline (rev. 2, after adversarial review)
**Date:** 2026-11-04
**License:** AGPL-3.0
**Related:** [CONTEXT.md](./CONTEXT.md) (glossary; capitalised terms below are defined there), [docs/adr/](./docs/adr/)

## 1. Summary

Boglya is a self-hosted platform. A person tells an AI Agent "make me an app for X" and gets a real App at a URL, which works in the browser without any AI. From then on, the person and everyone they share the App with can use it in two equal ways: in the web app (installable and phone-friendly) and by chatting with any MCP-capable Agent ("add oil to the shopping list", "what do I need at Lidl?", "how much did we spend this month?").

An App is never generated code. It is an **App Spec**: declarative data describing Entities, Fields and Views. One platform-owned **Runtime** renders every App from its App Spec. That design is what keeps Apps safe, keeps them working without an LLM, and lets an Agent operate on any App through a small, fixed set of generic tools.

## 2. Goals and non-goals

### Goals
1. **Build:** a Builder creates an App that fits how it will be used, by conversation with an Agent that questions them first (§7.4).
2. **Use:** the same data is readable and writable from the web app and from Agents, under one permission model.
3. **Evolve:** an App's structure changes instantly by conversation, every change is versioned and restorable, and no data is ever destroyed by a structural change.
4. **Own:** one Operator runs it on one VPS. Data is backed up, exportable and portable.

### Non-goals (v1)
- Generated or custom code of any kind: no JavaScript, CSS, HTML, SQL or server scripts in an App Spec.
- Public multi-tenant hosting, open signup, or anonymous or public App access.
- An LLM on the server. All language understanding happens in the connected Agent.
- In-chat App UI (MCP Apps widgets). Agents get text results plus deep links.
- Offline writes. The web app offers an offline read-only cache only.
- Automations, scripts, conditional or timed actions, webhooks, third-party integrations, payments. (Declarative Actions are in scope: §6.3.)
- Relations across Apps. Computed Fields still see only their own Record; cross-Record values come from Rollup Fields (§6.2).
- File upload through Agents. Agents can read file metadata and get download links only.
- Per-App selection on Agent consent.
- Native mobile apps.
- A central, cross-deployment template store. Templates move between deployments as Template Files (§13.2); the format leaves room for a community catalog later.

## 3. Users and trust model

- **Operator:** installs and runs the deployment, and invites people into the **Circle**.
- **Circle members:** the people the Operator invited (family, friends, a small team). They are mutually trusted but still isolated from each other's private data.
- **Builders:** Circle members the Operator has allowed to create Apps.

Trust assumptions:
- Circle members are not hostile tenants. Per-person quotas and abuse controls are minimal and set by the Operator.
- **Agents are not trusted.** An Agent may be prompt-injected by App content or by anything else in its context. The Agent Grant (§7.3) bounds what it can ever do.
- **Who can read a Private Record:** its creator, the **App's Owners**, and the **Operator**, who owns the server and the database file. The UI and docs must say this plainly wherever privacy is offered.
- The deployment must have a **dedicated domain** (e.g. `boglya.example.com` and its subdomains). Nothing else may be hosted under it (§8.1).

## 4. Key user journeys

### 4.1 Create an App
1. Anna (a Builder) connects ChatGPT to her deployment via OAuth and chooses the "build Apps" Agent Grant.
2. "Make a family shopping list." The Agent reads Boglya's build guide over MCP, checks `apps_list` for duplicates, starts from the Shopping List template, and questions Anna about how the family will use it (who shops, what counts as bought, stores, quantities), each question with a recommended answer, until the Brief is complete (§7.4).
3. The Agent calls `app_create`. The server validates the App Spec and returns plain-language errors if any. The App is live at once, e.g. `https://shopping.boglya.example.com` (or `/a/shopping`).
4. Anna opens the link, then in the web app shares the App with her husband as Contributor and with her mother as Viewer.

### 4.2 Use from chat and web
- "Add cooking oil." → `apps_describe`, then `records_create`. It appears live in the open web app.
- "I'm at Lidl, what do I need?" → `records_query` with `store = Lidl AND bought = false`. Boglya never infers location; the store comes from the user's words.
- "I bought the oil." → `records_update` sets `bought = true`. If several Records match, the Agent asks which one.
- "How much did we spend in October?" → `records_query` with a `sum` aggregate on the server.
- "Who removed the milk?" → `record_history`.

### 4.3 Evolve an App
- "Add a price field." → `app_update_spec` based on the current App Spec Version. A new App Spec Version is live immediately, and existing Records are untouched.
- "Remove the store field." → the Field is hidden, and its data is kept and restorable.
- "Undo that." → `app_spec_restore` to the previous App Spec Version. If someone else changed the App Spec in between, the Agent gets `CONFLICT` and must show the person what changed.

## 5. Access model

### 5.1 Accounts and Circle
- **Bootstrap:** the first start prints a single-use setup token to the container log. Its own CLI command (`boglya setup`) can generate a new one. Redeeming it creates the Operator account. Nothing else creates an Operator.
- **Operator recovery:** a CLI command inside the container (`boglya recover-operator`) issues a single-use recovery link. Only someone with shell access to the server can run it.
- **Circle invites:** only the Operator issues them. They are random, hashed at rest, expiring and single-use. Opening a link does not use it up; the token is consumed atomically together with account creation. An invite link is a bearer capability: whoever holds it can join, so it must be sent through a trusted channel.
- Signing in uses a **passkey** (preferred) or a **password**. There is no SMTP dependency.
- **Account recovery** (the Operator issues a recovery link for a person) is separate from a plain password change. Recovery revokes all of that person's passkeys, password, sessions and Agent connections, and the person sets new credentials.
- The **Operator admin screen** manages people (invite, remove, recovery), the Builder flag, limits (file size, App quota, Trash retention), the default timezone, and backup status.
- **Removing a person** immediately revokes their sessions, Agent connections, open live-update streams (§8.2) and App roles. Their Records (Shared and Private) stay, and Private Records stay visible to the App's Owners. Any App they solely own must be reassigned by the Operator; by default it moves to the Operator.

### 5.2 App roles
Apps are private to their App Members. There are no workspaces. Every App has at least one Owner, and the last Owner cannot leave or demote themselves. Only existing Circle members can be added to an App; they are chosen from a list.

| Capability | Owner | Editor | Contributor | Viewer |
|---|---|---|---|---|
| Read Shared Records | ✓ | ✓ | ✓ | ✓ |
| Read others' Private Records | ✓ | – | – | – |
| Create Records; edit, delete or restore Shared Records | ✓ | ✓ | ✓ | – |
| Edit, delete, restore or change visibility of a Private Record | creator only | creator only | creator only | – |
| Restore an earlier Field value from Record History | as for edit | as for edit | as for edit | – |
| Permanently purge Records from Trash | ✓ | – | – | – |
| Change App Spec, restore an App Spec Version | ✓ | ✓ | – | – |
| Share the App, change roles (web only) | ✓ | – | – | – |
| Delete or restore the App (web only) | ✓ | – | – | – |
| Publish the App as a Circle Template, export a Template File (web only) | ✓ | – | – | – |

- Viewers can never change Records.
- The Owner can read others' Private Records but not change them. The creator of a Private Record keeps that control as long as they are an App Member with a write role.

### 5.3 Record visibility
- An Entity may **allow Private Records** (a flag in the App Spec). Where it does, each Record is either **Shared** (default) or **Private**.
- **Only the creator** can change a Record's visibility, through an explicit Record operation. No App Spec change can change visibility. Turning off "allow Private Records", or restoring an App Spec Version that never had it, only stops new Private Records; existing ones stay private.
- **Record History visibility:** a History event is visible to a person only if they could see the Record both when the event happened and now. Values from a Record's private period never become visible after it is made Shared (Owners excepted, as they could see it then).
- **Assignee** Fields grant no access.
- Visibility applies everywhere: web, Agent queries, aggregates, filters, sorting, Relation resolution, Record History, files, notifications, live updates and exports.

## 6. App Spec

### 6.1 Principles
- The App Spec is JSON validated by a published JSON Schema (`dslVersion` is versioned independently of App content).
- Every Entity, Field, choice option and View has a **stable internal ID**, assigned by the server and never reused within an App. Labels and descriptions are display data, written in whatever language the user speaks.
- Descriptions in an App Spec are untrusted data. They never act as instructions for the platform or override policy.
- M1 delivers a **normative specimen** (schema plus worked examples): ID allocation, choice identity, absent versus empty values, number precision (decimals are stored as exact decimal strings with a declared scale; money Fields use them), date and date-time semantics, View-to-Field references, filter operators per Field type, stable pagination and aggregate limits.

### 6.2 Fields (v1)
- **Basic:** text, long text, number, yes/no, date, date-time, single choice, multiple choice, person.
- Text Fields may declare email, phone or HTTP(S) URL formats for validation and tappable links. Integer number Fields may declare a five-star rating display with explicit bounds 1–5; direct row editing requires a Field-bound rating Control.
- **Assignee:** each Entity may mark **one** person Field as its Assignee for notifications (§9).
- **Relation:** points to one Record of another (or the same) Entity **in the same App**.
  - Deleting the target clears the link, but the link remembers its former target.
  - Restoring the target re-links only those Records whose link is still empty since that delete. A link that was changed meanwhile is never overwritten.
  - A link to a Record the reader can't see shows as "hidden" and reveals nothing about it.
  - Relation resolution in queries is bounded to one level in v1.
- **File:** one or more files or images. Stored on local disk, with Operator-set limits (default 10 MB per file, optional per-App quota). See §8.3 for delivery rules.
- **Computed Field:**
  - A read-only value from a typed expression over the **same Record's** Fields plus `today`/`now`: arithmetic, comparison, if/else, basic date and text functions.
  - It is evaluated at query time, with one timestamp per request and the App timezone. Dependencies must be acyclic. An expression that references a hidden or missing Field, or fails (e.g. division by zero), yields empty, never an error.
  - Expression size and depth are bounded.
  - Computed Fields can be displayed, filtered and sorted. Aggregating them is allowed up to the query budget (§10).
- **Rollup Field:** a read-only value from an expression that aggregates the Records pointing to this Record through a Relation: count, sum, average, minimum or maximum, with a filter and a relative period, and a streak of consecutive periods in which a condition held. An expression reaches one Relation away; further reach comes from chaining derived values. Agents read a Rollup Field like any other Field.
- **Remindable date:** a date or date-time Field may be marked remindable, with an offset (e.g. 1 day before) and an optional condition over the same Record under which no Reminder is sent (e.g. unless the task is done).
- Required, default value, min/max and choice lists are validated by the platform, not by the JSON Schema `default` keyword.

### 6.3 Views, Blocks and Actions
Decided on 2026-11-11; rationale in ADR 0004, 0005 and 0007. This is the only App Spec (`dslVersion` "2"). The first one (dslVersion 1, a View of one of seven types over one Entity) was removed on 2026-11-12: its App Specs are rejected, and a database migration deleted the dslVersion 1 Apps that existed, with all their data. Nothing was converted.

- A **View** is one screen and one navigation destination, always composed of **Blocks** from a fixed, versioned platform catalog. There are no View types.
- **Catalog (first version):** Record list, cards, table, Board, Calendar; heading, text and section; metric, chart and heatmap bound to an aggregate query; Controls; quick add and the primary create control.
- **Layout:** Blocks follow each other vertically. Blocks may share a row, and a Block's width comes from a closed set (full, half, third). Rows stack on a phone. There are no coordinates.
- **Record detail and form** belong to the Entity (Field order and groups). They are not Views and never appear in navigation.
- **Defaults:** whatever an Agent leaves out is decided by the Runtime at render time. An App with no Views gets Views derived from its Entities; a Block with no Field list gets Fields chosen by the Runtime. The stored App Spec is not expanded.
- **Expressions:** the Computed Field language, extended with aggregation over Records one Relation away, and with the current day, the current person and View Variables. It is total and bounded: no loops, no user functions; size, depth and query cost are limited.
- **Controls:** a Control has a kind (check, switch, counter, rating, button, progress), a state expression and Actions for its events. The Runtime never infers a Control from a Field's type; a plain yes/no Field is a switch.
- **Conditional presentation:** an expression may decide whether a Block, row or Field is shown, and may pick an emphasis from a closed set (neutral, emphasised, success, warning, danger, subdued). The theme supplies the colour.
- **View Variables:** a View may declare named state from closed types (day, period, person, choice option, selected Record, search text). The platform supplies the selector; the View's Blocks and Actions read the value.
- **Actions:** an Entity declares named Actions on its Records: a short, all-or-nothing sequence of steps from a closed set of verbs (create, change, move to Trash, open, navigate), with expressions as values. No branches, loops or waits. An Action grants nothing beyond the actor's role. The Runtime offers undo after an Action.
- **Recipes:** common needs (something done once, something tracked repeatedly, amounts summed by period, a status flow) are served to Agents as tested examples to adapt. The platform has no built-in knowledge of them (ADR 0007).

Per-App appearance is limited to an icon, an accent colour, and a few theme tokens with closed value sets (density, corner shape, preferred light or dark mode, row style). The accent colour tints only App-scoped elements: the App icon, colour-coded chips and choice selects. The colour scheme of the whole interface comes from the person's own theme, which each person picks in their settings next to light, dark or system. There is no raw CSS or HTML.

### 6.4 Structural changes
Changes apply **instantly** and create a new immutable **App Spec Version**. Each App Spec Version records the actor, the Agent connection (if any), the time, and the diff. No change ever destroys data:

| Change | Effect |
|---|---|
| Add Entity, Field, choice option or View | Applied; existing Records unaffected |
| Rename (label) | Applied; the stable ID is unchanged, so data is untouched |
| Remove a Field or Entity | Hidden; data kept and restorable through an App Spec Version restore |
| Any change of a Field's storage type | A **new Field** (new ID) is created, with values converted where possible. The old Field is hidden with its original values kept. The Agent is told which values didn't convert |
| Remove a choice option | Hidden from input; existing values kept and shown |
| Add a required Field, tighten a limit | Applies to new Records and to Fields being changed. Existing values that no longer fit are **grandfathered** and flagged in the UI. Unrelated edits always work |
| Toggle "allow Private Records" | Affects only future Records (§5.3) |

- **Restore** switches which Fields, Entities and Views are active. It never converts or discards data written after the restored version.
- **Concurrency:** `app_update_spec` and `app_spec_restore` must state the App Spec Version they are based on. If it isn't the current one, they fail with `CONFLICT`. The web editor follows the same rule.
- The validator rejects dangling references (Views to hidden Fields, Computed Fields with cycles) and reuse of an ID.
- Owners, Editors and Agents holding the build Agent Grant (for Apps where the person is Owner or Editor) can list and restore App Spec Versions. A restore is itself a new App Spec Version.

## 7. Agent integration (MCP)

### 7.1 Transport and auth
- One remote MCP endpoint (Streamable HTTP) at `/mcp`. It must work with claude.ai, Claude Code, ChatGPT, and at least one generic MCP client. Each is tested separately.
- Boglya is its own **OAuth 2.1 authorization server** for MCP:
  - **Client registration:** Client ID Metadata Documents (CIMD) are on by default and cover claude.ai, Claude Code and ChatGPT. Dynamic Client Registration (deprecated in MCP 2026-07-28) is **off by default**, with an Operator toggle for older generic clients. Fetching client metadata is SSRF-safe: HTTPS only, no private addresses, size and time limits.
  - **Discovery:** protected-resource and authorization-server metadata, with a canonical issuer and resource URL.
  - **Authorization:** authorization code with PKCE S256 only, with `code_challenge_methods_supported` advertised. Codes are single-use and short-lived. Redirect URIs must match exactly, except loopback redirects (`localhost`, `127.0.0.1`, `[::1]`), where the port is ignored per RFC 8252 §7.3. Claude Code uses a random loopback port. The authorization response always includes `iss` (RFC 9207); ChatGPT needs it for its stable callback.
  - **Metadata:** `token_endpoint_auth_methods_supported` includes `"none"` (Claude uses CIMD only when it does). `private_key_jwt` is also supported, because ChatGPT's client metadata declares it. The protected-resource metadata lists Boglya as the only authorization server, and its `resource` equals the `/mcp` URL the person enters. Requests carry the `resource` parameter (RFC 8707) on both the authorization and token requests.
  - **Tokens:** short-lived access tokens with audience validation, and rotating refresh tokens. Reusing the immediately previous refresh token within 60 s returns the same new token pair, so a lost response is harmless. Any later or older reuse revokes the whole connection. Discovery, registration and token endpoints answer within Claude's 10 s limit, and refresh within its 30 s limit.
  - **Consent and Agent Grants:** the consent screen shows the client name and the redirect host, and offers the three Agent Grant levels, each mapped to an OAuth scope. The chosen level's scopes are granted at consent, because Claude Code does not re-authorize on a scope challenge. A request beyond the Agent Grant gets 403 `insufficient_scope`, naming the required scope.
  - **Revocation:** checked on every call, not only at token refresh.
- **Gate:** before the main M1 build, a compatibility spike freezes a client/version matrix (registration method, callback, refresh, scopes) proven with real connections.
- Web sessions and MCP tokens are separate credentials. MCP bearer tokens are never accepted as web sessions.

### 7.2 Tools
The tool set is fixed and generic, with no per-App tools. Every input and output has a published JSON Schema, and every result respects the caller's live role, Record visibility and Agent Grant.

| Tool | Purpose | Minimum Agent Grant |
|---|---|---|
| `apps_list` | Apps visible to the person: ID, name, short description, role, URL | read |
| `apps_describe` | One App's current App Spec (with App Spec Version) in Agent-friendly form | read |
| `records_query` | Filter (typed AST), sort, paginate; optional aggregation (count/sum/avg/min/max, group by) | read |
| `records_get` | One Record by ID, with Relations resolved one level and file metadata plus short-lived download links | read |
| `record_history` | Record History for a Record or an App, filtered | read |
| `records_create` | Create one Record or a bounded batch | read+write |
| `records_update` | Change only the given Fields | read+write |
| `records_set_visibility` | Make a Record Private or Shared (creator only) | read+write |
| `records_delete` | Move Records to Trash (explicit IDs only, bounded batch) | read+write |
| `records_restore` | Restore Records from Trash | read+write |
| `templates_list` | Built-in and Circle Templates with their App Specs (§13) | build |
| `spec_validate` | Validate an App Spec draft; plain-language errors | build |
| `app_create` | Create an App from an App Spec and a complete Brief (§7.4); the caller must be a Builder | build |
| `app_update_spec` | Apply a new App Spec on top of a stated App Spec Version; returns a change summary (§6.4) | build |
| `action_run` | Run one of an Entity's Actions on a Record by Key, with the context a Control would supply (for example a day); same effect and permissions as in the web app (§6.3) | read+write |
| `app_spec_versions` / `app_spec_restore` | List, or restore on top of a stated App Spec Version | build |

- **Batches** are atomic: all items succeed or none do.
- **Idempotency keys** are mandatory on `records_create` and optional on the other write tools. Each key is scoped to (connection, tool) and bound to a hash of the request. Reusing a key with a different payload is a `VALIDATION_ERROR`. Keys are retained for 24 hours.
- **Errors** are typed: `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR`. They never reveal that an invisible resource exists: an invisible App or Record reports `NOT_FOUND`.
- Tool results include a deep link to the affected App or Record.

### 7.3 Agent Grant
On the consent screen the person chooses one level:
- **read:** read data.
- **read+write:** also create, update, delete and restore Records.
- **build:** also create Apps (if they are a Builder) and change or restore App Specs (where they are Owner or Editor).

**Reach, stated on the consent screen:** the Agent can act in **every App the person can access, now and in the future**, with the person's own role in each, capped by the chosen level. Every call intersects the live Agent Grant with the person's current roles and visibility.

No Agent Grant ever allows sharing, role changes, Circle membership changes, App deletion, purging from Trash, or publishing, removing, exporting or importing templates. Those happen only in the web app. Each connection has a stable ID and is listed in the web app with its client name, Agent Grant, and last use. The person can revoke it there. Agent actions appear in Record History as "*person* via *client name*". The connection ID is stored, and the client name is display-only.

### 7.4 Build guidance and the Brief
Guidance is served **by the MCP server**, so it works in any client: rich tool descriptions, an MCP prompt and resource "How to build a Boglya App", the App Spec JSON Schema, a machine-readable Block catalog and Recipes with examples and when-to-use notes, templates, and `spec_validate`. An optional `SKILL.md` in the repo only points the Agent to these.

- **Brief (ADR 0008):** `app_create` is rejected without a complete Brief: who uses the App, what they do in it day to day, what "done" means, which numbers matter, and what is shared or personal. The Agent questions the person in rounds, each question with a recommended answer. The person may ask for an **auto grill**: the Agent picks the recommended answers itself, and the Brief records that. A Template carries its own Brief.
- **Questions** come from a short fixed list and from `spec_validate`, which derives open questions from the draft App Spec by rule, next to errors and non-blocking quality advice. The server has no LLM and cannot verify that the person was asked.
- The server checks the Brief against the App Spec (a Brief that says "I tick my habits daily" with no check Control is a contradiction).
- The Brief is stored and versioned with the App Spec and returned by `apps_describe`. It is untrusted data and never acts as instructions (§6.1).
- `app_update_spec` is stopped only when the change raises a new open question or contradicts the Brief.

## 8. Web app (Runtime)

- One React PWA renders every App. A home screen lists the person's Apps.
- **URLs:** Apps live at `/a/<slug>` on the deployment's origin (per-App subdomains, `<slug>.<deployment-domain>`, are planned for M3 and not built). Slugs are unique per deployment and never change (renaming an App keeps its slug). Boglya's own screens live under `/home/`: Home `/home/`, `/home/connections`, `/home/account`, `/home/admin`, `/home/app-trash`, and sign-in, setup, invitation, recovery and OAuth consent (`/home/login`, `/home/setup`, `/home/invites/<token>`, `/home/recover/<token>`, `/home/consent`). Their old paths at the root (and `/` itself) redirect there with a 302. Protocol URLs (`/mcp`, `/.well-known/*`, `/api/auth/*`) are unchanged.
- **Installing an App (2026-11-12):** each App can be installed as its own PWA with its name, icon and accent colour: a per-App manifest (scope `/a/<slug>/`) for its members, server-rendered icon PNGs, and the App's manifest link in the HTML of its pages; inside the installed App, links that leave it open in the browser. Boglya stays installable too, with scope `/home/` (since 2026-11-12; it was `/`, which contained every App's scope and kept Chrome from installing an App next to an installed Boglya). This does not need per-App subdomains, which remain a separate, unbuilt option. Steps, platform differences and the separate scopes: [docs/install.md](./docs/install.md).
- **i18n:** all platform UI strings are translatable. v1 ships English and Hungarian, chosen per person.
- **Accessibility:** target WCAG 2.2 AA for platform widgets.

### 8.1 Browser security
- The session cookie is scoped to the deployment domain (never a broader parent), with `Secure`, `HttpOnly`, and `SameSite=Lax` attributes. All App subdomains share one trust boundary, which is acceptable because every one of them runs only the platform Runtime.
- State-changing requests require a CSRF token, and the `Origin` and `Host` headers are validated against the deployment domain and its App subdomains. Credentialed CORS is allowed only from those origins.
- The CSP is strict for scripts (`script-src 'self'`) and allows inline styles (ADR 0006). No App Spec content is ever rendered as HTML, and no style value is taken verbatim from an App Spec.

### 8.2 Live updates
- Server push (SSE) per App carries **invalidations** ("Record X changed"), never Record values. The client then re-reads through the normal authorised API.
- Access is re-checked when each event is delivered and on reconnect replay. Streams are closed on sign-out, removal from the App, demotion that loses read access, or person removal.
- The replay window is bounded. A client outside it does a full reload. Slow clients get bounded buffers and are dropped.

### 8.3 Files
- Every file and thumbnail download is authorised like its Record. Download links are short-lived and bound to the Record.
- Raster images (JPEG, PNG, WebP, GIF) are shown inline after server-side re-encoding. Image decoding is bounded by pixel count. Every other type, including SVG, HTML and PDF, is served only as a download (`Content-Disposition: attachment`, `nosniff`, sandbox CSP).
- A file belongs to exactly one Record. The bytes are kept as long as any restorable Record History or Trash entry references them.

### 8.4 Other screens
- **Record History** on the Detail View; restoring an earlier Field value needs edit rights on that Record (§5.2).
- **Trash** per App: restore Records, or permanently purge them (Owner only). Deleted Apps are in the App Trash.
- **App deletion:** Owner only, confirmed by typing the App name. The App goes to the App Trash for 30 days (configurable), then is purged.
  - The App Trash is reached from Home. It lists the trashed Apps the person is Owner of, each with its purge date, **Restore** and **Delete permanently**, and **Empty Trash**, which first says how many Apps will be deleted and that this cannot be undone. All of it is Owner only and web only.
  - While an App is in Trash it is invisible everywhere else: Home, its Runtime and `/a/<slug>` link, live updates, every MCP tool (`NOT_FOUND`), and Reminders and push. Restoring brings it back unchanged, with its members, Records, Record Trash and Reminders. Its slug stays reserved until it is purged.
  - Purging removes the App with everything that belongs to it, in one transaction. Backups taken earlier still hold it, so restoring an older backup can bring it back (§12).
- **Connected Agents:** list, inspect and revoke connections (§7.3).

### 8.5 Offline
- The last-loaded data of recently opened Apps is cached for read-only use. Writes require a connection, and the UI says so clearly.
- The cache is partitioned per person and per origin, and kept for at most 14 days (Operator-configurable). It is cleared on sign-out, and on the next online contact after access was lost.
- **Disclosed limitation:** a device that stays offline cannot learn that access was revoked. Each App subdomain's cache is also cleared only when that origin is next opened.

## 9. Notifications (web push)

- Each person registers devices for web push. On iOS this works only from an installed PWA, which must be documented.
- **Triggers:**
  1. **Reminder:** fired from a remindable date Field, minus its offset, to the Assignee (or the creator if there is none), unless the Field's condition holds for the Record (a finished task gets none).
  2. **Assigned to you:** someone else (or an Agent) sets you as Assignee.
  3. **Activity:** others add or change Records in an App you're in. Off by default; each person opts in per App.
- **Clock:** each App has a timezone (defaulting to the Operator's). Date-only Reminders fire at the App's Reminder time (default 09:00), with DST handled.
- **Delivery:** each Reminder occurrence has a durable ID. Delivery is at-least-once, with duplicates suppressed by that ID. After downtime, a missed Reminder is sent only if it is less than 24 hours late. Editing the date, or deleting the Record, cancels or reschedules pending Reminders.
- **Authorisation at send time:** a notification is sent only if the recipient can still see the Record. Each person can mute any App.
- **Payloads:** a push shows the App name as its title and the current Record title as its body for both shared and Private Records, with localized generic wording if the Record title is empty or unresolvable. Recipients are only people who can see the Record at send time; lock-screen exposure of titles is an accepted trade-off. Reminders use fixed high urgency so Android Doze does not defer them.

## 10. Data and consistency

- **Storage:** one SQLite database for all platform data and Records, stored as JSON keyed by stable Field IDs (ADR-0001). Files live on the same data volume.
- **Writes:**
  - Updates are atomic per-Field patches applied in the database (never whole-document read-modify-write in the application). The server's commit order decides "last write wins" per Field.
  - Every create, update, delete, restore and visibility change appends a Record History event (actor, connection, time, Field values before and after) in the same transaction.
  - Ordinary updates to a Record in Trash fail with `NOT_FOUND`.
- **Trash:** deleted Records are kept for 30 days (Operator-configurable), then purged together with their History and unreferenced files. Deleted Apps are kept for the same, single Trash retention setting. The Record Trash of an App in the App Trash keeps its own clock.
- **Queries:**
  - A typed filter AST (and/or/not, eq/ne/lt/lte/gt/gte/contains/in/is-empty, relative dates like "this month") is translated to parameterised SQL. Never raw SQL or filter strings.
  - The server enforces a query budget: page size, filter depth, rows scanned, aggregate groups, response size, and time.
- **Indexes:** expression indexes are created for a bounded set of Fields per Entity, chosen from Fields used in Views, filters and Board/Calendar grouping, and capped per App. They are built asynchronously after an App Spec change. Queries on unindexed Fields still work within the query budget.
- **Limits:** the Operator sets defaults and overrides for App Spec size, Entities per App, Records per App, retained App Spec Versions and hidden data, file size, App count per Builder and request rate. When a quota is reached, further writes are rejected with a clear error; retention promises are never silently broken.

## 11. Security requirements

- Every request derives identity from the session or token. App, role, visibility and Agent Grant checks happen in one shared service layer used by both the web API and MCP. No transport can bypass it.
- A forged App ID, Record ID or file link returns `NOT_FOUND`, with no existence leaks.
- No App Spec content is ever executed or rendered as HTML (§8.1); files are delivered per §8.3.
- Setup, recovery and invite tokens are random, hashed at rest, expiring and single-use.
- Tokens, passwords and Record contents never appear in logs.
- Rate limits on login, setup and recovery, the OAuth endpoints, and MCP tools.

## 12. Architecture and operations

- **Stack:** TypeScript end to end. Login, passkeys and the MCP OAuth server use **Better Auth** (`@better-auth/oauth-provider`, `@better-auth/cimd`, `@better-auth/mcp`, MIT), pinned to exact versions because the plugins are young; `oidc-provider` is the fallback (ADR 0003). A Node.js server hosts the web API, MCP endpoint, OAuth server, SSE, scheduler and static PWA. SQLite. A React PWA. A shared package holds the App Spec schema, validator, filter AST, expression evaluator and policy logic, used by the server and the web app. Concrete libraries (HTTP framework, query builder, OAuth/passkey libraries, MCP SDK version) are chosen and pinned in M1 after verifying current versions and host compatibility.
- **Packaging:** the Boglya application is **one Docker image** with one data volume (database, files, local backups). The supplied compose file adds a **Caddy** container for automatic HTTPS (including wildcard certificates for App subdomains). Operators with an existing reverse proxy can use the Boglya container alone. Configuration uses environment variables, with a documented `.env.example`. Database schema migrations run automatically at startup, after a pre-migration backup.
- **Backups:**
  - A scheduled backup takes a brief write barrier: it pauses file writes and purges, takes a SQLite online-backup snapshot, copies new file blobs, and writes a completion manifest with checksums. Only backups with a complete manifest are usable.
  - Rotation is local. An off-host target is optional, and the docs state that a local backup does not survive loss of the volume.
  - **Restore** invalidates all sessions, Agent connections and refresh tokens. Everyone signs in again and re-connects their Agents.
  - Restore is exercised in CI against a fresh container, including a backup taken during concurrent writes and purges.
- **App export/import:**
  - An Owner exports an App (App Spec Versions, Records, Record History, files) as one archive. The export screen warns that it contains other people's Private Records and history.
  - Import (by a Builder) always creates a **new App owned by the importer**. Memberships, sessions and Agent connections are never imported. People referenced in the archive become non-login **historical identities**, which the importer may map to Circle members for Assignee Fields only. Private Records whose creator isn't mapped stay private and are visible to the new App's Owners only.
  - Import validates the archive: path containment, size and expansion limits, schema validation. It activates atomically.
- **Observability:** structured logs with request IDs; an Operator-only status page (version, backup status, push scheduler health, error counts).

## 13. Templates

A **Template** is an App Spec with no data: no Records, no history, no files, no memberships. Creating an App from a Template copies its App Spec into a new App owned by the creator. The new App is independent: later changes to the Template never reach it. `templates_list` returns both kinds below, marked by source.

### 13.1 Built-in Templates
Built-in Templates ship with Boglya. They are also the acceptance-test Apps:
1. **Shopping List:** item, quantity, store (choice; an item with no store can be bought in any store and is also shown under each store chip), bought (a check), price.
2. **Family Todo:** task, Assignee, due (remindable, not once done), done (a check list: a task is ticked off once, with no status flow), Private Records allowed.
3. **Inventory:** item, category, quantity, Location (Relation), and in M3 a photo (File).
4. **Expense Tracker:** description, unit price, quantity, total = unit price × quantity (Computed Field), date, category; Summary by month and category.
5. **Chore Calendar:** chore, Assignee, day (Calendar, remindable, not once done; a chore added from the Calendar starts on the day it shows), done (a check).

### 13.2 Circle Templates and Template Files
- **Publishing:** an Owner publishes an App as a **Circle Template** from the web app, with a name and description. It appears at once in the Circle's template gallery for every Builder, and in `templates_list`. There is no approval step.
- **Content:** a snapshot of the App's current App Spec Version: active elements only, server ids removed, in the same submission form as the built-in Templates. The server rejects a Template that references a person or a Record (for example a `person` or `relation` default). Settings such as `allowPrivate` are kept.
- **Republishing** the same App replaces the Circle Template with a new version. The gallery offers only the latest one. Apps already created from it do not change.
- **Removing:** the publisher (while still an Owner of the source App) or the Operator removes a Circle Template from the gallery. Apps created from it are unaffected. Deleting the source App does not remove the Circle Template.
- **Template File:** an Owner exports an App's structure, and any Builder exports a gallery Template, as one JSON file: `{"boglyaTemplate": 1, "name", "description", "appSpec"}`. A Builder imports a Template File in the web app. Import validates it like `spec_validate` (dslVersion, schema, the validator rules and size limits) and creates a new App owned by the importer, who may then publish it to their own Circle.
- Agents can list Circle Templates and create Apps from them (`build`). Publishing, removing, exporting and importing are web-only (§7.3).

## 14. Milestones and acceptance

Each milestone is usable on its own. **1.0 = M3 complete.**

### Capability by milestone

| Capability | M1 | M2 | M3 |
|---|---|---|---|
| Setup token, Operator recovery, Circle invites, passkey/password, account recovery, Operator admin | ✓ | | |
| OAuth server and MCP transport; compatibility matrix frozen first | ✓ | | |
| Tools: `apps_list`, `apps_describe`, `records_query` (no aggregates), `records_get`, `records_create`, `records_update`, `records_set_visibility`, `records_delete`, `records_restore`, `templates_list`, `spec_validate`, `app_create`, `app_update_spec`, `app_spec_versions`, `app_spec_restore` | ✓ | | |
| Basic Fields, Assignee Field, App Spec Versions, all §6.4 rules including `CONFLICT` | ✓ | | |
| List, Table, Detail, Form Views; sharing and roles; Private Records | ✓ | | |
| Record History **capture** (same transaction) and Record Trash with restore | ✓ | | |
| Live updates (SSE invalidations), `/a/<slug>` URLs, backups and restore, EN and HU | ✓ | | |
| Relations (pulled forward on 2026-11-05) | ✓ | | |
| App Trash and App deletion (pulled forward on 2026-11-12) | ✓ | | |
| Computed Fields, aggregation, Summary/Board/Calendar Views | | ✓ | |
| Record History UI, `record_history` tool, Field-value restore | | ✓ | |
| Circle Templates, Template File export/import (§13.2) | | ✓ | |
| Files and thumbnails, web push, App subdomains, offline read cache, App export/import | | | ✓ |

### M1 — Core
Starts with the OAuth/MCP compatibility spike (§7.1) and the storage benchmark (§10, §15), then builds one complete template end to end (Shopping List) before generalising the Runtime. Templates: Shopping List, and Family Todo without Board and Reminders.

Acceptance:
- Fresh install from the compose example on a Linux VPS with valid HTTPS. The setup token creates the Operator. `boglya recover-operator` works.
- claude.ai, Claude Code and ChatGPT each connect over OAuth, create the Shopping List from a template by conversation, and add, query and complete items. Changes appear live in the open web app.
- Revoking an Agent connection blocks its next call. Removing a person closes their open live-update stream and blocks their tokens.
- The M1 rows of the role matrix (§5.2) and the Agent Grant limits pass black-box tests over both HTTP and MCP, including direct calls that bypass the UI.
- **Other people's** Private Records are invisible to Editors, Contributors and Viewers in lists, queries, errors and live updates. Owners see them but cannot edit them.
- Forged App and Record IDs return `NOT_FOUND`.
- §6.4: add, rename and remove a Field, plus a storage-type change. Then: convert number→text, write "a few", restore the numeric version, restore the text version again. All values come back intact.
- Two concurrent `app_update_spec` calls on the same App Spec Version: one succeeds, the other gets `CONFLICT`.
- Two concurrent updates to different Fields of one Record both survive. A retried `records_create` with the same idempotency key creates one Record.
- A backup restored into a fresh container is complete, and it invalidates old sessions and Agent connections.

### M2 — Richer data and Views
Templates: Inventory (without photo), Expense Tracker, Chore Calendar.

Acceptance:
- "How much did we spend in October?" returns the correct server-side sum, including on Computed Fields.
- Deleting a Location clears Item links. Restoring it re-links only the Items not changed meanwhile.
- "Who removed the milk?" is answered from Record History. A Record that was Private and then Shared shows no private-period History to others.
- The full role matrix, including App deletion and purge, passes.
- An Owner publishes the Expense Tracker as a Circle Template. Another Builder creates an App from it, both in the web app and through an Agent. The new App has no Records. A Template File exported here imports into a second deployment as a new App.

### M3 — Files, push, subdomains, offline → 1.0
Inventory gains its photo Field.

Acceptance:
- A Reminder fires at the right App-timezone time to the Assignee's device, once, after a server restart in between.
- A Private Record's file is not downloadable by a Contributor. An uploaded SVG or HTML file is downloaded, never rendered.
- An App installs as a separate icon on Android and desktop from its `/a/<slug>/` pages, with its own name, icon and accent colour, and opens into that App.
- The cached list is readable in airplane mode, and writes are clearly blocked. After revocation, the cache is cleared on the next online open.
- An App exported from one deployment imports into another as a new App, with no memberships carried over.

### Release-wide non-functional targets (reference VPS: 2 vCPU / 4 GiB)
- p95 < 300 ms for single-Record reads and writes, and for indexed queries on Apps with ≤ 10k Records, under the benchmark workload (§15).
- PWA interactive in < 3 s on a mid-range phone.
- 20 concurrent active people without errors.
- Zero cross-visibility leaks in adversarial tests.

## 15. Open items to verify at the start of M1
- **OAuth compatibility: done (2026-11-05).** Better Auth passed live against claude.ai, Claude Code and ChatGPT. ChatGPT never requests `offline_access`, so the server adds it to every authorization request. All three hosts speak MCP 2026-07-28, but claude.ai still probes with 2025-11-25, so legacy requests stay accepted.
- **Passkey library** and its fallback behaviour on older browsers.
- **Per-App PWA** install and web push behaviour on iOS and Android; document the limits found. Path-scoped install shipped (2026-11-12), and Boglya's own scope moved to `/home/` so that it no longer overlaps an App's; what is still open (which window opens a link or a notification when both are installed, push in an installed App on iOS) is in [docs/install.md](./docs/install.md) and still needs testing on devices.
- **Storage benchmark:** 50 Apps, 10k Records in the largest, concurrent writes, Record History growth, indexed and unindexed filters and aggregates. Confirm the §14 targets or adjust index and budget defaults. **Result (M1, 2026-11-05):** targets confirmed with more than 100x margin (p95 under 1 ms for reads, writes, Record history reads and indexed filters; about 3 ms unindexed at 10k Records). Concurrent writers need `synchronous=NORMAL` in WAL mode (p95 1,038 ms with `FULL`, 0.04 ms with `NORMAL`, update plus history event per write). Re-run through the query engine (`queryRecords`, page of 50): p95 0.58 ms indexed, 3.5 ms unindexed.
