# SafePune QA log

Four runs are recorded here, newest first: the light theme on the `theme` branch, the layout and logging fixes on the `maplibre` branch, the audit of that branch before them (both 2026-12-25), then the final QA, security sweep and demo rehearsal of the Google Maps version (2026-12-23).

# Light theme and theme switch (2026-12-25)

Branch `theme`. All colours moved into tokens (`app/globals.css`), a light set was added, and Light / Dark / System can be picked in the landing menu, the avatar menu on the map and Profile → Appearance. Tests ran in Chromium against the production build, at 1440x900 and 390x844.

| Check | Result |
|---|---|
| Dark theme unchanged | Computed colours, borders, shadows and images of every element compared with the version before, on all screens. The remaining differences come from live data (hourly scores, chips switched on, GPS state) and from the new switch itself. |
| Light contrast (axe-core) | 0 failures below WCAG AA on 53 screen and size combinations, including SOS active, fake call and resolved. Text on gradients or over the map, which axe can't decide, was checked by calculation or by eye. |
| No flash, persistence | The first painted frame already has the right theme. The choice survives a reload, System follows the device setting while the page is open, other tabs follow, and blocked localStorage falls back to System. No hydration warnings. |
| Map after switching | Route lines, route pins, the selected route, the heat layer, score markers and the selected pin are all still there, also after five quick switches. |
| Tile server down | The map stays usable through a switch, and the streets load once the server answers. |
| Whole flow | Landing → login → dashboard tap → heatmap chip → routes → report → profile → avatar menu → SOS idle: passes in both themes and both sizes. The login page was opened and a saved session used instead of a new code each time. |

Found and fixed on the way:
- On phones the new avatar menu opened behind the chip row, so "Profile" could not be tapped.
- The production minifier broke the script that sets the theme before the first paint.
- Amber text was unreadable on white (now `#9C4A00`). Rings, bars and route lines keep a brighter amber.

The light map uses its own bundled palette over the same OpenFreeMap tiles, not OpenFreeMap's hosted "positron" style. It has the same licence and credit, and it still opens when the tile server is down.

### Dark theme: faint text made readable (same day)

Only text below 3:1 was changed. Each colour got the smallest lightening of the same hue that reaches 4.5:1 on the lightest background it sits on.

| Token | Used for | Before | After |
|---|---|---|---|
| `ink-600` | small labels, placeholders | #4B5563, 2.3 to 2.5 | #768497, at least 4.5 |
| `ink-700` | faintest labels ("Live score", "Pune", weights) | #374151, 1.5 to 1.8 | #7B8BA5, at least 4.5 |
| `site-faint` | landing page footer text | #3D4E6E, 2.32 | #627AA8, 4.5 |

- Icons that shared these colours keep the old values through `icon`, `icon-faint` and `site-icon`.
- The disabled "Save changes" and "Find safe routes" buttons use `ink-700` in dark, and the highlighted place suggestion uses `ink-400`, because their backgrounds are lighter.
- axe-core on 53 dark screen and size combinations: 0 pairs below 3:1 (before: 27 different ones).
- Before and after at 390x844 for landing, dashboard (with and without the score card), report, profile and SOS: every changed pixel lies inside text drawn in one of these colours, and no other computed style changed.

Left as they are on purpose, between 3:1 and 4.5:1 in the dark theme:

| Text | Contrast |
|---|---|
| `ink-500` #6B7280, grey secondary text | 3.5 to 3.9 |
| `brand` #7C5CFC, purple text on navy | 3.6 to 4.4 |
| White on `brand` (purple buttons) | 4.38 |
| `site-red` #E8404A, red text on the landing page | 4.1 to 4.3 |
| White on `site-red` ("Set up SOS contacts") | 3.98 |
| `police` #4A6FA5, blue text of the Police chip and popup | 3.37 |

Side effect: the small labels are now slightly lighter than the grey secondary text (`ink-500`), which was not changed.

# Fixes after the `maplibre` audit (2026-12-25)

All six open issues of the audit below (Q1 to Q6) are fixed, plus two loose ends from its status table.

