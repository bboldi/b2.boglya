import { test, expect } from "vitest";
import { normalizeInput, toOutput, convertValue } from "../src/index.ts";

const opts = [{ id: "o_aaaaaaaaaa", key: "red", label: "Red" }, { id: "o_bbbbbbbbbb", key: "blue", label: "Blue Sky" }];
const F = (o: object): any => ({ id: "f_xxxxxxxxxx", key: "k", label: "K", ...o });
const ctx = { memberIds: new Set(["u1"]) };
const n = (f: any, v: unknown) => normalizeInput(F(f), v, ctx);
const val = (f: any, v: unknown) => { const r = n(f, v); if (!r.ok) throw new Error(r.message); return r.value; };
const err = (f: any, v: unknown) => { const r = n(f, v); if (r.ok) throw new Error("expected error"); return r.message; };

test("clear", () => { for (const v of [null, ""]) expect(val({ type: "text" }, v)).toBeUndefined(); });
test("read-only types", () => {
  expect(err({ type: "computed" }, 1)).toMatch(/read-only/);
  expect(err({ type: "file" }, 1)).toMatch(/web app/);
});
test("decimal", () => {
  const d = { type: "decimal", scale: 2 };
  expect(val(d, "12.5")).toBe("12.50");
  expect(val(d, "-0.00")).toBe("0.00");
  expect(val({ type: "decimal", scale: 0 }, "7")).toBe("7");
  err(d, 12.5); err(d, "1e3"); err(d, "1.234");
  expect(err({ ...d, min: "1.00" }, "0.50")).toMatch(/minimum/);
});
test("number", () => {
  expect(val({ type: "number" }, 2.5)).toBe(2.5);
  err({ type: "number", integer: true }, 2.5); err({ type: "number" }, "3"); err({ type: "number" }, NaN);
  err({ type: "number", max: 5 }, 6);
  expect(val({ type: "number" }, Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  expect(err({ type: "number" }, 2 ** 53)).toMatch(/too large/);
  expect(err({ type: "number" }, -1e17)).toMatch(/too large/);
});
test("boolean/text/relation/person", () => {
  expect(val({ type: "boolean" }, false)).toBe(false); err({ type: "boolean" }, "true");
  err({ type: "text", maxLength: 3 }, "abcd");
  expect(val({ type: "relation" }, "r_0123456789abcdef")).toBe("r_0123456789abcdef"); err({ type: "relation" }, "x");
  expect(val({ type: "person" }, "u1")).toBe("u1"); err({ type: "person" }, "u2");
});
test("dates", () => {
  expect(val({ type: "dateTime" }, "2026-11-04T10:00:00+01:00")).toBe("2026-11-04T09:00:00Z");
  expect(val({ type: "dateTime" }, "2026-11-04T10:00:00.9Z")).toBe("2026-11-04T10:00:00.9Z");
  err({ type: "dateTime" }, "2026-11-04T10:00:00"); err({ type: "dateTime" }, "2026-02-30T10:00:00Z");
  expect(val({ type: "date" }, "2026-02-28")).toBe("2026-02-28");
  err({ type: "date" }, "2026-02-30");
});
test.each([
  ["2026-11-04T10:00:00.100Z", "2026-11-04T10:00:00.1Z"],
  ["2026-11-04T10:00:00.900Z", "2026-11-04T10:00:00.9Z"],
  ["2026-11-04T10:00:00.000Z", "2026-11-04T10:00:00Z"],
  ["2026-11-04T00:00:00.125+01:00", "2026-11-03T23:00:00.125Z"],
  ["1969-12-31T23:59:59.123456789012345678900Z", "1969-12-31T23:59:59.1234567890123456789Z"],
  ["0000-01-01T01:00:00.0001+01:00", "0000-01-01T00:00:00.0001Z"],
  ["9999-12-31T22:59:59.999999999-01:00", "9999-12-31T23:59:59.999999999Z"],
])("dateTime preserves fractions when normalizing and converting %s", (input, expected) => {
  expect(val({ type: "dateTime" }, input)).toBe(expected);
  expect(convertValue(F({ type: "text" }), F({ type: "dateTime" }), ` ${input} `, { tz: "UTC" })).toEqual({ ok: true, value: expected });
});
test("dateTime rejects offsets outside the supported UTC years", () => {
  err({ type: "dateTime" }, "0000-01-01T00:00:00.1+00:01");
  err({ type: "dateTime" }, "9999-12-31T23:59:59.9-00:01");
});
test("choice and multiChoice", () => {
  const c = { type: "choice", options: opts }, m = { type: "multiChoice", options: opts };
  expect(val(c, "red")).toBe("o_aaaaaaaaaa");
  expect(err(c, "green")).toContain("green");
  expect(val(m, ["red", "blue"])).toEqual(["o_aaaaaaaaaa", "o_bbbbbbbbbb"]);
  expect(val(m, [])).toBeUndefined();
  err(m, ["red", "red"]);
});
test("toOutput", () => {
  const c = F({ type: "choice", options: opts }), m = F({ type: "multiChoice", options: opts });
  expect(toOutput(c, "o_aaaaaaaaaa")).toBe("red");
  expect(toOutput(c, "o_gone", { removedOptionLabels: new Map([["o_gone", "Old"]]) })).toEqual({ removedOption: "Old" });
  expect(toOutput(c, "o_gone")).toEqual({ removedOption: "o_gone" });
  expect(toOutput(m, ["o_bbbbbbbbbb", "o_gone"])).toEqual(["blue", { removedOption: "o_gone" }]);
  expect(toOutput(F({ type: "text" }), "x")).toBe("x");
});
test("convertValue", () => {
  const cv = (a: any, b: any, v: any) => convertValue(F(a), F(b), v, { tz: "UTC" });
  const ok = (v: any) => ({ ok: true, value: v });
  expect(cv({ type: "number" }, { type: "text" }, 3)).toEqual(ok("3"));
  expect(cv({ type: "boolean" }, { type: "text" }, true)).toEqual(ok("true"));
  expect(cv({ type: "text" }, { type: "number" }, "a few")).toEqual({ ok: false });
  expect(cv({ type: "text" }, { type: "number" }, " 4 ")).toEqual(ok(4));
  expect(cv({ type: "text" }, { type: "number", integer: true }, "4.5")).toEqual({ ok: false });
  expect(cv({ type: "text" }, { type: "decimal" }, "4.5")).toEqual(ok("4.50"));
  expect(cv({ type: "text" }, { type: "boolean" }, "TRUE")).toEqual(ok(true));
  expect(cv({ type: "text" }, { type: "dateTime" }, "2026-11-04T10:00:00+01:00")).toEqual(ok("2026-11-04T09:00:00Z"));
  expect(cv({ type: "longText" }, { type: "choice", options: opts }, "blue sky")).toEqual(ok("o_bbbbbbbbbb"));
  expect(cv({ type: "text" }, { type: "multiChoice", options: opts }, "RED")).toEqual(ok(["o_aaaaaaaaaa"]));
  expect(cv({ type: "multiChoice", options: opts }, { type: "text" }, ["o_aaaaaaaaaa", "o_bbbbbbbbbb"])).toEqual(ok("Red, Blue Sky"));
  expect(cv({ type: "person" }, { type: "text" }, "u1")).toEqual({ ok: false });
  expect(cv({ type: "number" }, { type: "decimal", scale: 1 }, 2.55)).toEqual({ ok: false });
  expect(cv({ type: "number" }, { type: "decimal", scale: 2 }, 2.5)).toEqual(ok("2.50"));
  expect(cv({ type: "decimal" }, { type: "number" }, "2.50")).toEqual(ok(2.5));
  expect(cv({ type: "date" }, { type: "dateTime" }, "2026-11-04")).toEqual(ok("2026-11-04T00:00:00Z"));
  expect(cv({ type: "dateTime" }, { type: "date" }, "2026-11-04T09:00:00Z")).toEqual(ok("2026-11-04"));
  expect(cv({ type: "choice", options: opts }, { type: "multiChoice", options: opts }, "o_aaaaaaaaaa")).toEqual(ok(["o_aaaaaaaaaa"]));
  expect(cv({ type: "multiChoice" }, { type: "choice" }, ["a", "b"])).toEqual({ ok: false });
  expect(cv({ type: "multiChoice" }, { type: "choice" }, ["a"])).toEqual(ok("a"));
  expect(cv({ type: "text" }, { type: "longText" }, "x")).toEqual(ok("x"));
});

test("fix1: decimal has one stored form", () => {
  const d = { type: "decimal", scale: 2 };
  expect(val(d, "007.5")).toBe("7.50");
  expect(val(d, "-00.00")).toBe("0.00");
  expect(val(d, "000")).toBe("0.00");
  expect(convertValue(F({ type: "text" }), F(d), "007.5", { tz: "UTC" })).toEqual({ ok: true, value: "7.50" });
});
test("fix2: text->choice matches keys before labels", () => {
  const o = [{ id: "o_1111111111", key: "a", label: "red" }, { id: "o_2222222222", key: "red", label: "Other" }];
  expect(convertValue(F({ type: "text" }), F({ type: "choice", options: o }), "red", { tz: "UTC" })).toEqual({ ok: true, value: "o_2222222222" });
  expect(convertValue(F({ type: "text" }), F({ type: "multiChoice", options: o }), "RED", { tz: "UTC" })).toEqual({ ok: true, value: ["o_2222222222"] });
});
test("fix3: error messages truncate echoed values", () => {
  const big = "x".repeat(1_000_000);
  expect(err({ type: "boolean" }, big).length).toBeLessThan(300);
  expect(err({ type: "date" }, big).length).toBeLessThan(300);
  expect(err({ type: "text", maxLength: 3 }, big).length).toBeLessThan(300);
});

test("convertValue date <-> dateTime uses the App timezone", () => {
  const tz = { tz: "Europe/Budapest" };
  const cv = (a: string, b: string, v: string) => convertValue(F({ type: a }), F({ type: b }), v, tz);
  expect(cv("dateTime", "date", "2026-11-04T23:30:00Z")).toEqual({ ok: true, value: "2026-11-05" });
  expect(cv("date", "dateTime", "2026-11-05")).toEqual({ ok: true, value: "2026-11-04T23:00:00Z" });
  expect(cv("date", "dateTime", "2026-03-29")).toEqual({ ok: true, value: "2026-03-28T23:00:00Z" });
  expect(cv("date", "dateTime", "2026-07-01")).toEqual({ ok: true, value: "2026-06-30T22:00:00Z" });
});

test("toOutput shows decimals at the Field's current scale", () => {
  const d = (scale: number) => ({ id: "f_aaaaaaaaaa", key: "p", label: "P", type: "decimal", scale }) as any;
  expect(toOutput(d(2), "1.500")).toBe("1.50");
  expect(toOutput(d(3), "1.5")).toBe("1.500");
  expect(toOutput(d(0), "2.00")).toBe("2");
  expect(toOutput(d(2), "2.125")).toBe("2.125");
});
