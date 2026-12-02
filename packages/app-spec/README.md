# App Spec (normative specimen)

This is the contract for an App Spec and its Brief. [`schema/app-spec.schema.json`](./schema/app-spec.schema.json) and [`schema/brief.schema.json`](./schema/brief.schema.json) define the **structure**. This file defines the **rules the validator enforces on top of them**. [`recipes/`](./recipes/) holds the Recipes and [`templates/`](./templates/) the built-in Templates: complete, valid App Specs with their Briefs. Terms are as in [CONTEXT.md](../../CONTEXT.md). The reasons are in ADR 0004, 0005, 0007 and 0008 ([`docs/adr/`](../../docs/adr/)).

There is one App Spec version: `"dslVersion": "2"`. Any other value is rejected with one message, before anything else is checked.

## 1. The parts of an App Spec

- **Entities** with their **Fields** (§3), among them the derived `computed` and `rollup` Fields (§3.3).
- A View has no type and no Entity. It is a list of **Blocks** from a fixed catalog (§5), with optional **View Variables** (§4).
- A Record's detail and form belong to its Entity (`detail`, `form`). They are not Views and not navigation destinations.
- An Entity declares **Actions** (§8). A **Control** (§9) shows a state and runs Actions. A yes/no Field is a switch wherever it is editable; it becomes a check only through a Control.
- **Expressions** (§6) and **filters** (§7) are data, never code.
- **Conditional presentation**: `visibleWhen` and `emphasis` (§5.3). "Overdue" is an `emphasis` rule.
- Appearance: `icon`, `accentColor` and `theme` (§3.1).
- The **Brief** travels next to the App Spec (§11). It is never part of it.

The closed-set principle holds everywhere: every name an App Spec can use comes from a list in the schema. There is no property that carries code, CSS, HTML, a colour value or coordinates. Text (`label`, `text`, `description`) is shown as plain text and never interpreted. Explicit contact Field formats link validated contact values only.

## 2. Identity: `id` and `key`

Every Entity, Field, choice option, View and Action has two identifiers:

| | `id` | `key` |
|---|---|---|
| Who sets it | Server, on creation | Agent or person |
| Form | `e_…`, `f_…`, `o_…`, `v_…`, `a_…` (opaque) | `^[a-z][a-z0-9_]{0,39}$` |
| Changes | Never; never reused within an App | May be renamed |
| Unique among | Everything ever created in the App | Active siblings only |
| Used for | Storage (Record values are keyed by Field `id`), Record History, matching | Agent tool inputs and outputs, filters, references inside the App Spec |

- **Submitting:** new elements omit `id`. Existing elements should carry the `id` that `apps_describe` returned.
- **Matching an element against the current App Spec Version:** by `id` if one is given; else by `key` among active elements; else the element is new. An unknown `id` is a `VALIDATION_ERROR`.
- **Renaming a Key:** submit the element with its `id` and a new `key`.
- **Removing:** leave the element out of the submission. It becomes hidden, and its `key` is free for reuse by a *different* element, which gets a new `id`.
- Agent tools take and return Record values by Field `key`. The server maps Keys to ids. References stay Keys in stored App Spec Versions; each version is self-consistent because Keys are unique among its active elements.

| Element | `id` | Matched among |
|---|---|---|
| Entity | `e_…` | the App |
| Field | `f_…` | its Entity |
| choice option | `o_…` | its Field |
| View | `v_…` | the App |
| Action | `a_…` | its Entity |

