// The Block catalog as data: what the server serves to Agents next to the JSON Schema (README.md §5 and §9).
// Every `example` is valid inside an App Spec whose Entities are `exampleEntities`; the test suite checks that.

import type { Feature } from "./features.ts";

export interface CatalogEntry {
  /** The Block `type`, or the Control kind. */
  name: string;
  purpose: string;
  whenToUse: string;
  /** Property name to a one-line meaning. */
  properties: Record<string, string>;
  /** The feature that must be enabled for it; absent when it is always available. */
  feature?: Feature;
  example: Record<string, unknown>;
}

const DATA = {
  entity: "Required. Key of the Entity whose Records the Block shows.",
  label: "Title above the Block; {app.key} inserts a formatted Setting, {{app.key}} escapes it.",
  filter: "Which Records to show: stored, Computed or Rollup Fields. Rollup queries evaluate at most 500 visible candidates before paging; narrow using stored Fields above that bound. Values may be literals, {\"relative\"}, {\"currentPerson\": true} or {\"var\": \"view.<name>\"} / {\"var\": \"app.<key>\"}.",
  sort: "Stored, Computed or Rollup Fields, never Relations or Recurrence Fields. Rollup sorts share the 500-candidate bound. Up to 3 sort keys: {\"field\", \"direction\"}.",
  dates: "relative (default) or absolute for date Fields in rows; absolute dates remain in titles and screen-reader text.",
  overdue: "Optional date Field key: past relative dates for this Field say how many days late. Set only on a deadline, with the Block filtered to unfinished Records.",
  fields: "Fields shown for each Record, next to the title. References may opt into editable: true for stored text, number, decimal, choice, date and dateTime Fields; the Runtime opens a one-Field Sheet. String references stay read-only. Bare tables derive number/decimal/choice editing; other generated fields stay read-only.",
  leading: "One row part before the content: a Field or a Control.",
  supporting: "Up to 4 row parts under the content.",
  trailing: "One row part at the end of the row.",
  rowEmphasis: "Emphasis of the whole row: a value, or rules {\"when\", \"use\", \"label\"?} checked per Record.",
  create: "true or {values: {field: literal, {var: 'view.name'} or {var: 'app.key'} (the App Setting's current value, type-checked like a Field default)}, primary?, label?}. Explicit values only; never infer them from filters. One primary:true per View; otherwise the first create Block not primary:false supplies the FAB. Others are named secondary actions. On a phone board the primary stays above the board in document flow. Relations are fixed context, re-authorised at save; empty record context shows a choose prompt instead of content/add.",
  quickAdd: "true offers a one-line title add using create.values; required Fields need defaults or create values. Drafts stay bound to the captured context.",
  select: "Name of a record View Variable; selecting a row sets it. A record variable may set selectFirst:true to start with the first visible Record in its selecting Block order. Explicit empty stays empty.",
};
const SWIPE = { swipe: 'list and calendar rows only: {start?: [items], end?: [items]}. Each side has 1–3 {action, icon?, label?, tone?, full?}; action belongs to this Entity and its needs must match this View. label defaults to the Action label; icon is from the platform catalog. Tones: neutral, success, warning, danger. Items run edge inward, item 0 outermost. start is revealed by dragging toward end; RTL mirrors. Only item 0 may use full:true, and never if any Action step is trash. Destructive actions require reveal and tap. The same actions are available from the visible row actions menu; Viewers and unavailable Actions see no items.' };
/** list, cards and table only. */
const REFINE = { refine: "true shows Search titles and a \"Filter and sort\" control: choice, yes/no, person, date and stored Relation filters, without changing the App Spec. Title search is a literal accent- and case-insensitive substring of the one title Field (text/Computed text, choice label, canonical date, or Record ID fallback), before paging and totals; declared text-variable conditions also apply. Search and refinement live in the URL; Reset clears both. Relations offer searchable paged Records, Any and optional Empty; unavailable selections match nothing. A single top-level literal Relation eq is replaceable; variable-driven or complex conditions stay fixed. Relations cannot be sorted. Default false." };
const COMMON = "Recurrence Fields declare {type: recurrence, of: dateFieldKey}; at most one per Entity, requiring completedBy: booleanFieldKey. A per-Record rule is {every: 1..999, unit: day|week|month|year, weekdays?: [mon..sun] (weeks only, required), monthDay?: 1..31|last (months only, required), basis?: due|completion, until?: YYYY-MM-DD}. The server maintains anchor. Completion advances the same Record to the next Occurrence after today and leaves it open, or closes it when the inclusive end date is exhausted. No linked date means dormant; set the date before completing. Recurrence can be displayed in forms/details/rows and filtered with isEmpty/isNotEmpty only: no expressions, Action assignments, sorts, grouping or aggregates. Recurring completion needs ifValues with the previously read linked date, including action_run for its subject. Reopening does not undo advancement; web Undo restores the full diff. See recurring-task, distinct from child completion Records in tracked-daily. dateTime Fields accept time: optional to allow YYYY-MM-DD all-day values in the App timezone; without it an RFC 3339 instant with offset is required. Date-only dateTime values send no Reminder, compare and evaluate as App-local midnight (DST-aware), and display without a time. Removing time: optional reports date-only values as unconverted and grandfathered. Computed Fields derive one Record from its own Fields, explicit literals, App Settings and today/now in the App timezone. They support display, filters, sorts, aggregates and groupBy; Rollups read only child Records visible to the reader. Block filters, sorts, aggregates and groupBy may read Rollups over at most 500 visible parent candidates; filters and sorts run before paging. DERIVED_QUERY_LIMIT_EXCEEDED asks the person to narrow the view. Derived cursors become INVALID_CURSOR when visible data or access changes; restart paging. Nested where filters cannot read Rollups. Entity assertions check writes atomically and return Spec messages. Every Block also takes width (full, half, third), visibleWhen and emphasis. A Block query shares one evaluation budget across nested Rollups, row aggregates and metric comparisons: exhaustion returns EVALUATION_BUDGET_EXCEEDED, never a partial number. Heatmaps read only their displayed window. Expressions and filters may read current App Settings with {\"var\": \"app.<key>\"}. Text and labels accept {app.key}; {{app.key}} escapes it. An empty Setting filter operand matches nothing. Use a Field default or Action copy to preserve historical values.";