| # | Fix |
|---|---|
| Q1 | Below 768 px the floating SOS button is gone: the bottom bar has a permanent SOS button, and a second one covered whatever scrolled under it. From 768 px it keeps its own corner, with the map controls above it and page content out of its column. The zoom buttons no longer show on the search and location pages. |
| Q2 | The score card opens 300 px high, on top of the bottom bar. Directions and Report stay on screen and the part above them scrolls. The handle still expands the card. |
| Q3 | The hint sits under the chips and fades out after 5 seconds or the first tap. Recent reports have a card at the bottom left, clear of the zoom buttons and the map credit. |
| Q4 | The bottom bar says "ACTIVE" only while an alert is running (SOS store). The label fits inside the bar, and the bar grows by the phone's safe area. |
| Q5 | The landing ticker shows the real reports feed (type, area, age; at most 5) and fades from one to the next. Long names end in an ellipsis; an empty or failed feed says so. |
| Q6 | In development each request is one log line; `LOG_LEVEL=debug` prints full details. One-time codes come in a bright box with the banner ">>> OTP CODE <<<". Production logs are unchanged. |
| Audit item 1 | Google hosts removed from the API's security header, `@types/google.maps` removed from `apps/web/package-lock.json`, old mentions in the docs updated. |
| Quality gates | `check:case` is now part of `npm run check`. |

## Checks

| Check | Result |
|---|---|
| `npm run check` (both typechecks included) | PASS, 230 of 230 tests (7 new) |
| Production build into `.next-build` | PASS, 16 of 16 static pages |
| `npm run preflight` | PASS, 19 of 19 |
| Click in the middle of "Centre on my location" | PASS at 360x640, 390x844 and 1440x900: stays on `/dashboard`, does not open SOS |
| No control under an SOS button | PASS at the three sizes on the dashboard (card closed, open, expanded), heatmap, search, routes, and at every scroll position of `/profile`, `/report` and `/location/[id]`. At phone sizes the whole button lies inside the bottom bar, so scrolling content cannot reach it |
| Bottom bar label | PASS: "SOS" on idle `/sos`, "ACTIVE" during a real alert, "SOS" after it |
| Landing ticker, sampled for 9 s per size | PASS: no gap, rotates, nothing sticks out; long name and empty feed checked at 390 px |
| 300 code boxes printed among 6,000 other log lines of the API | PASS: no line inside a box |

Not tested: a real phone, including the safe area at the bottom of the screen. `npm run dev` merges the output of the API and the web server; the test covers the API's own lines only.

Test data removed: 2 SOS alerts, 1 session, Redis keys, then `npm run demo:reset`.

---

# QA of the `maplibre` branch (2026-12-25)

**The open issues in this section are fixed; see above.**

Commit tested: `1b3de45`. Environment: Windows 11, Docker `safepune-db` and `safepune-redis`, `npm run dev` (API :5000, web :3000, Next.js dev mode), headless Chromium 161 via Playwright, mocked GPS at 18.5204, 73.8567. Not tested: a real phone, touch input.

Result: every step of the walkthrough passes at both sizes and nothing blocks the demo. The open items are layout flaws and one missing developer convenience (compact request logs). No code was changed during this QA.

## Status audit (`demo-v2..1b3de45`)

| # | Item | Status | Proof |
|---|---|---|---|
| 1 | MapLibre port, no Google Maps left | DONE, with leftovers (`1633a45`) | No Google Maps request among about 1,200 browser requests; no Google Maps address in the web source or production build. Leftovers that load nothing: Google hosts in the API's CSP header (`apps/api/src/app.ts:55-70`), `@types/google.maps` in the unused `apps/web/package-lock.json`, and old mentions in the docs. |
| 2 | 127.0.0.1 defaults, preflight latency checks | DONE (`caaadc6`) | `apps/api/.env.example` and README; preflight: Redis 6 ms, database 35 ms, uncached `/scores` 20 ms. |
| 3 | Zoom buttons hidden on `/sos` | DONE (`caaadc6`) | Not visible at 390x844 in the browser. |
| 4 | Landing header and honest copy | DONE (`1d82c20`) | Avatar menu, "Open map", "DEMO", "10 safety factors" (the algorithm has 10 weights). |
| 5 | Police and Hospitals chips with counts | DONE (`2d414dd`) | Phone 6 and 6, desktop 14 and 12; chip = pins = stations in the visible area. |
| 6 | Report page | DONE (`d639f60`, `94de020`) | Shared `Toggle`, anonymous on by default, card coordinates = submitted coordinates in 4 of 4 reports. |
| 7 | Info pages, honest copy, copy check in `npm run check` | DONE (`fcbe3ab`, `1b3de45`) | All three pages return 200; copy check finds 0 of 12 banned phrases. |
| 8a | Email login with `EMAIL_PROVIDER=console` | DONE (`12e64e7`) | Two new addresses signed in; the code is in a boxed message in the API log. |
| 8b | Compact request logging | **MISSING** | `apps/api/src/lib/logger.ts` has not changed since `demo-v2`. Each request prints about 60 lines, so the code box scrolls away quickly. |

