import { useEffect, useRef } from 'react';
import { Navigate } from 'react-router';
import { t, errorMessage } from '../i18n';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { homePath } from '../paths';
export function ErrorNotice({ error }: { error: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) ref.current?.focus(); }, [error]);
  // The server names the exact problem for validation errors ("rating": 6 is above the maximum 5); show it as a detail line.
  const detail = typeof error === 'object' && error !== null && 'code' in error && error.code === 'VALIDATION_ERROR' && error instanceof Error && error.message ? error.message : undefined;
  return error ? <Notice variant="error" role="alert" tabIndex={-1} ref={ref}>{errorMessage(error)}{detail && <span className="text-sm">{t('error.details', { message: detail })}</span>}</Notice> : null;
}

export function QueryFailure({ error, retry }: { error: unknown; retry(): void }) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : '';
  if (code === 'UNAUTHORIZED') return <Navigate to={homePath('login')} replace />;
  if (code === 'NOT_FOUND' || code === 'FORBIDDEN') return <h2>{t('notfound')}</h2>;
  return <><ErrorNotice error={error} /><Button variant="tonal" size="sm" className="self-start" onClick={retry}>{t('retry')}</Button></>;
}