- An Action is matched like every other element: by `id` if one is given; else by `key` among the active Actions of its Entity; else it is new. A removed Action's `key` is free for a different Action, which gets a new `id`. Record History stores the Action `id`.
- **Blocks and View Variables have no `id`.** They are positional parts of their View: a Block is addressed by the View's Key and its JSON Pointer (`/views/2/blocks/1`, `/views/2/blocks/1/blocks/0` inside a section), a View Variable by the View's Key and its `name`. Changing, moving or removing them is a change to the View and is not listed in the change summary. Nothing is stored by Block or variable identity (a variable's value lives in the URL), so they need none.
- Changing a Field's `type` never converts in place. The server creates a new Field (new `id`, same `key`, values converted where possible) and hides the old one; this holds also to and from `computed` and `rollup`, which store nothing. Adding or removing options does not change the type, and changing a derived Field's `expression` or `resultType` does not either.
- An update must state the App Spec Version it is based on. A stale base fails with `CONFLICT`.
- References inside a submission use **Keys**: `titleField`, `assigneeField`, `target`, `from`, `via`, `dateField`, `groupBy`, `entity`, `field`, `fields`, `leading`, `supporting`, `trailing`, `detail`, `form`, Action Keys in `on` and `swipe`, Entity Keys in steps, View Keys in `navigate`, and Field keys in `values`. Variable names are not Keys of elements but follow the same pattern.
- The change summary uses the paths `entity`, `entity.field`, `entity.field.option`, `view:key` and `action:entity.key`.

Rule: Keys are unique among active siblings: Entities in the App, Fields in an Entity, options in a Field, Views in the App, Actions in an Entity, and View Variable names in a View.

## 3. App and Entities

### 3.1 App

`dslVersion` is `"2"`. `name` is required. `description`, `icon` (a platform icon name; an unknown one is shown as a letter tile), `accentColor` (one of nine colour names), `timezone` (an IANA name; left out, the App takes the timezone of its deployment) and `reminderTime` (`HH:MM`, when date-only Reminders fire; default 09:00) are optional.

`theme` holds four optional tokens. `accentColor` tints only App-scoped elements (the App icon, tone chips, choice selects); the person's own theme sets the colour scheme.

| Token | Values (default first) |
|---|---|
| `density` | `comfortable`, `compact` |
| `shape` | `round`, `soft`, `square` |
| `mode` | `auto`, `light`, `dark` |
| `rows` | `list`, `divided`, `cards` |

`views` may be left out; the Runtime then derives the Views (§14). If it is given it holds at least one View. Array order is the navigation order.

`navigation` is optional: `"menu"` (the default when absent) or `"tabs"` sets the phone/narrow-window View navigation. Wide screens always keep the sidebar. People can override it per App on their device in Settings → General, without changing the Spec or anyone else’s preference. Agents choose tabs for 2–4 Views switched between daily; choose menu for one View or more than four. This choice adds no Brief question. Tabs contain View labels only; management destinations stay in a separate header menu.

### 3.2 Entity

An Entity has a `key`, a `label`, `titleField` and `fields`, and optionally `description`, `allowPrivate` (a Record may be private to its creator), `assigneeField`, `detail`, `form`, `actions` and `assert`.

| Field `type` | Own properties |
|---|---|
| `text` | `format`: `email`, `phone`, `url`; `maxLength`, `suggestions`, `default` |
| `longText` | `maxLength` |
| `number` | `integer`, `min`, `max`, `unit`, `default`; `display`: `rating` |
| `decimal` | `scale`, `min`, `max`, `currency`, `unit`, `default` (decimals are strings) |
| `boolean` | `default` |
| `date` | `defaultToday`, `remind` (§3.4) |
| `dateTime` | `time`: `"optional"` (absent: time required); `defaultNow`, `remind` (§3.4) |
| `choice`, `multiChoice` | `options` (each `key`, `label`, optional `color`), `default` |
| `person` | `defaultCurrentPerson` |
| `relation` | `target`: an Entity Key |
| `file` | `accept`, `maxFiles` |
| `computed` | `resultType`, `integer`, `scale`, `currency`, `unit`, `expression` (§3.3) |
| `rollup` | `resultType`, `scale`, `currency`, `unit`, `expression` (§3.3) |

Every Field has `key` and `label`, and may have `description` and `required` (never on a derived Field). The values a Field takes are in §3.5.

1. `titleField` names a `text`, `choice` or `date` Field, or a `computed` Field with `resultType: text`.
2. `assigneeField` names a `person` Field. A Relation `target` names an Entity of the App. `default` values fit their Field.
3. `detail` and `form` give the Field order of the Record's detail and form. Each has **either** `fields` (one list) **or** `groups` (up to 8 lists, each with a `label`), never both and never neither. Left out, the Runtime decides (§14).
4. Every Field named in a `detail` or `form` is a Field of the Entity and appears at most once in it.
5. A `detail` holds **Field references** (§5.2), so a Field there may carry `visibleWhen` and `emphasis`. A `form` holds plain Field keys.
6. A `form` cannot hold a `computed` or `rollup` Field, and must hold every `required` Field that has no default (`default`, `defaultToday`, `defaultNow`, `defaultCurrentPerson`), unless every declared creation destination for this Entity supplies it in `create.values` (§5.2). A form that leaves one out could never save a Record.
7. An Entity has at most 20 Actions.

### Contact formats and ratings

A text Field may set `format: "email" | "phone" | "url"`. The value is still text: no migration, network lookup, inferred country, trimming or rewriting. Writes (including defaults, HTTP, MCP and Actions) share the same validator. Email requires a nonempty local part and a dotted domain with Unicode letter/digit or hyphen labels; whitespace, controls and address-list/header delimiters are rejected. Phone allows 3–20 ASCII digits, ASCII spaces, `-`, `(`, `)`, and an optional leading `+`. URL requires an explicit `http://` or `https://` scheme, a host, and no whitespace, controls or login credentials. These are shape checks, not proof of deliverability or ownership.

The Runtime links valid values in rows, tables and detail with `mailto:`, `tel:` or an HTTP(S) anchor. Phone separators are removed only from the link target. URLs display host/path (up to 60 characters), omit query/fragment from the caption, retain the full target in the title, and open a new tab with `rel="noopener noreferrer"`. A Record title remains its navigation link; a separate contact icon beside a contact title opens its contact target without nesting anchors. Form and quick-add inputs use email/tel/url types, input modes and autocomplete. Shared validation supplies translated errors rather than browser-specific validation messages.

A rating is `{ "type": "number", "display": "rating", "integer": true, "min": 1, "max": 5 }`, with no unit. Only this five-star scale is supported. There is no implicit zero or default: empty means unrated, and an optional rating can be cleared in the form. Plain Field references show read-only stars. Forms offer a labelled radio group with one tab stop, arrow keys, Home/End and labels such as "3 of 5". To edit directly in a row or selected-record Block, explicitly declare `{ "control": "rating", "field": "rating" }` (§9). Viewers and Records the reader cannot edit show read-only stars.

Adding a format or rating display preserves existing values under the usual grandfathering rules. Unrelated edits remain possible; replacements must pass current rules. Invalid legacy contacts stay plain text, and out-of-range legacy ratings remain their original number rather than being clamped into stars.

### 3.3 Rollup Field

```json
{ "key": "week_count", "label": "This week", "type": "rollup", "resultType": "number",
  "expression": { "agg": "count", "from": "entry", "via": "habit",
                  "where": { "field": "day", "op": "eq", "value": { "relative": "thisWeek" } } } }
```

1. `resultType` is `number`, `decimal`, `boolean` or `date`, and must be the type the expression produces (number and decimal fit each other). A `decimal` result must set `scale`. Computed results additionally support `text`; decimal expressions cannot be declared as number (that would lose precision). A numeric expression can become a decimal using exact millionths. `integer: true` on a number Computed result makes a fractional result empty.
2. The expression contains at least one `agg` or `streak`. It may combine several with functions and with Fields of its own Record (`count > target`).
3. A `computed` Field reads only its own stored Fields, other Computed Fields, literals and `app.<key>` App Settings. No `agg`, `streak`, Rollup Field, Relation, Record identity, `me` or `view.*`: its value is independent of the reader. Dependencies must be acyclic. Use a Rollup when another Record contributes to the answer.
4. Neither kind may read `view.*`: Agents read Fields outside any View. Both may use `today` (variable or function) and `now` (function). One request clock and the reader-independent App timezone govern display, filters, sorts and aggregates; dates advance by calendar days, including across DST. Rollups may also use `me` and remain per-reader.
5. Derived Fields must not depend on themselves, directly or through another Entity (§10 for the chain depth).
6. A Rollup Field supports Block and `records_query` filters, sorts, aggregates and grouping over a complete bounded set (§7). No Action step reads or writes it (§8).

### Entity assertions

`assert: [{ "when": { "fn": "gte", "args": [{ "field": "end" }, { "field": "start" }] }, "message": "To must be on or after From." }]` requires the resulting Record to satisfy each boolean expression. At most 20 assertions; each uses the same bounds and same-record restrictions as a Computed Field. `true` passes; false or empty fails. For optional values, declare an explicit `isEmpty` guard if absence should pass. Messages are plain text authored in the Spec's language (English or Hungarian), never platform translations.

Creation checks every assertion after defaults and normalization. An update checks assertions whose stored dependencies it touches, expanding Computed dependencies; an assertion with no stored dependencies is checked on every update. An explicit write of the same value still touches that Field. New or changed assertions, Spec expressions and App Settings do not rewrite or invalidate existing Records: unrelated edits, visibility changes and Trash/restore preserve them. Editing a referenced Field requires the resulting Record to pass. Every Action step uses these same write checks; one failure rolls back all steps. Put related changes in one update step. Undo also checks assertions.

HTTP and MCP return `VALIDATION_ERROR` with `details.assertions: [{index, fields, message}]`; `fields` are expanded stored dependencies. The web form puts single-Field messages beside that input, all others at form level (including dependencies absent from the form). Assertions grant no read or write permission.

### 3.3a Number display metadata

A `number` Field (including `integer: true`) may set `unit`. A `decimal` Field may set either `currency` (an uppercase ISO 4217 code) or `unit` (a nonempty suffix, at most 16 characters). A numeric `computed` or `rollup` result may set either too. They cannot be combined; text, boolean and date results cannot carry them. A direct `count` result has neither.

Without explicit metadata, a derived numeric Field inherits currency/unit from a direct `{ "field": key }` reference, or from the Field of a direct `sum`, `min`, `max` or `avg`. This follows chains of derived Fields. Arithmetic and other combined expressions do not inherit: declare their result's currency/unit explicitly. Explicit metadata replaces inherited metadata; the result keeps its own declared scale. `fieldDisplay` and `expressionDisplay` implement this rule without changing the stored Spec. `expandDefaults` includes inherited currency/unit on its copy of the derived Fields and lists their property paths in `derived`.

The Runtime shares one exact locale formatter across numeric Field values and number Blocks. It uses the UI language's grouping, decimal separators and currency symbols/placement (`9700.00` EUR: `€9,700.00` in English, `9 700,00 €` in Hungarian). Decimal strings never pass through a float. Scale is the minimum number of places; extra precision returned by a Computed expression or an aggregate remains visible. Computed values are never truncated to their display scale; division and multiplication use exact millionths rounded half away from zero, and overflow/division by zero stay empty. Units are plain suffixes, without conversion or translation.

### 3.4 Remindable dates

```json
{ "key": "due", "label": "Due", "type": "date",
  "remind": { "before": "P1D", "unless": { "field": "done", "op": "eq", "value": true } } }
```

A `date` or `dateTime` Field with `remind` is remindable: a Reminder is sent `before` its value (an ISO 8601 duration of days, hours and minutes; `P0D` is at the time) to the Record's Assignee, else to its creator. A `date` Field Reminder fires at the App's `reminderTime`. A date-only value of a `dateTime` Field sends no Reminder; giving it a time enables its Reminder, subject to `unless`.

1. `unless` is optional. It is a filter (§7) over the Record the date belongs to, and **no Reminder is sent while it holds**: `unless` the task is done, the chore is ticked, the order is cancelled. Without it a Reminder is sent whatever else the Record says.
2. `unless` is decided when the Record is written, with nobody reading. So a condition in it names a stored Field of the same Entity (not `computed`, `rollup`, `relation` or `file`, and no special field such as `$createdBy`), and its value is a literal or a typed App Setting reference (`{"var":"app.<key>"}`); no `{"relative": ...}`, `{"currentPerson": true}`, `{"var":"view.<name>"}`, today/me variables or `{"this": ...}`. Setting value changes reconcile Reminders too. The operators are those of §7.
3. A change to the Record that makes `unless` hold cancels its pending Reminders; a change that ends it schedules them again, if their time has not passed.

### 3.5 Values

| Field type | Stored or transferred value |
|---|---|
| `text`, `longText` | string. The empty string is normalised to absent |
| `number` | JSON number; `integer: true` rejects fractions |
| `decimal` | string `^-?\d{1,15}(\.\d{1,scale})?$`, normalised to exactly `scale` decimal places |
| `boolean` | `true` or `false` |
| `date` | `YYYY-MM-DD` |
| `dateTime` | RFC 3339 with offset, stored as UTC; fractional seconds retain all digits, with trailing zeros removed (an all-zero fraction is omitted). With `time: "optional"`, also `YYYY-MM-DD`: all day on that date in the App timezone, returned unchanged by API/MCP. |
| `choice` | option key on input; option id in storage |
| `multiChoice` | array of option keys (unique) |
| `person` | person id (from the members list of `apps_describe`) |
| `relation` | Record id in the target Entity |
| `file` | read-only array of file metadata. Uploads only through the web app |
| `computed`, `rollup` | read-only; never accepted on input |

A date-only `dateTime` value compares, sorts, filters and participates in computed expressions and aggregates as the start of its day in the App timezone (local midnight, respecting DST). Calendar and agenda rows show it as all-day, before timed rows, without a time label. Adding `time: "optional"` leaves existing values unchanged. Removing it reports existing date-only values as `unconverted` and retains them as grandfathered values; no time is invented. A plain date remains invalid input to a dateTime Field without this option.

- **Absent equals empty.** There is no separate `null`: a Field with no value is absent, and setting `null` in an update clears it.
- `required` applies to creating a Record and to Fields being changed. Existing non-conforming values are grandfathered.
- `default` values fit their Field: within `min` and `max`, an existing option key, and so on.

## 4. Views and View Variables

A View has a `key`, a `label`, optional `variables` (at most 4) and `blocks` (at least one).

A View Variable is a named piece of View state. Its value lives in the URL. The Runtime shows the selector of each variable at the top of the View, in declaration order.

| `type` | Properties | Selector | Value | Starts as |
|---|---|---|---|---|
| `day` | `default`: `today`, `yesterday` or `tomorrow`. `selector`: `strip` (recent days) or `picker`. `min`, `max`: a relative date | strip or date picker | one day | `default`, else today |
| `period` | `unit`: `week`, `month` or `year` (required) | previous/next stepper | a range of days | the current period |
| `person` | none | member picker | one person | the current person |
| `option` | `entity`, `field`: a choice Field. `orEmpty` (optional) | chips | one option of that Field | empty |
| `record` | `entity`, optional `selectFirst` | none: a data Block sets it (`select`) | one Record of that Entity | empty, or first visible Record with `selectFirst: true` |
| `text` | none | search box | text | empty |

1. Variable names are unique in the View.
2. `min` and `max` of a `day` variable take any relative date except `past` and `future`. `min` is the first day of that relative date and `max` its last (`"max": "today"` forbids the future; `"min": "thisMonth"` starts at the first of the month). The Runtime clamps `default` into the bounds.
3. An `option` variable names an Entity of the App and a `choice` Field of it. A `record` variable names an Entity of the App.
   With `"orEmpty": true`, while an option is chosen an `eq` condition on the variable also matches Records whose Field is empty: with the Lidl chip chosen, a shopping list shows the Lidl items and the items for any store (no store set). Other operators, and an unset variable, are unchanged (§7 rule 6).
4. A `record` variable must be set by at least one data Block of the View that names it in `select`.
   With `selectFirst: true`, an omitted value selects the first visible Record from the first selecting Block, using that Block's filter and sort (ordinary query tie-breaks apply). The Runtime pins it in the URL. Explicit empty (`name=` in the URL; null or empty string in a query) stays empty, and an unavailable selected Record reads as empty without selecting a replacement.
5. Every declared variable must be read by something in the View: a filter, `create.values`, a Control, conditional presentation, an Action a Control triggers, or the `record` of a control Block. A selector that changes nothing is an issue. (`select` sets a variable; it does not read it.)
6. A `view.*` variable is readable only inside the View that declares it, and by Actions through `needs` (§8).
7. A `period` variable is a range, not one value. It can be used only as a filter value on a `date` or `dateTime` Field, where it behaves as a `{"relative": ...}` range does.
   A filter value `{"var": "view.month", "offset": -1}` selects the preceding period using the declared `week`/`month`/`year` unit, including for historical selections. Weeks start on Monday; bounds are App-local days with the end excluded. Only `-1` is allowed, only on a declared period View Variable in a compatible filter. App Settings, expressions and Action needs do not support offsets. If a variable is used with an offset anywhere in its View, supplied ranges must be one complete aligned calendar period; misalignment and date underflow/overflow return `VALIDATION_ERROR`. Variables used only without offsets still accept arbitrary ranges. A metric's `compare.filter` replaces the entire Block filter, so repeat all person/parent/selection conditions explicitly.

Every View Variable may set `label`: a short visible caption above its selector, including a day selector inside a calendar. Without it the Runtime uses the option Field's label, the selected Record's Entity label, or a translated Day/Week/Month/Year/Person/Search label. Variable names are never used as display labels. A `record` variable is selected by its data Block; it does not add a separate selector.

## 5. Blocks

### 5.1 Catalog

Every Block has a `type` and may have `width`, `visibleWhen` and `emphasis` (§5.3). `width` is `full` (default), `half` or `third`. Consecutive Blocks whose widths fit form a row on a wide screen and stack on a phone.

| `type` | Purpose | Own properties | Runtime |
|---|---|---|---|
| `list`, `cards` | Records of one Entity | the data Block properties (§5.2) | slice 2 |
| `table` | Records compared by columns, labelled cards on phones | data Block properties; `totals` (§5.2) | slice 2 |
| `board` | Records grouped into columns by a choice Field; dragging a card writes that Field | data Block properties, `groupBy` (required), `sum` | slice 2 |
| `calendar` | Records by a date Field | data Block properties, `dateField` (required); `day`, `mode`, `agendaDays` | slice 2 |
| `heading` | A title | `text` (required, at most 80 characters) | slice 2 |
| `text` | A paragraph of plain text | `text` (required, at most 1000 characters) | slice 2 |
| `section` | Groups Blocks under a title | `label`, `blocks` (1 to 12; required) | slice 2 |
| `control` | A stand-alone Control (§9) | the Control's properties, `entity` (required), `record` | slice 2 |
| `metric` | One number from an aggregate over the Records of an Entity | `label`, `entity`, `value` (required); `filter`, `compare` | slice 3 |
| `chart` | A bar, line or pie chart from a grouped aggregate | `chart`, `entity`, `value`, `groupBy` (required); `label`, `filter` | slice 3 |
| `heatmap` | A count of Records per day | `entity`, `dateField` (required); `label`, `filter`, `weeks` | slice 3 |

1. A Block's `entity` names an Entity of the App.
2. A section cannot contain another section.
3. A View holds at most 24 Blocks, counting the Blocks inside its sections.
4. `board` `groupBy` names a `choice` Field. Counts cover the full visible filtered query, regardless of the loaded page; optional `sum` names a stored number/decimal Field to total per column with its display metadata. `calendar` and `heatmap` `dateField` name a `date` or `dateTime` Field.
   A `calendar` `day` names a `day` View Variable of the View. The calendar then shows that variable's day: its value is in the URL, it starts as §4 says, its `min` and `max` bound the strip, and every other Block, Control and Action of the View can read it (a count of the chosen day's chores next to the calendar). The calendar shows the selector, so the View does not show it again at the top, and the calendar counts as reading the variable (§4 rule 5). Without `day` the day the calendar shows is the person's, kept in the tab, and nothing else can read it.
   `mode` is `day` (default) or `agenda`; `agendaDays` is 1–90 (default 14). An agenda starts today, pages through a separate date range, orders Records by the date Field and groups only nonempty days. Selecting a day updates `day` and the creation day, without moving the agenda range. Day-strip and month-picker markers are one bounded server grouped count, under reader visibility and the Block filter, independent of loaded Records. Create carries the selected day; a dateTime form asks for a local time in the App timezone (optional with `time: "optional"`), rejects nonexistent DST times and asks which occurrence of a repeated hour is intended.
