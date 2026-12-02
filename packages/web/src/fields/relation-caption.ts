import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { canRead, recordTitle, type App, type RecordOut } from '../runtime';
import { useMe } from '../router';

/** Resolve a Relation caption through current authorization. Cached titles stay hidden during a check or after failure. */
export function useRelationCaption(app: App, targetKey: string | undefined, recordId: string | undefined) {
  const me = useMe(), target = app.expanded.spec.entities.find(entity => entity.key === targetKey);
  const query = useQuery({ queryKey: ['record', recordId, app.appId], enabled: !!recordId && !!target, retry: false,
    queryFn: ({ signal }) => api<RecordOut>(`/api/apps/${app.appId}/records/${recordId}`, { signal }) });
  const record = query.data;
  return { pending: query.isFetching, caption: !query.error && !query.isFetching && record && record.entity === target?.key && canRead(app, me.data?.personId ?? '', record) ? recordTitle(target, record) : undefined };
}
