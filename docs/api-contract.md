# SafePune API contract (frontend ↔ backend audit)

Audited 2026-12-23 against commit `63ecfc3`. This audit changed no source files.
This is the contract for the next tasks: maps/scores, reports/users, SOS and routes.

**How it was checked**
- Every API call site in `apps/web` (`app/`, `stores/`, `components/`, `hooks/`, `lib/`, plus `features/`, `middleware.ts` and `types/`) was found by grep and read in full.
- Backend shapes come from the controllers and from live `curl` against the running API on :5000 (section 5).
- The database columns and enums were queried from the live `safepune` database.
- The Next.js routes (`/api/auth/*`, `/onboarding`, `/profile`) were probed on a temporary `next dev` instance.

---

## 1. Conventions (current state, and what this contract assumes)

| Item | Value |
|---|---|
| API base URL (browser) | `${NEXT_PUBLIC_API_URL}/v1`. `.env.local` sets `http://localhost:5000/api`, so the base is **`http://localhost:5000/api/v1`**. The `/v1` is appended once, in `lib/api-client.ts:174`. Call sites pass paths like `/scores`. |
| Next.js routes (same origin) | `http://localhost:3000/api/auth/*`, called with plain `fetch` or `axios`, not through the API instance. |
| Socket.io URL | `NEXT_PUBLIC_API_URL.replace('/api','')`, which is `http://localhost:5000`, path `/socket.io/` (`stores/sos-store.ts:78`). |
| Envelope | Success `{ success: true, data }`. Error `{ success: false, error: { code, message, fields?, correlationId } }`. Every mounted route uses it, including the 404 handler and malformed JSON (verified). |
| Validation status | **400** `VALIDATION_ERROR` with a `fields` map, for auth (changed in `63ecfc3`). The unmounted `sos.controller.ts:113,125` and `maps.controller.ts` still return **422**; they must use 400 when rewritten. |
| Auth transport | httpOnly cookies. `access_token` (Path `/`, 15 min) and `refresh_token` (Path `/api/v1/auth`, 7 days), both `SameSite=Lax`, `Secure` in production only. The backend also accepts `Authorization: Bearer`. Browser requests (with an `Origin` header) never get token strings in a JSON body; clients without `Origin` (mobile, curl) still receive `access_token` / `refresh_token` fields from verify-otp, google and refresh. |
| Coordinates | Every incoming lat/lng is checked against the Pune box (lat 18.43–18.63, lng 73.73–73.99). Outside it, the API returns 400 `OUT_OF_BOUNDS`. |
| Casing on the wire | Proposed: **snake_case for every REST key** (section 6). Today the backend is mixed (see F9). |

---

## 2. `lib/api-client.ts` findings