## Quality gates

| Check | Result |
|---|---|
| `tsc --noEmit`, web and API | PASS, 0 errors |
| `npm run check` | PASS: 104 links on 14 pages with 0 dead, copy check clean, 223 of 223 tests |
| `check:case`, `check:report` | PASS, 5 of 5 and 6 of 6. Run separately: **neither is part of `npm run check`.** |
| Production build into `.next-build` | PASS, 16 of 16 static pages |
| `npm run preflight -- --warm` | PASS, 20 of 20 |

## Browser walkthrough

| Step | 1440x900 | 390x844 | Detail |
|---|---|---|---|
| Landing, logged out | PASS | PASS | See Q5 |
| Phone login (+91 99000 00006) | PASS | PASS | Lands on `/dashboard` |
| Landing, logged in | PASS | PASS | Avatar menu opens |
| Dashboard tap | PASS | PASS | Score card opens; see Q1, Q2, Q3 |
| Police and Hospitals chips | PASS | PASS | 14 and 12; 6 and 6 |
| Search "koregaon park" | PASS | PASS | Score 65; see Q1 |
| Heatmap, five chips (cases/locations) | PASS | PASS | Harassment 254/221, Assault 31/31, Theft 375/258, Stalking 48/48, All 708/558; same as the API |
| Routes Kothrud to Shivajinagar | PASS | PASS | 3 routes, each one selects |
| Report from GPS, anonymous on | PASS | PASS | 201, `is_anonymous=true` |
| Report from search, anonymous off | PASS | PASS | 201, `is_anonymous=false` |
| Profile: contact and language | PASS | PASS | 3, 4, 3 contacts; en, hi, en, kept after reload |
| SOS: hold, countdown, active, I'm safe | PASS | PASS | Alert 201, 3 contacts "SMS sent" (simulated); see Q4 |
| Email login with a new address | PASS | PASS | Address shown on the profile |
| Log out, both users | PASS | PASS | Phone user: session revoked in the database. Email user: no cookies left |
| `/sos` and `/profile` when logged out | PASS | PASS | Both go to `/login?returnTo=…` |
| `/learn-more`, `/privacy`, `/terms`, `/offline` | PASS | PASS | 200 |
| Nonsense URL | PASS | PASS | 404 page |

Five steps failed at first because of mistakes in the test script (wrong field name, wrong request filter, picking "Current location" for both ends of a route, counting contacts too early, clicking before the page was interactive). They passed after the script was corrected; the app was not changed.

- **5xx:** none. `apps/api/logs/error.log` did not change during the run.
- **4xx:** one `400 SAME_PLACE` from `POST /routes/suggest` (correlation id `e0be2bf0-eca0-4a85-8ab0-92bd57b0d0e6`), the correct answer to the script's mistake above, and the 404 of the nonsense URL. The API's own log line for the 400 had scrolled out of the terminal.
- **Console errors:** only the browser's message for those two, plus a short DNS failure for `tiles.openfreemap.org` in one run. During it the map background was plain, while pins, heatmap and routes kept working.
- **Failed requests:** otherwise only requests the browser cancelled on page changes (`ERR_ABORTED`).
- **Sideways overflow at 390 px:** none.

## Open issues from this run

| # | What | Where | Severity |
|---|---|---|---|
| Q1 | The floating red SOS button covers "Centre on my location" on the dashboard and heatmap at both sizes, and on search at 390 px: a click in the middle of it opens SOS. At 390 px the button also covers parts of cards and a contact's "Remove" button, and duplicates the SOS button in the bottom bar. The zoom buttons also show on top of the search results. Older than this branch. | `app/(auth)/layout.tsx:80-83`, `components/map/MapCanvas.tsx:181` | Annoying |
| Q2 | At 390 px the score card opens with its Directions and Report buttons hidden behind the bottom bar. Tapping the card's handle shows them. | `app/(auth)/dashboard/page.tsx` (detail sheet) | Annoying |
| Q3 | The "Tap anywhere" hint and the recent-reports line sit in the middle of the map, without a background, on top of pins. | `app/(auth)/dashboard/page.tsx` | Cosmetic |
| Q4 | At 390 px the bottom bar says "ACTIVE" on `/sos` even when no alert is running, because it looks at the page address. The "SOS" and "ACTIVE" labels are also cut off at the bottom edge. | `components/nav/BottomNav.tsx:352, 403` | Annoying |
| Q5 | The landing page's incident ticker is empty about two thirds of the time (it slides by its full height instead of one row). At 390 px its place name wraps and is unreadable. | `app/page.tsx:202-211, 656` | Cosmetic |
| Q6 | Compact request logging is missing (item 8b). For the demo, scroll up to the code box right after asking for a code. | `apps/api/src/lib/logger.ts` | Annoying |

