import doneOnce from "../recipes/1-done-once.json" with { type: "json" };
import trackedDaily from "../recipes/2-tracked-daily.json" with { type: "json" };
import countedDaily from "../recipes/3-counted-daily.json" with { type: "json" };
import nTimesAPeriod from "../recipes/4-n-times-a-period.json" with { type: "json" };
import amountsByPeriod from "../recipes/5-amounts-by-period.json" with { type: "json" };
import statusFlow from "../recipes/6-status-flow.json" with { type: "json" };

import copySetting from "../recipes/7-copy-setting-on-create.json" with { type: "json" };

import recurringTask from "../recipes/8-recurring-task.json" with { type: "json" };

/** A tested example an Agent adapts: a complete App Spec with its Brief and a note on when to use it. */
export interface Recipe {
  recipe: string;
  title: string;
  whenToUse: string;
  /** An App Spec as an Agent would submit it. */
  spec: unknown;
  brief: unknown;
}

/** The first Recipes, in the order Agents are shown them. Guidance, never a platform feature. */
export const RECIPES: readonly Recipe[] = [doneOnce, trackedDaily, countedDaily, nTimesAPeriod, amountsByPeriod, statusFlow, copySetting, recurringTask];
