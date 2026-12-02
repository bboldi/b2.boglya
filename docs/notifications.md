# Date reminders and web push

This release delivers the Reminders slice of PRD §9. Assignment and Activity notifications, recurrence, snooze and multiple reminder offsets are not included.

## Operator setup

Generate one VAPID key pair in a trusted terminal, from the repository root:

```sh
pnpm --filter @boglya/server exec web-push generate-vapid-keys --json
```

Store the result in the server's secret environment, never in an App Spec or a committed file:

```dotenv
VAPID_SUBJECT=mailto:operator@example.com
VAPID_PUBLIC_KEY=<publicKey>
VAPID_PRIVATE_KEY=<privateKey>
```

Set all three together and restart the server. Missing configuration leaves the site working and shows “not configured” in Account. Invalid configuration fails startup. Compose forwards these settings; staging reads its private `.env`. Its deployment workflow generates a key pair there on first deployment, preserves existing keys, and refuses to replace a partial configuration. Keep the keys stable across deploys and back them up separately. Key rotation invalidates existing device registrations: each person must enable notifications again. The server removes registrations using the old public key.

The application must be served over HTTPS (localhost is suitable for development). Outbound HTTPS is restricted in code to FCM, Mozilla Push, Apple Push and Windows notification hosts; no arbitrary subscription URL is fetched. Subscription endpoints and key material are secrets: do not copy them into tickets or logs. SQLite backups include subscriptions and must retain the existing backup protections.

## Person and App settings

1. After signing in, a setup invitation offers **Enable notifications** on supported devices that are not registered. **Not now** dismisses it for that person in the current tab session. Notification settings remain at the top of **Account**, also linked from **App settings → Notifications**. Browser permission is requested only after selecting **Enable notifications**; the browser’s “Ask” setting does not trigger a prompt by itself. A denied request shows instructions in Account to change browser/device settings.
2. An App owner or editor can enable date/date-time fields in **App settings → Date reminders**. `P0D` means at the time, `P1D` one calendar day before, and `PT2H` two elapsed hours before. Existing Apps are not automatically changed.
3. Date-only fields use the App's timezone and reminder time (09:00 by default). Date-time fields use their stored instant. Spring gaps advance to the next valid local time; autumn overlaps use the earlier occurrence. Days preserve local clock time across DST, while hours/minutes subtract elapsed time.
4. The assignee receives the reminder, or the creator if the assignee field is empty. A removed assignee does not fall back to another person. Recipients need current Record access and their own active device subscription. For a deadline Entity, `doneWhen` suppresses every reminder on its Records; other Entities can remind without a deadline.
5. Any member can mute an App for their own account across devices. Hiding it from Home does not mute it. Muted occurrences are skipped, not replayed as a backlog when unmuted.

Subscriptions are bound to the authenticated session as well as the person. Sign-out/session deletion disables delivery, and expired sessions cannot receive pushes. After signing in again, enable the device again. The client replaces any old browser subscription before associating the device with the new session/account. There is a 20-device limit per account.

On iPhone/iPad, add Boglya (or an App, see [install.md](install.md)) to the Home Screen and enable notifications from that installed web app. Permission must follow a direct user gesture ([WebKit documentation](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)). Browser/device notification settings and Focus modes can delay or suppress presentation.

## Delivery and privacy

Record writes, trash/restore and Spec changes reconcile a durable `reminder_occurrence` table in the same SQLite transaction. IDs depend on Record/Field identity, recipient, source date, offset and timezone/time; an unchanged occurrence does not resend after restart or reopening a completed task. A separate worker polls every 15 seconds and maintains a per-device `push_delivery` ledger. It does not await the backup scheduler.

The worker rechecks access, membership, person removal, session expiry, mute, Record/App trash and occurrence state immediately before each send. Network errors, 408, 429 and server errors retry with bounded exponential backoff, using the same occurrence ID. 404/410 removes the device; other permanent 4xx failures stop retrying that delivery. Reminders 24 hours or more late expire. Devices registered after an occurrence was due do not receive that old occurrence.

The provider topic and notification tag use the occurrence ID. Tags replace an existing visible notification instead of adding another. The worker always calls `showNotification`: silently discarding a duplicate would violate Safari's `userVisibleOnly` requirement and can revoke the subscription ([WebKit documentation](https://webkit.org/blog/12945/meet-web-push/)). At-least-once transport means a crash after provider acceptance can retry; an already-dismissed notification can reappear in this rare case. No browser-side Record content or subscription credentials are cached. A provider acceptance is not proof that a person saw a notification.

Every payload shows the App name as its notification title and the Record title as its body, for both shared and private Records. The worker resolves the Entity's title Field from the current App Spec and Record values immediately before each send, truncating titles longer than 120 characters with an ellipsis. Empty or unresolvable titles use the existing localized generic body (“You have a reminder in App”); a missing App name falls back to “Boglya”. Only the reminder's recipient receives it, and only if they can still see the Record at send time. Lock-screen exposure of Record titles is an accepted trade-off. Reminders use fixed high urgency so Android Doze does not defer them. Clicking opens only a same-origin Record route, which goes through the normal authentication and authorization checks; after login, that destination is resumed. Notifications already accepted by a provider cannot be recalled after a later edit, access change or sign-out.

## Validation and staging checklist

Automated tests cover timezone/DST offsets, durable IDs, retry and 24-hour expiry, trash/restore/completion/Spec changes, authorization and session revocation, endpoint validation, subscription account isolation, CSRF, UI permission flows and production service-worker deduplication/click routing. New service workers activate after caching the complete shell, without forcibly reloading open pages. The faceted transparent icon uses a new URL so old worker caches cannot return the previous green icon.

Browser tests stub notification display and transport; they do not contact external push services.

Before releasing to users, configure staging VAPID, enable a test device, create an assigned reminder a few minutes ahead, close the page, and verify delivery/click-through. Repeat on an installed iPhone/iPad PWA and a desktop/Android browser. Check denial, mute, completion, date edits, sign-out and key rotation with test data. Real-device/provider delivery remains a manual check.