Test data removed afterwards: 2 users, 4 reports, 2 SOS alerts, their sessions and Redis keys, then `npm run demo:reset`. Counts are back to 11 users, 9 reports, 0 open alerts.

---

# Final QA, security sweep, demo rehearsal (2026-12-23, Google Maps version)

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
| Cause (found 2026-12-23, follow-up) | **The DB connection pool, not route code.** The pool (max 20, `connectionTimeoutMillis` 3000) rejects a query with `timeout exceeded when trying to connect` when it waits > 3 s for a free connection, and with `Connection terminated due to connection timeout` when opening a new connection takes > 3 s. One cold route plan scored 8 points at once × 5 queries each. Several plans at once on a busy machine queued hundreds of queries, and idle connections had been closed after 10 s, so a burst after a quiet spell had to open up to 20 at once. One rejected sample aborted the whole `mapLimited → Promise.all`, and the error handler turned the untyped pg error into a generic 500. Reproduced with `scripts/routes-load-test.js` (10 uncached requests at once, 8 busy-loop threads, DB container limited to 0.25 CPU as a stand-in for a starved Docker VM): 3 × 500, all with stack `pg-pool/index.js:45 ← db.query ← …repo ← scoresService.scorePoint ← routes.service scoreSamples`. Postgres logged nothing at those times, because both timeouts happen in the client. |
| Fix | Per-process planning queue (2 at a time); scoring 4 points at a time per plan; transient DB errors retried twice; a failed sample skipped (`samples_skipped`); 12 s scoring budget (`partial: true`); unreadable provider answers dropped or a typed 502; nearby lookups fail soft. Pool keeps 4 idle connections (`min: 4`). Any endpoint's transient DB error is now `503 DATABASE_BUSY`, not 500. Every 5xx goes to `apps/api/logs/error.log` with correlation id, frames and cause. See "Follow-up" below for the numbers. |
| Older, unrelated | `duplicate key … refresh_tokens_hash_unique` in the DB log at 13:25 IST, before today's auth work (tokens now carry a random `jti`); not seen since. |

## D. Fixes made (smallest change each)

| # | Problem | Fix | Re-run |
|---|---|---|---|
| D1 | Every public page load while logged out produced a red console error: `401 GET /users/me`. | `auth-store.initializeAuth` skips the call when the `sp_session` marker is absent (never logged in or logged out) and sets the logged-out state directly. | Mobile home step: no 401, no console error. |
| D2 | Token strings readable by page scripts (see B). | `bodyTokens()` in `auth.controller.ts`: omitted when the request has an `Origin` header. Contract updated. | 0 token hits in both walkthroughs. |
| D3 | API tests fail in a fresh clone without `.env` (see A). | `apps/api/jest.setup-env.js`. | Fresh clone: 135 passed, 6 skipped; repo: 141 passed. |

`npm run check`, the web production build into `.next-build` and `npm run preflight` were run after the fixes (results in the commit message and the final report).

## Follow-up: route planning under load (same day)

`node scripts/routes-load-test.js --n 10` sends 10 different uncached walking requests (random trips inside Pune) at once, while one busy-loop thread per core (8) runs. Raw output is in the session scratchpad (`…\scratchpad\load-before-*.log`, `…\scratchpad\final\after-*.log`).

