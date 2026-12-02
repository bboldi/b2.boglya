# Research evidence release (P1–P7)

Status: 2026-11-25. This release implements the product work items P1–P7 of the research plan (`b2.boglya.research/docs/boglya-improvement-plan.md`, sections 1, 2 and 4). Review details are in `docs/grill/r1–r3-codex.md`. A Codex CLI worker (`gpt-6.2-sol`, xhigh) wrote the code item by item. Claude reviewed each diff, sent follow-up rounds where needed, ran the gate and committed. The author delegated the six follow-up decisions to Claude.

- **Branch:** `research/evidence-release`, one commit per item, based on `origin/develop` at `95c3a3b`.
- **PR:** https://github.com/bboldi/b2.boglya/pull/71 (base `develop`, not merged).
- **Release SHA (tested and built):** `b94e147dc6d7c17dc87a188b4aaf23c219a19621` (commit "resolve the evidence-release open questions"). The commit that records this SHA sits on top of it and changes only documentation.
- **Docker image** (built from a clean clone of that SHA):
  - tag `boglya:evidence-b94e147dc6d7c17dc87a188b4aaf23c219a19621` (local only, no registry);
  - image ID (config digest) `sha256:c28906dce1d5db3c9bbe8072aa02f09bc31d6aa5f11bb74bdd4a9a94debaa41b`.
- **No release tag was pushed.**

## Settled decisions kept

- App Field defaults stay create-only. There is no backfill.
- No Imperative Arm code is in this repo, only seams: an injectable MCP registry and injectable Record History descriptors.
- `app_update_spec` still takes a whole spec or a JSON Patch.
- No new Blocks, expression functions, web structural editor or Grant changes.
- Production defaults are unchanged, except for:
  - the P2 guard;
  - the P1 startup check;
  - the P7 additive tool and route;
  - build identity in diagnostics and in the MCP version (P3);
  - duplicate element ID validation (P4 follow-up).

## Items

### P1: composition and history seams. Status: done

- Commit `0dc761d`.
- `startServer(cfg, { mcpFactory })` builds the MCP endpoint over the server's own `db`/`auth`/`cfg`.
- `mcpHandler(deps, { registry })` takes a `ToolRegistry` (`{ grants, register(add, deps) }`). The built-in registry is exported as `builtInRegistry`, so a research registry can extend or replace it.
- Every registry goes through the same layers:
  - Host/Origin check;
  - bearer resolution and live recheck;
  - Agent Grant preflight;
  - the shared `add` wrapper, which applies the rate limit and error mapping.
- Startup fails in two cases: a registered tool has no grant, or a grant has no tool. An unknown incoming tool name gets the SDK protocol error (`-32602 Tool … not found`), and the server keeps serving.
- History seam: `HistoricalFieldDescriptors` (`domain/history-descriptors.ts`). The default is `specVersionDescriptors`, backed by App Spec Versions. `startServer(cfg, { historyDescriptors })` supplies another source. It is used by HTTP history, MCP `record_history` and the labels of removed choices on current Records.
- ADR: `docs/adr/0011-mcp-composition-and-record-history.md`.
- Tests:
  - `test/mcp.test.ts`: an injected tool is checked against auth, Host/Origin, grant 403 (same challenge as the built-ins), rate limit, error mapping and revocation; a missing grant or a missing tool fails at startup; an unknown tool still works after the error.
  - `test/history.test.ts` and `test/mcp.test.ts` use a test-only descriptor source with the old App Spec Version rows deleted. HTTP and MCP history both show `7 → 9` and `Lidl → Aldi`. Without the source the same test shows `null`/option ID, which proves the test discriminates.
- Deviation: a follow-up round moved the descriptor source from a per-call parameter to composition level, so both surfaces use it.

### P2: preservation guard and suite. Status: done

- Commit `4162100`.
- The guard: if `app_update_spec` (whole spec or patch) changes an existing App Setting's type in place, the server returns `VALIDATION_ERROR` at `/settings/<i>/type`. The agent must declare a distinct App Setting with a new Key. Nothing changes: no App Spec Version, no value, no history, no live event.
- `app_spec_restore` rejects two kinds of restore the same way:
  - one that would change an active App Setting's type;
  - one that would reactivate a removed App Setting whose stored value has another type. This can happen only with versions saved before the guard.
