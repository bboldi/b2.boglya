import { expect, test } from "vitest";
import { ALL_FEATURES, DEFAULT_LIMITS, FEATURE_LABELS, SLICE2_FEATURES, SLICE4_FEATURES, validateSpec, type AppSpec } from "../src/index.ts";
import { CHECK, HABIT, habit, mut } from "./helpers.ts";

const draft = (): AppSpec => ({
  dslVersion: "2", name: "Feedback",
  entities: [{ key: "task", label: "Task", titleField: "title", fields: [
    { key: "title", label: "Title", type: "text" }, { key: "done", label: "Done", type: "boolean" },
  ] }],
  views: [{ key: "tasks", label: "Tasks", blocks: [{ type: "table", entity: "task", fields: ["title", "done"] }] }],
});
const validate = (input: unknown, features = ALL_FEATURES) => validateSpec(input, { features, limits: DEFAULT_LIMITS });

test("semantic errors retain independent questions and advice, without returning spec", () => {
  const spec = draft(); spec.entities[0]!.titleField = "missing";
  const before = structuredClone(spec);
  const result = validate(spec);
  expect(result).toMatchObject({
    ok: false, issues: [{ path: "/entities/0/titleField" }],
    advice: [{ path: "/views/0/blocks/0", message: expect.stringContaining('no "refine"') }],
    questions: expect.arrayContaining([
      expect.objectContaining({ key: "private-option", path: "/entities" }),
      expect.objectContaining({ key: "yes-no-meaning", path: "/views/0/blocks/0/fields/1" }),
    ]),
  });
  expect(result).not.toHaveProperty("spec");
  expect(spec).toEqual(before);
});

test("unresolved Block references skip dependent rules and retain independent privacy and table advice", () => {
  const spec = draft(); spec.views![0]!.blocks.push({ type: "list", entity: "missing", fields: ["done"] });
  const result = validate(spec);
  expect(result).toMatchObject({ ok: false, issues: [{ path: "/views/0/blocks/1/entity" }] });
  expect(result.questions).toEqual(expect.arrayContaining([expect.objectContaining({ key: "private-option" })]));
  expect(result.advice).toEqual([expect.objectContaining({ path: "/views/0/blocks/0" })]);
  expect(result.questions?.some(q => q.path.startsWith("/views/0/blocks/1"))).toBe(false);
});

test("a broken displayed Field reference does not hide independent refinement advice", () => {
  const spec = draft(); spec.views![0]!.blocks = [{ type: "table", entity: "task", fields: ["missing"] }];
  const result = validate(spec);
  expect(result).toMatchObject({ ok: false, issues: [{ path: "/views/0/blocks/0/fields/0" }],
    advice: [expect.objectContaining({ path: "/views/0/blocks/0", message: expect.stringContaining('no "refine"') })],
    questions: [expect.objectContaining({ key: "private-option" })],
  });
});

test("broken aggregate links and derived cycles never crash feedback or ask dependent tracking questions", () => {
  for (const change of [
    (s: any) => { s.entities[0].fields[4].expression.streak.from = "missing"; },
    (s: any) => { s.entities[0].fields[4].expression.streak.via = "missing"; },
    (s: any) => { s.entities[0].fields[3].expression = { field: "week_count" }; },
  ]) {
    const result = validate(mut(s => { delete s.entities[0].allowPrivate; change(s); }));
    expect(result.ok).toBe(false);
    expect(result.questions).toEqual(expect.arrayContaining([expect.objectContaining({ key: "private-option" })]));
    expect(result.questions?.some(q => q.key === "tracked-per-person")).toBe(false);
  }
});

test("ambiguous Entity, Field, Action and View references skip dependent questions", () => {
  const duplicateEntity = draft(); duplicateEntity.entities.push(structuredClone(duplicateEntity.entities[0]!));
  expect(validate(duplicateEntity)).toMatchObject({ ok: false, questions: [] });
  const duplicateField = draft(); duplicateField.entities[0]!.fields.push({ key: "done", label: "Other", type: "boolean" });
  const fieldResult = validate(duplicateField);
  expect(fieldResult.ok).toBe(false);
  expect(fieldResult.questions?.some(q => q.key === "yes-no-meaning")).toBe(false);
  expect(fieldResult.questions?.some(q => q.key === "private-option")).toBe(true);
  const duplicateAction = mut(s => {
    delete s.views[0].blocks[1].leading.on.uncheck;
    s.entities[0].actions.push(structuredClone(s.entities[0].actions[0]));
  });
  expect(validate(duplicateAction).questions?.some(q => q.key === "undo-missing" && q.path === CHECK)).toBe(false);
  const duplicateView = draft(); duplicateView.views!.push(structuredClone(duplicateView.views![0]!));
  expect(validate(duplicateView).questions?.map(q => q.key)).toEqual(["private-option"]);
});

test("feature errors retain their original order and precedence, with independent feedback", () => {
  const spec = mut(s => { delete s.entities[0].allowPrivate; s.entities[0].titleField = "missing"; });
  const result = validate(spec, SLICE2_FEATURES);
  expect(result).toMatchObject({ ok: false, issues: [
    { path: `${HABIT}/fields/4/expression`, message: expect.stringContaining("not available") },
    { path: "/views/0/blocks/0", message: expect.stringContaining("not available") },
  ] });
  expect(result.questions?.some(q => q.key === "private-option")).toBe(true);
  const brokenControl = mut(s => {
    s.views[0].blocks[1].leading.state = { field: "missing" };
    delete s.views[0].blocks[1].leading.on.uncheck;
  });
  expect(validate(brokenControl).questions?.some(q => q.path === CHECK)).toBe(false);
});

test("malformed, version-invalid, oversized, deep and schema-invalid inputs still exit without feedback", () => {
  let deep: any = {}; for (let i = 0; i < 100; i++) deep = { not: deep };
  for (const input of [null, 42, { ...draft(), dslVersion: "1" }, { ...draft(), description: "x".repeat(257 * 1024) },
    { ...draft(), views: [] }, { ...draft(), extra: deep }]) {
    const result = validate(input);
    expect(result.ok).toBe(false);
    for (const key of ["spec", "advice", "questions"]) expect(result).not.toHaveProperty(key);
  }
});

test("the deployment registry enables Computed Fields and rejects File Fields", () => {
  expect(Object.keys(FEATURE_LABELS)).toEqual([...ALL_FEATURES]);
  const spec = draft();
  spec.entities[0]!.fields.push({ key: "caption", label: "Caption", type: "computed", resultType: "text", expression: { field: "title" } });
  expect(validate(spec, SLICE4_FEATURES).ok).toBe(true);
  spec.entities[0]!.fields.push({ key: "attachment", label: "Attachment", type: "file" });
  expect(validate(spec, SLICE4_FEATURES)).toMatchObject({ ok: false, issues: [{ path: "/entities/0/fields/3", message: "file is not available in this version" }] });
  expect([...ALL_FEATURES].filter(f => !SLICE4_FEATURES.has(f)).map(f => FEATURE_LABELS[f])).toEqual(["File Fields"]);
  expect(validate(habit()).ok).toBe(true);
});
