import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRoutes } from './router';
import { chooseLocale, setLocale, t } from './i18n';
import './styles.css';
import { initAppearance } from './appearance';
import { initNavigation } from './navigation-mode';
import { listenForInstall, recordLaunch } from './install';
import { DocumentNavigation } from './DocumentNavigation';
import { buttonVariants } from '@/components/ui/button';
initAppearance();
initNavigation();
// Before the router reads the address: an installed App starts with a marker that is consumed here.
recordLaunch();
listenForInstall();
setLocale(chooseLocale());
document.title = t('brand');
const router = createBrowserRouter([{ path: '*', element: <DocumentNavigation><AppRoutes /></DocumentNavigation>, errorElement: <main className="page"><h1>{t('error.generic')}</h1><button className={buttonVariants()} onClick={() => location.reload()}>{t('retry')}</button></main> }]);
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider></StrictMode>);
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js', { type: 'module', scope: '/' }).catch(() => {
    const status = document.createElement('p');
    status.setAttribute('role', 'status'); status.className = 'offline-status'; status.textContent = t('offline.shell');
    document.body.append(status);
  });
}
