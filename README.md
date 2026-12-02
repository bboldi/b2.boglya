# Boglya

Small apps for your family or circle, built by your AI agent, used in a real web app - and through chat too.

- [What it is](#what-it-is)
- [Why I think it's good](#why-i-think-its-good)
- [How it works](#how-it-works)
- [Examples](#examples)
- [The words we use](#the-words-we-use)
- [Running it](#running-it)
- [Repo layout](#repo-layout)
- [Status and roadmap](#status-and-roadmap)

## What it is

Boglya is a self-hosted platform. You tell your AI Agent ( Claude, ChatGPT, or anything else that speaks MCP ) "make us a shopping list" or "I want a habit tracker for the family", it asks you a few questions about how you'll actually use it, and then you get a real App at a URL. A shopping list, a habit tracker, a chore calendar, that kind of stuff.

From then on you use that App in two equal ways:

- in the web app, which is a modern, phone-friendly PWA you can install on your home screen - and it works without any AI at all,
- or by chatting with your Agent: "add oil to the shopping list", "what do I need at Lidl?", "tick off my morning run".

Both see the same data, under the same permissions, and a change from chat shows up live in the open web app.

The important bit: **an App is never generated code.** It's an **App Spec**, a declarative description ( Entities, Fields, Views, Actions ) that is just data. One platform-owned **Runtime** renders every App from its App Spec. So there's no code generation, no build, no hosting per App - the Agent writes JSON, the server checks it, and the App is live.

## Why I think it's good

So, the short version of why this exists and why it's built the way it is:

- **No code generation, no per-App hosting.** Every App is data that one Runtime renders. Nothing gets compiled, deployed or babysat per App, and a platform improvement reaches every existing App without anyone touching it ( whatever an App Spec leaves out, the Runtime decides at render time ).
- **Safe by construction.** An App Spec can't carry JavaScript, CSS, HTML, SQL or colour values - every name it can use comes from a closed list in the schema, and text is always shown as plain text. Explicit contact formats can link validated email, phone and HTTP(S) values. On top of that the CSP is strict for scripts ( `script-src 'self'` ), so even if a rendering bug ever let content through as markup, it wouldn't run ( ADR 0006 ).
- **Agents are not trusted, and that's fine.** An Agent might be prompt-injected by App content or anything else in its context, so what it can ever do is capped by the **Agent Grant** you choose when you connect it ( read / read+write / build ). No Agent Grant ever allows sharing, role changes, App deletion or purging Trash - those are web only. Every call checks the live Agent Grant against your current roles and Record visibility.
- **One permission model everywhere.** App roles ( Owner, Editor, Contributor, Viewer ), Private Records and the Agent Grant are checked in one shared service layer that both the web API and MCP go through. A forged App or Record ID just gets `NOT_FOUND`, no existence leaks.
- **Works with any MCP Agent.** One remote MCP endpoint at `/mcp`, Boglya is its own OAuth 2.1 server, and the tool set is small, fixed and generic ( 19 tools, no per-App tools ). It was tested live with claude.ai, Claude Code and ChatGPT.
- **Apps that fit how they're used.** The Agent has to question you first and record the answers as a **Brief** before `app_create` accepts the App ( ADR 0008 ). I know, that sounds slower - and it is a bit, on purpose. The first Apps we got without it had plausible screens nobody would use daily.
- **Nothing gets lost by a structural change.** Every change of an App Spec is a new App Spec Version you can restore. A removed Field is hidden, not deleted, and a type change makes a new Field and keeps the old values. Deleted Records and Apps go to **Trash** first.
- **Private and self-hosted.** One Docker image, one SQLite file, one data volume, on your own server. There's no LLM on the server - all the language understanding happens in your Agent. Backups run every night.

And to be honest about the other side: this is early. The core works ( Apps, Records, Views of Blocks, Controls, Actions with undo, the Brief, Reminders, App Trash ), but a lot of the bigger promises in the [PRD](PRD.md) are not built yet - file uploads, Circle Templates, subdomains per App, the offline cache. There's an honest list in [Status and roadmap](#status-and-roadmap).

## How it works

### The big picture

```mermaid
flowchart LR
    P1(["Person"]) -- chat --> AG["Agent<br/>(Claude, ChatGPT, ...)"]
    AG -- "MCP + OAuth<br/>at /mcp" --> SRV
    subgraph SRV ["Boglya server (one Docker image)"]
        MCP["MCP tools"]
        API["Web API"]
        CORE["Shared service layer<br/>roles, visibility, Agent Grant"]
        DB[("SQLite<br/>App Specs + Records")]
        MCP --> CORE
        API --> CORE
        CORE --> DB
    end
    RT["Runtime<br/>(web app / PWA)"] -- "HTTPS +<br/>live updates" --> API
    P2(["Person"]) -- tap --> RT
```

One Node.js server hosts everything: the web API, the MCP endpoint, the OAuth server, live updates ( SSE ), the scheduler for Reminders and backups, and the static PWA. Both the Agent and the web app end up in the same service layer, so there's no way around the permission checks from either side.

Live updates only carry "Record X changed", never the values - the web app then re-reads through the normal, authorised API. So a change you make by chat shows up in the open web app, and nobody gets data they shouldn't through the live stream.

All the data lives in one SQLite database: platform data, App Specs, and every App's Records as JSON keyed by stable Field IDs ( ADR 0001 ). That's what makes instant, versioned structural changes possible - a change never rewrites a table.

### Building an App

This is the part I like the most. The Agent doesn't just guess and build - it has to grill you first.

```mermaid
sequenceDiagram
    actor P as Person
    participant A as Agent
    participant B as Boglya
    P->>A: Build me a habit tracker for the family
    A->>B: apps_list, templates_list
    A->>B: read the guide, Recipes and Block catalog
    loop Rounds of 2-3 questions
        A->>P: Question + recommended answer
        P->>A: OK / my own answer
    end
    A->>B: spec_validate (spec + Brief)
    B-->>A: issues, advice, open questions
    A->>P: Open question + recommended answer
    P->>A: Answer (goes into brief.decisions)
    A->>B: spec_validate again
    B-->>A: ok
    A->>B: app_create (spec + Brief)
    B-->>A: App link
    A->>P: Here's your App: link
    Note over P,B: The App is live in the web app at once
```

A bit more detail on each step:

1. **Is there one already?** The Agent calls `apps_list` to avoid duplicates, and `templates_list` to see whether a built-in Template is exactly what you asked for.
2. **The grill.** The Agent asks you the six fixed Brief questions in rounds of two or three, each with a recommended answer and one sentence on why, so you can just say "yes". The questions are about concrete moments, not features ( "It is morning and you open the App. What do you want to see first? I recommend: today's habits, each with a tick." ). The six are:
   - `people`: who uses it, together or each for themselves?
   - `daily`: what does a person do in it on an ordinary day, in order?
   - `done`: what does "done" mean for the main thing, and can it be undone?
   - `numbers`: which numbers should be visible at a glance?
   - `sharing`: what is shared and what is personal or private?
   - `elsewhere`: on which device, and how often?
3. **Auto grill.** If you say "you decide" or "just build it", the Agent picks the recommended answers itself, and the Brief records that ( `"mode": "auto"`, every answer `"by": "agent"` ). So it's always visible later who decided what.
4. **Write the App Spec.** The Agent starts from the closest Recipe and adapts it to the Brief.
5. **`spec_validate`.** The server type-checks every expression and returns three lists: `issues` ( blocking ), `advice` ( non-blocking, like "seven Fields in one row is too much on a phone" ), and `questions` - open questions derived from the draft by rule, for example "a check Control has no uncheck - should a tick be removable?". The Agent puts those to you and records your answers in the Brief's `decisions`.
6. **`app_create`.** Rejected without a complete Brief. The server also checks the Brief against the App Spec: every daily activity in the Brief has to point to a View and something in it you can actually do there. ( The server has no LLM, so it can't verify that you were really asked - it checks structure, and that's accepted. )
7. **Done.** The App is live right away, the Agent gives you the link, and you can share it with your people in the web app.

Later changes go through `app_update_spec`, which only stops when a change raises a new open question or contradicts the Brief. The Brief is stored and versioned with the App Spec, so the next Agent that touches the App learns why it is the way it is.

### Using an App

Everyday use is the boring part, in a good way. The same thing can happen from the web app or from chat:

```mermaid
sequenceDiagram
    actor P as Person
    participant W as Web app
    participant A as Agent
    participant S as Boglya server
    P->>W: Tap the check on "Morning run"
    W->>S: Run Action log_day (day = today)
    S->>S: Steps in one transaction, Record History
    S-->>W: Refreshed subject + Records changed + undo receipt
    W->>P: Ticked, with an Undo bar
    P->>A: I did my morning run yesterday too
    A->>S: action_run log_day (day = yesterday)
    S-->>A: Done
    S-->>W: Live update: Record changed
    W->>P: Yesterday is ticked too
```

- In the web app a tap on a **Control** ( a check, switch, counter or button ) runs its **Action**, the Records change, and you get an undo bar. Undo after an Action works for 60 seconds, if nothing else changed those Records in between.
- A counter bound to a Field sends a delta to the server, so two phones adding one both count. Undo of a bound Control, a board move or a Field edit also checks that nobody changed the Record since. Creation and Action retries keep an operation key, so a lost response does not repeat the work (keys last 24 hours; pending web intents live in tab memory).
- From chat the Agent does the same through `action_run`, with the same effect and the same permissions as the Control in the web app. For plain data it uses `records_query`, `records_get`, `records_create`, `records_update`, `records_update_many`, `records_delete` and `records_restore`.
- Agents don't get an undo ( they run the opposite Action instead, e.g. `unlog_day` ).
- Everything ends up in Record History as "person" or "person via client name", so you always know who did what.

Calendars can show a bounded upcoming agenda, with server-counted day markers under the reader's visibility. Board counts and optional sums cover the whole query. Lists and matching metrics can filter or sort by reader-specific Rollups (for example plants needing water), over at most 500 visible parent candidates; larger queries ask you to narrow the filter. Row dates are relative by default; charts preserve refunds and missing observations, and open Views refresh at App-local midnight.

Apps can declare typed **App Settings**, such as a default currency or money per point. Owner/Editor change their values in Settings; everyone in the App reads them, and changes update live with their own history, without creating an App Spec Version. Fields and expressions can read them explicitly; a Field default copies the value for new Records. The Settings screen puts these above General.

On phones, an App can show its Views in a menu or a horizontally scrolling row of tabs below the header. Tabs hide on a downward scroll and return on a small upward scroll; management links open from ⋮. Wide screens keep the sidebar. The App Spec sets the default (`navigation`, absent means menu), and anyone can choose Tabs, Menu or the App default for that App on their device in Settings → General.

Contact text Fields can declare email, phone or URL formats: values validate on write and become tappable links. Integer ratings can declare a five-star display; forms and explicitly bound rating Controls support touch and keyboard, while Viewers read the score. Empty ratings stay unrated.

Numeric values use the UI language's separators and currency symbols without losing exact decimal digits. Fields declare `currency` or `unit`; direct Rollup aggregates inherit them. View selectors have visible labels, and row switches and counters have short captions. Action responses include the refreshed subject with its Rollups separately from directly changed Records.

Tables can declare per-column `totals`, for example `{"amount":"sum","hours":"avg"}`. Their footer covers the full visible filtered query, including unloaded pages and numeric Computed/Rollup columns. On phones, table rows become labelled cards and totals become a compact summary. A Rollup total has the same 500-candidate bound as a derived query; an incomplete query shows an error, never a partial number.

### What's inside an App Spec

An App Spec is built from a few parts that plug into each other:

```mermaid
flowchart TD
    APP["App Spec"] --> ENT["Entity<br/>(e.g. habit)"]
    APP --> VIEW["View<br/>(e.g. Today)"]
    ENT --> FLD["Fields<br/>text, number, date, choice,<br/>relation, rollup, ..."]
    ENT --> ACT["Actions<br/>create, update, trash,<br/>open, navigate"]
    VIEW --> VAR["View Variables<br/>day, period, person,<br/>option, record, text"]
    VIEW --> BLK["Blocks<br/>list, cards, table, board,<br/>calendar, heading, ..."]
    BLK --> CTL["Controls<br/>check, switch, counter,<br/>rating, button, progress"]
    CTL -- "state = expression" --> FLD
    CTL -- "events run" --> ACT
    VAR -. "read by" .-> BLK
    VAR -. "read by" .-> ACT
```

- An **Entity** is one kind of Record ( "Item", "Habit" ), with its **Fields**. It also owns its Records' detail and form layout, and its **Actions**.
- A **View** is one screen and one entry in the navigation, and it's always a list of **Blocks** from a fixed catalog. Blocks follow each other vertically, can share a row ( width `full`, `half` or `third` ) and stack on a phone. No coordinates, no CSS.
- A **Control** is a Block a person operates. Its state is an **expression**, and its events run Actions. The Runtime never guesses a Control from a Field's type - a plain yes/no Field is a switch, and it only becomes a check through a Control.
- An **Action** is a short, all-or-nothing list of steps ( at most 5 ) from a fixed set of verbs: `create`, `update`, `trash`, `open`, `navigate`. No branches, no loops, no waits, and it grants nothing your role doesn't already allow.
- **Expressions** are data too: Field values, comparisons, `if`, date and text functions, the current day ( `{"var": "today"}` ), the current person ( `{"var": "me"}` ), View Variables ( `{"var": "view.day"}` ), and aggregates over related Records ( `count` today, more in slice 3 ). They're total and bounded - size, depth and query cost are limited.
- A **View Variable** is a bit of state on one View ( a day, a period, a person, a choice option, a selected Record, search text ) that you set with a platform selector, like the day strip on top of a habit list. Its value lives in the URL, so a View on a given day can be linked and reloaded.
- **Creation in context**: data Blocks declare explicit create values (literals or View Variables). A guest form names the selected event, and drafts stay with that event. Empty context asks the person to choose first; saves recheck the parent's visibility and write access. Each View has one primary create destination and named secondary actions. Empty Apps show the Brief's first activity as guidance; demo data is opt-in.
- **Conditional presentation**: `visibleWhen` hides things, and `emphasis` / `rowEmphasis` pick one of `neutral`, `emphasised`, `success`, `warning`, `danger`, `subdued`. Rules can carry short reason labels; every matching reason is shown. That's how "overdue" turns a row red and a finished one fades.

The point is that the platform knows nothing about habits, chores or budgets ( ADR 0007 ). A habit check, a "clear bought items" button and a weekly progress bar are all the same mechanism - just different expressions. Common needs come as **Recipes** the Agent adapts, not as platform features.

### Who can do what

```mermaid
flowchart LR
    G["Agent Grant<br/>read / read+write / build"] --> X{"Both allow it?"}
    R["Person's App role<br/>Owner / Editor /<br/>Contributor / Viewer"] --> X
    X -- yes --> OK["Call runs, filtered by<br/>Record visibility"]
    X -- no --> NO["FORBIDDEN or NOT_FOUND"]
```

Every Agent call is the person's own App role capped by the Agent Grant they picked on the consent screen. `read` reads, `read+write` also changes Records and runs Actions, `build` also validates, creates and changes App Specs ( and `app_create` also needs the person to be a Builder ). A Private Record is visible only to its creator and the App's Owners ( and, technically, the Operator, who has the database file - we say this plainly wherever privacy is offered ).

## Examples

### The habit check, from a Recipe

This is the heart of the `tracked-daily` Recipe ( `packages/app-spec/recipes/2-tracked-daily.json` ), trimmed a bit. A habit is "done that day" when there's a Completion Record for it on that day, made by me. So the check is not a Field, it's a count.

The two Actions on the `habit` Entity - one creates the Completion, the other moves it to Trash:

```json
"actions": [
  {
    "key": "log_day",
    "label": "Done",
    "needs": [{ "name": "day", "type": "day" }],
    "steps": [
      { "create": "entry", "values": { "habit": { "this": "$id" }, "day": { "var": "view.day" } } }
    ]
  },
  {
    "key": "unlog_day",
    "label": "Not done",
    "needs": [{ "name": "day", "type": "day" }],
    "steps": [
      {
        "trash": "entry",
        "where": { "and": [
          { "field": "habit", "op": "eq", "value": { "this": "$id" } },
          { "field": "day", "op": "eq", "value": { "var": "view.day" } },
          { "field": "$createdBy", "op": "eq", "value": { "currentPerson": true } }
        ] }
      }
    ]
  }
]
```

And the check itself, as the `leading` part of each row in the Today View's habit list. Its state is "there is more than zero Completions for this habit, on the selected day, by me":

```json
"leading": {
  "control": "check",
  "state": { "fn": "gt", "args": [
    {
      "agg": "count", "from": "entry", "via": "habit",
      "where": { "and": [
        { "field": "day", "op": "eq", "value": { "var": "view.day" } },
        { "field": "$createdBy", "op": "eq", "value": { "currentPerson": true } }
      ] }
    },
    { "value": 0 }
  ] },
  "on": { "check": "log_day", "uncheck": "unlog_day" }
}
```

The `day` comes from a View Variable with a day strip ( `"max": "today"`, so no ticking tomorrow from the web app ), which is also how you record a day you forgot. Drop the `$createdBy` conditions and one tick counts for everybody instead - same mechanism, different expression.

The simplest case is even shorter. In the Shopping List Template the "bought" check is just bound to a Field, no Actions needed:

```json
"leading": { "control": "check", "field": "bought" }
```

### A sample chat

> This is an illustration of how a build conversation goes, written for this README - not a recorded session.

> **You:** Build me a habit tracker for the family.
>
> **Agent:** Sure. A few questions first, each with what I'd recommend.
> 1. Who uses it - does everyone follow the same habits, or their own? *I recommend: common habits, and everyone ticks for themselves, so my run doesn't tick yours.*
> 2. It's morning and you open the App. What do you want to see first? *I recommend: today's habits, each with a tick.*
>
> **You:** Yes to both.
>
> **Agent:** Got it: shared habits, personal ticks, and a Today screen with checks. Two more:
> 3. You ticked a habit by mistake. Should you be able to take the tick back? *I recommend: yes.*
> 4. You forgot to record yesterday. Should you be able to add it today? *I recommend: yes, with a row of recent days at the top.*
>
> **You:** Yes. And show how many times I did it this week.
>
> **Agent:** *( calls `spec_validate`, fixes what it says, then `app_create` )* Done! Your Habit Tracker has a Today View with a tick per habit and a day strip on top, a weekly progress bar against each habit's target, and a Habits View to add or pause habits. Here's the link: …

After that, "I did my morning run" in chat is an `action_run` of `log_day`, and the tick shows up live in the web app.

### Built-in Templates

A Template is a complete App ( an App Spec plus its Brief ) you can create unchanged. The Agent still asks you the questions that matter before it uses one ( for example which stores you shop at ). Right now there are four, in `packages/app-spec/templates/` and `packages/app-spec/src/templates.ts`:

- **Shopping List** - a shared grocery list with store chips ( Lidl and Aldi to start with, an item with no store is for any store ), a check per item, and a "Clear bought items" button.
- **Family Todo** - household tasks with a person and a due date: My tasks, Day, All tasks. A task is ticked off once ( a check list, no status flow ), and an open task past its due date is shown as overdue.
- **Habit Tracker** - the `tracked-daily` Recipe as written: a day strip, a check per habit, weekly progress, the streak and a "done today" metric.
- **Chore Calendar** - who does which chore on which day: Day, My chores, All chores.

Family Todo and Chore Calendar send a Reminder about the date ( to the Assignee, else the creator ), but never about something already done.

### Recipes

Recipes are tested example Apps that the Agent reads over MCP ( `boglya://recipes` ) and adapts. There's no platform code behind them. The eight in `packages/app-spec/recipes/`:

1. **Done once** ( `done-once` ) - a to-do or shopping item, a check bound to a yes/no Field.
2. **Tracked daily** ( `tracked-daily` ) - a habit or a medicine, one log Record per completion, a day strip.
3. **Counted daily** ( `counted-daily` ) - glasses of water towards a daily target, with a counter.
4. **N times a period** ( `n-times-a-period` ) - three workouts a week, any days.
5. **Amounts by period** ( `amounts-by-period` ) - expenses with a period stepper, totals and a chart by category.
6. **Status flow** ( `status-flow` ) - a board with to do, doing, done, and a "next step" button.
7. **Copy a Setting on create** ( `copy-setting-on-create` ) - preserve the current Setting as a Record value.
8. **Recurring task** ( `recurring-task` ) - completion moves the same Record to the next Occurrence.

All eight run on this deployment, slice 3 parts ( `streak`, sums, `metric`, `chart` ) included.

## The words we use

The full glossary is in [CONTEXT.md](CONTEXT.md), and we use those words exactly ( capitalised ) in code, docs and the MCP guide. The ones you'll meet first:

- **Operator** - the person who installs and runs a deployment and invites others. **Circle** - the Operator plus everyone they invited.
- **App** / **App Spec** - an application and its declarative description. Data, never code.
- **Entity**, **Field**, **Record** - one kind of thing, its properties, one item.
- **View**, **Block**, **Control** - a screen, a building piece of it, a piece you operate.
- **Action** - a named, all-or-nothing operation on a Record. **View Variable** - state on one View.
- **Recipe** - an example the Agent adapts. **Template** - a whole App Spec to start from.
- **Brief** - the recorded answers about who uses an App and how.
- **Agent** - any MCP-capable assistant. **Agent Grant** - the access level you give it.
- **Runtime** - the one web app that renders every App.
- **Trash**, **Reminder**, **Record History**, **Private Record** - you can guess, but the precise meaning is in CONTEXT.md.

## Running it

We use pnpm 11.9.0 ( pinned in `package.json` ). If you don't have it installed globally, `npx -y pnpm@11.9.0` works the same everywhere below - I'll write `pnpm` for short.

### Locally

There's no hot-reload dev server yet, so for now running it locally means: build the web app, then start the real server, which also serves the built PWA. The server is TypeScript that Node runs directly ( the Docker image uses Node 22.22 ).

```sh
pnpm install
pnpm --filter @boglya/web build

mkdir -p "$HOME/.boglya-dev"
export BETTER_AUTH_SECRET=$(openssl rand -hex 32)   # keep the same value between runs
PUBLIC_URL=http://localhost:3000 DATA_DIR="$HOME/.boglya-dev" \
  node packages/server/src/cli.ts serve
```

On the first start the log prints a one-time `setupToken` ( valid 24 hours ). Open http://localhost:3000/setup, enter it, and you're the Operator. If it expires, `node packages/server/src/cli.ts setup` prints a new one ( with the same environment ). HTTPS is needed outside localhost - sessions, passkeys and Agent authorization depend on a stable public origin.

### Tests

```sh
pnpm -r typecheck
pnpm test                      # unit and integration tests in every package
pnpm --filter @boglya/web e2e  # builds the PWA, then runs the Playwright suite
```

The e2e command builds and serves the production bundle with its actual CSP, and runs in Chromium ( install it once with `pnpm --filter @boglya/web exec playwright install chromium` if you don't have it ). There's also a storage benchmark: `pnpm --filter @boglya/server bench`.

Before merging to `develop`, run `scripts/gate.sh` ( it merges `origin/develop`, then runs the typecheck, every package's tests and the whole e2e suite, and stops on the first problem ). GitHub CI is deliberately minimal - typecheck and unit tests only, before a staging deploy or on `main` - because Actions minutes cost money; the e2e suite runs only locally.

Shared use has a [family acceptance spec](packages/web/e2e/family.spec.ts) with Owner, Contributor and Viewer in three simultaneous browser contexts, and a [ten-member concurrency test](packages/server/test/multi-user.test.ts). They reuse the [ten-App fixtures](packages/server/test/acceptance/ten-apps/README.md), with explicit privacy and creation context.

### Self-hosting with Docker

You need a host with Docker Engine and the Compose plugin, and a **dedicated hostname** ( for example `circle.example.com` ) pointing at it, with TCP 80/443 and UDP 443 open. Boglya has to live at the root of that hostname. The compose file runs Boglya plus a Caddy container for automatic HTTPS.

```sh
cp .env.example .env
chmod 600 .env
openssl rand -hex 32   # put this into .env as BETTER_AUTH_SECRET
# set DOMAIN=circle.example.com and PUBLIC_URL=https://circle.example.com in .env
docker compose --env-file .env -f deploy/compose.yaml up -d --build
```

Then grab the setup token from `docker compose --env-file .env -f deploy/compose.yaml logs boglya` ( keep those logs private - the token gives control of the Circle ) and open `/home/setup`. The image also has `boglya setup`, `recover-operator`, `backup` and `restore <dir>`.

Backups run every night at 03:00 in the Circle's timezone and the seven newest are kept. Copy the newest complete backup off-host with `deploy/copy-backup.py`; it verifies the destination before publishing the copy (see the operator guide). Trash keeps things for 30 days by default ( `TRASH_DAYS` ). Everything about operating it ( invitations, recovery, backups, restore, limits ) is in the [operator guide](docs/operator.md), and Reminders with browser/PWA notification setup ( VAPID keys etc ) are in the [notifications guide](docs/notifications.md). Installing a single App on a phone or computer as its own app is in the [install guide](docs/install.md).

### Connecting an Agent

The Agent connects to `https://<your-host>/mcp` over OAuth - no client ID or secret to enter, Boglya handles client registration itself ( CIMD on, Dynamic Client Registration off unless you set `DCR_ENABLED=true` ). On the consent screen you pick the **Agent Grant**: read, read+write, or build. To build Apps you also need to be a Builder ( the Operator sets that in Admin ).

- **claude.ai:** add a custom connector with the URL `https://<your-host>/mcp`, leave client ID and secret empty, connect, sign in, choose the grant.
- **Claude Code:**

  ```sh
  claude mcp add --transport http boglya "https://<your-host>/mcp"
  ```

  then `/mcp` in the interactive client, select `boglya` and authenticate.
- **ChatGPT:** in developer mode, add a custom MCP server with that URL and OAuth authentication, automatic client metadata.

You can see and revoke every connection under Connections in the web app, and revoking blocks the very next call. Each connection is limited to 60 MCP calls a minute by default.

## Repo layout

Boglya's icon layers, generated assets and regeneration instructions are in [`brand/`](brand/README.md).

```
packages/
  app-spec/   the App Spec contract: JSON Schemas, validator, expression evaluator,
              Block catalog, Brief rules, the Recipes and the built-in Templates
  server/     Node.js server: web API, MCP tools and guide, OAuth, SQLite and
              migrations, live updates, Reminders and push, backups, the CLI
  web/        the Runtime: React PWA, service worker, Playwright e2e tests
docs/
  adr/        the decisions and why we took them (0001 to 0008)
  plans/      design docs and plans, e.g. blocks-protocol.md, dsl-v2-design.md
  research/   OAuth compatibility and storage benchmark results
  qa/         QA findings
deploy/       compose file, Caddyfile, smoke test, staging setup
spikes/       the early OAuth/MCP spike
CONTEXT.md    the glossary
PRD.md        the product requirements
```

Good starting points, depending on what you want:

- the App Spec rules: [`packages/app-spec/README.md`](packages/app-spec/README.md)
- what the server does with an App: [`docs/dsl-v2-server.md`](docs/dsl-v2-server.md)
- what an Agent reads when it connects: [`packages/server/src/mcp/guide.md`](packages/server/src/mcp/guide.md)
- the reasons behind Blocks, Actions, Controls and the Brief: the [ADRs](docs/adr/)

Recurrence is implemented as an optional Field linked to a date, with Entity `completedBy`. Completing a recurring Record moves the same Record to its next Occurrence and leaves it open until its end date; web Undo restores its previous date. The EN/HU structured picker supports day/week/month/year intervals, completion basis and an inclusive end date. Recipe 8 (`recurring-task`) demonstrates it; use tracked-daily child Records for completion counts. HTTP/MCP recurring completion requires a previously read date in `ifValues`, including subject Action runs.

## Status and roadmap

So, recap: where are we.

**What's in**

- Setup token, Operator recovery, invites, passkey or password sign-in, account recovery, the Operator admin screen.
- OAuth and MCP, tested live with claude.ai, Claude Code and ChatGPT.
- The App Spec ( `"dslVersion": "2"` ) with Views of Blocks, Controls, Actions with undo, View Variables, conditional presentation, Relations, Rollup Fields, board and calendar Blocks ( a calendar's day can be a View Variable ), "Filter and sort" for a person on a Block.
- Below 768 px, boards show one full-width column with a native selector and direct server paging; column counts and sums still cover the complete visible board. Wider boards show all columns.
- Inspecting Records through separate Open links, Relations, related Records or Action `open` keeps the originating View's selected Record, period and refinements; a removed View falls back to the App's default destination.
- Relation filters in "Filter and sort" use authorized search and paging, retain unavailable selections, and keep full-query totals. Relation sorting stays unavailable.
- Every refinable list, table and cards Block also has “Search titles”: a literal, accent- and case-insensitive substring of its one title Field, applied before paging and to full-query totals. Search lives in the URL, returns with the View origin, and is left out on a Block whose filter already uses a text View Variable (its own search). Reset clears search, filters and sort.
- HTTP Record queries and MCP `records_query` accept `fields` projection, always including the title; `fields: []` requests title-only. Relation option queries use it to skip unrelated Rollups and Relations. MCP Record mutations batch their refreshed results and authorize retries without presenting Records.
- Same-record Computed Fields: exact decimals, comparisons, text and calendar arithmetic, App Settings, reader-independent App-timezone today/now, with display, filter, sort and aggregate support. Entity assertions validate related values on writes and Action steps; unrelated edits preserve existing violations.
- Numbers ( slice 3 ): `count`, `sum`, `avg`, `min`, `max` and `streak` in Rollup Fields and row expressions, the `metric`, `chart` ( bar, line, pie ) and `heatmap` Blocks, and `records_query` with `aggregate` and `groupBy` for Agents ( "how much did we spend in October?" ). Decimal sums are exact.
- Metric comparisons can follow the preceding selected week, month or year, including historical selections, with `offset: -1` on a period View Variable's filter value. Calendar alignment is required for variables used with offsets; offset-free arbitrary ranges still work. Recipe 5 demonstrates it.
- Evaluation shares a request budget across nested Rollups and aggregates (100 000 visible rows, five seconds). Too much work gives a clear error, never a partial number. An Action that committed still returns success and its write receipt when refreshing its values exceeds that budget; the web app keeps Undo. Details: [server design](docs/dsl-v2-server.md#shared-evaluation-budget).
- Data Block Field references can opt into one-Field editing with `editable: true` for stored text, number, decimal, choice, date and dateTime Fields. Save/Cancel, conditional conflict resolution and Undo use the existing Record write path. Only bare tables derive numeric/choice editing; default Views stay lists. Entity detail editing still uses its form.
- A form asks before it overwrites a Field someone else changed meanwhile ( "Keep mine" / "Use theirs" ), including changes saved before a live update arrives. HTTP Record PATCH and MCP `records_update` accept optional per-Field `ifValues`, checked atomically after authorization; omitting them keeps last-write-wins. Each App can have its own theme on a device. [Browser frame and splash colours](docs/install.md#browser-frame-status-bar-and-first-paint) follow the page or the platform, depending on the window.
- The Brief gate, open questions, advice, Block catalog and Recipes over MCP. After schema success, `spec_validate` returns independent feedback alongside semantic or feature errors; the guide derives availability from the same registry as validation and the catalog.
- The 19 MCP tools include `records_update_many`, which sets Field values on up to 100 distinct Records in one App atomically. HTTP accepts the same batch at `PATCH /api/apps/:id/records`. Both check current permissions on retry.
- App roles, sharing, Private Records, Record Trash and App Trash, App Spec Versions with restore and `CONFLICT` on concurrent changes.
- MCP `app_update_spec` accepts a full App Spec or 1–50 JSON Patch operations (`add`, `remove`, `replace`, `test`), with atomic validation, applied-path confirmation and safe idempotent retries.
- Record and App History, `record_history`, and restoring one earlier Field value under current edit rights.
- Owner App archives (Spec Versions, Records including Trash, History and person references), with atomic Builder import into a new App and non-login Historical Identities. See [recovery](docs/recovery.md).
- Live updates coalesce ordinary Record changes in fixed 50 ms windows with serialized refreshes across Entities; access changes, Trash/restore, App Settings, App Spec changes and reconnects reauthorize immediately. Date Reminders with web push, English and Hungarian, nightly backups and restore, and a verified off-host copy script.
- Four built-in Templates.

**Not built yet**

We're not quite there yet with these - some are planned for M2 and M3 in the [PRD](PRD.md), some are simply not done:

- File Fields ( no uploads or photos yet ).
- Circle Templates and Template Files.
- App subdomains ( Apps live at `/a/<slug>` ), and the offline read-only cache.
- "Assigned to you" and activity notifications ( only date Reminders are in ).
- The Inventory and Expense Tracker Templates from the PRD ( the Recipes cover them; no Template yet ).
- The production acceptance on a real VPS with all three Agent hosts is still pending.

And some things went away when dslVersion 1 was removed and haven't come back yet - one-Field editing in details, sorting by clicking a column header, activity statistics under a detail. Table totals and phone cards are back, with totals covering the full query. And yes, the old dslVersion 1 Apps were deleted with their data, not converted.

1.0 is when M3 is done. Still a fair way to go - but the core is there and it already works :)

The [ten-App acceptance corpus](packages/server/test/acceptance/ten-apps/README.md) runs in the server Vitest gate: complete Specs and Briefs, deterministic seeds, Actions, Rollups and Block numbers, Contributor/Viewer permissions, Private Records, pagination and empty Apps. The matching Playwright spec checks every View at phone and desktop widths for serious accessibility issues and page overflow.

## License

[AGPL-3.0](LICENSE). Security reports: see [SECURITY.md](SECURITY.md).