- The guide, the tool descriptions and the App Spec README were updated. ADR: `docs/adr/0012-app-setting-types-are-immutable.md`.
- Tests:
  - New file `test/acceptance/preservation.test.ts` (7 scenarios): type change → edit → restore → restore forward; a removed Field's Key reused; removed choices; tightened constraints; Relation changes; a private Record in Trash; App Settings. Each step checks stored slots by Field ID, active values, identities, privacy and Relations separately. Whole Records are never byte-compared.
  - A legacy-restore regression test in `test/app-settings.test.ts`.
- Deviation: two existing tests asserted the old reset-on-type-change behaviour (`test/app-settings.test.ts`, `app-spec/test/settings.test.ts`). The P2 guard replaces that behaviour by design, so they now assert the rejection. Neither encoded a settled decision.
- The suite found no other preservation bug.

### P3: observation, maintenance control, build identity. Status: done

- Commit `568ed6c`.
- Observer: an optional `McpObserver`, passed as `startServer(cfg, { observer })` or `mcpHandler(deps, { observer })`. It is off by default.
  - It emits one event per JSON-RPC message.
  - Each event has the request ID, call ID, method, tool, start time and duration, the outcome (`ok` / `tool_error` / `protocol_error` / `http_error`), the error code, the person/connection, and the committed mutations: App Spec Version seq, `record_event` and `app_setting_event` IDs. Mutations are correlated through AsyncLocalStorage, after commit.
  - It covers dispatched calls, validation failures, grant 403s, 401, 413, parse errors and unknown tools.
  - It gets metadata only. `log.ts` is untouched, and a test asserts that arguments do not appear in logs. If the observer throws, the call still completes and the failure is counted once.
- Maintenance: `startServer(cfg, { maintenance: 'manual' })` starts no timers for the scheduler and the Reminder worker. `server.runMaintenance(now?)` runs one pass. Passes are gated per hour (Trash) and per local day (backup), so pass a later `now` for another pass. Auth timers are untouched.
- Build identity comes from the `BOGLYA_VERSION`/`BOGLYA_COMMIT` build args, with fallbacks to `package.json` and `git rev-parse HEAD` or `unknown`. It appears in `/api/admin/status` as `{version, commit}` and in MCP `serverInfo.version` as `<version>+<sha>`.
- The Dockerfile and both deploy workflows pass the build args. This only adds `--build-arg` to an existing step; there are no new jobs.
- `docs/operator.md` was updated.
- Tests: 6 in `test/mcp.test.ts` (observer outcomes and correlation, denial events, no payload in logs, a throwing observer, and serverInfo version from the manifest or build environment) and 1 in `test/scheduler.test.ts` (manual maintenance).
- Deviation:
  - Claude added the `now` parameter to `runMaintenance`.
  - Host/Origin denials and 401s happen before the body is read, so their events have a null request ID and tool. The client trace provides correlation for these events.

### P7: bulk Record update. Status: done

- Commit `4fceccf`.
- The new MCP tool `records_update_many` (read+write) and HTTP `PATCH /api/apps/:id/records` take `{ items: [{ recordId, values, ifValues? }] }`, with 1–100 distinct Records, all or nothing.
- Each item goes through the single-Record `patchRecord` path, in one transaction and one Evaluation Budget. Because of that, these work as for single updates:
  - per-Record authorization and privacy;
  - `ifValues` conflicts;
  - Record History (one event per Record);
  - Recurrence;
  - live invalidations.
- One idempotency key covers the batch (MCP argument, HTTP `Idempotency-Key`), and a replay reauthorizes every Record.
- Errors point at `/items/<i>/…`.
- Tests:
  - `test/acceptance/record-update-many.test.ts` (4): malformed, unknown-property, duplicate, >100, missing, another person's private Record (same NOT_FOUND as the single path) and `ifValues` conflicts, with HTTP/MCP parity and no partial write, history or live event; order, history and live events across replay (HTTP and MCP); replay after demotion, grant reduction and revocation.
  - `test/record-projection.test.ts` (1): Computed and Rollup Fields, and budget rollback.
