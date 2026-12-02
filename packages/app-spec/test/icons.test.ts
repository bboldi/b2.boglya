import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PLATFORM_ICONS, BUILTIN_TEMPLATES } from "../src/index.ts";

const schema = JSON.parse(readFileSync(new URL("../schema/app-spec.schema.json", import.meta.url), "utf8"));

test("platform icon names are unique, schema-valid and listed in the schema description", () => {
  expect(new Set(PLATFORM_ICONS).size).toBe(PLATFORM_ICONS.length);
  const icon = schema.$defs.icon;
  for (const name of PLATFORM_ICONS) expect(name).toMatch(new RegExp(icon.pattern));
  const listed = icon.description.split(":")[1].split(".")[0].split(",").map((s: string) => s.trim());
  expect(listed).toEqual([...PLATFORM_ICONS]);
});

test("built-in templates use platform icons", () => {
  for (const t of BUILTIN_TEMPLATES) expect(PLATFORM_ICONS, t.key).toContain((t.spec as { icon?: string }).icon);
});
