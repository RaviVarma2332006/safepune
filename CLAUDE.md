# SafePune — rules for working in this repo

Monorepo: npm workspaces + turbo. `apps/api` (Express + TypeScript, PostgreSQL/PostGIS, Redis), `apps/web` (Next.js 14 App Router), `database/` (SQL migrations + seeds). The safety-score algorithm is `apps/api/src/lib/safetyScore.ts` (tests: `apps/api/src/lib/__tests__/safetyScore.test.js`, run with `npm test` in `apps/api`).

## Environment
- Windows (Git Bash / PowerShell). Always quote paths containing `(auth)` or `[id]`, e.g. `"apps/web/app/(auth)/location/[id]/page.tsx"`.
- Page access: only `/sos` and `/profile` are protected (`apps/web/lib/access.ts`, used by `middleware.ts` and the `(auth)` layout guard; session signal = `access_token` cookie or the `sp_session=1` marker). Don't lock the public map pages (`/dashboard`, `/search`, `/routes`, `/heatmap`, `/location/*`, `/report`).
- Restart dev servers after any `.env` / `.env.local` change (`NEXT_PUBLIC_*` values are inlined at build time).
- Never run `npm run build` for the web app while its dev server is up (it overwrites `.next`). Build into another folder: `NEXT_DIST_DIR=.next-build npm run build -w safepune-web`. Before starting any server, check who listens on :5000 / :3000 and reuse the running one.
- Env files are git-ignored. Variable names are documented in `apps/api/.env.example` and `apps/web/.env.example`; keep them in step with `apps/api/src/lib/env.ts` and the `process.env.*` reads in `apps/web`.

- `npm run check` = dead-link check + overclaim check (`scripts/check-copy.js`) + hard-coded-colour check (`scripts/check-colors.js`) + `check:case` + both typechecks + API tests (needs Docker up). Write link targets out in full (no computed page names) so `scripts/check-links.js` can check them. `/learn-more` describes the SOS code: change both together. `npm run preflight` (`scripts/preflight.js`) = pre-demo PASS/FAIL checks against the running stack; keep it in step with the demo script in `docs/demo-script.md`. `npm run demo:reset` (`scripts/demo-reset.js`) puts the demo accounts back and deletes every non-seeded report the 8 demo users filed in the last 24 h. It leaves other accounts alone: test reports filed from one must be deleted by hand, so start them with `[TEST]`.
- Auth responses to browser requests (with an `Origin` header) carry no token strings in the body; keep it that way.
- Login is by phone OTP or email OTP; both share one OTP implementation in `services/auth.service.ts` (keep their limits and the 10-minute validity identical). `PHONE_OTP_MODE=demo` accepts the fixed `DEMO_OTP` only for seeded accounts whose role in the database is `user` (`userRepository.findDemoPhones`, checked on every request), never for staff roles, other numbers or emails; refused numbers all get the same `SMS_NOT_ENABLED`. `jest.setup-env.js` forces the console providers so tests never send anything. SMTP errors must stay free of addresses and codes in logs (`MailSendError`). `users.phone` can be NULL (email-only accounts, migration 014): never assume a user has a phone. `request-email-otp` must not look up accounts or answer differently for known addresses (no enumeration). Accounts are never merged; an email is stored only after an OTP proves it. Never log raw email addresses (log `sha256:` prefixes).
- Route planning (`services/routes.service.ts`) runs in a per-process queue and must fail soft or with a typed error, never a generic 500 (see section 12 of `docs/api-contract.md`). Every 5xx is written to `apps/api/logs/error.log` (git-ignored); look there by correlation id. `npm run demo:warm` pre-caches the demo routes; keep its pairs in step with `docs/demo-script.md`.

## PWA
- `apps/web/public/sw.js` registers in production only (dev actively unregisters it). It caches only `/offline` and static assets (`/_next/static`, icons, manifest) in a versioned cache: bump `CACHE_VERSION` when changing it or `/offline`. Never cache `/api`, RSC/`_next/data` responses or page HTML; failed navigations get `/offline`.
- Icons in `public/icons`, `apple-touch-icon.png` and `favicon.ico` are generated from `public/logo.svg` with a one-off sharp script run via npx. Don't add sharp as a dependency. `manifest.json` must list only files that exist.