| # | Finding |
|---|---|
| F1 | **Cookies travel.** The instance has `withCredentials: true` (`:176`). localhost:3000 → localhost:5000 is *same-site* (ports don't affect site), so the `SameSite=Lax` cookies are sent. CORS was verified live: preflight returns `Access-Control-Allow-Origin: http://localhost:3000` and `Access-Control-Allow-Credentials: true` (section 5). This also holds for `safepune.in` → `api.safepune.in`. It **breaks** if web and API are deployed on different registrable domains (e.g. `*.vercel.app` + `*.onrender.com`); that would need `SameSite=None; Secure`. |
| F2 | **Cookies only.** No `Authorization` header is ever set; the request interceptor (`:188-194`) only adds `X-Correlation-ID`. JavaScript can't read the httpOnly token, so nothing in the browser can attach one. That's why the socket handshake has no token (F11). |
| F3 | **Envelope unwrap:** `apiGet`, `apiPost`, `apiPatch` and `apiDelete` return `response.data.data` (`:301,320,339,358`). They don't check `success` and don't validate shape. Errors stay as `AxiosError`; `getApiErrorMessage`, `getApiFieldErrors` and `isApiError` read `error.response.data.error.{message,fields,code}`. These work with any status code (the "422" in the `getApiFieldErrors` comment is stale; nothing calls that function). |
| F4 | **401 handling.** Any 401 is treated as "access token expired", except on `/auth/refresh`, `/auth/verify-otp`, `/auth/google` and `/auth/request-otp` (`:222-231`). The client then refreshes, with concurrent 401s collapsed into one in-flight `refreshPromise` (`:139-161`), and retries the original request once, guarded by `_retried`. If the refresh fails, `handleSessionExpired()` clears the auth store and sets `window.location.href = /login?returnTo=…` (`:259-274`). |
| F5 | **The refresh target doesn't exist.** The refresh calls the Next.js route `POST /api/auth/refresh` (`:144`). There is no such route file: only `app/api/auth/callback` and `app/api/auth/logout` exist, and the probe returned **404**. **Every 401 therefore ends in a hard redirect to `/login`**, even with a valid refresh cookie. |
| F6 | **Probable redirect loop for logged-out users (from reading the code; not yet seen in a browser).** `app/providers.tsx:25` runs `initializeAuth()` on *every* page, including `/login`. It calls `GET /users/me`, which returns 401 `MISSING_TOKEN`; the client then tries the refresh (404, per F5), and `handleSessionExpired` loads `/login?returnTo=%2Flogin`, which starts the cycle again. `initializeAuth` has its own handling for `MISSING_TOKEN` (`stores/auth-store.ts:311`), but the interceptor runs first. The same chain means that once `/scores` and the other endpoints exist, **any anonymous 401 navigates away**, even with `NEXT_PUBLIC_REQUIRE_AUTH=false`. |
| F7 | **No case conversion anywhere.** The `types/api.types.ts` header (lines 13-17) claims "Axios interceptors … convert on the way in". No such interceptor exists. Call sites use whatever casing the server sends, which is why the Prompt-1 `*Wire` types were added. |
| F8 | Request bodies and params are sent as-is. Call sites currently mix the two: `location_id` (snake) next to `radiusKm`/`minScore` (camel) in the same file (section 3). |

### Backend findings that affect the contract

| # | Finding |
|---|---|
| F9 | **The backend is not uniformly snake_case.** The auth token fields are snake (`access_token`, `expires_in`, `is_new_user`), but the nested `user` (`UserModel.toProfile`) is **camelCase** (`fullName`, `isVerified`, `preferredLanguage`). That is intentional per `auth.controller.ts:24-31`, which says "matches every other domain object returned by this backend". The unmounted `sos.controller.ts` `formatAlert` is snake. The socket payloads (`lib/socket.ts`) are camel. And `maps.controller.ts` reads camel query params (`radiusKm`, `minScore`). |
| F10 | **`GET /users/me` returns `data: { user: {...} }`**, but `stores/auth-store.ts:297` does `apiGet<AuthUser>('/users/me')` and stores `data` itself as the profile. So `user.fullName`, `user.role` and the rest are `undefined` after a page reload. Login itself works, because it reads `result.user`. |
| F11 | **The socket handshake can't authenticate.** `sos/page.tsx:671` calls `triggerSos('button', '')` with the comment "socket reads from httpOnly cookie". But `lib/socket.ts:234-246` only reads `handshake.auth.token` or the `Authorization` header, never the cookie. Every connect would fail with `MISSING_TOKEN`. |
| F12 | **`SOCKET_URL` derivation is fragile.** `'https://api.safepune.in/api'.replace('/api','')` gives `https:/.safepune.in/api` (verified with node). It only works while the host doesn't start with `api.`. |

---

## 3. Inventory of every API call in `apps/web`

Every URL below is the full URL the browser sends.

**API base (`lib/api-client.ts`):** `B` = `http://localhost:5000/api/v1`.

**Next.js routes (same origin):** `N` = `http://localhost:3000`.

| # | File:line | Method | Full URL | Sends | Reads from `data` |
|---|---|---|---|---|---|
| 1 | `app/login/page.tsx:196` | POST | `B/auth/request-otp` | body `{ phone: "+91XXXXXXXXXX" }` | nothing; checks error codes `RATE_LIMITED`, `ACCOUNT_SUSPENDED` |
| 2 | `app/login/page.tsx:409` | POST | `B/auth/request-otp` (resend) | body `{ phone }` | nothing |
| 3 | `app/login/page.tsx:315` | POST | `B/auth/verify-otp` | body `{ phone, otp }` | `user` (as `AuthUser`, camel), `is_new_user`; codes `OTP_EXPIRED`, `INVALID_OTP`, `TOO_MANY_ATTEMPTS`. Local type at `:79` is snake. |
| 4 | `app/login/page.tsx:563` | POST | `B/auth/google` | body `{ id_token }` | `user`; code `GOOGLE_NOT_LINKED` |
| 5 | `stores/auth-store.ts:297` | GET | `B/users/me` | — | the whole `data` as `AuthUser` ← **mismatch, F10**; codes `MISSING_TOKEN`, `TOKEN_EXPIRED`, `INVALID_TOKEN` |
| 6 | `stores/auth-store.ts:338` | POST | `B/auth/logout` | body `{ all_devices: boolean }` | nothing (errors swallowed) |
| 7 | `stores/auth-store.ts:348` | POST | `N/api/auth/logout` (raw `fetch`, `credentials: 'include'`) | — | nothing |
| 8 | `app/api/auth/logout/route.ts:106` | POST | server-side `fetch` to `http://localhost:5000/api/v1/auth/logout` | header `Authorization: Bearer <access cookie>`; body `{ refresh_token: <cookie at Path /api/auth> \| null, all_devices }` | `response.ok` only |
| 9 | `lib/api-client.ts:142` | POST | `N/api/auth/refresh` (bare `axios`, `withCredentials`) | `{}` | nothing; **route doesn't exist (404), F5** |
| 10 | `app/(auth)/dashboard/page.tsx:172` | GET | `B/scores?lat=18.520400&lng=73.856700` (`toFixed(6)` strings) | query `lat`, `lng` | `score` only (falls back to `mockScoreFromCoords` on any error, or if `score` is falsy) |
| 11 | `app/(auth)/location/[id]/page.tsx:277` | GET | `B/scores?location_id=<uuid>&hour=9\|14\|18\|22` | query `location_id`, `hour` | `name`, `wardName`, `lat`, `lng`, `score`, `advice`, `timeWindow`, `isNight`, `timeMultiplier`, `validUntil`, `factors{key → {normalisedValue (0–1, multiplied by 100), weight, contribution}}`. All camel. |
| 12 | `app/(auth)/location/[id]/page.tsx:290` | GET | `B/maps/alternatives?lat=&lng=&radiusKm=2&minScore=61` | query `lat`, `lng`, `radiusKm`, `minScore` (camel) | `alternatives[].{locationId, name, wardName, score, distanceKm}` |
| 13 | `app/(auth)/routes/page.tsx` → `lib/routes-api.ts` | POST | `B/routes/suggest` | **Changed in task 13 (see section 12).** Body `{ origin, destination, mode: 'walking'\|'two_wheeler'\|'driving' }`; a picked place is sent as `"lat,lng"`, typed text as-is. Was: `mode` included `transit`, origin pre-filled as free text. | `routes[]` with `polyline` as `[lat,lng][]`, `samples[]`, `tags`, `distanceM`/`durationS` (was: encoded `polyline` string, `distanceKm`, `durationMins`, `waypoints`, never drawn). Also `GET B/routes/modes`. |
| 14 | `stores/sos-store.ts:331` | POST | `B/sos` | body `{ trigger_source: 'button', lat, lng }` (from `getCurrentPosition`) | `alert.{id, triggered_at, contacts_notified[]}` (declares `nearest_police_station_id`, never reads it). The `contacts_notified` items are typed camel (`contactId`, `contactPhone`, `channel`, `notifiedAt`, `delivered`). |
| 15 | `stores/sos-store.ts:382` | POST | `B/sos/:id/resolve` | no body | nothing |
| 16 | `stores/sos-store.ts:408` | POST | `B/sos/:id/cancel` | body `{ cancelled_reason }` | nothing |
| 17 | `stores/sos-store.ts:657` | GET | `B/sos/:id` | — | `alert.{status, contacts_notified, resolved_at}`. Only inside `rehydrateSosSession`, which **nothing calls**. |
| 18 | `stores/sos-store.ts:442` | WS | `io('http://localhost:5000', { auth: { token: '' }, transports: ['websocket','polling'], reconnectionAttempts: 10 })` | handshake `auth.token` (always `''` from the sos page, F11) | — |
| 19 | `stores/sos-store.ts:459` | emit | `sos:join` | `{ sosAlertId }`, with an ack | ack `{ ok, data?.recentPings[] }` → `locationTrail` |
| 20 | `stores/sos-store.ts:584` | emit | `sos:ping` (at most once every 5 s, from `watchPosition`) | `{ sosAlertId, lat, lng, accuracyMeters?, batteryLevel? }`, with an ack | ack `{ ok }` |
| 21 | `stores/sos-store.ts:542` | emit | `sos:leave` | `{ sosAlertId }` | — |
| 22 | `stores/sos-store.ts:490` | on | `sos:location_update` | — | `{ sosAlertId, lat, lng, accuracyMeters?, batteryLevel?, recordedAt }` |
| 23 | `stores/sos-store.ts:509` | on | `sos:status_update` | — | `{ sosAlertId, status, resolvedAt? }` |
| 24 | `stores/sos-store.ts:531` | on | `sos:error` | — | `{ code, message }` |

### Features with no API call at all

| Feature | Where | What it does instead |
|---|---|---|
| Report submit | `app/(auth)/report/page.tsx:36` | `setTimeout(1200)`, then shows "submitted". The form holds `type` (harassment\|stalking\|assault\|theft\|other), `severity` 1–5, free-text `location`, `desc` and `anonymous`. It does **not** read the `?lat&lng&location` that the location page passes (`location/[id]/page.tsx:592`). |
| Recent reports, incident ticker | `app/(auth)/dashboard/page.tsx` | hard-coded mock incidents; no `/reports/recent` call anywhere. |
| Emergency contacts | — | no `/users/me/contacts` call anywhere. The SOS page links to `/profile#contacts`, which is **404**. Contact types exist only in `types/api.types.ts`. |
| Heatmap data | `app/(auth)/heatmap/page.tsx` | stub page. The old version (`git show 813e694:…`) used client-side `Math.random()` clusters and never called the API. |
| Emergency services | `components/map/EmergencyPin.tsx`, `stores/map-store.ts:493` | `EmergencyPin` is never rendered and `setEmergencyMarkers` is never called. No lookup exists. |
| Nearest police station on the SOS screen | `stores/sos-store.ts:118,143` | `nearestPoliceStation` is never set. |
| Search | `app/(auth)/search/page.tsx:189` | browser-side **legacy** Places `AutocompleteService` and `PlacesService`, which can't be enabled on new GCP projects (CLAUDE.md), plus `mockScore()`. |
| Reverse geocoding | `app/(auth)/dashboard/page.tsx` | Was browser-side with Google. Now server-side: `GET /maps/reverse` (see D12), falling back to `"lat, lng"`. |

`types/api.types.ts` declares many more shapes (score batch, crime trends, admin, moderation, contact CRUD). Apart from `RequestOtpWireResponse`, `LogoutResponse` and `SosAlertWireResponse`, **nothing imports it**: the pages declare their own local types.

---

## 4. Endpoint-by-endpoint: does the backend match?

"Exists today" means mounted in `app.ts`. The `maps.routes.ts`, `maps.controller.ts`, `sos.controller.ts`, `sos.service.ts` and `lib/socket.ts` files exist but don't compile and aren't mounted. There is **no** `sos.routes.ts`, `sos.repo.ts`, `scores.*`, `reports.*` or `routes.*` file.

| Check | Exists today? | Path / fields / casing |
|---|---|---|
| auth `request-otp`, `verify-otp`, `request-email-otp`, `verify-email-otp`, `refresh`, `logout`, `google` | **Yes** | Paths and bodies match. Every error code the login page checks is real: `RATE_LIMITED` 429, `ACCOUNT_SUSPENDED` 403, `OTP_EXPIRED` 410, `INVALID_OTP` 401, `TOO_MANY_ATTEMPTS` 429, `GOOGLE_NOT_LINKED` 404. The local snake `VerifyOtpResponse` matches the wire. |
| `GET /users/me` | **Yes** | Path matches. **Shape doesn't** (F10): `data.user` vs `data`. The nested user is camel (F9). |
| `GET /users/me/contacts` | No | Not called by the frontend. The `emergency_contacts` table exists (Ananya has 3 seeded) and `CreateContactSchema` is already snake (`contact_name`, `contact_phone`, `notify_on_sos`…). |
| dashboard `GET /scores?lat&lng` | No | The unmounted `maps.routes.ts:91` has `GET /maps/score?lat&lng&hour`: **different path**. Scores are stored **per location** (10 seeded) and time window, not per coordinate, so "score at a clicked point" needs a nearest-location rule (Decision D3). |
| location page `GET /scores?location_id&hour` | No | No backend handler takes `location_id`. Factor keys in the database are `factor_harassment, _assault, _crime, _trafficking, _lighting, _police_proximity, _user_reports, _transport, _density, _hospital_proximity`. They hold **contribution points** (e.g. Aundh `factor_harassment` = 18.80 ≈ weight 0.20 × 94), *not* the 0–1 normalised value the page multiplies by 100. Weights are in `algorithm/safetyScore.js:68-101` (now `apps/api/src/lib/safetyScore.ts`) (`FACTOR_WEIGHTS_DAY`/`_NIGHT`, keys `police`, `userReports`, `hospital`). There is no `advice` or `color` column; `category` is the enum `very_safe\|safe\|moderate_risk\|high_risk`. |
| `GET /maps/alternatives` | No (in the unmounted `maps.routes.ts:103`) | Path matches the unmounted route. Its query params are camel `radiusKm`/`minScore`, which matches the page today but not the snake convention. |
| `POST /routes/suggest` | Yes (task 13) | Built with OpenStreetMap Valhalla (keyless) by default; the Google Routes API is behind `ROUTING_PROVIDER=google`. Free text goes through the `/maps/search` logic, not the Geocoding API. See section 12. |
| `POST /reports` | No | The frontend doesn't call it (simulated). `user_reports` requires `lat`, `lng` and `occurred_at` (NOT NULL, no default), plus `report_type`. The form has **no coordinates and no time**, and the table has **no free-text location column**. The form's types (harassment, stalking, assault, theft, other) are all valid `report_type` values. `time_of_day` and `geom` are filled by the `trigger_report_pre_insert` trigger. |
| `GET /reports/recent` | No | Not called anywhere. |
| heatmap data | No (unmounted `maps.routes.ts:97` `/maps/heatmap`, returning GeoJSON for the removed `HeatmapLayer`) | Not called; the page is a stub. |
| emergency services | No (unmounted `maps.routes.ts:109` `/maps/emergency-services?lat&lng&radiusKm&type`) | Not called. The `police_stations` table (15 rows) and `hospitals` (14) are ready, with GIST-indexed `geom`. |
| SOS REST `POST /sos`, `/:id/resolve`, `/:id/cancel`, `GET /:id` | No (controller unmounted, no routes file, no repository) | Paths and body fields match the controller (`trigger_source`, `cancelled_reason`, snake). The **database can't store what the controller returns.** `sos_alerts` has only `id, user_id, latitude, longitude, location, status, emergency_services_notified, resolved_at, created_at, updated_at`. It has no `trigger_source`, initial/last coordinates, `nearest_police_station_id`, `contacts_notified`, `cancelled_reason` or `resolved_by`. There is **no pings table**, but `socket.ts` and the controller read `findRecentPings`. The `sos_status` enum is `active, resolved, false_alarm`; the frontend uses `active, resolving, resolved, cancelled`. Also, `sos.controller.ts:1-40` replaces zod with an `any` shim and redeclares Express `Request`/`Response`, so it must be rewritten, not patched. |
| socket events | No (`socket.ts` not attached to the HTTP server; `GET /socket.io/` returns 404) | Event names and payloads match exactly: `sos:join`/`sos:leave`/`sos:ping` in, `sos:location_update`/`sos:status_update`/`sos:error` out, all camelCase on both sides. The join ack also carries `status, initialLat, initialLng, lastLat, lastLng, triggeredAt`, which the client ignores. **The handshake doesn't match** (F11). The CORS origins in `socket.ts:73` are still hardcoded. |

---

## 5. Live response shapes (`curl`, API on :5000)

Tokens are masked to their first 12 characters.

```
OPTIONS /api/v1/auth/request-otp   Origin: http://localhost:3000
  204  Access-Control-Allow-Origin: http://localhost:3000
       Access-Control-Allow-Credentials: true
       Access-Control-Allow-Headers: Content-Type,Authorization,X-Correlation-ID

POST /api/v1/auth/request-otp {"phone":"+919900000005"}
  {"success":true,"data":{"message":"OTP sent","expires_in":600,"retry_after":60}}

POST /api/v1/auth/verify-otp   (no Origin header: curl, mobile, scripts. A browser request, i.e. one with an
  Origin header, gets the same body without access_token / refresh_token: tokens only travel as httpOnly cookies)
  {"success":true,"data":{"access_token":"eyJhbGciOiJI…","refresh_token":"eyJhbGciOiJI…",
   "token_type":"Bearer","expires_in":900,"is_new_user":false,
   "user":{"id":"00000000-0000-0000-0000-000000000005","phone":"+919900000005",
     "fullName":"Priya Sharma","role":"verifier","preferredLanguage":"hi","isVerified":true,
     "profilePhotoUrl":null,"createdAt":"2025-02-15T11:00:00.000Z","lastActiveAt":"2026-12-23T08:04:11.674Z"}}}

GET /api/v1/users/me   (cookie)
  {"success":true,"data":{"user":{ …same camelCase profile… }}}

POST /api/v1/auth/refresh   (cookie; token fields omitted for browser requests, as above)
  {"success":true,"data":{"access_token":"eyJhbGciOiJI…","refresh_token":"eyJhbGciOiJI…","token_type":"Bearer","expires_in":900}}

POST /api/v1/auth/logout {"all_devices":false}
  {"success":true,"data":{"message":"Logged out successfully"}}

GET /api/v1/scores?lat=18.520400&lng=73.856700   → 404 NOT_FOUND (envelope, with correlationId)
GET /api/v1/maps/score?lat=18.5204&lng=73.8567   → 404
GET /api/v1/users/me/contacts                    → 404
GET /socket.io/?EIO=4&transport=polling          → 404

Next.js (temporary next dev on :3000):
POST /api/auth/refresh  → 404     POST /api/auth/logout → 200     POST /api/auth/callback {} → 422
GET  /onboarding        → 404     GET  /profile         → 404
```

All mounted endpoints use the `{success,data}` envelope that `api-client` unwraps. The one mismatch is the `/users/me` payload shape (F10).

---

## 6. Casing recommendation

**Backend:** snake_case for every REST key, in request bodies, query params and response `data`. That means:
- `UserModel.toProfile` output goes snake: `full_name`, `preferred_language`, `is_verified`, `profile_photo_url`, `created_at`, `last_active_at`. This is a deliberate change to `auth.controller.ts`'s documented convention (Decision D1).
- New query params go snake: `radius_km`, `min_score`, `location_id`.
- Error `code` values stay UPPER_SNAKE.
- `error.fields` keys are the snake wire field names.

**Frontend:** convert in exactly one place, the `lib/api-client.ts` interceptors on the API axios instance:
- **Request interceptor:** deep-convert camel → snake on `config.data` and `config.params`. Skip `FormData`, `Blob` and other non-plain objects.
- **Response interceptor:** deep-convert snake → camel on **`response.data.data` only**. Leave `response.data.error` untouched, so `code` and `fields` keep their wire names.
- Map keys are converted like any other key (e.g. `factors.police_proximity` becomes `factors.policeProximity`). UI labels come from a lookup, not from raw keys.
- **Not** converted:
  - the Next.js `/api/auth/*` routes (raw `fetch`, server-to-server);
  - socket.io payloads (no axios). These are already camelCase on both sides; see D6.

**What changes under this recommendation:**

| File | Change |
|---|---|
| `lib/api-client.ts` | add the two interceptors (plus a small `lib/case.ts` helper); fix F5/F6 |
| `types/api.types.ts` | **delete `RequestOtpWireResponse` and `SosAlertWireResponse`** (the Prompt-1 wire types go); the existing camel `RequestOtpResponse` / `SosAlert` become true; fix the header comment |
| `app/login/page.tsx` | the local snake `VerifyOtpResponse` (`:79`) → the camel `VerifyOtpResponse` from `api.types`; `result.is_new_user` → `result.isNewUser`; `RequestOtpWireResponse` → `RequestOtpResponse` |
| `stores/auth-store.ts` | logout body `{ all_devices }` → `{ allDevices }`; `/users/me` read as `{ user }` (F10) |
| `stores/sos-store.ts` | `trigger_source` → `triggerSource`; `triggered_at` → `triggeredAt`; `contacts_notified` → `contactsNotified`; `nearest_police_station_id` → `nearestPoliceStationId`; `resolved_at` → `resolvedAt`; `cancelled_reason` → `cancelledReason`; `SosAlertWireResponse` → `SosAlert`. The socket handlers don't change. |
| `app/(auth)/location/[id]/page.tsx` | params `location_id` → `locationId` (sent as `location_id`); `radiusKm`/`minScore` are sent as `radius_km`/`min_score`; the response stays camel as typed |
| `app/(auth)/dashboard/page.tsx`, `app/(auth)/routes/page.tsx` | no change (already camel or single-word) |
| `app/api/auth/logout/route.ts`, `app/api/auth/callback/route.ts` | no change (outside the instance; see D5) |

---

## 7. Contract table

The demo's core flow is **login → map score → safer route → SOS → report**.
- **Must**: the demo fails without it.
- **Should**: visible in the demo, or it prevents a broken page.
- **Skip**: not needed for the demo.

Request and response fields are given in **wire (snake)** form. "Casing OK?" compares the wire with what the frontend reads today.

| Endpoint | Used by | Request | Response `data` fields | Exists? | Casing OK? | Action |
|---|---|---|---|---|---|---|
| `POST /auth/request-otp` | `login/page.tsx:196,409` | `{phone}` | `message, expires_in, retry_after` | Yes | Yes (wire type) | **Must**: done. Switch to the camel type once the interceptor lands. |
| `POST /auth/verify-otp` | `login/page.tsx:315` | `{phone, otp}` | `access_token, refresh_token, token_type, expires_in, is_new_user, user{…}` | Yes | Yes today (local snake type; camel `user`) | **Must**: change `user` to snake (D1) at the same time as the interceptor. Fix the `/onboarding` 404 (D7). |
| `POST /auth/refresh` | `api-client.ts:142` (via the missing Next.js route) | cookie `refresh_token` | `access_token, refresh_token, token_type, expires_in` | Yes (backend) | n/a (response unread) | **Must**: point the client at `B/auth/refresh` directly with `withCredentials` (D5) and stop the redirect loop (F6). |
| `POST /auth/logout` | `auth-store.ts:338` | `{all_devices}` | `message` | Yes | Yes | **Should**: works. Drop the redundant Next.js call (D5). |
| `POST /auth/google` | `login/page.tsx:563` | `{id_token}` | same as verify-otp | Yes | Yes | **Skip** (needs a Google client ID and a linked email). |
| `GET /users/me` | `auth-store.ts:297` | cookie | `user{id, phone, full_name, role, preferred_language, is_verified, profile_photo_url, created_at, last_active_at}` | Yes | **No**: shape (F10) and nested camel (F9) | **Must**: frontend reads `data.user`. |
| `GET /scores?lat&lng[&hour]` | `dashboard/page.tsx:172` | `lat, lng` (strings, 6 dp) | `location_id, name, ward_name, distance_m, score, category, time_window, valid_until` | No | n/a | **Must**: new endpoint; nearest seeded location (D3). Public or auth-only (D4). |
| `GET /scores?location_id&hour` | `location/[id]/page.tsx:277` | `location_id, hour` | the above plus `lat, lng, raw_score, advice, is_night, time_multiplier, factors{key: {normalised_value 0–1, weight, contribution}}` | No | n/a (frontend reads camel; OK after the interceptor) | **Should**: same handler as above. The page is only reachable from its own alternatives list (D8). |
| `GET /maps/alternatives?lat&lng&radius_km&min_score` | `location/[id]/page.tsx:290` | as named | `alternatives[]{location_id, name, ward_name, score, category, distance_km}, count` | No (unmounted) | **No**: params are camel today | **Should**: rewrite with snake params. |
| `POST /routes/suggest` | `routes/page.tsx` | `{origin, destination, mode, hour?}`; origin/destination are `"lat,lng"` or place text | see section 12 | Yes | done | Built (section 12). The page's old shape (`transit`, encoded `polyline`, `distance_km`, `duration_mins`, `waypoints`) was replaced. |
| `POST /sos` | `sos-store.ts:331` | `{trigger_source, lat, lng}` | `alert{id, status, trigger_source, triggered_at, lat, lng, contacts_notified[]{contact_id, contact_phone, channel, notified_at, delivered}, nearest_police_station{id, name, phone_primary, distance_m}}, is_existing` | No | Yes today (snake, read raw) | **Must**: needs migration 012 (D9; 011 was used by the reports task); auth required; 201 for new, 200 for existing; SMS to `emergency_contacts` via `lib/sns.ts`. |
| `POST /sos/:id/resolve` | `sos-store.ts:382` | — | `alert{…}` | No | Yes | **Must** (owner only). |
| `POST /sos/:id/cancel` | `sos-store.ts:408` | `{cancelled_reason?}` | `alert{…}` | No | Yes | **Must** (owner only; status maps per D9). |
| `GET /sos/:id` | `sos-store.ts:657` | — | `alert{…}, recent_pings[]{lat, lng, accuracy_meters, battery_level, recorded_at}` | No | Yes | **Skip**: its only caller, `rehydrateSosSession`, is never called. |
| socket `sos:join/leave/ping` in; `sos:location_update/status_update/error` out | `sos-store.ts:442-590` | camel payloads (section 3, rows 18–24) | camel payloads | No | Yes (both camel) | **Must** for the live trail: attach socket.io to the server; read the `access_token` cookie in the handshake (D2); CORS from `env.CORS_ORIGINS`; `withCredentials: true` on the client. |
| `POST /sos/:id/ping` (REST) | — | — | — | No | — | Built (fallback when the socket is down; section 11). |
| `GET /sos/active` | — | — | — | No | — | **Skip** (admin). |
| `POST /reports` | `report/page.tsx` via `lib/reports-api.ts` | see section 10 | see section 10 | Yes | Yes | done (D10). |
| `GET /reports/recent`, `GET /reports` | dashboard ticker (`/recent`, 60 s poll); moderation list has no page yet | see section 10 | see section 10 | Yes | Yes | done. |
| `PATCH /users/me`, `GET/POST/PATCH/DELETE /users/me/contacts` | `profile/page.tsx`, `/sos` notice, via `lib/users-api.ts` | see section 10 | see section 10 | Yes | Yes | done (owner asked for it; overrides the earlier Skip). |
| `GET /maps/emergency-services` | — | — | — | No (unmounted) | — | **Skip** (the nearest station comes inside the `POST /sos` response). |
| `GET /maps/heatmap` | — | — | — | No (unmounted) | — | **Skip** (the page is a stub; `HeatmapLayer` is gone). |
| `GET /maps/search`, `GET /maps/reverse` | `lib/maps-api.ts` (search page, `HomeSearchBar`, `LocationAutocomplete`, dashboard tap) | see section 9 | see section 9 | Yes | Yes | done (D12 overridden). `POST /maps/geocode` is still not built. |
| `GET /health` | ops | — | `status, checks{postgres, redis}` | Yes | — | done |

---

## 8. Other defects found during the audit (no change made)

1. **Open redirect**: `login/page.tsx:637,651,657` does `router.replace(decodeURIComponent(returnTo))` on an unchecked query value. It should only accept paths that start with a single `/`.
2. `dashboard/page.tsx:176` uses `if (data?.score)`, so a real score of `0` is replaced by the mock.
3. Seeded `safety_scores.valid_until` is set at reset time plus about one hour (all rows already expired at 08:06 UTC today). A handler that filters on `valid_until > now()` returns nothing; filter on `is_current` instead.
4. Coverage: Hadapsar, Shivajinagar and Deccan have only **one** time window each; the other 7 locations have all 5 (38 rows in total).
5. `stores/sos-store.ts:78` has the `SOCKET_URL` bug (F12).
6. `app/api/auth/logout/route.ts` forwards the refresh cookie at Path `/api/auth`, which the backend never sets (it uses `/api/v1/auth`). In practice it always sends `refresh_token: null`; the direct `apiPost('/auth/logout')` is what actually revokes. `app/api/auth/callback/route.ts` is never called.

---

## Decisions taken (2026-12-23)

| # | Decision | Status |
|---|---|---|
| D1 | Backend stays snake_case. `lib/api-client.ts` converts request bodies and params camel→snake and response `data` snake→camel (`lib/case.ts`). Keys already camelCase (the auth `user` object) pass through; **`toProfile` is not changed**. | done |
| D2 | Socket auth reads the `access_token` cookie from the handshake (`auth.token` still accepted for tools). Unauthenticated connects are rejected with `connect_error` `UNAUTHENTICATED` / the token error code. See section 11. | done |
| D3 | **Overridden by the owner:** no snapping. The score is computed live for any point from `crime_records` and `user_reports` within 1 km (PostGIS `ST_DWithin` on geography), plus the nearest police station and hospital. The stored `safety_scores` row of the nearest location (≤ 2 km) is only a fallback when nothing is recorded nearby, and is marked `data_basis.source = "stored_fallback"`. A single `GET /scores` handles both `lat,lng` and `location_id`. | done |
| D4 | Scores, alternatives and routes are public. `/users/*`, `/sos/*` and `POST /reports` need a session. Pages: only `/sos` and `/profile` are protected (middleware + page guard, section 13); every `(auth)` page when `NEXT_PUBLIC_REQUIRE_AUTH=true`. | done |
| D5 | Next.js `/api/auth/{callback,logout}` removed; the client refreshes directly at `${API}/v1/auth/refresh`. | done |
| D6 | Socket payloads stay camelCase. | done |
| D7 | New users land on `returnTo` or `/dashboard` (no `/onboarding`). | done |
| D8 | The dashboard bottom sheet links to `/location/:id` using `location.id` (nearest seeded location within 1.5 km) from the score response. | done |
| D9 | Migration **012** (011 was taken by the reports task): new enum `sos_alert_status` (`active, resolving, resolved, cancelled`) replaces `sos_status` (`false_alarm` was unused and is dropped), `sos_trigger_source` enum, the `sos_alerts` columns, `sos_location_pings`, one open alert per user (partial unique index). See section 11. | done |
| D10 | Report coordinates come from `?lat&lng`, else GPS, else the server search. Nullable `location_text` (migration 011); `occurred_at` defaults to now; login is required (`is_anonymous` hides the identity publicly; the reporter id is still stored for abuse control). | done |
| D11 | `weight` comes from `FACTOR_WEIGHTS_DAY`/`_NIGHT`, and `normalised_value = contribution / (weight × 100)` (stored fallback; live scores take it from the algorithm); the snake factor keys are as listed. | done |
| D12 | **Overridden again by the owner (2026-12-23):** search and reverse geocoding are server-side, `GET /maps/search` and `GET /maps/reverse` (seeded locations + OpenStreetMap Photon/Nominatim, no Google key). The web's Google Places/Geocoder code is removed. See section 9. | done |

## Decisions I need from the owner

- **D1 – Casing of nested domain objects.** The backend currently documents token fields as snake and domain objects as camel (`auth.controller.ts:24-31`), and the user profile is sent camel. My recommendation is all-snake on the wire plus the frontend interceptor (section 6). This changes the `user` object in `verify-otp`, `google` and `/users/me`. Confirm all-snake, or keep the mixed style and drop the interceptor idea.
- **D2 – Socket auth.** Read the `access_token` cookie from `socket.handshake.headers.cookie` (recommended: same mechanism as REST, nothing exposed to JavaScript), or add an endpoint that returns a short-lived socket token to JavaScript.
- **D3 – Score for an arbitrary point.** Options:
  - (a) the nearest seeded location by `geom`, with a cutoff (e.g. 2 km), returning `distance_m`; outside the cutoff, 404 `NO_NEARBY_SCORE`;
  - (b) inverse-distance blend of the nearest 3;
  - (c) compute live with `algorithm/safetyScore.js`.

  I recommend (a) for the demo. Also: one endpoint `GET /scores` handling both `lat,lng` and `location_id` (recommended, matches both pages), or keep the unmounted `/maps/score` name and change the dashboard.
- **D4 – Public or authenticated reads.** With `NEXT_PUBLIC_REQUIRE_AUTH=false`, an anonymous dashboard user would hit 401 on `/scores` and be redirected (F6). Should scores, alternatives and routes be public (recommended), with auth only for `/users/*`, `/sos/*` and `POST /reports`?
- **D5 – Next.js auth routes.** Remove `app/api/auth/callback` (unused) and `app/api/auth/logout` (redundant), and refresh directly against `B/auth/refresh`, where the refresh cookie path already matches (recommended)? Or create `app/api/auth/refresh` as a proxy, as the client comment intends? Note the proxy can't see the API's cookies once web and API are on different hosts.
- **D6 – Socket payload casing.** Keep camelCase (recommended: both sides already agree, and no interceptor applies), or switch to snake for consistency with REST.
- **D7 – New-user landing.** `/onboarding` doesn't exist. Send new users to `/dashboard` for the demo, or should an onboarding page (name entry → `PATCH /users/me`) be built?
- **D8 – Location detail page.** Nothing links to `/location/:id` except itself. Should the dashboard bottom sheet link to it (it needs the `location_id` returned by D3), or is it out of the demo?
- **D9 – SOS schema (migration 011).** `sos_alerts` needs:
  - `trigger_source` (new enum `button, shake, voice_command, widget, auto_checkin_miss`);
  - `last_lat`/`last_lng`, `nearest_police_station_id` (FK), `contacts_notified jsonb`, `cancelled_reason`, `resolved_by`;
  - a new `sos_location_pings` table.

  Status: add `cancelled` to `sos_status` (recommended), or map cancel → `false_alarm` and translate at the API. `resolving` is client-only, so drop it from the API types. Are these schema additions approved?
- **D10 – Report location and time.** The table needs `lat`/`lng`. Where should they come from?
  - (a) `?lat&lng` when coming from a location, else the user's GPS position (recommended);
  - (b) geocode the free-text location server-side.

  Also:
  - Add a nullable `location_text` column, or drop the text field?
  - `occurred_at`: default to now, or add a time picker?
  - Anonymous reports: still require login (identity hidden from others via `is_anonymous`; recommended), or allow logged-out submissions (needs reCAPTCHA, which `env.ts` already has a slot for)?
- **D11 – Factor payload.** The database stores contribution points per factor; the page wants `normalised_value` (0–1), `weight` and `contribution`. Derive `weight` from `FACTOR_WEIGHTS_DAY`/`_NIGHT` and `normalised_value = contribution / (weight × 100)` (recommended)? Also confirm the 10 factor key names in snake form: `harassment, assault, crime, trafficking, lighting, police_proximity, user_reports, transport, density, hospital_proximity`.
- **D12 – Search page.** It uses legacy Places in the browser. Replace it with server-side `GET /maps/search` (database locations) plus `POST /maps/geocode` (Geocoding API) in the routes/maps task, or leave it out of the demo?

## 9. Maps / scores endpoints as built (2026-12-23)

All are public (D4), `GET`, under `/api/v1`, and return `{ success: true, data }`. Every coordinate is checked against the Pune box (lat 18.43–18.63, lng 73.73–73.99): outside it → 400 `OUT_OF_BOUNDS`. A bad query → 400 `VALIDATION_ERROR` with `error.fields` (per field). Query numbers may be strings; `hour` is 0–23 IST and defaults to the current IST hour.

### `GET /scores?lat&lng[&hour]` or `?location_id[&hour]`
Live score at the point (rounded to 3 decimals, ≈110 m) or at the location's coordinates. Redis cache 5 min, key `score:v1:{lat3}:{lng3}:h{hour}` (or `score:v1:loc:{id}:h{hour}`); header `X-Cache: HIT|MISS`. Unknown `location_id` → 404 `LOCATION_NOT_FOUND`.
```
point {lat,lng}
location {id,name,ward_name,lat,lng,distance_m} | null     -- nearest seeded location ≤1.5 km (0 m for location_id)
score 0–100, level very_safe|safe|moderate_risk|high_risk, label, color, advice
hour, time_window morning|afternoon|evening|night, is_night, time_multiplier
factors[] {name, label, weight, normalised_value 0–1, contribution (points /100)}
   names: harassment, assault, crime, trafficking, lighting, police_proximity,
          user_reports, transport, density, hospital_proximity
nearest_police_station {id,name,phone,distance_m} | null
nearest_hospital       {id,name,phone,distance_m} | null
data_basis {source live|stored_fallback, radius_m 1000, window_months 12, crime_records,
            crime_cases, user_reports, includes_sample_data,
            stored_location_id?, stored_time_window?, stored_computed_at?, stored_is_expired?}
model_version, computed_at, valid_until
```

### `GET /scores/viewport?north&south&east&west[&hour]`
The box is intersected with Pune (no overlap → 400 `OUT_OF_BOUNDS`). Returns every seeded location in the box plus a 4×4 grid of live points, at most 25.
```
bounds {north,south,east,west}, hour, time_window, count
markers[] {kind location|grid, lat, lng, location {id,name,ward_name}|null,
           score, level, label, color, source, includes_sample_data}
```

### `GET /maps/emergency-services`
Two forms; mixing them, or giving only some of a form's fields, is 400 `VALIDATION_ERROR`. The rows come from the seeded sample set (15 police stations, 14 hospitals).

**By viewport** (dashboard chips): `?north&south&east&west[&type=all|police|hospital&limit=50 (1–100)]`
Every station inside the box, ordered by distance from the box's centre. `limit` caps the whole list; `totals` counts all matches per requested kind. The box is cut to Pune (400 `OUT_OF_BOUNDS` when it doesn't overlap at all) and rounded outwards to 4 decimals. Redis cache 5 min per (type, limit, rounded box); `X-Cache` header.
```
origin {lat,lng} (the centre), bounds {north,south,east,west}, type, count, totals {police?, hospital?}
services[] (as below)
```

