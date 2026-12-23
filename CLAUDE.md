# SafePune — rules for working in this repo

Monorepo: npm workspaces + turbo. `apps/api` (Express + TypeScript, PostgreSQL/PostGIS, Redis), `apps/web` (Next.js 14 App Router), `database/` (SQL migrations + seeds). The safety-score algorithm is `apps/api/src/lib/safetyScore.ts` (tests: `apps/api/src/lib/__tests__/safetyScore.test.js`, run with `npm test` in `apps/api`).

## Environment
- Windows (Git Bash / PowerShell). Always quote paths containing `(auth)` or `[id]`, e.g. `"apps/web/app/(auth)/location/[id]/page.tsx"`.
- Page access: only `/sos` and `/profile` are protected (`apps/web/lib/access.ts`, used by `middleware.ts` and the `(auth)` layout guard; session signal = `access_token` cookie or the `sp_session=1` marker). Don't lock the public map pages (`/dashboard`, `/search`, `/routes`, `/heatmap`, `/location/*`, `/report`).
- Restart dev servers after any `.env` / `.env.local` change (`NEXT_PUBLIC_*` values are inlined at build time).
- Never run `npm run build` for the web app while its dev server is up (it overwrites `.next`). Build into another folder: `NEXT_DIST_DIR=.next-build npm run build -w safepune-web`. Before starting any server, check who listens on :5000 / :3000 and reuse the running one.
- Env files are git-ignored. Variable names are documented in `apps/api/.env.example` and `apps/web/.env.example`; keep them in step with `apps/api/src/lib/env.ts` and the `process.env.*` reads in `apps/web`.

- `npm run check` = both typechecks + API tests (needs Docker up). `npm run preflight` (`scripts/preflight.js`) = pre-demo PASS/FAIL checks against the running stack; keep it in step with the demo script in `docs/demo-script.md`. `npm run demo:reset` (`scripts/demo-reset.js`) puts the demo accounts back; test reports must start with `[TEST]` so it can remove them.
- Auth responses to browser requests (with an `Origin` header) carry no token strings in the body; keep it that way.
- Login is by phone OTP or email OTP; both share one OTP implementation in `services/auth.service.ts` (keep their limits identical). `users.phone` can be NULL (email-only accounts, migration 014): never assume a user has a phone. `request-email-otp` must not look up accounts or answer differently for known addresses (no enumeration). Accounts are never merged; an email is stored only after an OTP proves it. Never log raw email addresses (log `sha256:` prefixes).
- Route planning (`services/routes.service.ts`) runs in a per-process queue and must fail soft or with a typed error, never a generic 500 (see section 12 of `docs/api-contract.md`). Every 5xx is written to `apps/api/logs/error.log` (git-ignored); look there by correlation id. `npm run demo:warm` pre-caches the demo routes; keep its pairs in step with `docs/demo-script.md`.

## PWA
- `apps/web/public/sw.js` registers in production only (dev actively unregisters it). It caches only `/offline` and static assets (`/_next/static`, icons, manifest) in a versioned cache: bump `CACHE_VERSION` when changing it. Never cache `/api`, RSC/`_next/data` responses or page HTML; failed navigations get `/offline`.
- Icons in `public/icons`, `apple-touch-icon.png` and `favicon.ico` are generated from `public/logo.svg` with a one-off sharp script run via npx. Don't add sharp as a dependency. `manifest.json` must list only files that exist.

## Google Maps
- Exactly one script loader: the one in `apps/web/components/map/MapCanvas.tsx`. Don't add another loader, `<Script>` tag or loader library.
- Don't use `loading=async` in the script URL.
- `apps/web/app/(auth)/layout.tsx` renders page children INSIDE `<MapCanvas>` so `useMapContext()` works in pages. Keep it that way.
- `google.maps.visualization.HeatmapLayer` was removed by Google in May 2026. Never use it.
- The script loads `libraries=geometry` only. The Google Places client code is removed: place search and reverse geocoding are server-side, `GET /api/v1/maps/search` and `/maps/reverse` (seeded locations + OpenStreetMap Photon, falling back to Nominatim; no Google key). Don't add `google.maps.places` or `google.maps.Geocoder` back.
- The legacy Directions and Places APIs can't be enabled on new Google Cloud projects, and billing is off on ours. For routes use the Routes API, called server-side from `apps/api`.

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
