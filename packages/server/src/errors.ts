import type { SpecIssue } from '@boglya/app-spec';

export type ErrorCode = 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION_ERROR' | 'CONFLICT' | 'RATE_LIMITED' | 'EVALUATION_BUDGET_EXCEEDED' | 'DERIVED_QUERY_LIMIT_EXCEEDED' | 'INVALID_CURSOR' | 'INTERNAL_ERROR';

export class BoglyaError extends Error {
  code: ErrorCode;
  details?: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = 'BoglyaError';
  }
}

export const notFound = () => new BoglyaError('NOT_FOUND', 'Not found');
export const forbidden = (msg: string) => new BoglyaError('FORBIDDEN', msg);
export const conflict = (currentVersion: number) => new BoglyaError('CONFLICT', 'Version conflict', { currentVersion });
export const validation = (issues: SpecIssue[] | string) =>
  typeof issues === 'string' ? new BoglyaError('VALIDATION_ERROR', issues) : new BoglyaError('VALIDATION_ERROR', 'Validation failed', { issues });
