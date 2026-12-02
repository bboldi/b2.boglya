import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import { t } from '../i18n';
import { useRuntime, type RecordPage } from '../runtime';

/** Brief activity text is plain text. Guidance never creates sample data. */
export function FirstAction() {
  const { app } = useRuntime();
  const activity = app.brief?.activities.find(a => a.create || a.action || a.field);
  const view = app.expanded.spec.views?.find(v => v.key === activity?.view);
  const query = useQuery({ queryKey: ['records', app.appId, 'first-action', app.seq], enabled: !!activity && app.role !== 'viewer', retry: false,
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(app.expanded.spec.entities.map(entity => api<RecordPage>(`/api/apps/${app.appId}/records/query`, { method: 'POST', signal, body: JSON.stringify({ entity: entity.key, limit: 1 }) })));
      return pages.every(page => page.records.length === 0);
    } });
  if (!activity || !view || app.role === 'viewer' || !query.data) return null;
  return <aside className="first-action"><h3>{t('firstAction.title')}</h3><p>{activity.text}</p><Link className="text-link" to={`/a/${app.slug}/v/${view.key}`}>{t('firstAction.open', { view: view.label })}</Link></aside>;
}