5. `metric` and `chart` `value` is `{ "agg", "field" }`. `count` takes no `field`. `sum` and `avg` need a `number`, `decimal` or numeric Computed/Rollup Field; `min` and `max` also accept date/dateTime results. Rollup aggregates use the bounded query in §7.
6. `metric` `compare` is `{ "label", "filter" }`: the same aggregate under another filter, shown as the reference value (this month against `{"relative": "lastMonth"}`). It replaces the whole filter: repeat the person and selection conditions in `compare.filter`. The validator advises when one is dropped; it never rewrites a filter.
7. `chart` `groupBy.field` names a `choice`, `boolean`, `person`, `relation`, `date` or `dateTime` Field, or any Computed/Rollup Field (numeric keys are canonical strings). `bucket` (`day`, `week`, `month`, `year`) is required on `date` and `dateTime` Fields and not allowed on the others.
8. `heatmap` shows the last `weeks` weeks (4 to 53, default 26), ending with the current week.
9. A `control` Block with `record` works on the Record a `record` variable holds; the variable must be one of this View with the Block's Entity. Without `record` the Control has no Record (§9 rule 7).

Bars retain signed values above/below a zero line. A pie with any negative, zero or missing value keeps its values in the legend/table, explains why the drawing is unavailable, and suggests bars. Truncated charts report the number of omitted groups. Time charts include empty buckets between the first and last observed buckets only: count and sum use zero, while avg/min/max use null gaps. No observations means no invented timeline. The latest 100 buckets are retained when the span exceeds the group bound.

Mounted Blocks query again at midnight in the App timezone, and on visibility change after crossing a day boundary. Explicit View Variable selections remain selected; defaults and relative filters use the new day.

Every list, table or cards Block with `refine: true` also offers Runtime “Search titles”, independently of the filter Sheet. This literal, accent- and Unicode case-insensitive substring matches the single title Field (stored/Computed text, displayed current/historical choice label, canonical date, or Record-ID fallback), before paging and full-query totals. Declared text-variable conditions stay additional conditions; ordinary `contains` is unchanged. Search is request/URL state only: up to 100 Unicode code points, trimmed, in `search.<Block numbers>` alongside the unchanged `refine.<numbers>`. It debounces 250 ms, Enter flushes, and stale queries cancel. Reload/Back and Record origins retain it; clearing search alone keeps filters/sort, while Reset clears both.

### 5.2 Data Blocks and row parts

`list`, `cards`, `table`, `board` and `calendar` share these properties. Tables right-align stored, Computed and Rollup numeric columns, including row parts:

**Table totals.** Only a `table` may declare `totals`, an explicit map (1–30 entries) from displayed numeric Field Keys to `sum`, `avg`, `min`, `max` or `count`. Example: `{"type":"table","entity":"expense","fields":["amount","hours"],"totals":{"amount":"sum","hours":"avg"}}`. Each key must name a number/decimal Field or a Computed/Rollup Field with that result type, shown in `fields`, a Field row part or the Runtime's default columns. There is no `totals: true`: authors choose which columns to aggregate and how.

Every total covers the **full** live query under reader visibility, the bound Block filter and the person's refinement (including dropped conditions); sort, page size and cursor do not restrict it. Row/Field conditional presentation does not filter Records. Empty values are ignored: `count` counts nonempty column values (including zero), without currency/unit, unlike a metric's Record count. Empty `sum`/`count` is zero; empty `avg`/`min`/`max` is null. Other operations carry the Field's effective scale/currency/unit, including inheritance and App Settings; exact decimal arithmetic and average rounding match §6.3. Each operation is labelled in the footer, with an accessible “Total” row caption; phones show a compact summary. Neither is sticky. Totals remain visible on empty tables.

Rollup totals, including `count`, use §7's complete bounded derived query: at most 500 visible parent candidates after safe restrictions, before derived predicates. All totals and the page share one snapshot, request clock and EvaluationBudget. A limit/budget failure fails the whole Block with narrowing guidance; it never returns a partial or fabricated zero. Multiple columns currently reuse the aggregate engine separately, so their repeated reads share the same budget.

`dates` is `relative` (default for date Fields in rows) or `absolute`. Relative dates say Today, Yesterday, in 3 days, or 3 days ago in the UI language; the absolute date is still in the title and screen-reader text. Detail and dateTime values stay absolute. Optional `overdue` names a date Field whose past relative values say 3 days late. Set it only for a deadline on a Block restricted to unfinished Records; a past observation or a red row alone never implies lateness.

