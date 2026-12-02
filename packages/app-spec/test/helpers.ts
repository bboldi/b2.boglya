import { expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import type { SpecIssue } from "../src/index.ts";

const dir = new URL("../", import.meta.url);
export const read = (p: string) => JSON.parse(readFileSync(new URL(p, dir), "utf8"));
const files = readdirSync(new URL("recipes/", dir)).sort();

/** A fresh copy of Recipe `n` (1 to 6): `{ spec, brief }`. */
export const recipe = (n: number): { spec: any; brief: any } => read(`recipes/${files[n - 1]}`);

// Recipe 2 is the fixture for most rules. Its pointers:
export const HABIT = "/entities/0", ENTRY = "/entities/1", TODAY = "/views/0", HABITS = "/views/1";
/** The habit list of the Today View: leading check, supporting [streak, progress]. */
export const LIST = `${TODAY}/blocks/1`;
export const CHECK = `${LIST}/leading`;

export const habit = (): any => recipe(2).spec;
/** Recipe 2 after `fn` changed it. */
export const mut = (fn: (s: any) => void, base: () => any = habit): any => { const s = base(); fn(s); return s; };

/** The Spec is rejected with issues at exactly these paths, each with a message (optionally matching `re`). */
export function expectIssues(got: { ok: boolean; issues?: SpecIssue[] } | SpecIssue[], paths: string[], re?: RegExp) {
  const issues = Array.isArray(got) ? got : got.issues ?? [];
  if (!Array.isArray(got)) expect(got.ok, JSON.stringify(got)).toBe(false);
  expect(issues.map((i) => i.path), JSON.stringify(issues, null, 1)).toEqual(paths);
  for (const i of issues) { expect(i.message).not.toBe(""); if (re) expect(i.message).toMatch(re); }
}
export const expectIssue = (got: Parameters<typeof expectIssues>[0], path: string, re?: RegExp) => expectIssues(got, [path], re);
