# Installing an App on a device

Any App Member can install an App on a phone, tablet or computer as an app of its own. The device then shows a separate icon with the App's name, its platform icon and its accent colour, and the icon opens straight into that App. Boglya itself can still be installed as well: its own manifest, scope `/home/`, which does not contain any App's pages (see "Boglya and installed Apps" below).

This uses path-scoped manifests: every App keeps living at `/a/<slug>/` on the same origin. Per-App subdomains (PRD §8) are not used.

## How to install

1. Open the App, then **Install this App** in the App's menu (the sidebar, or **Views** on a narrow screen), or **Settings → Install this App**. Both run the same flow.
2. What happens next depends on the browser:
   - **Chrome, Edge, Samsung Internet (Android, Windows, macOS, Linux, ChromeOS):** the browser's own install dialog opens. Confirm it.
   - **Safari on iPhone and iPad:** a short dialog says: tap **Share**, then **Add to Home Screen**.
   - **Anywhere else** (Firefox, Safari on a Mac, or when the browser does not offer installation, for example because the App is already installed): the dialog says to use the browser menu (**Install app** or **Add to Home screen**).
3. Opening an App from Home loads that App's document, so the browser menu and **Install this App** both see its own name, icon and manifest. Returning to Boglya loads Boglya's document again; navigation between the Views of one App stays in the same document. If an older, already-open page still has the wrong manifest, **Install this App** reloads it before continuing.

Inside the installed App, the option is not shown.

### The install suggestion

Boglya also recommends installing an App that someone uses often: a small card at the top of the App's Views, "Install Shopping List on this device for one-tap access", with **Install** (the same flow) and **Not now**. It is shown only when all of these are true:

- **The browser can install it:** the browser offered its install dialog for this App's page (Chrome, Edge, Android), or it is Safari on iPhone or iPad. Firefox and Safari on a Mac never get the card; the menu entry still works there.
- **Not in this App's own window.** In a browser tab, the rules here apply. In another installed window (the Boglya PWA or another installed App) the card shows only when that browser itself offered its install dialog for this App's page there: App pages are outside Boglya's scope, so a browser may offer it. The iOS steps are never suggested there, as iOS cannot add to the Home Screen from a Home Screen web app. We chose this instead of a separate rule for the Boglya window: the browser's own install event is the proof that installing works in that window.
- **The App was used on this device on three separate days** (local calendar days; any number of openings on one day counts once). This is the rule, chosen to be simple: the card appears on the third day.
- **It was not dismissed.** **Not now** snoozes it for 30 days; the second **Not now** stops it for good. Refusing the browser's install dialog counts as **Not now**. After **Install** it does not come back; on iOS a page cannot tell whether the steps were followed, so showing them snoozes it for 30 days instead (it does not count as **Not now**).
- **The person is not in a form:** only on a View page, not on a Record's form or detail or a management screen, and not when a dialog is open or a field has focus at that moment.

The state is kept per device and per App in `localStorage` (`boglya.installSuggestion:<appId>`: the last three days, the number of dismissals, the snooze end, and whether it was installed from here). Nothing is sent to the server. If storage cannot be used (a private window that blocks it), the card is not shown.

The card is part of the page, above the View's heading, so it never covers the add button or the undo bar. It is a labelled region (`section` with its heading as the name), does not take focus when it appears, and after **Not now** moves focus to the View's heading.

## What the server provides

| Path | What | Access |
| --- | --- | --- |
| `GET /a/<slug>/manifest.webmanifest` | The App's manifest (below) | Session and App membership; 404 otherwise, also for a trashed App or unknown slug |
| `GET /a/<slug>/icon-<size>.png`, `icon-maskable-<size>.png` | The App's icon, `<size>` 180, 192 or 512 | **Public**: no session or membership needed (see Icons); 404 for an unknown slug and a trashed App |
| HTML under `/a/<slug>` | `index.html` with `<link rel="manifest" href="/a/<slug>/manifest.webmanifest" crossorigin="use-credentials">`, the App's `apple-touch-icon` (180 px), `apple-mobile-web-app-title`, `application-name`, `apple-mobile-web-app-capable` and `mobile-web-app-capable` | Members get the App's links; everyone else (and every other path) gets the unchanged default shell |

