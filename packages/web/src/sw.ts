/// <reference lib="webworker" />
import { reminderPayload, showReminder } from './push-payload';
import { isShellRequest, OFFLINE_NAVIGATIONS } from './shell-cache';
const worker = self as unknown as ServiceWorkerGlobalScope;
// The build replaces these with the exact public files and their content-derived version.
const assets = '__BOGLYA_SHELL_ASSETS__' as unknown as string[];
const cacheName = '__BOGLYA_SHELL_VERSION__';
worker.addEventListener('install', event => {
  // Activate only after the complete shell is cached; existing pages are never force-reloaded.
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(path => new Request(path, { credentials: 'omit', cache: 'reload' })))).then(() => worker.skipWaiting()));
});
worker.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('boglya-shell-') && key !== cacheName).map(key => caches.delete(key)))).then(() => worker.clients.claim()));
});
worker.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin || url.search) return;
  // Only Home and the sign-in page (and their old paths) fall back to the cached shell. Every other page, App pages above
  // all (their HTML links that App's own manifest, docs/install.md), goes to the network untouched and is never cached, so
  // no App's shell can stand in for another route's.
  if (request.mode === 'navigate' && OFFLINE_NAVIGATIONS.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(async () => (await (await caches.open(cacheName)).match('/index.html')) ?? Response.error()));
  } else if (isShellRequest(request, worker.location.origin)) {
    event.respondWith(caches.open(cacheName).then(async cache => (await cache.match(request)) ?? fetch(request)));
  }
});

worker.addEventListener('push', event => {
  let payload;
  try { payload = reminderPayload(event.data?.json()); } catch { return; }
  if (!payload) return;
  event.waitUntil(showReminder(worker, payload));
});
worker.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = event.notification.data?.url;
  if (typeof path !== 'string' || !/^\/a\/[a-z0-9-]+\/r\/r_[a-z0-9]+$/.test(path)) return;
  event.waitUntil((async () => {
    const url = new URL(path, worker.location.origin).href;
    const existing = (await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })).find(c => c.url === url);
    if (existing) await existing.focus(); else await worker.clients.openWindow(url);
  })());
});