## Layout of the map shell (`app/(auth)`)
- Build bottom offsets from `--nav-h` and `--fab-room` (`apps/web/app/globals.css`), not from pixel numbers. Below 768 px the SOS button is in the bottom bar; from 768 px a floating one owns the bottom right corner: map controls stay above it and page content stays out of its column (`md:px-24`). No other control may sit under an SOS button.
- Every map screen has `components/ui/BackButton.tsx` as the first item of its top row (at least 44 px). `/dashboard` goes to `/`; the others use `useGoBack`: one step back if the previous page is a map screen, otherwise `/dashboard`. On `/sos`, Back must never end or cancel a live alert; in the countdown it is the same as Cancel.

## Theme (light / dark)
- Use theme tokens, never hard-coded colours (no hex, no `rgb()` with numbers, no Tailwind palette classes such as `text-gray-500`). Each token has a dark and a light value in `apps/web/app/globals.css` and a Tailwind name in `tailwind.config.js`. In `style` and SVG props use `cssColor` / `withAlpha` from `apps/web/lib/theme.ts`. `npm run check:colors` enforces this.
- Dark is the original look: when a colour is hard to read in light mode, change the light value only. Text needs 4.5:1. Some dark pairs stay between 3:1 and 4.5:1 on purpose (list in `docs/qa-log.md`); don't add new ones. Icons use `icon` / `icon-faint` / `site-icon`, not the faint text tokens. For rings, bars and lines use the `-fill` shades (`fillColor` / `fillToken`), which need 3:1.
- Images and map paint can't read CSS variables: use `hexColor` / `rgbaColor` there, and draw them again when `useTheme().theme` changes.
- `lib/theme-script.ts` runs in `<head>` before the first paint. Keep `THEME_SCRIPT` one plain string: the production minifier broke it when it was joined from template strings.
- Don't name a token `base`: it clashes with Tailwind's `text-base`. That is why the page background is `canvas`.

## Map (MapLibre GL JS)
- The map is MapLibre GL JS 5 over OpenFreeMap vector tiles (OpenStreetMap data): no key, no billing. `apps/web/components/map/MapCanvas.tsx` is the only place that loads `maplibre-gl` and creates a map. The Google Maps JavaScript API is gone; don't add it back.
- The style is bundled in `apps/web/lib/map-style.ts`, so the map opens (and markers, routes and SOS work) even when the tile server is down. Keep the visible OpenFreeMap / OpenMapTiles / OpenStreetMap credit in `MapCanvas`: the licences require it.
- `apps/web/app/(auth)/layout.tsx` renders page children INSIDE `<MapCanvas>` so `useMapContext()` (`{ map, gl }`) works in pages. Keep it that way.
- Draw through `components/map/map-overlays.ts` (`addIconMarker`, `addLineOverlay`): it stops marker taps from also tapping the map, and survives the map being destroyed first.
- `mapStyle(theme)` returns the style for each theme. Switching goes through `changeMapStyle`, and `setStyle` wipes every source and layer: add lines only with `addLineOverlay`, which puts them back on each `style.load`. Never call `map.addLayer` in a page.
- Zoom levels are MapLibre's: one lower than Google's for the same scale. To pan and zoom together use one `easeTo`; `setZoom` right after `panTo` cancels the pan.
- A popup's `close` event also fires on `remove()`: unhook it first (see `EmergencyPin.tsx`).
- Place search and reverse geocoding are server-side: `GET /api/v1/maps/search` and `/maps/reverse` (seeded locations + OpenStreetMap Photon, falling back to Nominatim). Routes are also server-side (Valhalla; the optional `google` provider needs billing).

## API (`apps/api`)
- Response envelope: success → `{ success: true, data }`; error → `{ success: false, error: { code, message } }`.
- Validate every request with Zod at the boundary (controller/schema), before it reaches a service.
- Repository pattern: SQL lives only in `src/repositories/*`; services call repositories.
- Every incoming coordinate gets a Pune bounds check (lat 18.43–18.63, lng 73.73–73.99).
- No logic in route files: routes only wire middleware (auth, rate limit) to controllers.

## Code quality
- Never add compiler flags or config (`ignoreBuildErrors`, `skipLibCheck` changes, `// @ts-ignore`, loosening `strict`) just to silence errors. Fix the cause.
- Never use `any` without a comment on that line explaining why.

## Definition of done (every task)
1. `npx tsc --noEmit` is clean for the files touched.
2. The dev server compiles.
3. One real runtime check (curl or browser) with its output shown.
4. Show `git diff --stat` before committing; don't edit unrelated files.
5. Commit.
