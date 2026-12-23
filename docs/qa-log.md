# SafePune QA log: final QA, security sweep, demo rehearsal (2026-12-23)

Environment: Windows 11, Node 24, Docker `safepune-db` (PostGIS 15) and `safepune-redis`, `npm run dev` (API :5000, web :3000, Next.js dev mode), headless Chromium 161 via Playwright. Test account: Ananya Nair (+91 99000 00006); Kavita Thorat (+91 99000 00007) for one diagnostic run. Google Maps runs with a browser key on a project without billing, so every map page logs `BillingNotEnabledMapError` and shows Google's "can't load Google Maps correctly" dialog. That is expected and is not counted below.

Screenshots: `qa-desktop-*.png`, `qa-mobile-*.png`, `diag-mobile-*.png` in the session scratchpad (`C:\Users\Admin\AppData\Local\Temp\claude\s\344628358932\scratchpad\pw\`). Test data was removed afterwards with `npm run demo:reset`.

## A. Fresh clone

Cloned the repo into a temp directory outside the project, then ran `npm ci`, both `tsc --noEmit`, the API tests with `SKIP_DB_TESTS=1`, and the web production build into `.next-build`.

| Check | Result |
|---|---|
| `npm ci` | PASS (840 packages) |
| API `tsc --noEmit` | PASS |
| Web `tsc --noEmit` | PASS |
| API tests without Docker | **FAIL, fixed.** `auth.hardening.test.ts` imports `lib/db.ts`, whose env parser calls `process.exit(1)` when `apps/api/.env` is missing, even when the suite is skipped. Fix: `apps/api/jest.setup-env.js` (Jest `setupFiles`) loads `.env` if present and otherwise fills `DATABASE_URL`, `REDIS_URL` and a test-only `JWT_SECRET`. After the fix: 3 suites passed, 1 skipped, 135 passed, 6 skipped. The main repo still runs 141/141. |
| Web build | First attempt FAIL: `next/font` could not fetch Google Fonts (transient network error). Retry PASS. Documented in the README: the build needs internet. |
| Files that are git-ignored or missing | Only the env files (`apps/api/.env`, `apps/web/.env.local`), which the README tells you to copy from the examples. Icons, seeds, migrations and scripts are all committed. Without `NEXT_PUBLIC_GOOGLE_MAPS_KEY` the build succeeds but the map shows its error state. `algorithm/` and `infra/` exist locally as empty folders only. |

## B. Security sweep

| Check | Result |
|---|---|
| Google keys in history (`git grep` over all 15 commits) | Only `AIza-your-…` placeholders in the two `.env.example` files; no real-length (39-character) key in any revision. |
| JWT secrets, passwords, tokens in history | Only placeholders (`JWT_SECRET=replace…`, `user:pass@` in comments). |
| `.env` files ever committed | Never; only the `.env.example` files. |
| Secrets in API responses | **Found and fixed.** `verify-otp`, `refresh` and `google` returned `access_token` / `refresh_token` in the JSON body as well as in httpOnly cookies, which let page scripts read them. Browser requests (those with an `Origin` header) now get the cookies only. During both walkthroughs every API JSON response was scanned for `password`, `otp`, `*_hash`, `access_token`, `refresh_token`, `id_token` and JWT-shaped values: **0 hits**. `/users/me` has no hash, OTP or token fields. |
| Cookies | `access_token` (Path `/`), `refresh_token` (Path `/api/v1/auth`): both `HttpOnly`, `SameSite=Lax`, `Secure` in production. `sp_session` marker: not httpOnly, holds no token. |
| CORS | `Origin: http://localhost:3000` gives `Access-Control-Allow-Origin: http://localhost:3000` with credentials. `Origin: https://evil.example` gets no CORS headers, so the browser blocks the response. |
| Role checks as a normal user | `GET /reports` 403, `GET /sos/active` 403 (both need `city_admin` or higher). |
| Rate limits | `POST /auth/request-otp` 10/h per IP, plus 5/h per phone and a 60 s cooldown. `POST /auth/verify-otp` 20 per 15 min. `POST /reports` 20/min. `POST /sos` 10/min. Ping, resolve and cancel are also limited. Seen as `RateLimit-*` headers in the walkthrough. |

**The browser Maps key.** The key in `apps/web/.env.local` is a browser key: it is sent to every visitor's browser by design, so it can't be kept secret, only restricted. It also appeared in earlier chat logs. What to do:

1. In Google Cloud Console, open APIs & Services, then Credentials, then the key: set **Application restrictions = HTTP referrers** and add only the origins you use (`http://localhost:3000/*` and the future production domain).
2. Set **API restrictions = Maps JavaScript API** only.
3. **Rotate it** (create a new key, update `.env.local`, delete the old one) before the repository or the chat logs are shared publicly, or right away if you can't tell where the logs went.
4. Keep the server key (`GOOGLE_MAPS_SERVER_KEY`, if used) separate and restricted by IP / API.

## C. Browser walkthrough

Desktop 1440×900 (mouse) and mobile 390×844 (touch, iPhone user agent, DPR 3). GPS was mocked inside the page at 18.5204, 73.8567, because Playwright's built-in geolocation never resolves in this headless build. "Rerun" means the failed step was run again after the fix shown.

### Desktop

| # | Step | Result | Notes |
|---|---|---|---|
| 1 | Home `/` | PASS | 200. Logged-out 401 on `/users/me` (fixed, see D1). |
| 2 | Login +919900000006, OTP from API log | PASS (rerun) | First run: script typed before hydration (Send OTP stayed disabled). Lands on `/dashboard`. |
| 3 | Security checks as normal user | PASS | See B. |
| 4 | Dashboard: tap a point | PASS | Sheet "77 / 100 Liberty Cinema, Safe, Live score, Sample data". |
| 5 | Toggle Police / Hospitals | PASS | `aria-pressed` flips; `/maps/emergency-services` 200. |
| 6 | Search "koregaon park", open result | PASS (rerun) | 8 results (Photon), opens the dashboard sheet for Koregaon Park. First run: script bug (matched a suggestion chip). |
| 7 | Location page | PASS (rerun) | `/location/a0000000-…05`, h1 "Koregaon Park". |
| 8 | Heatmap, every chip vs the API | PASS | UI legend equals API: Harassment 254/221, Assault 31/31, Theft 375/258, Stalking 48/48, All 708 cases/558 locations. |
| 9 | Routes Kothrud → Shivajinagar, select each | PASS | 3 routes (Safest 70, Fastest 69, Balanced 69); each card selectable. |
| 10 | Report an incident | PASS (rerun) | `POST /reports` 201, "Report submitted". First run: script filled the form before hydration. |
| 11 | Profile: add + remove contact, change language | PASS | Contacts 3→4→3; language en→hi, persisted after reload, restored to en. |
| 12 | SOS: hold, countdown, active, I'm safe | PASS (rerun) | `POST /sos` 201, 3 contacts "SMS sent", resolved "You're safe". First run: script started listening after the request (the alert was created and later cancelled by `demo:reset`). |
| 13 | Logout | PASS | Back at `/login`, no auth cookies left. One aborted RSC prefetch of `/login?returnTo=/profile&expired=1` (harmless redirect race; the page shown is plain `/login`). |
| 14 | Protected pages redirect | PASS | `/sos` → `/login?returnTo=/sos`, `/profile` → `/login?returnTo=/profile`. |

Desktop final: **14/14 PASS**. 5xx: 0. Console errors besides the billing warning: logged-out 401 (fixed), one transient React dev warning "Extra attributes from the server: style" (not reproduced on a direct re-check).

### Mobile

| # | Step | Result | Notes |
|---|---|---|---|
| 1 | Home `/` | PASS | No 401 any more (D1 fix verified). |
| 2 | Login | PASS | |
| 3 | Dashboard: tap a point | PASS (rerun) | Sheet "84 / 100 Waghjai Mandir, Very Safe". First run: the test tapped the "Tap anywhere on the map" hint pill and a score marker, and the map overlay was still loading. |
| 4 | Toggle Police / Hospitals | PASS | |
| 5 | Search, open result | PASS | |
| 6 | Location page | PASS | Checked again directly: h1 "Koregaon Park" after 2.8 s. |
| 7 | Heatmap chips vs API | PASS | Same numbers as desktop. |
| 8 | Routes, select each | PASS | 3 routes in 5.2 s. |
| 9 | Report an incident | PASS | `POST /reports` 201. |
| 10 | Profile: contacts + language | PASS | Restored to en. |
| 11 | SOS: hold, countdown, active, I'm safe | PASS (rerun, see K2) | The first touch hold right after the page loads did not start the countdown in 2 of 3 runs; the second hold worked. `POST /sos` 201, 3 SMS, resolved. |
| 12 | Logout | PASS | |
| 13 | Protected pages redirect | PASS | |

Mobile final: **13/13 PASS** (one with a documented workaround). 5xx: 0.

### The HTTP 500 seen twice in earlier runs

| | |
|---|---|
| Earlier occurrences | (1) SOS UI run, step "no GPS permission", 16:53 IST; (2) routes UI run, right after "Find safe routes", 17:23 IST. Both appeared only as the console line "Failed to load resource: 500" with no URL logged. |
| During this walkthrough | 0 × 5xx on desktop and mobile (every response ≥ 400 was logged with its `X-Correlation-ID`). |
| Reproduced once | In a targeted run (force a Next.js recompile of `/routes`, then click "Find safe routes"): **`POST /api/v1/routes/suggest` → 500 `SERVER_ERROR`, correlation id `7d5f9de5-0a0b-422f-85bf-0ba0c93458b4`**, from the **API, not the Next.js server**. Round 1 of 3 failed; the next 2 rounds and 6 more rounds with a cleared route cache passed (1 in 9). |
| Ruled out | Next.js server (the 500 came from :5000). PostgreSQL: no error in the `safepune-db` log at either time, so no statement timeout, lock or constraint error. Redis: `get`/`set` swallow errors and fall back to a cache miss. Routing upstream: Valhalla failures map to 422/502/503, never 500 (checked in `lib/routing.ts`). Identical concurrent requests: 2 identical cold requests both returned 200. Pool saturation: 12 concurrent cold route requests and 60 concurrent cold scores (during a production build) all returned 200. |
| Cause | An unexpected JavaScript exception inside the route-suggest pipeline (an error without an HTTP status, which the error handler turns into a generic 500). It only happened on an **uncached** route request while the machine was under heavy load (dev recompile and build), and a retry succeeds. The API log line for that correlation id had already scrolled out of the dev terminal (every request logs its full headers), and the QA script truncated the response body before the stack frames the API includes in development. **The exact throwing line is not identified.** |
| What changed | The QA scripts now save every 5xx body in full, stack frames included, as `5xx-<correlation id>.json`. The demo script covers it: "Could not plan routes" means click **Find safe routes** again. |
| Older, unrelated | `duplicate key … refresh_tokens_hash_unique` in the DB log at 13:25 IST, before today's auth work (tokens now carry a random `jti`); not seen since. |

## D. Fixes made (smallest change each)

| # | Problem | Fix | Re-run |
|---|---|---|---|
| D1 | Every public page load while logged out produced a red console error: `401 GET /users/me`. | `auth-store.initializeAuth` skips the call when the `sp_session` marker is absent (never logged in or logged out) and sets the logged-out state directly. | Mobile home step: no 401, no console error. |
| D2 | Token strings readable by page scripts (see B). | `bodyTokens()` in `auth.controller.ts`: omitted when the request has an `Origin` header. Contract updated. | 0 token hits in both walkthroughs. |
| D3 | API tests fail in a fresh clone without `.env` (see A). | `apps/api/jest.setup-env.js`. | Fresh clone: 135 passed, 6 skipped; repo: 141 passed. |

`npm run check`, the web production build into `.next-build` and `npm run preflight` were run after the fixes (results in the commit message and the final report).

## Known issues (avoid or work around during the demo)

| # | Exact behaviour | Workaround |
|---|---|---|
| K1 | Rarely (1 in 9 targeted attempts, only under heavy load on an uncached route) `POST /routes/suggest` returns 500 and the routes page shows "Could not plan routes". | Click **Find safe routes** again. Warm the Kothrud → Shivajinagar route before the demo. Don't run builds during the demo. |
| K2 | On touch devices the first SOS hold right after the SOS page opens is sometimes ignored (ring does not fill); seen in 2 of 3 emulated runs, not seen with a mouse. | Release and hold again until the red ring fills. Present SOS on the laptop. |
| K3 | Google's "This page can't load Google Maps correctly" dialog (no billing). On a phone the app's top bar covers the upper half of its OK button. | Click OK (on a phone tap its lower edge). The map and all features keep working. |
| K4 | Route suggestions take 30–45 s when many are requested at once (public Valhalla, 1 request/s). | Plan one route at a time; use the pre-warmed pair. |
| K5 | After logging out, one aborted background request to `/login?…&expired=1` appears in the network panel. | None needed; the user sees the normal login page. |
| K6 | OTP limits: 5 codes per phone per hour, 60 s cooldown, 10 per network per hour (in-memory). | `npm run demo:reset` clears per-phone limits; restart `npm run dev` to clear the per-network one. |

## Sample and synthetic data

- **Crime records and the heatmap:** 558 generated incidents (`database/seeds/06_crime_heatmap_sample.sql`) plus a few hand-written records (`04_crime_sample.sql`). The heatmap and score sheets show a "Sample data" badge.
- **User reports** in the seed (`05_user_reports.sql`) are written for the demo.
- **Users and contacts** are fictional (`01_users.sql`); phone numbers are in the unused `+91 99000 000xx` range.
- **The 10 named locations,** police stations and hospitals are real Pune places with approximate coordinates; their scores come from the sample data.
- **SMS** (OTP and SOS) is printed to the API console, not sent.
