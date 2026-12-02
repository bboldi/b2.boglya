import { BoglyaError } from '../errors.ts';

/** Per-aggregate and shared request limits. Lower limits can be supplied to EvaluationBudget. */
export const AGGREGATE_LIMITS = { records: 100_000, groups: 100 } as const;
export const EVALUATION_LIMITS = { records: 100_000, deadlineMs: 5_000 } as const;
export const DERIVED_QUERY_LIMIT = 500;

const exhausted = () => new BoglyaError('EVALUATION_BUDGET_EXCEEDED', 'This request needs too much work to show a complete result. Narrow the filter or request fewer Records.');

/** Counts visible rows read, including repeated reads and the extra row used to detect a limit. Never reset in recursion. */
export class EvaluationBudget {
  private remaining: number;
  private deadline: number;

  constructor(limits: { records?: number; deadlineMs?: number } = {}) {
    this.remaining = limits.records ?? EVALUATION_LIMITS.records;
    this.deadline = performance.now() + (limits.deadlineMs ?? EVALUATION_LIMITS.deadlineMs);
  }

  check(): void {
    if (this.remaining < 0 || performance.now() >= this.deadline) throw exhausted();
  }

  /** SQL LIMIT, before allocating: at most the remaining allowance plus one overflow sentinel. */
  limit(max: number = AGGREGATE_LIMITS.records): number {
    this.check();
    return Math.min(this.remaining, max) + 1;
  }

  consume(rows: number, max: number = AGGREGATE_LIMITS.records): void {
    this.check();
    if (rows > this.remaining || rows > max) { this.remaining = -1; throw exhausted(); }
    this.remaining -= rows;
  }
}
