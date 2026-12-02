import { readFileSync } from 'node:fs';
import { ALL_FEATURES, FEATURE_LABELS, SLICE4_FEATURES } from '@boglya/app-spec';

/** The prompt and resource share this guide, rendered from the same feature set as validation and the catalog. */
export function loadGuide(): string {
  const unavailable = [...ALL_FEATURES].filter(feature => !SLICE4_FEATURES.has(feature)).map(feature => FEATURE_LABELS[feature]);
  const availability = unavailable.length ? `${unavailable.join('; ')}. spec_validate names each use.` : 'All App Spec features are available.';
  return readFileSync(new URL('./guide.md', import.meta.url), 'utf8').replace('{{DEPLOYMENT_UNAVAILABLE_FEATURES}}', availability);
}