**By radius**: `?lat&lng[&radius_m=3000 (100–10000)&type=all|police|hospital&limit=10 (1–25)]`
`ST_DWithin` (geography metres) + KNN ordering; sorted by distance. With `type=all`, up to `limit` of each kind.
```
origin {lat,lng}, radius_m, type, count
services[] {id, kind police|hospital, name, address, ward_name, lat, lng, phone, is_24hr, distance_m,
            women_helpdesk? (police), hospital_type?, has_emergency_ward?, has_women_ward? (hospital)}
```

### `GET /maps/heatmap[?type=all|harassment|assault|theft|stalking&months=6 (1–24)&north&south&east&west]`
Bounds are all-or-none. Points are `crime_records` aggregated on a 4-decimal grid; `weight = Σ case_count × severity_weight`. Chip groups: harassment = harassment + eve_teasing + molestation; assault = assault + rape + domestic_violence + kidnapping + murder; theft = theft + robbery; stalking = stalking. Redis cache 10 min per (type, months, bbox); `X-Cache` header.
```
type, window_months, bounds|null, count, max_weight, total_cases,
includes_sample_data   -- TRUE → label the layer "Sample data" (seeds/06 is synthetic)
points[] {lat, lng, weight, cases}
```

### `GET /maps/alternatives?lat&lng | location_id [&radius_km=2 (0.5–5)&min_score=61&limit=5 (1–10)&hour]`
Seeded locations within the radius whose live score is ≥ `min_score` **and** higher than the reference, ranked by score desc, then distance.
```
reference {location_id|null, name|null, lat, lng, score, level}
hour, radius_km, min_score, count
alternatives[] {location_id, name, ward_name, lat, lng, score, level, label, color, distance_m, distance_km}
```

