import { ApiError } from './api';
import type { NavigateFunction } from 'react-router';
export function followAuthRedirect(data: { redirect?: boolean; url?: string }, navigate: NavigateFunction) {
  if (!data.redirect || !data.url) throw new ApiError('FORBIDDEN', 'Missing authorization destination');
  const url = new URL(data.url, location.origin);
  if (['javascript:', 'data:', 'vbscript:'].includes(url.protocol)) throw new ApiError('FORBIDDEN', 'Invalid authorization destination');
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) location.assign(url.href);
  else navigate(url.pathname + url.search + url.hash, { replace: true });
}
