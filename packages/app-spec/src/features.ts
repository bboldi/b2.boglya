import type { SpecIssue } from "./issues.ts";
import type { AppSpec } from "./types.ts";
import { blocksOf, specExprs, walkExpr } from "./model.ts";

/**
 * Optional parts of an App Spec a server may not run yet. An inline `count` aggregate is always available
 * (slice 2 needs it for Control state); `aggregate` covers sum, avg, min and max.
 */
export type Feature =
  | "relation" | "computed" | "file" | "remind" | "board" | "calendar"
  | "rollup" | "aggregate" | "streak" | "metric" | "chart" | "heatmap";

export const ALL_FEATURES: ReadonlySet<Feature> = new Set<Feature>([
  "relation", "computed", "file", "remind", "board", "calendar", "rollup", "aggregate", "streak", "metric", "chart", "heatmap",
]);
/** Human-readable names for deployment availability guidance, in registry order. */
export const FEATURE_LABELS: Readonly<Record<Feature, string>> = {
  relation: "Relations", computed: "Computed Fields", file: "File Fields", remind: "Reminders",
  board: "board Blocks", calendar: "calendar Blocks", rollup: "Rollup Fields", aggregate: "sum, avg, min and max aggregates",
  streak: "streaks", metric: "metric Blocks", chart: "chart Blocks", heatmap: "heatmap Blocks",
};
/**
 * What slice 2 runs. `rollup` gates the Field type only; what a Rollup Field may aggregate is gated like every other
 * expression, so with `aggregate` and `streak` off a slice 2 Rollup Field holds only `count`. The rest of slice 3
 * (sum, avg, min, max, streak, metric, chart, heatmap) is still off.
 */
export const SLICE2_FEATURES: ReadonlySet<Feature> = new Set<Feature>(["relation", "remind", "board", "calendar", "rollup"]);
/** What slice 3 runs: slice 2 with every aggregate, the streak and the metric, chart and heatmap Blocks. Computed and file Fields stay off. */
export const SLICE3_FEATURES: ReadonlySet<Feature> = new Set<Feature>([...SLICE2_FEATURES, "aggregate", "streak", "metric", "chart", "heatmap"]);
/** Same-record Computed Fields, including query support. File Fields remain off. */
export const SLICE4_FEATURES: ReadonlySet<Feature> = new Set<Feature>([...SLICE3_FEATURES, "computed"]);

/** Reports every use of a feature that is not enabled. */
export function featureIssues(spec: AppSpec, features: ReadonlySet<Feature>): SpecIssue[] {
  const out: SpecIssue[] = [];
  const gate = (f: Feature, path: string, message = `${f} is not available in this version`) => {
    if (!features.has(f)) out.push({ path, message });
  };
  spec.entities.forEach((e, i) => e.fields.forEach((fd, j) => {
    const p = `/entities/${i}/fields/${j}`;
    if (fd.type === "relation" || fd.type === "computed" || fd.type === "file" || fd.type === "rollup") gate(fd.type, p);
    if ((fd.type === "date" || fd.type === "dateTime") && fd.remind) gate("remind", `${p}/remind`);
  }));
  for (const { expr, path } of specExprs(spec)) walkExpr(expr, (n, at) => {
    if ("agg" in n && n.agg !== "count") gate("aggregate", path + at, `aggregate "${n.agg}" is not available in this version; only "count" is`);
    if ("streak" in n) gate("streak", path + at);
  });
  spec.views?.forEach((v, i) => {
    for (const { block, path } of blocksOf(v, `/views/${i}`)) {
      const t = block.type;
      if (t === "board" || t === "calendar" || t === "metric" || t === "chart" || t === "heatmap") gate(t, path);
      if (block.type === "table") for (const [key, agg] of Object.entries(block.totals ?? {}))
        if (agg !== "count") gate("aggregate", `${path}/totals/${key}`, `aggregate "${agg}" is not available in this version; only "count" is`);
    }
  });
  return out;
}
