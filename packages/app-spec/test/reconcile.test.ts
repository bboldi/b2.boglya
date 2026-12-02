import { test, expect } from "vitest";
import { metadataChanges, newElementId, reconcile, type AppSpec, type StoredSpec } from "../src/index.ts";
import { habit, read } from "./helpers.ts";

// README.md §2: ids and Keys for Entities, Fields, options, Views and Actions; Blocks and View Variables have none.
const ok = (r: ReturnType<typeof reconcile>) => { if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r; };
const base = () => ok(reconcile(null, habit(), new Set())).next;
const ids = (s: StoredSpec) => new Set<string>([
  ...s.entities.flatMap((e) => [e.id, ...e.fields.flatMap((f: any) => [f.id, ...(f.options ?? []).map((o: any) => o.id)]), ...(e.actions ?? []).map((a) => a.id)]),
  ...(s.views ?? []).map((v) => v.id),
]);
const NONE = { added: [], removed: [], renamed: [], typeChanged: [] };

test("an Action id has the kind prefix a", () => expect(newElementId("a")).toMatch(/^a_[0-9a-z]{10}$/));

test("a new Spec gets ids on Entities, Fields, Views and Actions, and on nothing else", () => {
  const r = ok(reconcile(null, habit(), new Set()));
  const actions = r.next.entities[0]!.actions!;
  expect(actions.map((a) => a.id)).toEqual([expect.stringMatching(/^a_[0-9a-z]{10}$/), expect.stringMatching(/^a_[0-9a-z]{10}$/)]);
  expect(r.next.views!.map((v) => v.id[0])).toEqual(["v", "v"]);
  expect(ids(r.next).size).toBe(2 + 5 + 2 + 2 + 2);
  expect(r.summary.added).toEqual(expect.arrayContaining(["habit", "habit.streak", "action:habit.log_day", "action:habit.unlog_day", "view:today"]));
  // Blocks, row parts and View Variables are positional: no id anywhere inside a View.
  expect(JSON.stringify(r.next.views!.map((v) => ({ ...v, id: undefined })))).not.toMatch(/"id"/);
  expect(r.next.entities[1]).not.toHaveProperty("actions");
});

test("does not mutate its inputs; a second identical submission changes nothing", () => {
  const cur = base(), sub = habit();
  const a = structuredClone(cur), b = structuredClone(sub);
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(cur).toEqual(a); expect(sub).toEqual(b);
  expect(r.next).toEqual(cur);
  expect(r.summary).toEqual(NONE);
});

test("an Action is matched by id first: a new Key is a rename", () => {
  const cur = base(), sub = habit();
  const old = cur.entities[0]!.actions![0]!;
  sub.entities[0].actions[0] = { ...sub.entities[0].actions[0], id: old.id, key: "done_today" };
  sub.views[0].blocks[1].leading.on.check = "done_today";
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.next.entities[0]!.actions![0]).toMatchObject({ id: old.id, key: "done_today" });
  expect(r.summary).toEqual({ ...NONE, renamed: [{ id: old.id, from: "action:habit.log_day", to: "action:habit.done_today" }] });
});

test("an Action without id is matched by Key among the Entity's Actions, in any order", () => {
  const cur = base(), sub = habit();
  sub.entities[0].actions.reverse();
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.next.entities[0]!.actions!.map((a) => a.id)).toEqual(cur.entities[0]!.actions!.map((a) => a.id).reverse());
  expect(r.summary).toEqual(NONE);
});

test("a removed Action frees its Key; the same Key later is a new Action with a new id", () => {
  const cur = base(), sub = habit();
  sub.entities[0].actions.pop();
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.summary).toEqual({ ...NONE, removed: ["action:habit.unlog_day"] });
  const back = ok(reconcile(r.next, habit(), ids(cur)));
  expect(back.summary).toEqual({ ...NONE, added: ["action:habit.unlog_day"] });
  expect(back.next.entities[0]!.actions![1]!.id).not.toBe(cur.entities[0]!.actions![1]!.id);
  expect(ids(cur).has(back.next.entities[0]!.actions![1]!.id)).toBe(false);
});

test("an Entity that drops all its Actions, or gains its first", () => {
  const cur = base(), sub = habit();
  sub.entities[0].actions = [];
  expect(ok(reconcile(cur, sub, ids(cur))).summary.removed).toEqual(["action:habit.log_day", "action:habit.unlog_day"]);
  const gain = habit();
  gain.entities[1].actions = [{ key: "remove", label: "Remove", steps: [{ trash: "entry" }] }];
  const r = ok(reconcile(cur, gain, ids(cur)));
  expect(r.summary).toEqual({ ...NONE, added: ["action:entry.remove"] });
  expect(r.next.entities[1]!.actions![0]!.id).toMatch(/^a_/);
});