- Tool count: 19. The stale "17 tools" test title (`test/mcp.test.ts`), the README and `docs/dsl-v2-server.md` are corrected.
- Deviations:
  - A separate tool, not a second shape of `records_update`. This keeps `records_update`'s input and output schemas byte-for-byte unchanged and makes the batch schema unambiguous for models.
  - Codex first added `ifSeq`/`ifUpdatedAt` preconditions. A follow-up round removed them, because the single path has only `ifValues`.
- P4's paired suite covers bulk update (rows "Bulk update …").

### P4: boundary and permission conformance. Status: done

- Commit `416f49e`.
- Closed boundary (`test/acceptance/boundary.test.ts`, 59 passed with no skips):
  - Cases: unknown Block, function and property; dangling references; reused IDs; derived-Field cycles; excessive nesting; expression/query budgets.
  - Each case is rejected over HTTP, MCP whole spec and MCP JSON Patch.
  - `spec_validate`, MCP `app_create` and HTTP App import report duplicate IDs with the same issue path and message as the update paths. `spec_validate` accepts the retired-ID draft because it has no App history.
  - The update and draft checks compare canonical DB snapshots of the App, App Spec Versions, Records, History and App Settings. The creation checks verify that no App is saved.
- Inert rendering (`e2e/boundary-render.spec.ts`):
  - Hostile-looking but accepted strings in App, View, Field and choice labels, Brief text, App Settings and Record values render as literal text on real Runtime screens.
  - No dialog, no injected element, zero CSP violations.
- Icon fallback: an unknown App icon name renders the documented fallback. This is tested in the same spec and documented in `docs/dsl-v2-server.md`. The enum stays open.
- Paired conformance (`test/acceptance/conformance.test.ts`, 17 tests):
  - The same fixtures run over an HTTP session and over MCP.
  - Covered: roles × Agent Grants × shared, own-private and others'-private Records; Actions; aggregates; Record and App History; Relations to private Records; bulk update; replay with original rights, after demotion, after write-grant removal and after connection revocation; bearer tokens against Governance endpoints (sharing, role change, App deletion, Trash purge, Circle settings).
  - Report: `docs/evidence/conformance-report.md`, **571/571 PASS**. `npm run test:conformance` regenerates it in `packages/server/test-results/`.

### P5: five cross-surface workflows. Status: done

- Commit `3093f31`.
- `e2e/cross-surface.spec.ts` keeps one Runtime page open per workflow. It measures convergence from the MCP or web response to the DOM check, with a 5 s bound, and records server call IDs from the P3 observer.
- Results of this run (`docs/evidence/cross-surface/summary.md` plus 5 JSON traces): 11 checks, **12–135 ms**.

| Workflow | What it checks |
| --- | --- |
| 01 | Agent create, update and bulk update appear in the open Runtime. |
| 02 | A web checkbox Control's result is read by MCP. |
| 03 | The agent adds a View, a Field and an Action; the person navigates, edits the Field in the form and runs the Action, and the effect is confirmed over MCP. |
| 04 | Restore of the previous version while the person is on the removed View (see deviation). |
| 05 | The owner demotes a Contributor to Viewer through Governance; the web Controls become read-only and the MCP write is denied. |

- Workflow 04 in detail: the open Runtime drops the View from navigation and shows the existing "This page could not be found." content in its place. There are no page errors, navigation to List works, and the Field and Action are gone.
- `docs/dsl-v2-server.md` §5 states that Action undo is a **web-only Data Change** asymmetry, not a Governance Operation.
- Deviation: Codex first changed `AppShell.tsx` to redirect to the first remaining View. Claude had it reverted because production behaviour is frozen. The test now records the current behaviour, and a `TODO(research)` notes the redirect as a possible improvement.

### P6: clean build and release. Status: done (no tag, by instruction)

- Full gate (`scripts/gate.sh`) on `b94e147`, all passed (a first run had one layout-timing failure in `e2e/view-navigation.spec.ts:74`, unrelated to the change; it passed 3/3 alone with and without the change, and the full rerun passed):

| Check | Result |
| --- | --- |
| typecheck | ok |
| app-spec | 477 passed |
| server | 790 passed, 0 skipped |
| web | 580 passed |
| e2e (Playwright, includes the new specs) | 125 passed, 17.3 min |

