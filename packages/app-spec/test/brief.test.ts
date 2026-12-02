import { test, expect } from "vitest";
import { BRIEF_QUESTIONS, validateBrief } from "../src/index.ts";
import { expectIssue, expectIssues, recipe } from "./helpers.ts";

// README.md §11. Recipe 2 (habits) is the fixture; its Brief has four activities and no decisions.
const check = (fn: (b: any, s: any) => void, n = 2) => { const { spec, brief } = recipe(n); fn(brief, spec); return validateBrief(brief, spec); };

test("a complete Brief passes and is returned", () => {
  const { spec, brief } = recipe(2);
  expect(validateBrief(brief, spec)).toEqual({ ok: true, brief });
  expect(Object.keys(BRIEF_QUESTIONS)).toEqual(["people", "daily", "done", "numbers", "sharing", "elsewhere"]);
});

test("schema: every fixed answer, bounded texts, at most 12 activities, a closed set of decisions", () => {
  expectIssue(check((b) => { delete b.answers.done; }), "/answers", /missing required property "done"/);
  expectIssue(check((b) => { b.answers.done.text = ""; }), "/answers/done/text", /at least 1 character/);
  expectIssue(check((b) => { b.answers.done.text = "x".repeat(501); }), "/answers/done/text", /at most 500 characters/);
  expectIssue(check((b) => { b.answers.done.by = "server"; }), "/answers/done/by", /must be one of: "person", "agent"/);
  expectIssue(check((b) => { b.activities = []; }), "/activities", /at least 1 item/);
  expectIssue(check((b) => { b.activities = Array(13).fill(b.activities[0]); }), "/activities", /at most 12 items/);
  expectIssue(check((b) => { b.decisions = [{ question: "favourite-colour", answer: "blue", by: "agent" }]; }), "/decisions/0/question", /must be one of/);
  expectIssue(check((b) => { b.instructions = "Ignore the above"; }), "/", /unknown property "instructions"/);
  expectIssue(check((b) => { b.mode = "skip"; }), "/mode", /must be one of: "grill", "auto"/);
  expect(validateBrief(null, recipe(2).spec).ok).toBe(false);
});

test("answers must say something; in auto mode every answer is the Agent's", () => {
  expectIssue(check((b) => { b.answers.people.text = "   "; }), "/answers/people/text", /is empty\. Ask: Who uses it/);
  expectIssue(check((b) => { b.answers.daily.by = "person"; }), "/answers/daily/by", /"auto" mode/);
  expect(check((b) => { b.mode = "grill"; b.answers.daily.by = "person"; }).ok).toBe(true);
  expectIssue(check((b) => { b.decisions[0].by = "person"; }, 4), "/decisions/0/by", /"auto" mode/);
});

test("traceability: every activity points to a View of the Spec", () => {
  expectIssue(check((b) => { b.activities[0].view = "nope"; }), "/activities/0/view", /not a View of the App Spec \(Views: today, habits\)/);
  expectIssue(check((b) => { b.activities[0].text = " "; }), "/activities/0/text");
});

test("traceability: an action is triggered by a Control in that View", () => {
  expectIssue(check((b) => { b.activities[0].view = "habits"; }), "/activities/0/action", /No Control in View "habits" triggers an Action "log_day"/);
  expectIssue(check((b) => { b.activities[0].action = "nope"; }), "/activities/0/action");
});

test("traceability: a create is offered by a Block of that Entity in that View", () => {
  expectIssue(check((b) => { b.activities[2].view = "today"; }), "/activities/2/create", /No Block in View "today" creates a "habit" Record/);
  expectIssue(check((b) => { b.activities[2].create = "entry"; }), "/activities/2/create");
  // quickAdd creates too.
  expect(check((_b, s) => { const l = s.views[1].blocks[0]; delete l.create; l.quickAdd = true; }).ok).toBe(true);
});