export const BLOCK_CATALOG = {
  version: 1,
  note: `Record History and Field-value restore are provided on Record detail; App History and export are in settings, and Builder import is on Home. No recovery Block or Action is needed. Top-level navigation is menu (default when absent) or tabs on phones; use tabs for 2–4 daily-switched Views and menu for one or more than four, without a Brief question. People can override it per App on this device in General settings. Tabs contain only View labels; management links use the header menu. Wide screens keep the sidebar. A View is a list of Blocks. Blocks follow each other vertically; consecutive Blocks whose widths fit share a row on a wide screen. ${COMMON} Contact text Fields declare format: email, phone or url; writes validate the shape and the Runtime offers mailto, tel or http(s) links. Number Fields with display: rating require integer: true, min: 1, max: 5 and no unit; plain Field references show read-only stars. In data Blocks, editable: true opts a supported stored Field reference into one-Field editing in fields or any row part, subject to Record edit permission; Entity detail layouts reject it. Booleans use Controls. A row part is a Field key, {"field": key, "visibleWhen", "emphasis"} or a Control. Emphasis values: neutral, emphasised, success, warning, danger, subdued. Rules may carry a label (1–80 characters): all matching reasons are shown, while the first matching rule sets the tone.`,
  exampleEntities: [
    {
      key: "task", label: "Task", titleField: "title", allowPrivate: false,
      fields: [
        { key: "title", label: "Title", type: "text", required: true },
        { key: "done", label: "Done", type: "boolean", default: false },
        { key: "due", label: "Due", type: "date" },
        { key: "stage", label: "Stage", type: "choice", default: "todo", options: [{ key: "todo", label: "To do" }, { key: "doing", label: "Doing" }, { key: "finished", label: "Finished" }] },
        { key: "times", label: "Times", type: "number", integer: true, min: 0, default: 0 },
        { key: "cost", label: "Cost", type: "decimal", scale: 2 },
        { key: "rating", label: "Rating", type: "number", display: "rating", integer: true, min: 1, max: 5 },
      ],
      actions: [
        { key: "finish", label: "Finish", steps: [{ update: "task", values: { done: { value: true }, stage: { value: "finished" } } }] },
        { key: "remove", label: "Delete", steps: [{ trash: "task" }] },
        { key: "clear_done", label: "Clear finished", steps: [{ trash: "task", where: { field: "done", op: "eq", value: true } }] },
      ],
    },
  ],
  blocks: [
    {
      name: "list", purpose: "Records of one Entity as rows.", properties: { ...DATA, ...REFINE, ...SWIPE },
      whenToUse: "The default for things a person works through: to-dos, habits, items. Put the Control a person taps most in leading.",
      example: {
        type: "list", entity: "task", filter: { field: "done", op: "eq", value: false }, sort: [{ field: "due" }],
        leading: { control: "check", field: "done" }, supporting: ["due"],
        swipe: { start: [{ action: "finish", icon: "square-check", tone: "success", full: true }], end: [{ action: "remove", tone: "danger" }] },
        rowEmphasis: [{ when: { fn: "lt", args: [{ field: "due" }, { var: "today" }] }, use: "danger", label: "Overdue" }],
        create: true, quickAdd: true,
      },
    },
    {
      name: "cards", purpose: "Records of one Entity as cards.", properties: { ...DATA, ...REFINE },
      whenToUse: "A few Records with several Fields each that are read more than they are ticked: recipes, contacts, trips.",
      example: { type: "cards", entity: "task", fields: ["stage", "due"], width: "half" },
    },
    {
      name: "table", purpose: "Records of one Entity as a table; fields and row parts are its columns. Stored and derived numeric columns are right-aligned. On a phone, rows become labelled cards.",
      properties: { ...DATA, ...REFINE, totals: "Optional map of displayed numeric Field keys to sum, avg, min, max or count: {cost: 'sum'}. Includes Computed and Rollup columns. Full visible filtered query, never just the page; count counts nonempty values without currency/unit. Rollups use the 500-candidate bound. Budget/limit failure returns no partial total. Footer on desktop, compact summary on phones." },
      whenToUse: "Many Records compared by the same Fields, mostly on a wide screen: an inventory, a full archive next to a filtered list.",
      example: { type: "table", entity: "task", fields: ["stage", "due", "cost"], totals: { cost: "sum" }, sort: [{ field: "due", direction: "desc" }], refine: true },
    },
    {
      name: "board", purpose: "Records grouped into columns by a choice Field; dragging a card writes that Field.", feature: "board",
      properties: { ...DATA, groupBy: "Required. Key of the choice Field whose options are the columns. Counts cover the full visible filtered query, regardless of paging.", sum: "Optional stored number or decimal Field to total per column, with its unit/currency." },
      whenToUse: "Records move through a few named stages: a status flow.",
      example: { type: "board", entity: "task", groupBy: "stage", fields: ["due"] },
    },
    {
      name: "calendar", purpose: "Records placed by a date Field.", feature: "calendar",
      properties: { ...DATA, ...SWIPE, mode: "day (default) or agenda: nonempty days in the next agendaDays, starting today. Its range has separate previous/next controls and does not change the selected day.", agendaDays: "1 to 90, default 14.", dateField: "Required. Key of a date or dateTime Field.", day: "Optional. Name of a day View Variable of the View. The calendar's day is then that variable: in the URL, and readable by the other Blocks, Controls and Actions of the View (a metric of the chosen day). The calendar shows the selector." },
      whenToUse: "Appointments, chores and deadlines. Use agenda when people need to see upcoming work. Day strip and month picker mark days with visible matching Records. Create shows the selected day and asks for a local time on dateTime Fields, optional with time: optional (including a choice for a repeated DST hour).",
      example: { type: "calendar", entity: "task", dateField: "due", mode: "agenda", agendaDays: 14 },
    },
    {
      name: "heading", purpose: "A title.", properties: { text: "Required. At most 80 characters." },
      whenToUse: "To name a part of a View that holds several Blocks.",
      example: { type: "heading", text: "This week" },
    },
    {
      name: "text", purpose: "A paragraph of plain text.", properties: { text: "Required. At most 1000 characters. Shown as plain text." },
      whenToUse: "A short, fixed explanation. Not for data.",
      example: { type: "text", text: "Tick a task when it is finished." },
    },
    {
      name: "section", purpose: "Groups 1 to 12 Blocks under a title.", properties: { label: "Required. The title.", blocks: "Required. The Blocks inside; a section cannot contain a section." },
      whenToUse: "A View has two or more groups of Blocks that belong together.",
      example: { type: "section", label: "Later", blocks: [{ type: "list", entity: "task", filter: { field: "due", op: "gt", value: { relative: "thisWeek" } } }] },
    },
    {
      name: "control", purpose: "A stand-alone Control, outside any row.",
      properties: { control: "Required. The Control kind.", entity: "Required. The Entity whose Actions it runs.", record: "Name of a record View Variable; the Control then works on the selected Record. Without it the Control has no Record." },
      whenToUse: "A button that acts on the selected Record, or one that needs no Record (clean up, go to another View).",
      example: { type: "control", control: "button", entity: "task", label: "Clear finished", on: { press: "clear_done" } },
    },
    {
      name: "metric", purpose: "One number from an aggregate over the Records of an Entity.", feature: "metric",
      properties: { label: "Required.", entity: "Required.", value: "Required. {\"agg\", \"field\"}; count takes no field or unit. Other aggregates use the Field currency/unit and exact UI-locale formatting.", filter: "Which Records count.", compare: "{\"label\", \"filter\"}: the same aggregate under another filter. It replaces the whole Block filter: repeat every person/selection condition; the validator advises when one is missing. For the preceding selected period use {\"var\": \"view.month\", \"offset\": -1} as a date/dateTime filter value. Only a declared period View Variable supports offsets, using its week/month/year unit and a complete aligned calendar period; misalignment and date underflow/overflow are validation errors. No offsets on App Settings, expressions or Action needs; omission keeps arbitrary ranges." },
      whenToUse: "One number a person wants at a glance.",
      example: { type: "metric", label: "Open tasks", entity: "task", filter: { field: "done", op: "eq", value: false }, value: { agg: "count" }, width: "third" },
    },
    {
      name: "chart", purpose: "A bar, line or pie chart from a grouped aggregate.", feature: "chart",
      properties: { chart: "Required. bar, line or pie.", entity: "Required.", value: "Required. {\"agg\", \"field\"}; numeric/date Computed and Rollup results are supported; Rollups use the 500-candidate bound.", groupBy: "Required. {\"field\", \"bucket\"}; stored groupable Fields or any Computed/Rollup Field. Numeric derived keys are exact strings. bucket (day, week, month, year) is required for date/dateTime results only.", label: "Title.", filter: "Which Records count, including Computed and bounded Rollup predicates." },
      whenToUse: "A number split by category or time. Signed bars extend above/below zero. A pie explains nonpositive or missing values without drawing misleading slices; truncated charts state the number of omitted groups. Missing time buckets are zero for count/sum and gaps for avg/min/max, between the first and last observations.",
      example: { type: "chart", chart: "pie", entity: "task", value: { agg: "count" }, groupBy: { field: "stage" } },
    },
    {
      name: "heatmap", purpose: "A count of Records per day.", feature: "heatmap",
      properties: { entity: "Required.", dateField: "Required. A date or dateTime Field.", weeks: "4 to 53, default 26.", label: "Title.", filter: "Which Records count." },
      whenToUse: "How regularly something happened over the last months.",
      example: { type: "heatmap", entity: "task", dateField: "due", weeks: 12 },
    },
  ] as CatalogEntry[],
  controls: [
    {
      name: "check", purpose: "A tick. State is a boolean; events check and uncheck.",
      properties: { field: "A yes/no Field it reads and writes. Then no state and no on.", state: "A boolean expression (with on).", on: "{\"check\": actionKey, \"uncheck\": actionKey}. An event with no Action is unavailable." },
      whenToUse: "Something is ticked off: done, bought, taken. Use it for completion, not for a setting.",
      example: { control: "check", field: "done" },
    },
    {
      name: "switch", purpose: "An on/off state. State is a boolean; events on and off.",
      properties: { label: "Short visible caption, also used as its accessible name; defaults to the Field or Action label.", field: "A yes/no Field it reads and writes.", state: "A boolean expression (with on).", on: "{\"on\": actionKey, \"off\": actionKey}." },
      whenToUse: "A setting that stays on or off: active, archived, pinned.",
      example: { control: "switch", field: "done", label: "Finished" },
    },
    {
      name: "counter", purpose: "A number with plus and minus. Events increment (required) and decrement.",
      properties: { label: "Short visible caption (e.g. Glasses); defaults to the Field or increment Action label.", field: "A number Field it changes by 1 atomically on the server, within min/max; an empty Field starts from 0. Undo requires no later change to the Record.", state: "A number expression (with on).", target: "A number expression shown as the goal; numeric labels share exact locale formatting with Fields.", on: "{\"increment\": actionKey, \"decrement\": actionKey}." },
      whenToUse: "Something is counted in steps: glasses, repetitions, pieces.",
      example: { control: "counter", label: "Times", field: "times", target: { value: 10 } },
    },
    {
      name: "rating", purpose: "Five stars bound to a stored rating Field.",
      properties: { field: "Required. Number Field with display: rating, integer: true, min: 1 and max: 5.", label: "Visible caption and accessible group name; defaults to the Field label." },
      whenToUse: "Choose a score directly in a row, preferably supporting on a phone. Keyboard arrows select stars; Viewers read the value. Uses the shared idempotent Field-write and conditional Undo path. No state or Actions.",
      example: { control: "rating", field: "rating" },
    },
    {
      name: "button", purpose: "Runs one Action. Event press.",
      properties: { on: "Required. {\"press\": actionKey}.", label: "Text on the button; defaults to the Action label.", icon: "A platform icon name." },
      whenToUse: "A named step that is not a tick: move to the next stage, reorder, copy.",
      example: { control: "button", label: "Finish", on: { press: "finish" } },
    },
    {
      name: "progress", purpose: "Shows a number against a target. Display only, no events.",
      properties: { state: "Required. A number expression.", target: "Required. A number expression.", shape: "bar (default) or ring.", label: "Visible caption. Values use exact locale formatting and direct Field/aggregate currency or unit metadata." },
      whenToUse: "How far a count is from its goal.",
      example: { control: "progress", state: { field: "times" }, target: { value: 10 }, shape: "ring" },
    },
  ] as CatalogEntry[],
} as const;