The manifest:

- `id` `/a/<slug>/?app=<appId>`: the App's root plus its permanent id. A slug never changes after creation (renaming an App keeps it), and the id part means a slug reused after the App was purged never matches the earlier installation.
- `start_url` `/a/<slug>/?pwa=app` (see App mode), `scope` `/a/<slug>/`.
- `name` the App name; `short_name` the name if it has at most 12 characters, else its first word if that fits, else the first 12 characters.
- `display` `standalone`; no `theme_color` (the browser chooses its own light/dark chrome outside the App's scope); `background_color` the Pine theme's dark `--surface` (`#0c0f0d`). Boglya's manifest makes the same colour choices. The App's accent colours its icon, not the browser frame.
- `icons`: 192 and 512 px PNGs with `purpose: any`, and 192 and 512 px with `purpose: maskable`. Icon URLs carry `?v=<first characters of the ETag>`, so a changed icon or colour is a new URL.

The manifest is linked with `crossorigin="use-credentials"`: without it a browser fetches the manifest without cookies ([MDN, `<link rel="manifest">`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/manifest)), and the manifest needs the session. The link is in the HTML because iOS ignores a manifest that a script swaps in. In development with the Vite dev server, the dev server serves `index.html` itself, so App pages link the default manifest; use the production build (`pnpm --filter @boglya/web build` and `boglya serve`) to try installation.

Changing the address with the client router does not change which manifest the document links. `DocumentNavigation` therefore reloads the committed browser history entry whenever navigation crosses between Boglya and an App, or between different Apps. It waits until draft blockers allow the navigation and preserves the destination URL, query, fragment and history state. It compares the initial and destination URL's App slugs, so a signed-out or forbidden App page cannot get stuck reloading a membership-dependent manifest. The App-deletion undo offer travels to Home in an expiring history-state payload and is shown once per tab, after Home's document loads.

`e2e/pwa-scope.spec.ts` checks the manifest parsed by the browser after clicking an App in Home, navigation within the App, returning Home, browser Back and opening another App. Checking only direct page loads would miss a wrong manifest left behind by client-side navigation.

### Browser frame, status bar and first paint

Android Chrome uses different colour sources in different windows:

| Context | Colour source |
| --- | --- |
| An installed App, within its own scope (or Boglya within `/home/`) | The page's `theme-color` meta once the document loads; the launch uses the installed manifest/defaults before that. |
| Opening an App from the installed Boglya window | Leaving `/home/` shows Chrome's out-of-scope bar (close, Boglya, address, menu). Chrome stops using the destination page's meta for that bar and status bar, and uses the **launching WebAPK's saved** manifest `theme_color`, or Chrome's default theme when it is absent. Linking the App's manifest does not change which WebAPK launched the window. |
| A normal Chrome tab | The page meta can colour the toolbar in Chrome's light theme. Chrome's dark theme generally keeps its own dark chrome instead; a page's explicit light choice cannot force that toolbar light. |

These are high-confidence source findings, checked against Chromium **157.0.8103.46**, not an Android device test: [`SharedActivityCoordinator.updateUi`](https://chromium.googlesource.com/chromium/src/+/refs/tags/157.0.8103.46/chrome/android/java/src/org/chromium/chrome/browser/browserservices/ui/SharedActivityCoordinator.java) disables page theming outside scope; [`BrowserServicesThemeColorProvider.computeColorSource`](https://chromium.googlesource.com/chromium/src/+/refs/tags/157.0.8103.46/chrome/android/java/src/org/chromium/chrome/browser/customtabs/features/toolbar/BrowserServicesThemeColorProvider.java) chooses the saved launch colour or browser default; [`TopUiThemeColorProvider`](https://chromium.googlesource.com/chromium/src/+/refs/tags/157.0.8103.46/chrome/browser/ui/android/theme/java/src/org/chromium/chrome/browser/theme/TopUiThemeColorProvider.java) applies the normal-tab dark-mode restriction. The screenshot's Pine-light frame is consistent with Boglya's previous saved `theme_color: #f3f7f4`; the exact Chrome/WebAPK versions on that phone have not been checked. Chrome's own theme setting can differ from Android's; its default follows the device. Android/Chrome can also adjust status and gesture bars for contrast or edge-to-edge display.

**Page colours.** Chrome Android does honour `media` on `theme-color`: Blink's [`Document::ThemeColor`](https://chromium.googlesource.com/chromium/src/+/refs/tags/157.0.8103.46/third_party/blink/renderer/core/dom/document.cc) selects the first valid meta whose media query matches. The two metas in `index.html` initially carry Pine's light and dark surfaces. `initAppearance`, before the first React render, reads the device's Account appearance and palette and any App palette remembered by URL slug. In **System**, it writes the chosen palette's light surface to the light meta and dark surface to the dark meta. CSS and media queries then follow changes to the device scheme without JavaScript polling. In explicit **Light** or **Dark**, both metas carry that scheme's surface, so either media match has the effective colour. Entering/leaving an App, changing its palette, or changing Account preferences updates these metas too. The existing system branch already kept the dark meta dark; writing into both media-specific metas was not the cause of the reported frame.

**Manifest decision (2026-11-13).** Both manifests omit `theme_color`, so a saved light or accent colour no longer pins out-of-scope chrome light. Chrome can use its default light/dark theme there. We keep device-local preferences local: no preference cookies, personalised manifest, or unsupported colour fields. Inside the installed App's own scope the page metas still supply the Account/App palette and explicit scheme. Outside scope the frame follows Chrome, and cannot promise an exact palette match or an explicit page scheme override.

`background_color` controls the splash, not that frame. Both manifests use the dark Pine surface to avoid a bright launch flash in dark mode. This is deliberately also a dark splash in light mode: a static manifest cannot read localStorage or encode both device schemes portably. The shell's initial media metas cover the device scheme, and stored preferences apply before the first App render; the earlier native splash and browser-controlled frame cannot promise the page's exact first-paint colour. An App theme not yet stored on this device cannot be known before the App loads.

An existing Android installation may retain the old light manifest colour until Chrome updates its WebAPK. Reloading the page or updating the service worker does not replace those saved colours immediately. Check a fresh installation when validating the change; if needed remove and reinstall only the device's Boglya installation as described below. Server Apps and data stay intact.

**Avoiding the out-of-scope bar.** Opening the App from its own installed icon keeps its pages within its own scope and avoids this bar. A browser/OS may also route a link into that installed App, but a same-origin link from the Boglya WebAPK is not a portable way to force that handoff. `target="_blank"` (or `window.open` from a tap) asks for another browsing context: it may open a normal browser tab, with its own browser chrome, rather than the App's installed window, and changes Back/window behaviour. Widening Boglya's scope to include App paths would remove the boundary bar in that window, but restores the overlapping-scope install conflict documented below. Separate App origins avoid overlapping scopes but require changes to sign-in, cookies, service workers, push and routing. The separate scopes remain unchanged.

### Icons

Boglya uses the owner-approved Meadow Tonal Green hay sheaf: deep green `#17512A` on light tonal green `#CDEDC5` with a flat tonal hill `#A9D99F`. Its three unchanged adaptive layers and full-canvas composite live in [`brand/`](../brand/README.md). Run `node brand/generate-icons.mjs` with `rsvg-convert` installed to regenerate the committed public SVG/PNGs; CI and Docker use those files directly.

The browser favicon and shared UI logo use `/icon.svg`, cropped to the visible 72 dp area of the 108 dp adaptive canvas and clipped to a squircle. `/favicon-32.png` is the PNG favicon fallback. Boglya's manifest has separate `any` entries (`/icon-192.png`, `/icon-512.png`, squircle with transparent corners), `maskable` entries (`/icon-maskable-192.png`, `/icon-maskable-512.png`, full-bleed 108 dp canvas) and one `monochrome` entry (`/icon-monochrome-512.png`, the unchanged black silhouette on transparency). Monochrome rendering uses only alpha, as defined by the [manifest specification](https://www.w3.org/TR/appmanifest/#purpose-member). The adaptive mark's 33 dp radius safe circle fits inside the maskable 43.2 dp (40%) safe circle; raster tests verify it. Android chooses the launcher mask. Desktop/Windows `any` icons retain the chosen squircle. Push notifications use the 192 px `any` PNG.

**Shape decisions (2026-11-13).** The chosen squircle is a superellipse with exponent 4, applied only as a clip around the approved artwork. `/apple-touch-icon.png` is an opaque 180 px square using the same 72 dp crop as the squircle, for a consistent apparent mark size; iOS applies its own rounding. The green tile does not change `background_color`: the Android splash stays dark Pine (`#0c0f0d`). Installed copies may retain an old icon until the platform refreshes their saved manifest. Per-App icons below retain their existing rendering and colours.

**Per-App icons.**

The icon PNGs are public: some platforms fetch icons without cookies (iOS fetches the `apple-touch-icon` that way), and they must still get the App's icon. This was the owner's decision. Its cost: anyone who knows or guesses a slug can learn that the App exists, and see its icon and accent colour, or the first letter of its name when it has a letter tile. The manifest (name, id, start URL) and the page HTML that names the App stay members-only.

The server draws an SVG: the accent `--tile-bg` fills the whole square (full bleed, no rounded corners, so each platform applies its own mask), and the platform icon is drawn in `--tile-fg` in the middle (58 % of the width for `any`, 50 % for `maskable`, inside the 80 % safe circle). The colours are the light-scheme values from `packages/web/src/themes.css`; a server test keeps them equal. The geometry is the same lucide markup the web uses (`@boglya/app-spec/icons`).

[`@resvg/resvg-wasm`](https://github.com/yisibl/resvg-js) 2.6.2 (MPL-2.0), pinned exactly, turns the SVG into PNG in WebAssembly: no native module and no system library, so it works the same in development and in the `node:22-bookworm-slim` image. Its `index_bg.wasm` is found through Node module resolution (the package exports that path) and loaded once, on the first icon request. Rendered PNGs are kept in memory (at most 256). The `ETag` is a hash of the renderer version, the font file and the drawn SVG (icon or letter, colours, size, shape); `If-None-Match` gets a 304. A request whose `?v=` equals the current version (the URLs in the manifest and the touch-icon link) gets `Cache-Control: public, max-age=31536000, immutable`, because a changed icon is a new URL; any other request (no `?v=`, or an old one) gets `public, no-cache` and revalidates.

**Letter tile.** An App without a platform icon (or with an unknown icon name) gets the letter tile, as in Boglya's own AppIcon: the first character of the trimmed name, upper-cased (`[...name.trim()][0].toUpperCase()`, `?` for an empty name), in `--tile-fg` bold on the accent tile. The letter is 50 % of the width tall for `any` and 42 % for `maskable`; its capital height is centred, so accents (Ő, Á) rise above the centre as they do in text. The renderer has no system fonts, so the server bundles one: `packages/server/assets/fonts/NotoSans-Bold-latin.ttf`, Noto Sans Bold 2.015 subset to Basic Latin, Latin-1 Supplement and Latin Extended-A and -B (U+0020–007E, U+00A0–024F; about 39 kB), under the SIL Open Font License 1.1 (`OFL.txt` next to it; Noto has no Reserved Font Name, so the subset keeps its name). It is read from the source tree, so it works the same in development and in the image (the Dockerfile copies `packages/server/assets`). A first letter that the font does not cover (another script, an emoji) gets the `folder` glyph instead.

## Service worker and caches

There is one service worker for the origin (scope `/`; a service worker's scope is separate from a manifest's scope), shared by Boglya and every installed App, so push and notification clicks reach App pages too. It precaches only the default shell (`/index.html`, `/manifest.webmanifest`, every Boglya icon listed above and the built assets), fetched without cookies. `SHELL_FILES` in `packages/web/src/shell-cache.ts` supplies both the build's precache list and the worker's public path allowlist; every icon's bytes contribute to the cache version. It answers only the Home `/home/` and sign-in `/home/login` navigations from the shell when offline, plus their old paths `/` and `/login`: a Boglya installed before the move starts at `/` until the browser picks up the new manifest, and the shell's router then sends it on to `/home/`. Every other screen under `/home/` goes to the network as before. App pages, App manifests and App icons are never answered from or written to that cache (unit tests in `sw.test.ts` and `shell-cache.test.ts`), so the per-App HTML cannot replace the shell of another route. `scripts/check-build.mjs` asserts that the built shell still contains the default manifest and touch-icon links in the form the server replaces, that manifest icon purposes are separate, and that every icon exists at its declared size.

Consequence: an installed App needs the network to open, as App pages always did.

## App mode

The App's `start_url` carries the marker `?pwa=app`. At start-up, before the router runs, the web app reads it once: if the page is in `display-mode: standalone` (or iOS's `navigator.standalone`), it keeps the App's slug in `sessionStorage` for this window, and in every case it removes the marker from the address. App mode is that stored slug while the page is standalone. So:

- the same URL opened in a browser tab does not enter App mode;
- the main Boglya PWA, which is also standalone and can open App pages, never starts with the marker and keeps its usual navigation;
- App mode survives in-App navigation and reloads of the window.

In App mode, the "back to Apps" link and the Boglya brand link are gone, and the navigation shows only **Connections** and **Account**, which open in the browser (`target="_blank"`). On a narrow screen Boglya hides the site navigation on App pages anyway, so there they are left out. Navigation between the App's own Views, Records, Trash, Sharing and Settings works as usual. After signing in again, App mode returns to the App's start page instead of Home. In-App links to the App's start page end with `/`, so they stay inside the scope.

## Reminders and push

Push is unchanged: one subscription per browser profile and session, delivered to the one service worker. A notification click opens the Record's URL (`/a/<slug>/r/<id>`), or focuses a window that already shows it. Which window opens it (a browser tab, the installed App, or the Boglya PWA) is decided by the browser and the operating system; the specifications do not define it.

Limits:

- On iOS and iPadOS, web push works only in a web app added to the Home Screen ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)), and each Home Screen web app is set up on its own. Inside the installed App, use the **Enable notifications** invitation that appears after sign-in; the Account page (and the "Set up notifications on this device" link in App settings) opens in the browser, which is a different context on iOS. We have not tested on a device whether an installed App shares the sign-in and notification permission of Safari or of other Home Screen apps; treat it as separate until checked.
- On other platforms the subscription belongs to the browser profile, so it is shared by the browser tab, Boglya and every App installed from that browser.