test("Action ids: unknown, wrong kind, reused, or shared by two siblings are issues at the Action", () => {
  const cur = base();
  const withId = (id: string, ever = ids(cur)) => { const sub = habit(); sub.entities[0].actions[0].id = id; return reconcile(cur, sub, ever); };
  expect(withId("a_zzzzzzzzzz")).toMatchObject({ ok: false, issues: [{ path: "/entities/0/actions/0", message: expect.stringMatching(/unknown id/) }] });
  expect(withId(cur.views![0]!.id)).toMatchObject({ ok: false, issues: [{ path: "/entities/0/actions/0", message: expect.stringMatching(/wrong kind of id/) }] });
  expect(withId("a_goneoldid1", new Set([...ids(cur), "a_goneoldid1"]))).toMatchObject({ ok: false, issues: [{ message: expect.stringMatching(/never reused/) }] });
  const twice = habit();
  twice.entities[0].actions[0].id = twice.entities[0].actions[1].id = cur.entities[0]!.actions![0]!.id;
  expect(reconcile(cur, twice, ids(cur))).toMatchObject({ ok: false, issues: [{ path: "/entities/0/actions/1" }] });
  // An Action's id belongs to its Entity: it cannot be claimed from another one.
  const moved = habit();
  moved.entities[1].actions = [{ ...moved.entities[0].actions[0], id: cur.entities[0]!.actions![0]!.id }];
  expect(reconcile(cur, moved, ids(cur))).toMatchObject({ ok: false, issues: [{ path: "/entities/1/actions/0" }] });
});

test("a changed Field type creates a new Field, also to and from a Rollup Field", () => {
  const cur = base(), sub = habit();
  const old = cur.entities[0]!.fields[3]!;
  sub.entities[0].fields[3] = { key: "week_count", label: "This week", type: "number" };
  const r = ok(reconcile(cur, sub, ids(cur)));
  const next = r.next.entities[0]!.fields[3]!;
  expect(next.id).not.toBe(old.id);
  expect(r.summary).toEqual({ ...NONE, typeChanged: [{ entityId: cur.entities[0]!.id, oldFieldId: old.id, newFieldId: next.id, from: "rollup", to: "number" }] });
  // A new expression is not a new type: the Field keeps its id.
  const same = habit();
  same.entities[0].fields[4].expression.streak.atLeast = 2;
  expect(ok(reconcile(cur, same, ids(cur))).next.entities[0]!.fields[4]!.id).toBe(cur.entities[0]!.fields[4]!.id);
});

test("Views keep their id while their Blocks and View Variables change freely", () => {
  const cur = base(), sub = habit();
  sub.views[0].blocks.reverse();
  sub.views[0].variables[0].selector = "picker";
  sub.views[0].blocks.push({ type: "heading", text: "Today" });
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.next.views!.map((v) => v.id)).toEqual(cur.views!.map((v) => v.id));
  expect(r.summary).toEqual(NONE);
  expect(r.next.views![0]!.blocks).toEqual(sub.views[0].blocks);
});

test("views left out: the stored Spec has none, and the current Views are removed", () => {
  const cur = base(), sub: AppSpec = habit();
  delete sub.views;
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.next).not.toHaveProperty("views");
  expect(r.summary.removed).toEqual(["view:today", "view:habits"]);
  expect(ok(reconcile(null, sub, new Set())).next).not.toHaveProperty("views");
});

test("metadataChanges compares the theme by content", () => {
  const a = habit(), b = habit();
  expect(metadataChanges(a, b)).toEqual([]);
  b.theme.rows = "cards"; b.name = "Habits";
  expect(metadataChanges(a, b)).toEqual(["name", "theme"]);
  delete b.theme;
  expect(metadataChanges(a, b)).toEqual(["name", "theme"]);
  expect(metadataChanges(null, b)).toEqual([]);
});

test("navigation survives reconciliation and its changes appear in the version summary", () => {
  const current = base();
  expect(current.navigation).toBe("tabs");
  const menu = ok(reconcile(current, { ...current, navigation: "menu" }, ids(current)));
  expect(menu.next.navigation).toBe("menu"); expect(metadataChanges(current, menu.next)).toEqual(["navigation"]);
  const omitted = { ...menu.next }; delete omitted.navigation;
  const fallback = ok(reconcile(menu.next, omitted, ids(current)));
  expect(fallback.next.navigation).toBeUndefined(); expect(metadataChanges(menu.next, fallback.next)).toEqual(["navigation"]);
});

// ---- Entities, Fields, options and Views: the matching every element kind shares ----

