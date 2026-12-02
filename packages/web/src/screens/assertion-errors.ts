import { ApiError } from '../api';

/** Assertion messages are authored in the App's language and always rendered as plain text. */
export function assertionErrors(error: unknown): { fields: string[]; message: string }[] {
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_ERROR' || !error.details || typeof error.details !== 'object' || !('assertions' in error.details)) return [];
  const assertions = error.details.assertions;
  if (!Array.isArray(assertions)) return [];
  return assertions.filter((a): a is { fields: string[]; message: string } => a && typeof a.message === 'string' && Array.isArray(a.fields) && a.fields.every((f: unknown) => typeof f === 'string'));
}