- Docker image from a clean `git clone` at `b94e147`:
  - built with `--build-arg BOGLYA_VERSION=1.0.0-research.1 --build-arg BOGLYA_COMMIT=b94e147…`;
  - started with only `PUBLIC_URL` and `BETTER_AUTH_SECRET` set: `/healthz` 200, "Boglya listening", unauthenticated `/mcp` 401;
  - inside the container the build identity is `{"version":"1.0.0-research.1","commit":"b94e147dc6d7c17dc87a188b4aaf23c219a19621"}` and the MCP version is `1.0.0-research.1+b94e147dc6d7c17dc87a188b4aaf23c219a19621`.
- The source SHA, the image label `git-sha`, the image env `BOGLYA_COMMIT` and the reported build identity agree.
- Image ID `sha256:c28906dce1d5db3c9bbe8072aa02f09bc31d6aa5f11bb74bdd4a9a94debaa41b`. There is no registry, so there is no repo digest; the image ID is the content digest of the local image.
- Not done:
  - the research integration probe (it lives in the research repo, R1/R2);
  - a check of `serverInfo.version` over OAuth against the container (the in-process MCP test covers it);
  - a check of `/api/admin/status` against the container (it needs an operator session).

## Decisions on the open questions

The author delegated these to Claude after the first review. Implemented in commit `b94e147`.

1. **P4, `spec_validate` and draft-only rules.** Draft validation, creation and updates share the duplicate-ID check because it needs only one App Spec. MCP `app_create` previously rejected duplicate IDs as unknown IDs, and HTTP App import accepted duplicate App Setting IDs. Both now return the shared issue. The tool input stays unchanged. Update paths check retired IDs using App history.
2. **P5, removed open View.** The pre-freeze Runtime keeps navigation available and shows "This page could not be found." without a page error. The paper reports that observed behaviour, and the redirect stays a post-freeze `TODO(research)` in `cross-surface.spec.ts`.
3. **P7, tool shape.** `records_update_many` stays separate so each tool has one strict input schema and its own description for Agents. The `records_update` contract stays intact.
4. **P2, legacy restores.** A restore across an App Setting type change keeps returning `VALIDATION_ERROR` under ADR 0012 because a silent empty value would hide data loss. The error directs the person to create a distinct App Setting with a new Key.
5. **P3, version.** The three product packages use `1.0.0-research.1`, and MCP reports `1.0.0-research.1+<sha>` to identify the release and its source.
6. **P3, early denials.** The client trace provides enough correlation. Host/Origin and 401 checks run before body parsing, so these observer events have no request ID or tool name.

## Commands for the new suites

```sh
# from the repository root; pnpm via npx as in scripts/gate.sh
npx -y pnpm@11.9.0 install --frozen-lockfile

# P1, P3 (seams, observer, maintenance, build identity)
cd packages/server && npx vitest run --maxWorkers=1 test/mcp.test.ts test/history.test.ts test/scheduler.test.ts

# P2 preservation suite and guard
cd packages/server && npx vitest run --maxWorkers=1 test/acceptance/preservation.test.ts test/app-settings.test.ts
cd packages/app-spec && npx vitest run --maxWorkers=1 test/settings.test.ts

# P7 bulk update
cd packages/server && npx vitest run --maxWorkers=1 test/acceptance/record-update-many.test.ts test/record-projection.test.ts

# P4 boundary suite and paired conformance report (writes packages/server/test-results/conformance-report.md)
cd packages/server && npx vitest run --maxWorkers=1 test/acceptance/boundary.test.ts
cd packages/server && npm run test:conformance

# P4 inert rendering and P5 cross-surface workflows (traces in packages/web/test-results/cross-surface/)
cd packages/web && npx -y pnpm@11.9.0 build && LOG_LEVEL=silent npx playwright test --workers=1 e2e/boundary-render.spec.ts e2e/cross-surface.spec.ts

# P6 everything, then the image
scripts/gate.sh
docker build --build-arg BOGLYA_VERSION="$(node -p 'require("./packages/server/package.json").version')" \
  --build-arg BOGLYA_COMMIT="$(git rev-parse HEAD)" --label git-sha="$(git rev-parse HEAD)" -t boglya:evidence .
```
