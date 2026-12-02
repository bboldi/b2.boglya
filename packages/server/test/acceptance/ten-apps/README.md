# Ten-App acceptance corpus

The ten Apps from the November 2026 product review live here permanently. `specs/*.json` contains each original App Spec and Brief, with an explicit `Europe/Budapest` timezone. These are test fixtures, not built-in Templates or demo data for new Apps. Edit the JSON directly; no Python generator is needed.

`seeds.json` gives each Record a stable `key`, separate from its title. Relations use `@entity:key`; Actions name the same keys. `corpus.ts` checks all dependencies before writing, resolves forward references in stable dependency order, then creates Records and runs Actions through HTTP. Duplicate titles are safe; missing keys, duplicate keys and cycles fail. There are no guessed references or fabricated creation timestamps.

Clock: `2026-11-12T23:30:00.000Z`, which is **2026-11-13 in Budapest**. Only `Date` is frozen; real timers keep HTTP and auth working. `{today}`, `{today±N}` use the App day; `{now+Nh}` uses the fixed instant. Bootstrap runs before freezing because the CLI is a separate process. Vitest restores Date after closing its server; Playwright restores it after each test and fixes the browser Date too.

`expected.ts` contains hand-calculated Rollups, metric values and comparisons, chart groups, heatmap days and streaks. `../ten-apps.test.ts` validates with `SLICE4_FEATURES` and the Brief gate, creates Apps over MCP, seeds as Contributor, queries every Block as Contributor and Viewer, checks Action results and write permissions, and adds privacy, 123-Record pagination and empty-App cases. Finding #1 is covered by real derived-list and metric assertions for Plants, Family Budget, Clients and Maintenance, under Contributor and Viewer access and through MCP.

Run the server corpus:

```sh
npx -y pnpm@11.9.0 --filter @boglya/server test test/acceptance/ten-apps.test.ts test/acceptance/ten-apps/seeds.test.ts
```

[`packages/web/e2e/ten-apps.spec.ts`](../../../../web/e2e/ten-apps.spec.ts) uses the same fixtures and HTTP seeder. Every View is checked at 390 px and 1280 px, empty and seeded, as Contributor and Viewer. Serious/critical axe violations, page-wide horizontal overflow, failed Block queries and browser exceptions fail the test. Reading has more than a page; Budget includes a Private expense. Contained board scrolling is allowed.

Slice 2 exercises full-query Reading List board counts with 123 Records, signed refund aggregates, compare-filter advice and App-local midnight queries. Maintenance calendars use a 30-day agenda; Clients and Trip Planner use 14-day agendas. DST, private markers, chart gaps/truncation and budget exhaustion have focused server tests in `test/upcoming.test.ts`; web `views/upcoming.test.tsx` covers mounted midnight/visibility refresh, agenda paging, board totals, markers, relative dates and ambiguous times. Number rendering tests cover signed bars and refused pies. E2e is left to the merge gate.

Family Budget declares the shared display currency as a text App Setting (default EUR, with suggestions). Its monetary Fields refer to `app.currency`; `expected.ts` checks the values as both Contributor and Viewer. The baseline amounts stay the same. Changing the currency would relabel them, without converting.

Finding #16 adds totals to its expense archive (673.74 EUR) and makes the over-limit categories a table with limit/spent totals (100.00/110.50 EUR). These cover stored and Rollup columns. A Private 9.99 expense changes the Contributor/Owner totals to 683.73 and 120.49 while a Viewer keeps the baseline. Empty totals, full-query pages, all five operations, precise decimals and limit/budget failures have focused tests. E2e assertions cover the nonsticky desktop footer and the compact phone summary with labelled rows; e2e is not run in this worktree.

Party Planner and Trip Planner declare explicit create values for dependent Relations and `selectFirst` with stable date order on parent selectors. `expected.ts` records the chosen parent, child count and the person-filtered packing result. The corpus checks explicit empty selection separately from an empty list; the phone e2e case checks the prompt, selection, captured form context and primary control placement. These fixtures exercise real creation behavior without adding demo data to people's Apps.

Slice 4 adds Pantry low-stock Computed flags (four low items, independently of the manual shopping switch), Trip duration (three/eight days) and its end ≥ start assertion, and days-since-watering on each Plants watering Record. Plants last/next/thirsty remain Rollups: they depend on other Records, so making them Computed would violate the same-record contract. Slice 5 queries these Rollups in Need water and its matching count, with an All plants list for creation and unwatering. The Settings-copy Recipe pairs a live Computed estimate with stored historical amounts.

Slice 5 adds over-limit categories (Fun: 1), clients with unpaid invoices (Kávé Bár and Northwind: 2), assets with open jobs (3), and thirsty plants (Monstera and Pothos: 2). Focused server tests cover 500/501 candidates, Boolean filters, exact decimals, multi-page derived sorting, shared budgets, chains and cursor invalidation while hiding Private child mutations. The e2e View assertions are updated but not run in this worktree.

## Several people using one App

[`family.spec.ts`](../../../../web/e2e/family.spec.ts) keeps three signed-in contexts open together: parent (Owner), kid (Contributor) and grandparent (Viewer). It covers live list/counter/metric/calendar updates, concurrent UI taps, refused Undo after another person's write, both form-conflict choices, role enforcement, Private Records across read surfaces, live currency relabeling, human/MCP attribution in Record History, and separate Party Planner selections creating guests under the correct event. The existing invitation, cookie, CSP and context fixtures are reused. Only Date is fixed; waits use UI, response and request-barrier signals. A test-only stale SSE cursor provides an immediate subscription handshake without waiting for a heartbeat.

[`family.ts`](../family.ts) extends the Pantry Spec with explicit item privacy, a currency Setting, an expiry calendar, a cupboard quantity Rollup shown in a list, and a stock-use Action. These additions are test fixtures only. The Rollup list checks reader-specific values, and a "Full cupboards" list and count filter by that Rollup (slice 5): the kid's Private stock fills the cupboard for the parent and the kid, never for the grandparent.

[`multi-user.test.ts`](../../multi-user.test.ts) sends concurrent HTTP work as ten Contributors: retried creates, three retried increments each on one shared counter, retried Action runs and Private/Shared visibility changes. Identical keys across members must remain independent; retries within one member must return the same operation. Final IDs, authors, counter revisions, per-reader lists, metrics, calendar counts, Rollups and direct Record/History access are checked against the complete final dataset, including the Owner's broader visibility.

To run just these tests, build the web bundle first, wait for other Playwright runs to finish, then run:

```sh
npx -y pnpm@11.9.0 --filter @boglya/server test test/multi-user.test.ts
npx -y pnpm@11.9.0 --filter @boglya/web exec playwright test e2e/family.spec.ts
```

Pantry and Chore Points declare phone tabs (`navigation: "tabs"`); the other fixtures keep the menu default. The focused web `e2e/view-navigation.spec.ts` covers phone switching, management, device overrides, scroll behaviour, axe and contained horizontal overflow.

Clients declares email/phone text formats and seeds each client's contact values; `expected.ts` checks their exact values for Contributor and Viewer. Reading List's existing 1–5 integer score uses `display: "rating"`, a supporting Field-bound rating Control on Shelf, and read-only stars in All books. The focused field-formats acceptance suite checks HTTP/MCP validation, en/hu errors, Action rollback, idempotent edits, conditional Undo and grandfathering. `field-formats.spec.ts` covers phone contact links and touch/keyboard ratings; e2e is left for the manager to run.