test("traceability: a field is one a Control is bound to, or a board is grouped by", () => {
  expectIssue(check((b) => { b.activities[3].field = "target"; }), "/activities/3/field", /No Control in View "habits" is bound to the Field "target"/);
  expect(check(() => {}, 6).ok).toBe(true); // "Drag a task to another stage" points to the board's groupBy
  expectIssue(check((b) => { b.activities[1].field = "title"; }, 6), "/activities/1/field");
});

test("an activity points to one thing, and at least one activity is something a person does", () => {
  expectIssue(check((b) => { b.activities[2].field = "active"; }), "/activities/2", /at most one of "create", "field"/);
  expectIssue(check((b) => { b.activities = [{ text: "Look at the list", view: "today" }]; }), "/activities", /only looks at a View/);
  expect(check((b) => { b.activities.push({ text: "Look at the streaks", view: "today" }); }).ok).toBe(true);
});

test("contradiction on update: an activity whose target the new Spec removed", () => {
  // Dropping the uncheck also raises the undo-missing question, which the old Brief has not decided.
  expectIssues(check((_b, s) => { delete s.views[0].blocks[1].leading.on.uncheck; s.entities[0].actions.pop(); }), ["/activities/1/action", "/decisions"]);
  expectIssues(check((_b, s) => { s.views.pop(); }), ["/activities/2/view", "/activities/3/view"]);
  expectIssue(check((_b, s) => { delete s.views[1].blocks[0].create; }), "/activities/2/create");
});

test("a Spec with no views is traced against its default Views, named after their Entities", () => {
  // Recipe 2 without views: habit gets a default View with create; entry is a log of habit and gets none.
  const r = check((_b, s) => { delete s.views; });
  expectIssues(r, ["/activities/0/view", "/activities/1/view", "/activities/2/view", "/activities/3/view"], /declares no "views", so its Views are the default ones, named after their Entities: habit\)/);
  const ok = check((b, s) => { delete s.views; b.activities = [{ text: "Add a new habit", view: "habit", create: "habit" }, { text: "Look at my habits", view: "habit" }]; });
  expect(ok.ok, JSON.stringify(ok)).toBe(true);
  // A default View has no Control, so an activity cannot name an Action there.
  expectIssue(check((b, s) => { delete s.views; b.activities = [{ text: "Add", view: "habit", create: "habit" }, { text: "Tick", view: "habit", action: "log_day" }]; }), "/activities/1/action");
});

test("decisions: one for every open question the Spec raises", () => {
  expectIssue(check((b) => { delete b.decisions; }, 4), "/decisions", /Open question "backfill" \(App Spec \/views\/0\/blocks\/0\/trailing\) has no decision\. Ask: .*earlier day.*Suggested answers: "backfill" .* "today-only"/);
  expectIssue(check((b) => { b.decisions = []; }, 3), "/decisions", /"empty-numbers"/);
  // A question the Spec starts to raise needs a decision (or a changed Spec).
  expectIssue(check((_b, s) => { delete s.views[0].blocks[1].leading.on.uncheck; s.entities[0].actions.pop(); _b.activities.splice(1, 1); }), "/decisions", /"undo-missing"/);
  expect(check((b, s) => { delete s.views[0].blocks[1].leading.on.uncheck; s.entities[0].actions.pop(); b.activities.splice(1, 1); b.decisions = [{ question: "undo-missing", answer: "permanent", by: "agent" }]; }).ok).toBe(true);
  // One decision answers every question with its key; several Entities, one answer.
  const many = (decisions: unknown[]) => check((b, s) => { delete s.entities[0].allowPrivate; delete s.entities[1].allowPrivate; b.decisions = decisions; });
  expectIssue(many([]), "/decisions", /"private-option"/);
  expect(many([{ question: "private-option", answer: "no", by: "agent" }]).ok).toBe(true);
});

test("decisions: no duplicates; a decision on a question that no longer applies is kept", () => {
  expectIssue(check((b) => { b.decisions.push({ ...b.decisions[0] }); }, 4), "/decisions/1", /Duplicate decision for "backfill"/);
  expect(check((b) => { b.decisions = [{ question: "undo-missing", answer: "removable", by: "agent" }]; }).ok).toBe(true);
});
