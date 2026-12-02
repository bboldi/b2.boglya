// What the server serves to Agents next to the guide: the App Spec and Brief schemas, the Block catalog and the
// Recipes, the last two marked with what this deployment runs.
import { readFileSync } from 'node:fs';
import { BLOCK_CATALOG, BRIEF_QUESTIONS, BUDGETS, DEFAULT_LIMITS, RECIPES, SLICE4_FEATURES, validateSpec } from '@boglya/app-spec';

export type Resource = { name: string; uri: string; description: string; mimeType: string; text: string };

const read = (specifier: string) => readFileSync(new URL(import.meta.resolve(specifier)), 'utf8');
const json = (v: unknown) => JSON.stringify(v, null, 1);

/** Built once: the Recipes are validated against the features this server runs. */
export function resources(): Resource[] {
  const available = <T extends { feature?: string }>(e: T) => ({ ...e, available: e.feature === undefined || (SLICE4_FEATURES as ReadonlySet<string>).has(e.feature) });
  const catalog = {
    ...BLOCK_CATALOG,
    note: `${BLOCK_CATALOG.note} "available": false marks a Block this deployment does not run yet; spec_validate rejects it.`,
    budgets: BUDGETS,
    blocks: BLOCK_CATALOG.blocks.map(available), controls: BLOCK_CATALOG.controls.map(available),
  };
  const recipes = RECIPES.map((r) => {
    const v = validateSpec(r.spec, { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS });
    return { ...r, uri: `boglya://recipes/${r.recipe}`, available: v.ok, unavailable: v.ok ? [] : v.issues.map((i) => `${i.path}: ${i.message}`) };
  });
  const index = {
    note: 'Tested examples to adapt. Each one is a complete App Spec with its Brief. A Recipe with "available": false uses parts this deployment does not run yet: "unavailable" names each part by its path in the App Spec; leave those parts out. The Brief of a Recipe has "mode": "auto" because nobody was asked; write the Brief of a new App from the person\'s own answers.',
    briefQuestions: BRIEF_QUESTIONS,
    recipes: recipes.map(({ recipe, title, whenToUse, uri, available: ok, unavailable }) => ({ recipe, title, whenToUse, uri, available: ok, unavailable })),
  };
  return [
    { name: 'App Spec schema', uri: 'boglya://schema/app-spec.json', mimeType: 'application/json', text: read('@boglya/app-spec/schema.json'),
      description: 'JSON Schema of an App Spec: Entities and Fields, Views made of Blocks, Controls, Actions, View Variables and Rollup Fields.' },
    { name: 'Brief schema', uri: 'boglya://schema/brief.json', mimeType: 'application/json', text: read('@boglya/app-spec/brief.schema.json'),
      description: 'JSON Schema of the Brief that app_create needs next to the App Spec.' },
    { name: 'Block catalog', uri: 'boglya://blocks', mimeType: 'application/json', text: json(catalog),
      description: 'Every Block and Control: purpose, when to use it, properties, a valid example, and whether this deployment runs it.' },
    { name: 'Recipes', uri: 'boglya://recipes', mimeType: 'application/json', text: json(index),
      description: 'List of the Recipes: tested example Apps for common needs, each with a note on when to use it. Read one at its uri.' },
    ...recipes.map((r): Resource => ({ name: `Recipe: ${r.title}`, uri: r.uri, mimeType: 'application/json', text: json(r), description: r.whenToUse.split('. ')[0]! + '.' })),
  ];
}