| Property | Meaning |
|---|---|
| `entity` | Required. The Entity whose Records the Block shows |
| `label` | Optional title above the Block |
| `filter`, `sort` | Which Records the Block shows (§7) and in which order (rule 4) |
| `fields` | The Fields shown for each Record: columns of a table, lines of a card, the line under the title in a list |
| `leading` | One row part before the Record's content (the first column of a table) |
| `supporting` | Up to 4 row parts under the content (further columns of a table) |
| `trailing` | One row part at the end of the row |
| `swipe` | `list` and `calendar` day/agenda rows only: labelled Actions revealed at logical `start` or `end` (§5.2 below) |
| `rowEmphasis` | Emphasis of the whole row, evaluated per Record (§5.3) |
| `create` | `true` or `{ "values": { field: literalOrVariable }, "primary"?: boolean, "label"?: string }` opens the Entity's form. Default `false` |
| `quickAdd` | `true` offers a one-line add that fills the title Field. Default `false` |
| `select` | Name of a `record` variable. Selecting a row sets it instead of opening the Record's detail |
| `refine` | `list`, `cards` and `table` only. `true` shows the person a "Filter and sort" control for this Block. Default `false` |

A **Field reference** is a Field key (`"streak"`) or an object `{ "field": key, "editable"?, "visibleWhen"?, "emphasis"? }`. A **row part** is a Field reference or a Control (§9).

**One-Field editing.** In `fields`, `leading`, `supporting` and `trailing` of all five data Blocks, `editable: true` opts a stored text, number, decimal, choice, date or dateTime Field into a small edit button and a one-Field Sheet with Save/Cancel. Empty values offer “Set [Field]”; title editing sits beside navigation/selection. Hidden references and Records the reader cannot edit have no edit affordance. Boolean Fields use Controls; derived and other unsupported types reject `true`. Entity detail layouts explicitly reject `editable: true`. Authored strings stay read-only. Saves guard the opened Field value, retain drafts on conflict for “Keep mine / Use theirs”, and preserve validation, optional-time dates in the App timezone, Undo, focus and “left this View” feedback. No-op and Cancel write nothing; Cancel discards immediately. A change of App Spec or role closes the Sheet. Editable references count as Field activities in the Brief and as View operations. See ADR 0007.

1. Every Field named in `fields` or as a row part is a Field of the Block's Entity.
2. A Field appears at most once per row, counting `fields` and the row parts together.
3. The title Field is always shown and need not be listed. When a Block has no `fields` and no row parts, the Runtime chooses the Fields (§14); when it has row parts but no `fields`, it shows the title and the row parts only.
4. `sort` has at most 3 keys. A key is a Field of the Entity, `$createdAt` or `$updatedAt`. It cannot be a Relation (cursors carry raw sort values). Rollup sorts use the bounded per-reader query in §7.
5. `select` names a `record` variable of this View whose `entity` is the Block's Entity.
6. `quickAdd` needs a `text` title Field, and every other `required` Field of the Entity must have a default or be supplied by this Block's `create.values`.
7. **`refine`.** With `"refine": true` a person can filter and sort the Block for themselves; nothing they choose is stored in the App Spec, and it changes nothing for anyone else. They filter by the Entity's `choice`, `boolean`, `person`, `date`, `dateTime` and stored Relation Fields, including Computed and Rollup boolean/date results, and sort by stored, Computed or Rollup `text`, `number`, `decimal`, `date`, `dateTime`, `choice` and `boolean` results, `$createdAt` or `$updatedAt` (never a Relation). The Block's own `filter` is where they start: a single top-level `eq` condition the control can show is chosen, and they can change it or turn it off ("All", or "Any" for Relations); every other condition always applies and is shown as a note. Relation choices use the authorized searchable, paged chooser without creation or automatic selection: Any, one Record, or Empty for an optional Field (`isEmpty`, so a hidden live target is still set, while a trashed target is empty). A literal Relation `eq` is replaceable; variable-driven, nested or complex conditions stay fixed. Only validated Record IDs go into URL state; authorized reads resolve captions and hide cached titles during pending or failed checks. An inaccessible or deleted selection remains "Unavailable selection" and matches nothing. "Reset" returns to the Block's own `filter` and `sort`; totals cover all filtered pages. So a Block filter is presentation, never access control: only Record privacy decides what a person may see. Leave `refine` out (or `false`) for a Block that should stay exactly as written, such as the list a person ticks through every day; set it on a Block a person browses, above all a `table`. `board` and `calendar` do not take `refine`.

### Swipe row actions

Only `list` and `calendar` (day and agenda rows) accept optional `swipe`:

```json
"swipe": {
  "start": [{ "action": "finish", "icon": "square-check", "tone": "success", "full": true }],
  "end": [{ "action": "remove", "label": "Delete", "tone": "danger" }]
}
```

Each present side has **1–3 items**, ordered from the row edge inward (item 0 is outermost). Dragging toward the logical end reveals `start`; dragging toward start reveals `end`. RTL mirrors automatically. An item has a required `action` Key belonging to the Block's Entity and optional `icon` (an existing platform icon name), `label` (defaults to the Action's label), `tone` (`neutral`, `success`, `warning`, `danger`; the existing presentation vocabulary) and `full` (default false). Explicit labels support the same App Setting interpolation as Control labels. Swipe items are positional and have no IDs.

Only item 0 of either side may declare `full: true`. Releasing a full-length swipe then runs it without a tap. An Action with **any `trash` step**, including a filtered step on another Entity, cannot use `full: true`: destructive Actions always require reveal and tap. Use full completion only with an explicit, unambiguous target value. Repeating an Action on one side is invalid; offering it on both sides is allowed. Action Keys and required View Variables follow the button Control rules (§9), including variable type/Entity matching. An Action that does not use its Record is valid.

The Runtime provides every available swipe Action in a visible row actions menu for keyboard and desktop access. Viewers and people who cannot run an Action see no corresponding item. Rows preserve vertical scrolling, browser edge navigation and horizontal scrollers; one row opens at a time, and outside tap, scroll or Escape closes it. Finite CSS reveal states and brief confirmed feedback respect reduced motion. All routes share button Controls' permissions, error handling, refresh and receipt-based Undo.

### Explicit creation values

