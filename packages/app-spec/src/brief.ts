import type { SpecIssue } from "./issues.ts";
import { schemaIssues, tooDeep, type SchemaDialect } from "./schemaIssues.ts";
import type { AppSpec, Brief, BriefQuestion } from "./types.ts";
import { blocksOf, boundField, controlsOf, eventsOf, isDataBlock, swipeItemsOf, type Add } from "./model.ts";
import { openQuestions } from "./questions.ts";
import { editableRefs, viewsOf } from "./defaults.ts";
import { briefSchemaCheck } from "./validate.ts";

/** The fixed questions every Brief answers (README.md §11), in the order an Agent asks them. */
export const BRIEF_QUESTIONS: Readonly<Record<BriefQuestion, string>> = {
  people: "Who uses it, together or each for themselves?",
  daily: "What does a person do in it on an ordinary day, in order?",
  done: "What does \"done\" or \"finished\" mean for the main thing, and can it be undone?",
  numbers: "Which numbers or summaries should be visible at a glance?",
  sharing: "What is shared and what is personal or private?",
  elsewhere: "On which device, and how often?",
};

// The Brief schema has no oneOf, so no branch is ever looked up.
const DIALECT: SchemaDialect = { getSchema: () => undefined, branchOf: () => ({ noun: "value" }), patterns: { "^(tracked-per-person|undo-missing|backfill|yes-no-meaning|no-primary-activity|private-option|empty-numbers|app-setting:[a-z][a-z0-9_]{0,39})$": "must be one of the fixed open questions or \"app-setting:<key>\"" } };

export type BriefResult = { ok: true; brief: Brief } | { ok: false; issues: SpecIssue[] };

/**
 * Checks a Brief against the valid App Spec it travels with (README.md §11). The server cannot read meaning, so
 * the checks are structural: complete answers, activities that can be traced to something in a View, and a decision
 * for every open question the Spec raises. Issue paths are JSON Pointers into the Brief.
 */
export function validateBrief(input: unknown, spec: AppSpec): BriefResult {
  if (tooDeep(input)) return { ok: false, issues: [{ path: "/", message: "Brief is nested too deeply" }] };
  if (!briefSchemaCheck(input)) return { ok: false, issues: schemaIssues(briefSchemaCheck.errors ?? [], input, "", DIALECT) };
  const brief = input as unknown as Brief;
  const issues: SpecIssue[] = [];
  const add: Add = (path, message) => issues.push({ path, message });

  for (const [q, a] of Object.entries(brief.answers)) {
    if (a.text.trim() === "") add(`/answers/${q}/text`, `The answer to "${q}" is empty. Ask: ${BRIEF_QUESTIONS[q as BriefQuestion]}`);
    if (brief.mode === "auto" && a.by !== "agent") add(`/answers/${q}/by`, `In "auto" mode the Agent chose every answer, so "by" must be "agent". Use "mode": "grill" when the person answered`);
  }
  brief.decisions?.forEach((d, i) => {
    if (brief.mode === "auto" && d.by !== "agent") add(`/decisions/${i}/by`, `In "auto" mode the Agent chose every answer, so "by" must be "agent". Use "mode": "grill" when the person answered`);
    if (brief.decisions!.findIndex((x) => x.question === d.question) !== i) add(`/decisions/${i}`, `Duplicate decision for "${d.question}"; one decision answers every "${d.question}" question`);
  });

  // Traceability: every stated activity is reachable in one View.
  // A Spec with no `views` is traced against its default Views, whose Keys are the Entity Keys (README.md §14).
  const views = new Map(viewsOf(spec).map((v, i) => [v.key, { v, vp: `/views/${i}` }] as const));
  brief.activities.forEach((a, i) => {
    const p = `/activities/${i}`;
    if (a.text.trim() === "") add(`${p}/text`, "The activity text is empty");
    const targets = (["action", "create", "field"] as const).filter((k) => a[k] !== undefined);
    if (targets.length > 1) add(p, `An activity points to one thing: give at most one of ${targets.map((t) => `"${t}"`).join(", ")}`);
    const at = views.get(a.view);
    if (!at) { add(`${p}/view`, `"${a.view}" is not a View of the App Spec (${spec.views ? "Views" : "it declares no \"views\", so its Views are the default ones, named after their Entities"}: ${[...views.keys()].join(", ")})`); return; }
    const sites = controlsOf(at.v, at.vp), blocks = blocksOf(at.v, at.vp).map((b) => b.block);
    if (a.action !== undefined && !sites.some((s) => eventsOf(s.control).some(([, key]) => key === a.action)) && !blocks.some(b => swipeItemsOf(b, "").some(({ item }) => item.action === a.action)))
      add(`${p}/action`, `No Control in View "${a.view}" triggers an Action "${a.action}". Add a Control with it there, or point the activity to where it happens`);
    if (a.create !== undefined && !blocks.some((b) => isDataBlock(b) && b.entity === a.create && (!!b.create || b.quickAdd === true)))
      add(`${p}/create`, `No Block in View "${a.view}" creates a "${a.create}" Record. Add "create": true to a data Block of "${a.create}" there`);
    if (a.field !== undefined && !sites.some((s) => boundField(s.control) === a.field) && !blocks.some((b) => b.type === "board" && b.groupBy === a.field)
      && !blocks.some(b => isDataBlock(b) && editableRefs(b, spec.entities.find(e => e.key === b.entity)!).some(r => r.field === a.field)))
      add(`${p}/field`, `No Control in View "${a.view}" is bound to the Field "${a.field}", no board there is grouped by it, and no data Block offers it with editable: true`);
  });
  if (!brief.activities.some((a) => a.action !== undefined || a.create !== undefined || a.field !== undefined))
    add("/activities", `Every activity only looks at a View. At least one must point to something a person does: an "action", a "create" or a "field"`);

  // Every open question the Spec raises has a decision.
  const decided = new Set((brief.decisions ?? []).map((d) => d.question));
  const missing = new Set<string>();
  for (const q of openQuestions(spec, brief)) {
    if (decided.has(q.key) || missing.has(q.key)) continue;
    missing.add(q.key);
    add("/decisions", `Open question "${q.key}" (App Spec ${q.path}) has no decision. Ask: ${q.question} Then change the App Spec, or record {"question": "${q.key}", "answer": ..., "by": ...}. Suggested answers: ${q.suggestions.map((s) => `"${s.answer}" (${s.text})`).join(" ")}`);
  }
  return issues.length ? { ok: false, issues } : { ok: true, brief };
}