const shopping = (): AppSpec => read("templates/shopping-list.json").spec;
const shop = () => ok(reconcile(null, shopping(), new Set())).next;
const fieldOf = (s: any, ek: string, fk: string) => s.entities.find((e: any) => e.key === ek)?.fields.find((f: any) => f.key === fk);

test("rename via id", () => {
  const cur = shop();
  const sub: any = shopping();
  const old = cur.entities[0]!.fields[1]!;
  sub.entities[0].fields[1] = { ...sub.entities[0].fields[1], id: old.id, key: "renamed_key" };
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.next.entities[0]!.fields[1]!.id).toBe(old.id);
  const e = cur.entities[0]!.key;
  expect(r.summary.renamed).toEqual([{ id: old.id, from: `${e}.${old.key}`, to: `${e}.renamed_key` }]);
});

test("unknown id is an issue at the element path", () => {
  const cur = shop();
  const sub: any = shopping();
  sub.entities[0].fields[0].id = "f_zzzzzzzzzz";
  const r = reconcile(cur, sub, ids(cur));
  expect(r).toMatchObject({ ok: false, issues: [{ path: "/entities/0/fields/0" }] });
});

test("wrong-kind id is an issue", () => {
  const cur = shop();
  const sub: any = shopping();
  sub.entities[0].fields[0].id = "o_zzzzzzzzzz";
  const r = reconcile(cur, sub, ids(cur));
  expect(r.ok).toBe(false);
});

test("ever-used id rejected", () => {
  const cur = shop();
  const sub: any = shopping();
  sub.entities[0].fields[0].id = "f_goneoldid1";
  const r = reconcile(cur, sub, new Set([...ids(cur), "f_goneoldid1"]));
  expect(r).toMatchObject({ ok: false, issues: [{ path: "/entities/0/fields/0" }] });
  if (!r.ok) expect(r.issues[0]!.message).toMatch(/never reused/);
});

test("same id on two siblings is an issue", () => {
  const cur = shop();
  const sub: any = shopping();
  const f = cur.entities[0]!.fields[0]!;
  sub.entities[0].fields[0].id = f.id;
  sub.entities[0].fields.push({ ...sub.entities[0].fields[0], key: "other_key" });
  expect(reconcile(cur, sub, ids(cur)).ok).toBe(false);
});

test("removed element frees key", () => {
  const cur = shop();
  const key = cur.entities[0]!.fields[1]!.key;
  const old = cur.entities[0]!.fields[1]!;
  const sub: any = shopping();
  sub.entities[0].fields.splice(1, 1);
  const cur2 = ok(reconcile(cur, sub, ids(cur)));
  expect(cur2.summary.removed).toEqual([`${cur.entities[0]!.key}.${key}`]);
  const sub2: any = shopping();
  const r = ok(reconcile(cur2.next, sub2, ids(cur)));
  expect(r.next.entities[0]!.fields[1]!.id).not.toBe(old.id);
  expect(r.next.entities[0]!.fields[1]!.key).toBe(key);
});

test("type change creates new Field", () => {
  const cur = shop();
  const e = cur.entities[0]!;
  const f = e.fields.find((x) => x.type === "text" || x.type === "number")!;
  const sub: any = shopping();
  const sf = sub.entities[0].fields.find((x: any) => x.key === f.key);
  const from = sf.type;
  for (const k of Object.keys(sf)) if (!["key", "label"].includes(k)) delete sf[k];
  sf.type = from === "text" ? "longText" : "text";
  const r = ok(reconcile(cur, sub, ids(cur)));
  const nf = fieldOf(r.next, e.key, f.key);
  expect(r.summary.typeChanged).toEqual([{ entityId: e.id, oldFieldId: f.id, newFieldId: nf.id, from, to: sf.type }]);
  expect(nf.id).not.toBe(f.id);
  expect(ids(r.next).has(f.id)).toBe(false);
  expect(r.summary.added).not.toContain(`${e.key}.${f.key}`);
});

test("choice to multiChoice keeps option ids; option add/remove is not a type change", () => {
  const cur = shop();
  const e = cur.entities.find((x) => x.fields.some((f) => f.type === "choice"))!;
  const f: any = e.fields.find((x) => x.type === "choice")!;
  const sub: any = shopping();
  const sf = sub.entities.find((x: any) => x.key === e.key).fields.find((x: any) => x.key === f.key);
  sf.options = [...sf.options.slice(1), { key: "brand_new", label: "New" }];
  let r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.summary.typeChanged).toEqual([]);
  expect(r.summary.added).toEqual([`${e.key}.${f.key}.brand_new`]);
  expect(r.summary.removed).toEqual([`${e.key}.${f.key}.${f.options[0].key}`]);
  expect(fieldOf(r.next, e.key, f.key).id).toBe(f.id);

  const sub2: any = shopping();
  const sf2 = sub2.entities.find((x: any) => x.key === e.key).fields.find((x: any) => x.key === f.key);
  sf2.type = "multiChoice"; delete sf2.default;
  r = ok(reconcile(cur, sub2, ids(cur)));
  const nf = fieldOf(r.next, e.key, f.key);
  expect(nf.id).not.toBe(f.id);
  expect(nf.options.map((o: any) => o.id)).toEqual(f.options.map((o: any) => o.id));
  expect(r.summary.typeChanged).toHaveLength(1);
});