| Condition | Before the fix | After the fix |
|---|---|---|
| Busy CPU (8 busy-loop threads) | 0 × 5xx in 10 | 0 × 5xx in 10 (2 runs: 0/20) |
| Busy CPU + `npm run check` running | 0 × 5xx in 10 | not rerun alone; with the DB limit added as well: 0 × 5xx in 10 |
| Busy CPU + DB container limited to 0.25 CPU (the repro) | **3 × 500 SERVER_ERROR in 10** (pool timeouts) | **0 × 5xx in 10** (3 runs, one also with `npm run check`: 0/30; 2 answers `partial`) |
| Same, 12–13 requests at once (beyond the test) | — | no 500. Typed `503 SCORING_UNAVAILABLE` for 1–6 of 12; in one run Postgres itself crashed a backend (exit code 2) and recovered automatically. |
| No CPU load, 13–18 requests at once (UI check) | — | 0 × 5xx (18/18, 17/17, 13/13 × 200) |

The extreme rows are a stress test of a quarter-core database, not a demo condition. They are how the remaining risk shows up: a typed 503 with a Retry button, logged with its cause in `apps/api/logs/error.log`. The database's tables were checked afterwards and are unchanged. The CPU limit was set back to all 8 Docker CPUs. `docker update` can't remove a limit, so `docker compose up -d --force-recreate db` removes it fully.

Failing-path tests (`src/lib/__tests__/failsoft.test.ts`, `src/services/__tests__/routes.failsoft.test.ts`, `src/middleware/__tests__/error-handler.test.ts`) simulate:
- a failing sample;
- the pool timeout (retried);
- nothing scorable (503);
- the scoring timeout (`partial`);
- a failed variant;
- unreadable provider candidates;
- an unexpected provider exception (502);
- provider down (503);
- nearby lookups failing or hanging (`null`);
- a queued client disconnecting (499, the plan never runs);
- queue order and full queue;
- the error log (frames only, cause, rotation);
- `DATABASE_BUSY` mapping.

Planning UI with a full queue (Playwright, desktop):
- "Planning routes…" with "Waiting for the route planner: 11 requests ahead of you" counting down;
- at 20 s "This is taking longer than usual" and **Retry**;
- Retry aborts the pending request (`net::ERR_ABORTED`) and sends a new one; cards appear.

Found and fixed during this check: Retry first used `refetch({ cancelRefetch: true })`, which in React Query 5 only cancels a running fetch when the query already has data, so on a first search it did nothing. It now calls `cancelQueries` first. Screenshots `…\scratchpad\final\planning-queued.png`, `planning-slow-retry.png`. Headless Chromium's software GPU stalls screenshots of the WebGL map while the blurred panels animate; the page itself stays responsive, with JavaScript evaluation under 0.4 s throughout.

## Known issues (avoid or work around during the demo)

| # | Exact behaviour | Workaround |
|---|---|---|
| K1 | Fixed (see the follow-up). Under extreme load (DB starved) a route answer can be `partial` (yellow note) or a typed 503 ("Safety scores unavailable"), never a generic 500. | Click **Retry**; use a warmed pair (`npm run preflight -- --warm`). Don't run builds during the demo. |
| K2 | On touch devices the first SOS hold right after the SOS page opens is sometimes ignored (ring does not fill); seen in 2 of 3 emulated runs, not seen with a mouse. | Release and hold again until the red ring fills. Present SOS on the laptop. |
| K3 | Fixed: the map now uses MapLibre GL JS, so Google's billing dialog and watermark are gone. If the free tile server is unreachable the map background is plain. | Carry on: every feature still works, and the streets appear once the server answers. |
| K4 | Many route requests at once now queue (2 planned at a time). The page shows "Waiting for the route planner: N requests ahead of you", and after 20 s a Retry. The client gives up at 30 s. | Plan one route at a time; use the warmed pairs (cached, no queue). |
| K5 | After logging out, one aborted background request to `/login?…&expired=1` appears in the network panel. | None needed; the user sees the normal login page. |
| K6 | OTP limits: 5 codes per phone per hour, 60 s cooldown, 10 per network per hour (in-memory). | `npm run demo:reset` clears per-phone limits; restart `npm run dev` to clear the per-network one. |

## Sample and synthetic data

- **Crime records and the heatmap:** 558 generated incidents (`database/seeds/06_crime_heatmap_sample.sql`) plus a few hand-written records (`04_crime_sample.sql`). The heatmap and score sheets show a "Sample data" badge.
- **User reports** in the seed (`05_user_reports.sql`) are written for the demo.
- **Users and contacts** are fictional (`01_users.sql`); phone numbers are in the unused `+91 99000 000xx` range.
- **The 10 named locations,** police stations and hospitals are real Pune places with approximate coordinates; their scores come from the sample data.
- **SMS** (OTP and SOS) is printed to the API console, not sent.