Every data Block, including list, board and calendar, accepts `"create": { "values": { "event": { "var": "view.event" }, "rsvp": "unknown" }, "label": "Add guest" }`. `quickAdd: true` uses the same values. Values are literals (strings, numbers, booleans or option arrays) declared `view.*` variables, or `app.*` App Settings (the current value, type-checked like a Field default, §20), never expressions, `this`, `today`, `me` or filter-derived guesses. Fields must exist and be writable. Literals follow Field input rules; variable types must match (a record variable's Entity must match a Relation target, an option variable must name that exact choice Field). A period is not a creation value. Person and Relation literal IDs are re-authorised against the live App when saved.

When a create value reads an empty record variable, the whole dependent Block shows a distinct "choose … to add …" message derived from the parent and child Entity labels, with no list, board or add control. Other empty filter variables retain their normal meaning. The form names its Relation context ("Adding to: Anna's birthday"). Relations supplied by `create.values` are fixed; other supplied values are editable defaults. Creation captures all resolved variables and the App Spec version when opened. Its memory-only draft and retry identity include that snapshot, also through quick add and Relation-creation detours. A later selection does not move the draft. An unavailable or no-longer-writable parent blocks the save; a changed App Spec requires reopening the form.

A View has at most one explicit `primary: true`. It supplies the FAB; otherwise the first create-enabled Block not marked `primary: false` does. Every other create control is a named secondary action, from `create.label` or "Add <Entity label>". `primary: false` always stays secondary. On a phone View containing a board, the primary action sits in document flow above the board so that it cannot cover cards. A Block with both a form action and quick add shares one context.

Choice values in rows describe themselves, so their Field label is kept for assistive technology rather than repeated visibly. Labels remain on numbers, people and dates where their meaning can be ambiguous.

### 5.3 Conditional presentation

- `visibleWhen`: a boolean expression. When it is false or empty, the element is not shown.
- `emphasis`: a fixed value, or 1 to 6 rules `{ "when": expression, "use": value, "label"?: shortText }` checked in order. The first rule whose `when` is true wins; with none, `neutral`. Values: `neutral`, `emphasised`, `success`, `warning`, `danger`, `subdued`.

| Where | Carries | Record in scope |
|---|---|---|
| a Block | `visibleWhen`, `emphasis` | none (for a `control` Block with `record`: the selected Record) |
| a data Block | `rowEmphasis` | each row's Record |
| a row part (Field reference or Control) | `visibleWhen`, `emphasis` | the row's Record |
| a Field reference in `fields` | `visibleWhen`, `emphasis` | the row's Record |
| a Field reference in an Entity's `detail` | `visibleWhen`, `emphasis` | the Record shown |

Each emphasis rule may carry a plain-text `label` (1–80 characters). All matching labels appear as short chips, in rule order, even when an earlier rule supplies the tone.

Every `visibleWhen` and every `when` must produce a boolean. What each may read is in §6.2.

Example, an overdue row: `"rowEmphasis": [{ "when": { "field": "done" }, "use": "subdued" }, { "when": { "fn": "lt", "args": [{ "field": "due" }, { "var": "today" }] }, "use": "danger" }]`.

## 6. Expressions

### 6.1 Forms

| Form | Meaning | Type |
|---|---|---|
| `{ "field": key }` | A Field of the Record in scope | the Field's type; a Relation is a Record of its target Entity |
| `{ "value": literal }` | A string, number or boolean | text, number, boolean |
| `{ "fn": name, "args": [...] }` | A function (table below) | per function |
| `{ "agg": "count" \| "sum" \| "avg" \| "min" \| "max", "from": entityKey, "via": fieldKey, "field"?: fieldKey, "where"?: Filter }` | Aggregate over the Records of `from` whose Relation `via` points to the Record in scope | `count`: number; others: the type of `field` |
| `{ "streak": { "from", "via", "dateField", "period": "day" \| "week" \| "month", "atLeast": integer, "where"?: Filter } }` | Number of consecutive periods, counting back from the current one, with at least `atLeast` matching Records | number |
| `{ "var": "today" \| "me" \| "view.<name>" }` | The current day in the App timezone; the current person; a View Variable | date; person; per variable type (§6.2) |
| `{ "this": "$id" }` | The Record in scope itself | a Record of its Entity |

| Function | Arguments | Result |
|---|---|---|
| `add` `sub` `mul` `div` | 2 numeric | numeric; decimal if any argument is decimal |
| `round` | numeric, optional digits | numeric |
| `eq` `ne` `lt` `lte` `gt` `gte` | 2 of the same type | boolean |
| `and` `or` | 2–8 boolean | boolean |
| `not` | 1 boolean | boolean |
| `if` | boolean, then, else | type of then/else (must match) |
| `coalesce` | 2–8 of the same type | that type |
| `isEmpty` | 1 any | boolean |
| `today` / `now` | none | date / dateTime, from one timestamp per request, in the App timezone |
| `daysBetween` | 2 dates | number |
| `addDays` | date, number | date |
| `concat` | 2–8 text | text |
| `lower` `upper` | 1 text | text |
| `length` | 1 text | number |

1. Types are text, number, decimal, boolean, date, dateTime, person, a list of options, and "a Record of Entity X". A `choice` Field is text (its option key). A `file` Field cannot be used.
2. Functions take the argument counts and types of the table. `eq`, `ne`, `if` and `coalesce` accept any type as long as both sides have the same one, so two Relations to the same Entity, or a Relation and `{"this": "$id"}`, can be compared. `isEmpty` takes anything.
3. A string literal is text unless it explicitly declares `type`: `{"value":"0.10","type":"decimal"}`, `{"value":"2026-03-29","type":"date"}` or `{"value":"2026-03-29T00:00:00Z","type":"dateTime"}`. Typed literals are validated like input values (decimal: up to six places). There is no inference from the string contents.
4. `{ "this": ... }` in an expression takes only `"$id"`. Fields of the Record in scope are read with `field`. (A filter value can read them with `this`, §7, because `field` there means the filtered Record.)
5. A `view.*` variable has the type: `day` → date; `person` → person; `option` → text; `record` → a Record of its Entity; `text` → text. A `period` variable cannot be used in an expression (§4 rule 7).

### 6.2 What an expression may use, by where it stands

| Where | Record in scope | `agg`, `streak` | `view.*` | Rollup Fields via `field` |
|---|---|---|---|---|
| `computed` Field / Entity assertion | its own Record | no | no | no |
| `rollup` Field | its own Record | yes (at least one) | no | yes |
| Field reference in `detail` | the Record shown | no | no | yes |
| row part, `rowEmphasis`, Field reference in `fields` | the row's Record | yes | yes | yes |
| Control `state` and `target` | the Control's Record | yes, if it has a Record | yes | yes |
| Block `visibleWhen` and `emphasis` | none | no | yes | no Record, so no Fields |
| Action step value | the Record the Action runs on | no | only those in `needs` | no |

- With no Record in scope, `field`, `this`, `agg` and `streak` are all rejected.
- `today` and `now` may be used everywhere. Computed Fields and assertions cannot read `me` or Relations.

### 6.3 Aggregates and streaks

1. **One hop.** `from` names an Entity of the App. `via` names a Relation Field of `from` whose `target` is the Entity of the Record in scope. An aggregate cannot follow a Relation the other way or reach two Relations away; further reach comes from chaining (rule 4).
2. `count` takes no `field`. `sum` and `avg` need a `number` or `decimal` Field of `from` (or a numeric derived Field). `min` and `max` also accept a `date` Field.
3. `where` is a filter over the Records of `from` (§7). In it, `{"this": ...}` reads the Record in scope.
4. **Chaining.** The aggregated `field` may itself be a `computed` or `rollup` Field of `from` (a Task sums its hours; a Project sums its Tasks). Chains must be acyclic and at most 3 aggregates deep (§10).
5. **Visibility.** An aggregate counts only Records the reader may see. A Private Record of someone else never contributes, for any reader except its creator and Owners, exactly as in `records_query`. Records in Trash never contribute.
6. **Empty set.** `count` and `sum` over no Records are 0. `avg`, `min` and `max` over no Records are empty.
7. **Streak.** `dateField` is a `date` or `dateTime` Field of `from`; a `dateTime` counts on its day in the App timezone. Periods are calendar days, weeks starting on Monday, or calendar months, all in the App timezone. A period *counts* when it has at least `atLeast` (1 to 1000) matching Records. The streak is the number of consecutive counting periods ending with the current one. **The current period does not break a streak while it is unfinished:** if it does not count yet, the streak is the run that ended with the period before it. A period before that which does not count ends the run. At most 400 periods are examined, the current one included.
8. Expression failures yield empty, as for Computed Fields. Server resource exhaustion instead fails the whole read with `EVALUATION_BUDGET_EXCEEDED`; it never produces a partial number. The shared request budget covers recursive Rollups and row aggregates as well as metric comparisons, charts and heatmaps (see [`docs/dsl-v2-server.md`](../../docs/dsl-v2-server.md), "Shared evaluation budget").

The package exports the streak rule as the pure function `streakLength(counts, { today, period, atLeast })` with `localDay`, `periodStart` and `previousPeriod`, so the server and any other reader count the same way.

### 6.4 Evaluation

`evaluateExpression(expression, context)` evaluates the non-aggregate part against one Record and a context (`today`, `now`, `me`, View Variables). The rules:

- Any empty argument makes the result empty, except in `coalesce`, `isEmpty` and `if` (only the taken branch is evaluated; an empty condition gives empty). `and` and `or` treat empty as false.
- Errors (division by zero, overflow, a value of the wrong type) yield empty.
- Arithmetic on numbers is JavaScript number arithmetic, limited to the safe integer range. As soon as one argument is a decimal the arithmetic is exact, to 6 decimal places, rounded half away from zero. `round` rounds half away from zero to 0–6 digits.
- `daysBetween(a, b)` is the number of days from `a` to `b` (negative if `b` is earlier). `addDays` takes a whole number.
- `agg` and `streak` nodes are answered by the caller through `AggregateSource`; the package runs no query.

## 7. Filters

A filter is a condition `{ "field", "op", "value" }` or a group `{ "and": [...] }`, `{ "or": [...] }`, `{ "not": ... }`, at most 5 levels deep and with at most 50 conditions. The same rules hold for a Block's `filter`, a `where`, `remind.unless` and the filter of `records_query`.

- `eq`, `ne`, `in`, `isEmpty` and `isNotEmpty` work on all filterable types.
- `lt`, `lte`, `gt` and `gte` work on number, decimal, date, dateTime and numeric or date Computed Fields.
- `contains` is a case-insensitive substring match on text and longText. On multiChoice, it tests membership of one option key.
- Relative dates (`{"relative": "thisMonth"}`) denote a range in the App timezone. Ranges are half-open (`start` included, `end` excluded). `eq` means "within", `ne` means "outside" (or empty), `lt` means before the range (`< start`), `lte` before or within it (`< end`), `gt` after it (`>= end`), and `gte` within or after it (`>= start`). Weeks start on Monday. `next7Days` starts with today; `last7Days` and `last30Days` end with today. `past` is before today and `future` is after today; neither includes today.
- `{"currentPerson": true}` is the person running the query.
- Special fields: `$createdBy`, `$createdAt`, `$updatedAt` and `$visibility` (`shared` or `private`).
- File and Relation Fields support only `isEmpty`/`isNotEmpty` and, for Relations, `eq` or `in` with Record ids.
- A literal value fits its Field as in §3.5 (an option key of that Field, a decimal as its string, a valid date).

Rules:

1. Computed Fields are filterable everywhere stored Fields are. Rollup Fields are filterable in Blocks (including metric comparisons) and `records_query`, using their result type. They remain forbidden in aggregate/streak/Action `where` filters, as `this` operands, and in Reminder suppression. Existing acyclic Rollup chains up to three aggregates remain supported; runtime work limits cover their dependencies.
2. A condition's `value` may also be `{ "var": ... }` or `{ "this": key | "$id" }`:

| Value | Fits a condition on |
|---|---|
| `{"var": "today"}` | a `date` or `dateTime` Field, `$createdAt`, `$updatedAt` (same meaning as `{"relative": "today"}`) |
| `{"var": "me"}` | a `person` Field, `$createdBy` (same meaning as `{"currentPerson": true}`) |
| `{"var": "view.x"}`, `day` | a `date` or `dateTime` Field, `$createdAt`, `$updatedAt`: that day |
| `{"var": "view.x"}`, `period` | the same Fields: the range, compared as a relative date is |
| `{"var": "view.x", "offset": -1}`, declared `period` | the same Fields: the preceding complete calendar period in the variable's declared unit (§4 rule 7) |
| `{"var": "view.x"}`, `person` | a `person` Field, `$createdBy` |
| `{"var": "view.x"}`, `option` | exactly the `choice` Field the variable is declared on |
| `{"var": "view.x"}`, `record` | a Relation Field whose target is the variable's Entity |
| `{"var": "view.x"}`, `text` | a `text` or `longText` Field (`eq`, `ne`, `contains`) |
| `{"this": "$id"}` | a Relation Field whose target is the Entity of the Record in scope |
| `{"this": key}` | a Field holding the same kind of value as Field `key` of the Record in scope: text with text, number or decimal with either, date with date, dateTime with dateTime, person with person or `$createdBy`, a Relation with a Relation to the same Entity, a choice only with the same Field |

3. With a `var` or `this` value the operator must still be allowed on the Field, `in` is not allowed (it takes a list of literals), and `isEmpty` and `isNotEmpty` take no value.
4. `{"this": ...}` needs a Record in scope: it is allowed in the `where` of an `agg` or `streak` and in an Action's `where`, and rejected in a Block's `filter` and a `metric` `compare`. Field `key` cannot be a `file`, `multiChoice` or `rollup` Field.
5. `view.*` in a filter follows the rule of the place the filter stands in: declared in the View for a Block filter and for a `where` in a row part; listed in `needs` for an Action; never in a derived Field.
6. **Empty View Variable.** A condition whose value is a View Variable with no value (no chip chosen, empty search box, no Record selected) is dropped: an unset selector does not restrict. A group left with no condition is dropped with it. To show a Block only once something is selected, give it `"visibleWhen": {"fn": "not", "args": [{"fn": "isEmpty", "args": [{"var": "view.x"}]}]}`.
7. **Empty `this`.** A condition whose `this` Field is empty matches no Record.

`bindFilter(filter, context)` applies rules 6 and 7 and resolves every `var` and `this`, leaving literals, `{"relative"}`, `{"currentPerson"}`, `{"day"}`, `{"range"}` and `{"none"}` for the query engine.

### Bounded Rollup queries

A filter, sort, aggregate Field or group key that reads a Rollup evaluates the complete candidate set for the current reader before filtering, sorting or paging. Candidates are visible live parents satisfying the non-Rollup restrictions. AND restrictions can narrow the set; an OR branch containing a Rollup may require all parents, and NOT of a derived condition cannot narrow it. At most 500 candidates are allowed, irrespective of page size. The Entity's size is not known during Spec validation, so there is no static size declaration. Above the bound the whole read fails with `DERIVED_QUERY_LIMIT_EXCEEDED`, naming the Field and asking the reader to narrow the view. The shared request budget and deadline also apply; counts and totals are never partial.

For example, a plant boolean Rollup `thirsty` can be used as `"filter": {"field":"thirsty","op":"eq","value":true}` on both a list and a `metric` with `"value":{"agg":"count"}`. Both count only visible parent Records whose Rollups match under that reader's child visibility.

Derived-query cursors bind to the reader, query, Spec version, Settings, clock, visible data revision and access revision. Changes fail with `INVALID_CURSOR` and require restarting from the first page. An invisible Private Record change does not invalidate another reader's cursor. Returned pages still contain at most 50 parents.

## 8. Actions

```json
{ "key": "log_day", "label": "Done",
  "needs": [{ "name": "day", "type": "day" }],
  "steps": [{ "create": "entry", "values": { "habit": { "this": "$id" }, "day": { "var": "view.day" } } }] }
```

An Action belongs to an Entity and runs on one Record of it ("this Record"), or on none when no step needs one (rule 11). Steps:

| Step | Meaning |
|---|---|
| `{ "create": entityKey, "values": {...} }` | Creates a Record |
| `{ "update": entityKey, "values": {...} }` | Changes this Record |
| `{ "update": entityKey, "where": Filter, "values": {...} }` | Changes the Records of that Entity the filter matches |
| `{ "trash": entityKey }` | Moves this Record to Trash |
| `{ "trash": entityKey, "where": Filter }` | Moves the matching Records to Trash |
| `{ "update" \| "trash": entityKey, "where": Filter, "pick": "latest", ... }` | Acts on one Record: the most recently created match |
| `{ "open": "form" \| "detail" }` | Opens this Record's form or detail |
| `{ "navigate": viewKey }` | Goes to a View |

1. 1 to 5 steps. `open` and `navigate` may only be the last step.
2. Every Entity Key names an Entity of the App; `navigate` names a View of the App.
3. `update` and `trash` **without** `where` act on this Record, so they must name the Action's own Entity. To act on Records of another Entity (or on other Records of the same one), give a `where`.
4. `values` maps Field keys of the target Entity to expressions (§6.2, last row). A key must be a Field that can be written: not `computed`, `rollup`, `file` or `multiChoice`.
5. A value's type must fit the Field: text for `text` and `longText`; number or decimal for `number` and `decimal`; boolean, date, dateTime and person each for their own; a Record of the target Entity for a Relation. A literal is checked as the same input to `records_create` would be (a date or decimal as its string, within `min`/`max`/`maxLength`). `person` and Relation Fields take no literal.
6. A `choice` Field takes only values that are provably its options: a literal option key, the same Field of this Record, an `option` variable declared on that Field, a compatible choice App Setting, or an `if` or `coalesce` of those.
7. `null` as a value clears the Field. It is allowed only in `update` and not on a `required` Field.
8. `create` must give a value for every `required` Field of the target that has no default.
9. A `where` is a filter over the target Entity (§7). `{"this": ...}` reads this Record.
10. **`needs`** lists every View Variable the steps read, with its type: `{ "name", "type" }`, plus `entity` for `record` and `entity` and `field` for `option`. It must be exact: a `view.x` used but not listed is an issue, and so is a name listed but not used. Names are unique. `action_run` requires a value for each.
11. An Action *uses its Record* when a step reads `field` or `this`, or is an `update` or `trash` without `where`, or an `open`. Only an Action that does not may be triggered by a Control with no Record.
12. Steps contain no `agg` and no `streak` and read no Rollup Field: what a tap does must be readable at a glance.
13. **`pick`.** A `where` target selects every matching Record. `"pick": "latest"` on an `update` or `trash` step with a `where` narrows that to one Record: the match that was created last (among the Records the actor may see). It is how a counter's decrement removes one log Record and not all of them. `pick` without `where` is an issue, and `latest` is the only value. With no match the step does nothing, with or without `pick`.

At run time (server): all data steps run in one transaction; a `where` may match at most 50 Records, more is an error (a `pick` step changes one Record, so the limit does not apply to it); permissions are those of the underlying Record operations. The result includes `subject`: the refreshed Record the Action ran on (including its Rollups for this reader), separately from directly changed `created`/`updated` Records. It is null with no subject, after trashing it, or when it is no longer visible. The server rules are in [`docs/dsl-v2-server.md`](../../docs/dsl-v2-server.md).

## 9. Controls

A Control is a row part of a data Block or a `control` Block. Its Entity is the Block's Entity; its Record is the row's Record, the selected Record of a `control` Block with `record`, or none.

| `control` | State | `on` events | Other |
|---|---|---|---|
| `check` | boolean | `check`, `uncheck` | |
| `switch` | boolean | `on`, `off` | |
| `counter` | number | `increment` (required), `decrement` | `target`: number expression |
| `rating` | bound integer Field | none | `field` required; Field must have `display: "rating"` |
| `button` | none | `press` (required) | `icon` |
| `progress` | number | none (display only) | `target` (required), `shape`: `bar` or `ring` |

All take `label`, `visibleWhen` and `emphasis`. `label` is the caption and accessible name. It falls back to the bound Field or Action label; the accessible name also includes the Record title.

1. `check`, `switch` and `counter` are bound in one of two ways, never both:
   - **`state` with `on`**: `state` is an expression of the type in the table, and `on` names an Action for at least one event. An event with no Action makes that direction unavailable (a check with no `uncheck` cannot be unticked).
   - **`field`** (the only shorthand): the Control reads and writes that Field and takes no `on`. `check` and `switch` need a `boolean` Field; `counter` needs a `number` Field and changes it by 1 within its `min` and `max`. The Field must be stored, not derived. A bound counter sends an atomic server delta, so simultaneous increments both count; an empty Field starts from 0. Undo of a bound Control, a board move or a Field edit restores the server's previous values only while no later Record History event exists, under the same App Spec and within 60 seconds.
2. `progress` needs `state` and `target`, both numbers. A `counter` `target` is a number. Number means number or decimal.
3. Every Action Key in `on` names an Action of the Control's Entity.
4. For every Action a Control triggers, the View must declare each variable in the Action's `needs`, with the same name and type (and the same `entity` and `field`).
5. `state`, `target`, `visibleWhen` and `emphasis` follow §6.2: they may aggregate and read `view.*` variables.
6. The Runtime applies an event optimistically and re-reads the state afterwards. When a changed Field is used by the Block's effective filter, feedback that the Record no longer matches waits for that Block's own query to refresh successfully after the write, including any replacement for a refetch cancelled by live updates.
7. A `control` Block without `record` has no Record: it cannot be bound to a Field, its expressions cannot use `field`, `this`, `agg` or `streak`, and it may trigger only Actions that do not use their Record (§8 rule 11), such as a `navigate` or a `create` with values from variables.

A `rating` Control binds only through `field`; it accepts no `state`, `target` or `on`. It requires a stored rating Field and a Record. Selection uses the same idempotent PATCH and conditional Undo as other bound Controls, with an absolute score rather than a delta. Place it in `supporting` when a phone row needs room for five touch targets.

Row switches, counters and ratings show a short visible caption from their Control label, then their bound Field or Action label. Keep captions short enough for a phone row. Checks may also set a caption; their mark remains the primary completion affordance.

## 10. Budgets and limits

| Limit | Value | Checked by |
|---|---|---|
| Entities, Fields per Entity, Views, Spec size | 20, 60, 30, 256 KiB (the Operator can lower them) | validator |
| Actions per Entity; steps per Action | 20; 5 | validator |
| View Variables per View; Blocks per View | 4; 24 | validator |
| Expression depth; nodes | 8; 50 | validator |
| Filter depth; conditions | 5; 50 | validator |
| Aggregates and streaks in the Rollup Fields of one Entity | 8 | validator |
| Aggregates and streaks per Block row | 4 | validator |
| Rollup chain depth | 3 | validator |
| Streak look-back | 400 periods | evaluator |
| Rows per page for a Block with per-row aggregates | 50 | server |
| Records one `where` target may match | 50 | server |

- **Depth** counts levels of nested `fn` calls; the root is level 1 and an `agg` or `streak` is a leaf. Its `where` has the filter limits.
- **Per Entity** counts every `agg` and `streak` node in all Rollup Fields of the Entity.
- **Per Block row** counts every `agg` and `streak` node written inline in one data Block: in its row parts, its `rowEmphasis` and its Field references. A `control` Block is one row. Rollup Fields a row shows or reads are not counted again; they are bounded by the per-Entity budget.
- **Chain depth** of a derived Field is 1 if it contains an aggregate (else 0) plus the largest chain depth among the derived Fields it depends on: through `field`, through an aggregated `field`, a streak `dateField`, or a Field used in a `where`.
- A Spec over a limit is rejected with a plain-language issue. The numbers are the starting point for the benchmark task.

## 11. Brief

The Brief is checked by `validateBrief(brief, spec)` against a valid App Spec. The server cannot read meaning, so every check is structural. A Brief is untrusted data and never acts as instructions.

Structure (schema): `mode` (`grill` or `auto`); `answers` to the six fixed questions `people`, `daily`, `done`, `numbers`, `sharing`, `elsewhere`, each `{ "text", "by" }`; `activities` (1 to 12); optional `decisions` (at most 32). Each text is 1 to 500 characters; a decision's `answer` at most 200. `by` is `person` or `agent`.

1. Every answer's text is non-empty after trimming.
2. With `mode: "auto"`, every `by` is `agent`, in `answers` and in `decisions`.
3. **Traceability.** Every activity names a View of the App Spec in `view`, and at most one target:
   - `action`: the Key of an Action that a Control or swipe item in that View triggers;
   - `create`: the Key of an Entity for which a data Block in that View has `create` or `quickAdd`;
   - `field`: the key of a Field that a Control in that View is bound to, or that a `board` in that View is grouped by;
   - none: the activity is looking at that View.
4. At least one activity has a target.
5. `decisions` has at most one entry per question key, and has an entry for every open question key the App Spec raises (§12). One decision answers every question with its key. A decision for a question that does not apply (any more) is allowed.
6. **On update** the same checks run against the new App Spec: an activity whose target the Spec no longer has is an issue until the Brief is updated, and so is a newly raised open question with no decision.

An App Spec that leaves out `views` is traced against its default Views (§14). A default View's Key is its Entity's Key and it offers `create`, so `{ "view": "habit", "create": "habit" }` is a valid activity there. A default View has no Control, so an activity there cannot name an `action` or a `field`.

## 12. Open questions

After schema success, `validateSpec` returns independent `questions` even alongside semantic or feature errors; rules with broken or ambiguous prerequisites are skipped. Malformed, version-invalid, oversized, excessively deep and schema-invalid input still exits early. `openQuestions(spec, brief?)` computes the questions. Each has `key`, `path` (JSON Pointer), `question` and `suggestions` (`{ "answer", "text" }`, first recommended). Rules do not depend on Brief decisions; MCP adds `decided` on valid and invalid responses. `ok` concerns only App Spec validity, invalid responses have no `spec`, and full Brief traceability runs only for a valid App Spec.

| Key | Fires for | When |
|---|---|---|
| `tracked-per-person` | counts over a Relation used by a state-bound check (including through a derived Field), and streaks | its `where` has no condition on `$createdBy` and none on a `person` Field of `from` |
| `undo-missing` | each `check` Control bound by `state` | `on` has `check` and no `uncheck` |
| `backfill` | each Control with Actions and each swipe item | one of its Actions reads today in a step (`{"var": "today"}`, the `today` function, or `{"relative": "today"}` in a `where`) and none of its Actions has a `day` variable in `needs` |
| `yes-no-meaning` | each `boolean` Field shown as a plain Field in a data Block (`fields` or a row part) | no Control of that Block is bound to it, and no `state`, `target`, `visibleWhen`, `emphasis` or `rowEmphasis` of that Block reads it |
| `no-primary-activity` | each View | it has no Control or swipe item, no data Block with `create` or `quickAdd`, no `board`, and no activity of the Brief names it |
| `private-option` | once per App (`/entities`), listing the undecided Entities | any Entity leaves `allowPrivate` unset, and no Brief was given or its `sharing` answer is non-empty |
| `empty-numbers` | the App Spec (`/`) | a Brief was given, its `numbers` answer has at least three words, and the Spec has no Rollup Field and no `metric`, `chart` or `heatmap` Block |

Privacy choices belong in explicit `allowPrivate: true/false` on each Entity. The one App-level decision records the conversation; it cannot express mixed Entity policy by itself. Aggregation questions use neutral "include everyone / only this person" wording; ordinary guest, task and job counts raise no question about ticking.

A question goes away when the Spec changes so that its rule no longer fires, or stays and is answered by a decision in the Brief.

## 13. Advice

After schema success, `validateSpec` returns independent non-blocking `advice` (path and message), including alongside semantic or feature errors:

1. A data Block shows more than 6 Fields in one row (`fields` plus Field row parts).
2. No Control or swipe item triggers an Action, so only an Agent can run it.
3. No data Block shows an Entity's Records and it has no Relation Field, so its Records cannot be reached in the web app.
4. A `table` Block has no `refine`. A table usually holds many Records: say `"refine": true`, or `"refine": false` when it is meant to stay fixed.

5. A metric comparison drops a person or selection condition present in the Block filter. The advice asks the Agent to repeat the same condition in `compare.filter` (which replaces the entire filter).

Rules 2 and 3 apply only when the Spec declares `views`.

## 14. Runtime defaults

These are derived at render time and are not written into the stored App Spec. The package exports them as pure functions, so the Runtime, the Brief check and `apps_describe` derive the same thing:

- **No `views`** (`defaultViews(spec)`): one View per Entity that is not only a log of another, in Entity order. An Entity is a log of another when it has a `required` Relation Field to a different Entity; its Records are reached from that Entity's detail. When every Entity is a log of another, each gets a View. A default View has the Entity's `key` and `label` and holds one Block: `{ "type": "list", "entity": key, "create": true, "refine": true }`. Because the Key is the Entity's Key, a Brief can name a default View (§11).
- **A data Block with no `fields` and no row parts** (`defaultBlockFields(entity, blockType)`): the title Field, then up to three others: choice and date Fields first, then the rest, each group in Spec order. `longText` and `file` Fields are never chosen. Only a bare `table` derives `editable: true` for chosen stored number, decimal and choice Fields. Generated list/cards/board/calendar references, including default Views, remain read-only; explicit references never gain editing implicitly.
- **Derived numeric metadata**: missing `currency`/`unit` on a direct Field reference or sum/min/max/avg follows §3.3a. `expandDefaults` adds it to its copy and lists each property path in `derived`.
- **No `detail`** (`defaultDetail(entity)`): all Fields in Spec order. **No `form`** (`defaultForm(entity)`): all Fields in Spec order except Rollup and Computed Fields.

`expandDefaults(spec)` returns a copy of the Spec with all of these filled in and the JSON Pointers of the derived parts. `apps_describe` with `expand: true` returns it, so an Agent can copy a derived part into its next submission and refine it.

On an App with no visible live Records, the Runtime shows a "What to do first" card using the Brief's first activity with a create, action or field target and a link to that View. It is guidance for people who can write. The platform creates no demo Records; an Agent may add a demo only when the person asks for one.

## 15. Features

`validateSpec(input, { features, limits, brief? })` rejects every use of a feature that is not enabled, with "… is not available in this version".

| Feature | Gates |
|---|---|
| `relation`, `computed`, `file` | those Field types |
| `remind` | `remind` on a date or dateTime Field |
| `board`, `calendar` | those Blocks |
| `rollup` | the Rollup Field type. What a Rollup Field may aggregate is gated by the next two rows, like every other expression |
| `aggregate` | `agg` other than `count`, wherever it stands, and non-count table totals (a `count` is always available) |
| `streak` | `streak`, wherever it stands |
| `metric`, `chart`, `heatmap` | those Blocks |

`ALL_FEATURES` enables everything. `SLICE2_FEATURES` is what slice 2 ran: `relation`, `remind`, `board`, `calendar`, `rollup`. With `aggregate` and `streak` off, a slice 2 Rollup Field can hold only `count` (combined with functions and Fields of its own Record, as in `count > target`). `SLICE3_FEATURES` adds `aggregate`, `streak`, `metric`, `chart` and `heatmap`. The server runs `SLICE4_FEATURES`, adding `computed`; only `file` stays off.

## 16. Recipes

Each file in [`recipes/`](./recipes/) is `{ "recipe", "title", "whenToUse", "spec", "brief" }`. `RECIPES` exports them in order. The test suite validates every Recipe with all features enabled, checks its Brief, and checks that its decisions are exactly the open questions its Spec raises.

| Recipe | Shows | Runs in |
|---|---|---|
| 1 `done-once` | check bound to a yes/no Field; done rows subdued and sorted last; quick add | slice 2 |
| 2 `tracked-daily` | the habit tracker: check from a count, uncheck, day View Variable, per person; streak and weekly progress as Rollup Fields; a metric | slice 3 (the Habit Tracker Template) |
| 3 `counted-daily` | counter with a target; each tap is a log Record with an amount; taking one back trashes the latest log Record (`pick`) | slice 3 (the counter state is a `sum`) |
| 4 `n-times-a-period` | weekly count against a target; streak by week; a button that records today; count of activities below target | slice 3 |
| 5 `amounts-by-period` | period stepper; total and count metrics compared with the preceding selected period; pie chart by category; full-query totals table | slice 3 |
| 6 `status-flow` | board by a choice Field; a "next step" button whose step value is an `if` | slice 2 |

## 17. Package entry points

| Export | Purpose |
|---|---|
| `validateSpec(input, { features, limits, brief? })` | limits, schema, features, semantic checks; returns `spec` only on success, `issues` on failure, independent `advice`/`questions` after schema success |
| `validateBrief(brief, spec)` | §11 |
| `openQuestions(spec, brief?)`, `adviceFor(spec)` | §12, §13 |
| `checkExpressions(spec)` | the type checker alone, on a schema-valid Spec; also returns each Action's `needs` and whether it uses its Record |
| `reconcile(current, submitted, everUsedIds)`, `metadataChanges` | §2 |
| `queryIssues(entity, { filter, sort })` | §7 for the filter and sort of `records_query`: literal values only |
| `normalizeInput`, `toOutput`, `convertValue` | §3.5 |
| `evaluateExpression`, `bindFilter`, `AggregateSource` | §6.4, §7 |
| `streakLength`, `localDay`, `periodStart`, `previousPeriod` | §6.3 |
| `fieldDisplay`, `expressionDisplay` | effective numeric display metadata (§3.3a), also exported at `@boglya/app-spec/display` |
| `defaultViews`, `viewsOf`, `defaultBlockFields`, `defaultDetail`, `defaultForm`, `expandDefaults` | §14 |
| `describeControls(spec)` | one plain-language line per Control and swipe item saying what its events do |
| `BLOCK_CATALOG` | the Block and Control catalog as data, with a when-to-use note and a tested example for each |
| `BUDGETS`, `DEFAULT_LIMITS`, `DSL_VERSION`, `RECIPES`, `BUILTIN_TEMPLATES`, `BRIEF_QUESTIONS`, `PLATFORM_ICONS`, the types | constants and types |

Every issue is `{ path, message }`: a JSON Pointer into the submitted document and a plain-language message that says how to fix it.

## 18. Built-in Templates

A Recipe is an example that an Agent adapts. A **Template** is an App Spec with its Brief from which a new App is created **unchanged**. `BUILTIN_TEMPLATES` holds the built-in ones as `{ "key", "spec", "brief", "recipe"? }`, in the order they are listed.

| Template | Source | Views |
|---|---|---|
| `shopping-list` | [`templates/shopping-list.json`](./templates/shopping-list.json) | List |
| `family-todo` | [`templates/family-todo.json`](./templates/family-todo.json) | My tasks, Day, All tasks |
| `habit-tracker` | Recipe 2 `tracked-daily` (`recipe: "tracked-daily"`), without its `streak` Field and its `metric` Block | Today, Habits |
| `chore-calendar` | [`templates/chore-calendar.json`](./templates/chore-calendar.json) | Day (14-day agenda), My chores, All chores |

1. A Template that is the same App as a Recipe names that Recipe in `recipe` and is built from it in [`src/templates.ts`](./src/templates.ts); the App is written down once. Every other Template stands alone in one file `{ "key", "spec", "brief" }`.
2. Every Template validates under `SLICE3_FEATURES` with no issue, no advice and no open question, and its Brief passes `validateBrief`. So `app_create` accepts the pair as it is.
3. Family Todo, Habit Tracker and Chore Calendar use `navigation: "tabs"`; the single-View Shopping List follows the menu default.
4. The Brief of a Template has `mode: "auto"` and no `decisions`: nobody was asked, and the App Spec leaves no question open. Every View is named by at least one activity.
5. A Template sets `allowPrivate` on every Entity and names no `timezone`: the new App takes the timezone of its deployment.
6. Family Todo (`due`, one day before) and Chore Calendar (`on`, on the day) remind the Assignee, `unless` the task or chore is done (§3.4).
7. The Shopping List's store chips keep the items for any store: `store` has no "any" option, an item with no store is for any store, and the `store` variable has `orEmpty` (§4 rule 3).

The test suite checks these rules for every Template (`test/templates.test.ts`).

The [ten-App acceptance corpus](../server/test/acceptance/ten-apps/README.md) additionally checks complete review Specs and Briefs with `SLICE4_FEATURES`, then exercises their Actions, Rollups and number Blocks through the production server as Contributor and Viewer. These JSON fixtures are separate from the Templates and Recipes shipped to people.

## 19. Recovery is provided by the Runtime

Record History and restoring one Field value are platform features on Record detail. App History, Owner export and Builder import are platform management screens, so a Recipe or Template needs no History Block or recovery Action. App archives retain all stored Spec Versions (and their Briefs) and stable element identities, with Records and History. Import validates every Spec/Brief like `spec_validate`; old stored values can remain grandfathered. Person references become non-login Historical Identities; optional mappings affect Assignee values only. See [recovery](../../docs/recovery.md) for permissions, limits and the archive contract.

## 20. App Settings

`settings` declares up to 20 named values held once per App, independent of Records and View Variables. Each has `key`, `label`, `type`, optional `required`, the type's options, and optional literal `default`. Types: `text` (`maxLength`, `suggestions`), `integer` (`min`, `max`, `unit`), `decimal` (`scale`, `min`, `max`, `currency` or `unit`), `date` (YYYY-MM-DD), `boolean`, `choice` (`options`), `person` (App Member ID). They use the stored Field value rules; integer uses number with `integer: true`. No Relation, File, timestamp or multi-choice Settings. Person defaults must be members when initialized by the server.

App Settings have permanent `s_` IDs and renameable Keys. Choice options have permanent option IDs. Reconciliation matches ID first, then active Key. A rename preserves values. Update every Key reference when renaming. Removed IDs cannot be reused. Removing a declaration while a reference remains is an error. An App Setting keeps its type. To use a different type, declare a distinct App Setting with a new Key. Changing a default leaves current App data intact. The `summary.settingTypeChanged` property is reserved for historical App Spec Versions saved before the type guard.

```json
"settings": [
  { "key": "currency", "label": "Currency", "type": "text", "suggestions": ["EUR", "HUF"], "default": "EUR" },
  { "key": "rate", "label": "Money per point", "type": "decimal", "scale": 2, "default": "0.20" }
]
```

`{"var":"app.rate"}` reads the current value in every expression and App Spec filter, without an Action need or View Variable. Field `default` accepts a compatible Setting reference; a create form offers the value and the person may edit it, while existing Records keep theirs. Date and person Fields can use `default` for a Setting reference instead of `defaultToday`/`defaultCurrentPerson`. Text Settings may also default long text Fields. Numeric defaults may cross number/decimal types and are validated as the destination type on create; choice defaults need compatible option Keys. Expressions type-check the Setting, and decimal Settings use exact arithmetic. Empty expressions follow Field empty semantics (`coalesce`); empty filter operands match nothing rather than dropping a restriction. External `records_query` filters remain literal, as §7 specifies.

A decimal Field's `currency`/`unit` can be a text Setting reference, including through inherited aggregate display metadata. Numeric derived Field metadata can also carry that reference. Currency values need three uppercase letters; units need 1–16 visible characters. Empty labels are allowed. This relabels existing amounts without conversion; the Settings form warns about affected Fields. Reader number and date formats remain personal language choices.

Block texts and labels, metric comparison labels, and inline Control labels support `{app.key}`. Double braces escape: `{{app.key}}` displays literal `{app.key}`. Other braces are literal. Only valid unescaped placeholders are references and unknown referenced Settings are errors. Substitution is once, as plain text, formatted by type and reader language; empty is `—`, choice values use option labels, people use member names.

Current values are App data, separate from the App Spec and its Versions; `apps_describe` includes `settings: {revision, values}`. Owner/Editor can write, everyone in the App reads. Values and history survive a Spec restore, and Templates contain only declared defaults. A required empty Setting shows its editors a notice. At creation only required Settings without a default raise a Brief question, keyed `app-setting:<key>`; the Agent records the answer and writes the value after creation, or records that the editor will fill it later.

`text.suggestions` is also available on Fields: up to 100 distinct non-empty strings (up to 1,000 characters each). It offers a combobox without restricting typed values; use choice for a closed option set. Recipe 7 `copy-setting-on-create` copies the current rate into an earning Record and calculates its amount when the Action runs, keeping past earnings stable after a rate change. Direct `app.rate` expressions always use today's value, including for past Records.

The `@boglya/app-spec/settings` browser-safe subpath exports `settingField`, `settingKey`, `resolveDefault`, `interpolateSettings`, `settingValue`, `mapBlockTexts` and `settingDisplayIssue`. It does not load Ajv.

## Recurrence

`RecurrenceField {type:"recurrence",of:<stored date/dateTime Key>}` is optional, has no default and requires Entity `completedBy:<stored boolean Key>`. At most one per Entity. Rules and the exact calendar/DST semantics are documented in [the MCP guide](../server/src/mcp/guide.md#recurrence); Recipe 8 is `recurring-task`. The server maintains the rule's anchor, advances completion inside the shared update, and checks generated Fields in assertions. A recurring completion requires `ifValues` containing the previously read linked date; Actions accept a subject baseline too. No Record version concept is introduced. Recurrence values may appear in forms, details and rows; filters support only `isEmpty`/`isNotEmpty`, and expressions, Action assignments, sorting, grouping and aggregates reject them. Changing a surviving Recurrence's date identity or representation requires replacing that Field. Completion History and Undo use the ordinary full update diff; no operation metadata or counts are stored.