test("views match and rename", () => {
  const cur = shop();
  const v = cur.views![0]!;
  const sub: any = shopping();
  sub.views[0] = { ...sub.views[0], id: v.id, key: "other_view" };
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.summary.renamed).toEqual([{ id: v.id, from: `view:${v.key}`, to: "view:other_view" }]);
});

test("rename plus reuse of the freed key (field, option, view; both orders)", () => {
  const cur = shop();
  const e = cur.entities.find((x) => x.fields.some((f) => f.type === "choice"))!;
  const f: any = e.fields.find((x) => x.type === "choice")!;
  const ei = cur.entities.indexOf(e);
  for (const rev of [false, true]) {
    const put = (arr: any[], i: number, renamed: any, added: any) => arr.splice(i, 1, ...(rev ? [added, renamed] : [renamed, added]));
    // Field
    let sub: any = shopping();
    const fi = e.fields.indexOf(f);
    let sf = sub.entities[ei].fields[fi];
    put(sub.entities[ei].fields, fi, { ...sf, id: f.id, key: "renamed_f" }, { key: sf.key, label: "New", type: "text" });
    let r = ok(reconcile(cur, sub, ids(cur)));
    let got = r.next.entities[ei]!.fields;
    expect(got.find((x) => x.key === "renamed_f")!.id).toBe(f.id);
    const nf = got.find((x) => x.key === f.key)!;
    expect(nf.id).toMatch(/^f_/); expect(nf.id).not.toBe(f.id);
    // Option
    sub = shopping();
    sf = sub.entities[ei].fields[fi];
    const o = f.options[0];
    put(sf.options, 0, { ...sf.options[0], id: o.id, key: "renamed_o" }, { key: o.key, label: "New" });
    r = ok(reconcile(cur, sub, ids(cur)));
    const opts = (r.next.entities[ei]!.fields[fi] as any).options;
    expect(opts.find((x: any) => x.key === "renamed_o").id).toBe(o.id);
    expect(opts.find((x: any) => x.key === o.key).id).not.toBe(o.id);
    // View
    sub = shopping();
    const v = cur.views![0]!;
    put(sub.views, 0, { ...sub.views[0], id: v.id, key: "renamed_v" }, { ...sub.views[0], id: undefined });
    delete sub.views.find((x: any) => x.id === undefined).id;
    r = ok(reconcile(cur, sub, ids(cur)));
    expect(r.next.views!.find((x) => x.key === "renamed_v")!.id).toBe(v.id);
    const nv = r.next.views!.find((x) => x.key === v.key)!;
    expect(nv.id).toMatch(/^v_/); expect(nv.id).not.toBe(v.id);
  }
});

test("rename plus type change reports the rename too", () => {
  const cur = shop();
  const e = cur.entities[0]!;
  const f: any = e.fields.find((x) => x.type === "number")!;
  const sub: any = shopping();
  const sf = sub.entities[0].fields.find((x: any) => x.key === f.key);
  sf.id = f.id; sf.key = "amount"; sf.type = "text"; delete sf.min; delete sf.default;
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.summary.typeChanged).toHaveLength(1);
  expect(r.summary.renamed).toEqual([{ id: f.id, from: `${e.key}.${f.key}`, to: `${e.key}.amount` }]);
});

test("choice to multiChoice still reports option changes", () => {
  const cur = shop();
  const e = cur.entities.find((x) => x.fields.some((f) => f.type === "choice"))!;
  const f: any = e.fields.find((x) => x.type === "choice")!;
  const sub: any = shopping();
  const sf = sub.entities.find((x: any) => x.key === e.key).fields.find((x: any) => x.key === f.key);
  sf.type = "multiChoice"; delete sf.default;
  sf.options = [...sf.options.slice(1), { key: "brand_new", label: "New" }];
  const r = ok(reconcile(cur, sub, ids(cur)));
  expect(r.summary.added).toContain(`${e.key}.${f.key}.brand_new`);
  expect(r.summary.removed).toContain(`${e.key}.${f.key}.${f.options[0].key}`);
});
