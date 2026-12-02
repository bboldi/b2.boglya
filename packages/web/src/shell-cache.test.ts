import { expect, it } from 'vitest';
import { isShellRequest } from './shell-cache';
const origin = 'https://boglya.example';
it('only caches known public shell paths and built assets without a query', () => {
  for (const path of ['/index.html', '/manifest.webmanifest', '/icon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-192.png', '/icon-maskable-512.png', '/icon-monochrome-512.png', '/assets/main-abc123.js', '/assets/main-abc123.css']) expect(isShellRequest({ method: 'GET', url: origin + path }, origin)).toBe(true);
});
it('never caches data, auth, MCP, SSE, documents with tokens, or non-GET requests', () => {
  for (const path of ['/', '/api/me', '/api/auth/get-session', '/mcp', '/events', '/invites/secret', '/recover/secret', '/setup?token=secret', '/login?sig=secret', '/home/', '/home/login', '/home/account', '/home/invites/secret', '/home/recover/secret', '/home/setup?token=secret', '/home/login?sig=secret', '/index.html?token=secret', '/icon-192.png?token=secret', '/icon-other.png', '/assets/private.json', '/assets/main.js?token=secret', '/a/chores', '/a/chores/', '/a/chores/manifest.webmanifest', '/a/chores/icon-192.png', '/a/chores/icon-maskable-512.png']) expect(isShellRequest({ method: 'GET', url: origin + path }, origin)).toBe(false);
  expect(isShellRequest({ method: 'POST', url: origin + '/index.html' }, origin)).toBe(false);
  expect(isShellRequest({ method: 'GET', url: 'https://external.example/index.html' }, origin)).toBe(false);
});
