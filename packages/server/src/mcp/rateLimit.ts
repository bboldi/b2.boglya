import { BoglyaError } from '../errors.ts';

/** One token per tool call. Idle buckets expire after their refill interval. */
export function rateLimit() {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return (connectionId: string, capacity = 60, now = Date.now()) => {
    for (const [id, bucket] of buckets) if (now - bucket.at >= 60000) buckets.delete(id);
    const previous = buckets.get(connectionId);
    const tokens = previous ? Math.min(capacity, previous.tokens + Math.max(0, now - previous.at) * capacity / 60000) : capacity;
    buckets.set(connectionId, { tokens: tokens < 1 ? tokens : tokens - 1, at: now });
    if (tokens < 1) throw new BoglyaError('RATE_LIMITED', 'Too many calls. Wait before the next call.');
  };
}
