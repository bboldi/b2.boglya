import type { QueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';

export async function refreshSession(queries: QueryClient) {
  // An anonymous request already in flight must not overwrite the new session.
  await queries.cancelQueries();
  queries.removeQueries({ predicate: query => query.queryKey[0] !== 'me' });
  await queries.resetQueries({ queryKey: ['me'], exact: true }, { throwOnError: true });
  if (queries.getQueryData(['me']) === undefined) {
    await queries.fetchQuery({ queryKey: ['me'], queryFn: ({ signal }) => api('/api/me', { signal }), retry: false });
  }
  if (queries.getQueryData(['me']) === null) throw new ApiError('UNAUTHORIZED', 'Session not established');
}