### `GET /maps/search?q[&limit=8 (1–15)&lat&lng]`
`q` is trimmed, 2–100 characters (else 400 `VALIDATION_ERROR`). `lat`/`lng` are optional and must come together (a bias point, Pune-checked). Rate limit 60/min per IP (429 `RATE_LIMITED`).
1. Seeded `locations` matched on `name`, `ward_name`, `name_mr` (prefix ILIKE > substring ILIKE > `pg_trgm` similarity > 0.3), `source: "safepune"`, listed first.
2. Photon (`PHOTON_URL`, default photon.komoot.io), Pune bbox, 3 s timeout. If it fails: Nominatim (`NOMINATIM_URL`), `bounded=1`, `countrycodes=in`, User-Agent `GEOCODER_USER_AGENT`, at most 1 request/s across all API instances (Redis slot). If both fail, only the seeded matches (`provider: "none"`), never a 500.
3. Upstream results outside Pune are dropped; a result with the same name as a seeded match within 1.5 km is dropped.

Redis cache 24 h, key `search:v1:{normalised lowercase q}:{limit}[:{lat2},{lng2}]`; answers where every upstream failed are cached 60 s only. Header `X-Cache: HIT|MISS`.
```
query, count, provider photon|nominatim|none
results[] {place_id ("sp:<location uuid>" | "osm:N|W|R<osm_id>"), name, secondary_text|null,
           lat, lng, source safepune|photon|nominatim, location_id? (safepune only)}
```

