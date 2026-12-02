import shoppingList from "../templates/shopping-list.json" with { type: "json" };
import familyTodo from "../templates/family-todo.json" with { type: "json" };
import choreCalendar from "../templates/chore-calendar.json" with { type: "json" };
import { RECIPES } from "./recipes.ts";

/**
 * A built-in Template: an App Spec with its Brief, from which a new App is created unchanged.
 * A Recipe is the other thing: an example an Agent adapts. Where a Template is the same App as a Recipe it names
 * that Recipe in `recipe` and takes its Spec and Brief from it, so the App is written down once.
 */
export interface Template {
  key: string;
  /** The Recipe this Template is taken from; absent when the Template stands alone. */
  recipe?: string;
  /** An App Spec as an Agent would submit it. */
  spec: unknown;
  /** Its Brief, in `mode: "auto"`: nobody was asked. app_create accepts the pair as it is. */
  brief: unknown;
}

/** The habit tracker is the "tracked-daily" Recipe as written, with its streak and its metric (slice 3). */
function habitTracker(): Template {
  const recipe = RECIPES.find((r) => r.recipe === "tracked-daily")!;
  return { key: "habit-tracker", recipe: recipe.recipe, ...structuredClone({ spec: recipe.spec, brief: recipe.brief }) };
}

/**
 * The built-in Templates, in the order they are listed. Each validates under SLICE3_FEATURES with
 * no advice and no open question, and its Brief passes validateBrief, so app_create needs nothing more.
 */
export const BUILTIN_TEMPLATES: readonly Template[] = [shoppingList, familyTodo, habitTracker(), choreCalendar];