## Boglya and installed Apps

Boglya's own manifest has `scope` and `start_url` `/home/`, and every screen that is not an App page lives under it. App pages stay at `/a/<slug>/`, so the two scopes do not overlap: neither contains the other. Before 2026-11-12 Boglya's scope was `/`, which contains every App's scope; with Boglya installed, Chrome then treated every App page as part of the installed Boglya and would not install the App ("already installed", "open in Boglya"). Nested scopes on one origin are not recommended ([web.dev, building multiple PWAs on the same domain](https://web.dev/articles/building-multiple-pwas-on-the-same-domain)).

| Under `/home/` (Boglya's scope) | Old path, now a 302 to the new one |
| --- | --- |
| Home `/home/` | `/` and `/home` |
| App Trash `/home/app-trash` | `/app-trash` |
| Connections `/home/connections` | `/connections` |
| Account `/home/account` | `/account` |
| Admin `/home/admin` | `/admin` |
| Sign-in `/home/login` | `/login` |
| Setup `/home/setup` | `/setup` |
| Invitation `/home/invites/<token>` | `/invites/<token>` |
| Account recovery `/home/recover/<token>` | `/recover/<token>` |
| OAuth consent `/home/consent` | `/consent` |

The sign-in, setup, invitation, recovery and consent screens moved too: someone who signs out inside the installed Boglya window signs in again without leaving its scope, and links that the server builds (invitations, recovery, the `recover-operator` CLI, the OAuth provider's `loginPage` and `consentPage`, MCP tool links to Home) point to the new paths. The old paths keep working: the server answers them with a 302 to the new path and the same query, and a browser keeps the fragment (`#notifications`) across the redirect. The web app does the same for an old path reached inside an already loaded page.

What did not move, because external clients and Agents already know these URLs: `/mcp`; `/.well-known/*` (OAuth authorization server and protected resource metadata); the OAuth endpoints under `/api/auth/` (authorize, token, register, consent API) and the CIMD client metadata handling; `/api/*`; `/healthz`; `/sw.js`, `/manifest.webmanifest`, the public icon assets and `/assets/*`; and every App path under `/a/<slug>/`, including its manifest and icons.

The manifest `id` stays `/` (the origin's root, the id every copy installed so far has), so an installed Boglya updates to the new scope and start URL in place instead of becoming a second app. Browsers update an installed manifest on their own schedule; until then an old copy starts at `/`, which redirects to `/home/`. On iOS and iPadOS a Home Screen web app keeps the start URL it was added with (`/`); it still works through the redirect.

### Android Chrome still says "already installed"

An Android WebAPK is an installed Android package with its own saved scope. Serving a new manifest, refreshing the page or updating the service worker does not immediately replace that package's metadata. Chrome 157's [install detection](https://chromium.googlesource.com/chromium/src/+/refs/tags/157.0.8103.46/chrome/android/java/src/org/chromium/chrome/browser/webapps/WebappRegistry.java) checks the installed package's stored scope; a copy of Boglya installed with the old `/` scope can therefore keep claiming App pages until its WebAPK updates. This is separate from the page's currently linked manifest.

If installation remains blocked, first open the App's own URL (`/a/<slug>/`) directly in a normal Chrome tab. If a legacy Boglya installation still blocks it, remove that Boglya installation from Android, then open `/home/` in Chrome and install it again before installing the App. Removing the phone's Boglya installation does not delete the Circle, its Apps or their server data; do not delete an App inside Boglya as part of this procedure. There is no need to clear all Chrome browsing data.

What this means:

- **Installing an App with Boglya installed** works as with any separate web app: the App's pages are outside Boglya's scope.
- **Inside the installed Boglya window**, opening an App leaves Boglya's scope, so the browser shows its out-of-scope bar (an address or title bar) on App pages. This trade-off was accepted. Where the browser supports it and the App is installed on its own, a link to the App can open in the App's own window instead (Chrome 139 and later on Windows, macOS and Linux open links into an installed web app's scope unless the person opted out: [Chrome, navigation management](https://developer.chrome.com/docs/capabilities/pwa-navigation-management)).
- **Inside an installed App**, pages outside `/a/<slug>/` (Home, Connections, Account) are outside its scope, which is why App mode opens them in the browser.
- **Not tested on devices:** which window a notification click opens when Boglya and the App are both installed. The specifications do not define it.
