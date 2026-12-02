import {
  BUILTIN_TEMPLATES, DEFAULT_LIMITS, SLICE4_FEATURES, validateBrief, validateSpec,
  type AppSpec, type Brief, type Feature, type Template,
} from "@boglya/app-spec";

/** A Template as templates_list returns it: the App Spec and the Brief that app_create takes unchanged. */
export interface ListedTemplate { key: string; source: "builtin"; name: string; description: string; spec: AppSpec; brief: Brief }

/**
 * Built-in Templates this deployment can create an App from as they are: the App Spec validates under `features`
 * and the Brief passes the gate of app_create. One that does not is left out, never offered half-working.
 */
export function listTemplates(features: ReadonlySet<Feature> = SLICE4_FEATURES, registry: readonly Template[] = BUILTIN_TEMPLATES): ListedTemplate[] {
  return registry.flatMap((t) => {
    if (!validateSpec(t.spec, { features, limits: DEFAULT_LIMITS }).ok) return [];
    const spec = t.spec as AppSpec;
    if (!validateBrief(t.brief, spec).ok) return [];
    return [{ key: t.key, source: "builtin" as const, name: spec.name, description: spec.description ?? "", spec, brief: t.brief as Brief }];
  });
}