### `GET /maps/reverse?lat&lng`
Pune-checked (400 `OUT_OF_BOUNDS`). Photon reverse → Nominatim reverse → nearest seeded location within 3 km (`"{ward}, Pune"`) → `null` name. Cache 24 h by coordinates rounded to 4 decimals (`reverse:v1:{lat4},{lng4}`); `X-Cache` header.
```
lat, lng (rounded), name|null, secondary_text|null, source photon|nominatim|safepune|null
```

Removed: `/maps/geocode`, `/maps/score` (replaced by `/scores`). `/maps/search` was re-added server-side (above).

## 10. Users, contacts and reports endpoints as built (2026-12-23)

Same envelope and error rules as section 9. A body-level validation issue (unknown key, empty body) is reported under `fields["(body)"]`. Unauthenticated → 401 `MISSING_TOKEN` / `TOKEN_EXPIRED` / `INVALID_TOKEN`.

### `GET /users/me`, `PATCH /users/me` (session)
PATCH body: any of `full_name` (2–100, letters incl. Devanagari), `preferred_language` (`en|hi|mr`), `email` + `email_otp` (section 14: the code `POST /auth/request-email-otp` sent to that address; without `email_otp` → 400 `fields.email_otp`), or `email: null` to remove it. Errors for `email`: 400 `INVALID_OTP` (400 here, not 401, so the web client doesn't treat it as an expired session), 410 `OTP_EXPIRED`, 429 `TOO_MANY_ATTEMPTS`, 409 `EMAIL_IN_USE` (verified on another account; accounts are never merged), 409 `LOGIN_METHOD_REQUIRED` (removing the only login method of an email-only account). `role` or `phone` → 400 with `fields.role` / `fields.phone` "cannot be changed here"; any other key → 400.
```
user {id, phone (null for an email-only account), email (verified address or null), full_name, role, preferred_language, is_verified, has_email, profile_photo_url, created_at, last_active_at}
```
(The `user` inside the auth responses is still camelCase via `UserModel.toProfile`; the web client camelises both, so either works.)

### `/users/me/contacts` (session)
- `GET` → `contacts[] {id, contact_name, contact_phone, relationship, notify_on_sos, is_primary, priority_order, created_at}, total, max (5)`, primary first.
- `POST` `{contact_name 2–100, contact_phone ^\+91[6-9]\d{9}$, relationship? mother|father|sister|brother|friend|colleague|spouse|other, notify_on_sos? (true), is_primary? (false)}` → 201 `{contact}`.
- `PATCH /:id` any of `contact_name, contact_phone, relationship, notify_on_sos, is_primary` → `{contact}`.
- `DELETE /:id` → `{deleted: true, id}`.
- Rules: at most 5 (409 `CONTACT_LIMIT_REACHED`); a number once per user (409 `DUPLICATE_CONTACT`); not the user's own number (400, `fields.contact_phone`); unknown or someone else's id → 404 `CONTACT_NOT_FOUND`.
- Primary = `priority_order` 1 (the table has no `is_primary` column). At most one, enforced by the partial unique index `uq_ec_one_primary` (migration 011). `priority_order` is server-managed: the first contact becomes primary; `is_primary: true` swaps with the old primary; deleting the primary promotes the next one. Writes lock the user row, so the count check can't race.

### `POST /reports` (session)
Body (strict; `media`/`media_urls` → 400 "Media upload is not supported"):
```
report_type  harassment|stalking|assault|robbery|theft|suspicious_activity|poor_lighting|
             broken_cctv|unsafe_road|trafficking_suspicion|other
lat, lng     Pune box, else 400 OUT_OF_BOUNDS
severity     1–5 (default 3)
occurred_at  ISO 8601, default now; > now + 60 s → 400; older than 365 days → 400
description  ≤ 2000 (optional)      location_text ≤ 200 (optional)      is_anonymous (default false)
```
→ 201 `report {id, status pending, report_type, severity, description, lat, lng, location_text, location {id,name}|null (nearest seeded location ≤ 1 km), occurred_at, is_anonymous, created_at}`.
Quota: **5 valid reports per user per hour** (Redis fixed window, key `quota:reports:create:{user_id}`, fails open if Redis is down) → 429 `RATE_LIMITED` with `Retry-After`. Also 20 POSTs/min per IP.

### `GET /reports/recent` (public)
Last 20 `verified` or `pending`, not fraud-flagged, newest first. Redis cache 30 s (cleared on every new report); `X-Cache`.
```
count, reports[] {id, report_type, severity, status, description (≤ ~140 chars, …), lat, lng (3 dp),
                  area (seeded location name, else location_text), occurred_at, created_at}
```
No user ids, names or phone numbers.

### `GET /reports?page=1&limit=20 (≤ 50)&status=` (city_admin, moderator, super_admin; else 403 `FORBIDDEN`)
`page, limit, total, total_pages, status, reports[]` = the POST shape plus `ward_name, reporter_user_id, upvote_count, downvote_count, fraud_flagged, reviewed_at, moderation_note`. `reporter_user_id` is present for anonymous reports too (moderation only). No name or phone number is returned for any report; today `is_anonymous` is a stored flag and changes nothing else in either response. The text under the report form's switch says exactly this: change both together.

## 11. SOS endpoints and socket as built (2026-12-23)

All REST routes require a session (`authenticate`); bodies and responses are snake_case in the `{ success, data }` envelope. "Admin roles" = `city_admin`, `moderator`, `super_admin`.

**Statuses.** `active` → live. `resolving` → reserved for "responder acknowledged": still live (pings accepted, counts as the open alert), shown as "Responder acknowledged — help is on the way"; nothing sets it yet. `resolved` → the user tapped "I'm safe" (or an admin resolved it). `cancelled` → the user cancelled a false trigger. `resolved` and `cancelled` are terminal. The web's "I'm safe" goes straight to `resolved` (no confirmation step).

**Alert object** (`alert`): `id, user_id, status, trigger_source, initial_lat, initial_lng, last_lat, last_lng, last_ping_at, nearest_police_station {id, name, phone_primary, distance_m} | null, contacts_notified [{contact_id, name, channel: "sms", kind: "alert"|"resolved"|"cancelled", status: "sent"|"failed", error, at}], triggered_at, resolved_at, resolved_by, cancelled_at, cancelled_reason, updated_at`.

| Route | Who | Body / query | Response |
|---|---|---|---|
| `POST /sos` | any user; 10/min per IP | `{trigger_source?: button\|shake\|voice_command\|widget\|auto_checkin_miss (default button), lat, lng}` (Pune bounds) | 201 `{alert, is_existing: false}`. **409** `SOS_ALREADY_ACTIVE` when the user already has an open alert: error envelope **plus** `data: {alert, is_existing: true}` so the client resumes it. 400 `OUT_OF_BOUNDS` / `VALIDATION_ERROR`. |
| `GET /sos/me/active` | owner | — | `{alert | null, recent_pings}` (used on page load to resume) |
| `GET /sos/active` | admin roles | `limit` 1–200 (50) | `{total, alerts: [{id, user_id, user_name, status, last_lat, last_lng, last_ping_at, triggered_at, duration_ms}]}` |
| `GET /sos/:id` | owner or admin roles (else 403) | — | `{alert, recent_pings: [{lat, lng, accuracy_m, speed_mps, heading_deg, battery_level, recorded_at}]}` (≤ 200, oldest first) |
| `POST /sos/:id/ping` | owner; ≤ 1 per second per alert (Redis, shared with the socket path) | `{lat, lng, accuracy_m?, speed_mps?, heading_deg?, battery_level?, recorded_at?}`; ranges only, **no Pune check** | 201 `{ping}`; 429 `PING_TOO_FAST`; 409 `SOS_NOT_OPEN` after resolve/cancel |
| `POST /sos/:id/resolve` | owner or admin roles | — | `{alert}` (resolved); 409 `SOS_NOT_OPEN` |
| `POST /sos/:id/cancel` | owner | `{cancelled_reason?}` (≤ 200) | `{alert}` (cancelled); 409 `SOS_NOT_OPEN` |

**Notifications.** After the response is sent (`setImmediate`), each emergency contact with `notify_on_sos` (by `priority_order`, max 5) gets an SMS via `sns.sendSms`: user's name, `https://www.google.com/maps?q=lat,lng`, nearest police station name, distance and phone. Each send has a 10 s timeout; results are appended to `contacts_notified` and broadcast. A short follow-up SMS goes out on resolve ("marked themselves safe") and cancel ("false alarm"). A failed or slow SMS never fails or delays the request. Push (FCM) is not implemented.

**Socket.io** at the API origin (`NEXT_PUBLIC_API_URL` without `/api`), path `/socket.io/`, CORS = `CORS_ORIGINS` with credentials (plus private network addresses in development with `ALLOW_LAN_ORIGINS=true`, `lib/origins.ts`). Handshake: `access_token` cookie (browser: `withCredentials: true`), or `auth: {token}` for tools. Room `sos:{alertId}`: only the owner and admin roles may join.

| Event | Direction | Payload (camelCase) |
|---|---|---|
| `sos:join` | client → server, ack | `{sosAlertId}` → `{ok: true, alert: {sosAlertId, status, initialLat, initialLng, lastLat, lastLng, triggeredAt, resolvedAt, cancelledAt, nearestPoliceStation, contactsNotified}, recentPings}` or `{ok: false, error: {code: FORBIDDEN\|VALIDATION_ERROR, message}}` |
| `sos:leave` | client → server, ack | `{sosAlertId}` → `{ok}` |
| `sos:ping` | client → server, ack | `{sosAlertId, lat, lng, accuracyMeters?, speedMps?, headingDeg?, batteryLevel?, recordedAt?}` → `{ok, ping}` or `{ok: false, error: {code: SOS_NOT_OPEN\|PING_TOO_FAST\|FORBIDDEN…}}` |
| `sos:location_update` | server → room | `{sosAlertId, lat, lng, accuracyMeters, speedMps, headingDeg, batteryLevel, recordedAt}` (on every REST or socket ping) |
| `sos:status_update` | server → room | `{sosAlertId, status, resolvedAt, cancelledAt}` (resolve / cancel) |
| `sos:contacts_update` | server → room | `{sosAlertId, contactsNotified: [{contactId, name, channel, kind, status, error?, at}]}` |

The web client re-joins the room on every (re)connect (backoff 1 s → 10 s); after a rejected handshake it refreshes the session through api-client and retries. Pings go over the socket when connected, else over REST.

Smoke test: `node scripts/sos-smoke.js` (OTP from the API terminal; see the file header).

## 12. Safe-route suggestions as built (2026-12-23)

Public (D4), rate-limited to 20 requests/min per IP. snake_case on the wire.

### `GET /routes/modes`
`{provider: "osm"|"google", modes: ["walking","two_wheeler","driving"]}`. The page only offers these modes. Transit isn't supported: Valhalla's public server has no transit data for Pune (it returns error 170).

### `POST /routes/suggest`
Body (strict): `{origin, destination, mode = "walking", hour?, ticket?}`
- `origin` and `destination` are 2–200 chars, either `"lat,lng"` or place text. Text resolves through the `/maps/search` logic (seeded locations first, then Photon); the first result wins.
- `hour` is 0–23 and defaults to the current IST hour.
- `ticket` is an optional client-chosen UUID; while the request waits, `GET /routes/queue/{ticket}` reports its position.

Errors (envelope `{success:false, error:{code, message, fields?, correlationId}}`):

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | bad body, unknown mode, malformed coordinates |
| 400 | `OUT_OF_BOUNDS` | an end is outside Pune (lat 18.43–18.63, lng 73.73–73.99); `fields` names it |
| 400 | `PLACE_NOT_FOUND` | text matched nothing inside Pune |
| 400 | `SAME_PLACE` | the two ends are under 50 m apart |
| 422 | `NO_ROUTE` | the provider has no route for this mode |
| 429 | `RATE_LIMITED` | over 20 requests/min per IP |
| 502 | `ROUTING_PROVIDER_ERROR` | the provider refused (e.g. Google: billing or API not enabled, or the key is missing or restricted; the message names what is missing) |
| 503 | `ROUTING_UNAVAILABLE` | the provider is unreachable, timed out (8 s) or returned 5xx |
| 503 | `GEOCODER_UNAVAILABLE` | place search is down and the text couldn't be resolved |
| 503 | `ROUTES_BUSY` | 20 requests are already waiting in the planning queue |
| 503 | `SCORING_UNAVAILABLE` | not a single sample could be scored (database down or overloaded) |
| 499 | `CLIENT_CLOSED_REQUEST` | the client disconnected while queued; the plan never ran (nobody receives this) |

A provider answer SafePune can't read, or any unexpected provider failure, is a `502 ROUTING_PROVIDER_ERROR`, never a 500. Any endpoint that hits a transient database error (pool wait or connect timeout, statement timeout, dropped connection) answers `503 DATABASE_BUSY`. Every 5xx is written to `apps/api/logs/error.log` (git-ignored, rotated at 5 MB, 3 old files): one JSON line with the correlation id, the path with ids masked, the code, the error and its cause as name, driver code, sanitised message and stack frames.

Response `data`:
- `origin` and `destination` are `{query, name, lat, lng, source: "coordinates"|"safepune"|"photon"|"nominatim"}`.
- Also returned: `mode`, `hour`, `provider`, `computed_at`, and `timing_ms {resolve, routing, scoring, total, samples_scored}`.
- `partial` (bool), `samples_skipped`, `samples_unscored`, `routes_dropped`: see "Failure handling" below. `queue {position_at_arrival, waited_ms}`: 0 / 0 when planning started at once.
- `routes[]` holds up to 3 routes, sorted by `avg_score` desc then duration; `rank` 1 is first. Each route has:
  - `id`, `rank`, `mode`, `variant` (true when built by routing via a point offset 400 m from the straight line, used when the provider returns fewer than 2 routes), `tags` (`safest` = highest avg, `fastest` = lowest duration, `balanced` = among the others, the best combined score+time rank that is at least as safe as the fastest and no slower than the safest).
  - `distance_m`, `duration_s`, `avg_score`, `min_score`, and `level`/`label`/`color` (same scale as `GET /scores`).
  - `summary`, e.g. "Passes 2 police stations and 1 hospital within 300 m; weakest stretch near FC Road (score 59)."
  - `police_nearby`, `hospitals_nearby` (counts within 300 m; `null` when that lookup failed), and `weakest {lat, lng, score, name|null}`.
  - `polyline` as `[[lat, lng], …]`, simplified to ≤ 200 points.
  - `samples[] {lat, lng, score, color, polyline_index}`: the stretch from `polyline_index` to the next sample's index is coloured `color`.

How it works:

1. **Sampling.** A point every 250 m, capped at 40 per route (wider spacing for long routes). Samples are de-duplicated at 3 decimals.
2. **Scoring.** Samples are scored with the same live scorer as `GET /scores`, 4 at a time per plan, with its 5-minute Redis cache. This is not one SQL batch.
3. **Caching.** Complete results (`partial: false`) are cached in Redis for 10 minutes under `routes:v1:{provider}:{mode}:{o_lat3,o_lng3}:{d_lat3,d_lng3}:h{hour}`. The `X-Cache` and `X-Response-Time-Ms` headers are set.
4. **Providers.** `ROUTING_PROVIDER`:
   - `osm` (default): `VALHALLA_URL`, public `valhalla1.openstreetmap.de`. Costing: pedestrian, motor_scooter or auto. Calls use `alternates: 2`, the `GEOCODER_USER_AGENT` User-Agent and an 8 s timeout, and start at least 1 s apart per API process. Failed calls are not retried.
   - `google`: Routes API `computeRoutes`, using `GOOGLE_ROUTES_URL`, `GOOGLE_MAPS_SERVER_KEY` and a field mask, with `computeAlternativeRoutes`.
5. **Planning queue.** Cache hits answer at once. Everything else runs in a per-process FIFO queue: 2 plans at a time, up to 20 waiting (then `503 ROUTES_BUSY`). A request whose client disconnects while waiting is dropped. Before planning, a request that waited checks the cache again, in case the same trip was just planned.
6. **Failure handling** (never a generic 500):
   - provider candidates with a missing field or an undecodable polyline are dropped (`routes_dropped`);
   - a failed variant is dropped (`routes_dropped`);
   - a sample whose score lookup fails is skipped (`samples_skipped`). It is retried first, twice, after about 0.25 s and 1 s, when the error is transient, e.g. the DB pool's 3 s wait;
   - scoring has a 12 s budget: after that the routes come back scored so far (`samples_unscored`);
   - a route with no scored sample is dropped;
   - the police and hospital lookups share the same budget and give `null` counts on failure;
   - `partial` is true when any of these happened;
   - nothing scored at all gives `503 SCORING_UNAVAILABLE`.

### `GET /routes/queue/{ticket}`
Public, 120 requests/min per IP, `Cache-Control: no-store`. `ticket` must be a UUID (else `400 VALIDATION_ERROR`).
`{state: "waiting", position, planning, waiting}` (`position` 1 = next) | `{state: "planning", planning, waiting}` | `{state: "unknown", planning, waiting}` (finished, never seen, or another API process). The routes page polls it every 1.5 s while "Planning routes…" is shown.

## 13. Page access, session marker and auth hardening (2026-12-23)

**Who sees what.** Public: `/`, `/login`, `/dashboard`, `/search`, `/routes`, `/heatmap`, `/location/*`, `/report` (the form works logged out; submitting asks for a login). Protected: `/sos`, `/profile`. With `NEXT_PUBLIC_REQUIRE_AUTH=true`, every `(auth)` page is protected. The rules live in `apps/web/lib/access.ts` and are shared by the middleware and the browser.

**Session signal.** `access_token` (API, httpOnly, `Path=/`, 15 min) reaches Next pages on localhost because cookies are host-scoped. `refresh_token` (`Path=/api/v1/auth`) never does, so the client also keeps a marker cookie: `sp_session=1; Path=/; SameSite=Lax; Max-Age=604800` (+`Secure` on https). It holds no token.

| Event | Marker |
|---|---|
| verify-otp / verify-email-otp / google / refresh succeed | set (renewed for 7 days) |
| logout, failed refresh, `/users/me` 401 | cleared |

**`middleware.ts` (Edge, no JWT verification).** "Has session" = `access_token` cookie OR `sp_session=1`.

| Request | Has session | Result |
|---|---|---|
| protected page | no | 307 → `/login?returnTo=<path+query>` |
| protected page | yes | page loads; the API decides (see below) |
| `/login` | yes, no `expired=1` | 307 → `returnTo` (sanitised, same-site paths only) or `/dashboard` |
| `/login?…&expired=1` | any | login page (never bounced) |
| public page, `/api/*`, `_next/*`, `sw.js`, `manifest.json`, `icons/*`, files with an extension | any | untouched |

**Stale signal.** Example: the marker is set, but the refresh token is dead or missing.
1. The protected page loads and gets 401 from `/users/me`.
2. One refresh is attempted and fails. The API clears both auth cookies on any failed refresh except `REFRESH_RACE`.
3. The client clears the marker and does one full navigation to `/login?returnTo=…&expired=1`.

Measured: 2 document loads, 0 HTTP redirects, stable for 20 s. The api-client never retries a request more than once after a refresh. A failed refresh redirects only from protected pages.

**Refresh rotation (`POST /auth/refresh`).**
- The token is claimed atomically with `UPDATE refresh_tokens SET revoked_at = NOW(), revoked_reason = 'rotated' WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW() RETURNING`. The new pair is inserted in the same transaction, so of two concurrent calls exactly one wins.
- The loser, if the token was rotated less than 10 s ago, gets **401 `REFRESH_RACE`**. Nothing is revoked and its cookies are left alone. The web client treats this as success, because the winner already set cookies in the same browser, and replays its request.
- Any other revoked token (rotated earlier, or revoked by logout) gets **401 `TOKEN_REUSE`**. Every refresh token is revoked, live access tokens are cut off, and cookies are cleared.
- Migration 013 adds `refresh_tokens.revoked_reason` (`rotated | logout | reuse | admin`).

**Logout kills the access token.**
- `auth:denylist:{jti}` has TTL = the token's remaining lifetime.
- Logout of all devices and token reuse also set `auth:revoked-before:{user_id}` (TTL 15 min).
- `authenticate`, `optionalAuthenticate` and the socket handshake check both keys. A denied token gets 401 `TOKEN_REVOKED`. The check fails open if Redis is down.

**OTP limits.**
- `otp:requests:{phone}` is a fixed 1-hour window: the TTL is set only when the counter is created (Lua INCR). The limit is 5 per hour, error `RATE_LIMITED`. Email uses the same rules per address (section 14).
- A correct code is consumed with one Lua GET+DEL (`redis.deleteIfEquals`), so two concurrent verifications of one code give one session; the other gets 410 `OTP_EXPIRED`. This applies to phone and email.
- `otp:cooldown:{phone}` (SET NX EX 60): a send within 60 s gets **429 `OTP_COOLDOWN`** with a `Retry-After` header and isn't counted. The login page then moves to the OTP step, because the earlier code is still valid.

**Error envelope.**
- `stack` appears only when `NODE_ENV=development`.
- Errors the app didn't raise itself (DB/driver errors, Axios errors, bugs) always return 500 `SERVER_ERROR` with a generic message. In development their stack holds only the `at …` frames, so DB messages quoting user input never reach the client.
- `apps/api/src/middleware/error-handler.ts` has tests.

## 14. Email OTP login as built (2026-12-23)

Same OTP rules as the phone flow (one implementation in `services/auth.service.ts`): a 6-digit code valid 10 minutes (phone and email), 60 s resend cooldown, 5 sends per address per hour (fixed window), 5 wrong codes → the address is locked for 15 minutes. Per IP: 10 requests per hour and 20 verifications per 15 minutes, counted separately from the phone endpoints.

**Address rules (`emailSchema`).** Trimmed and lowercased first, so one inbox is always one account. More than 320 characters → refused before anything else. Otherwise: at most 254 characters, a local part of at most 64, a host-name domain with a 2+ letter TLD (no IP literals), and no disposable or reserved domain (mailinator, yopmail, 10minutemail…, `example.com/net/org`, `.test`, `.example`, `.invalid`, `.localhost`, `.local`). Failures → 400 `VALIDATION_ERROR` with `fields.email`.

### `POST /auth/request-email-otp` `{email}`
200 `{message: "OTP sent", expires_in: 600, retry_after: 60}`, whether or not the address has an account, and also for a suspended one: the endpoint never looks the address up. 429 `OTP_COOLDOWN` (+ `Retry-After`), 429 `RATE_LIMITED` (address or IP), 503 `EMAIL_FAILED` (delivery failed; the code and cooldown are rolled back), 503 `EMAIL_NOT_CONFIGURED` (`EMAIL_PROVIDER=smtp` with SMTP settings missing; nothing is counted). None of these depend on whether an account exists.

### `POST /auth/verify-email-otp` `{email, otp}`
Same response, status codes and cookies as `verify-otp`: 201 + `is_new_user: true` when it created the account, else 200; httpOnly `access_token` / `refresh_token`; no token strings in the body for browser requests (with `Origin`). Errors: 410 `OTP_EXPIRED` (none on file, expired, or already used), 401 `INVALID_OTP`, 429 `TOO_MANY_ATTEMPTS`, 403 `ACCOUNT_SUSPENDED` (only after a correct code, i.e. only to whoever reads that inbox). Refresh rotation, reuse detection and "logout kills the access token" (section 13) are unchanged and apply to these sessions as well.

**Accounts.** The account is found by verified email, case-insensitively (`idx_users_email_active` on `lower(email)`). A new address creates an email-only account: `phone` NULL, `email` + `email_verified_at` set, `email_hash = sha256(email)` (Google sign-in looks accounts up by it), name `New User <4 hex>`. A phone account and an email account of the same person are never merged automatically; the phone account can add the email on the profile (`PATCH /users/me`, section 10). If the address is already verified on another account → 409 `EMAIL_IN_USE`.

**Schema (migration 014).** `users.phone` is nullable. New columns `email` (lowercase CHECK) and `email_verified_at`. CHECKs `users_email_verified` (an email is always verified) and `users_has_login_method` (phone or email). The phone uniqueness and E.164 rules still apply to every non-NULL phone.

**Delivery (`lib/mailer.ts`, `EMAIL_PROVIDER`).** `console` (development default) prints a bright boxed "EMAIL (EMAIL_PROVIDER=console, not actually sent)" block with the banner ">>> OTP CODE <<<" in the API terminal (`lib/console-box.ts`, shared with SMS). `smtp` (production default; `console` is refused in production) sends with nodemailer, using `SMTP_HOST`, `SMTP_PORT` (465 = TLS, else STARTTLS), `SMTP_USER`/`SMTP_PASS` and `SMTP_FROM`; the code is not logged. SMTP errors are logged without the server's text, because it can quote the address.

**Phone modes (`PHONE_OTP_MODE`).** `console` (default): as above, any number. `demo`: only seeded, active accounts whose role is `user`, read from the database on every request (`userRepository.findDemoPhones`), with the fixed code `DEMO_OTP`; nothing is sent. Any other number, whether unknown, a real user's or an admin's → 403 `SMS_NOT_ENABLED` on `request-otp` and `verify-otp`, with the same answer. `sms`: 501 `NOT_IMPLEMENTED`. All limits apply in every mode. Email codes are random and never equal `DEMO_OTP` in demo mode, and `DEMO_OTP` is refused for every email.

### `GET /auth/login-options`
Public. 200 `{phone_otp_mode: "console" | "demo" | "sms", demo_otp, demo_phones}`. `demo_otp` is null and `demo_phones` empty unless the mode is `demo`; the login page uses them for its demo note.

**Redis keys.** `otp:email:{h}`, `otp:attempts:email:{h}`, `otp:requests:email:{h}`, `otp:cooldown:email:{h}`, with `h = sha256(address)`, so no address appears in key names. Logs show `email: "sha256:<12 hex>"`, never the address.
