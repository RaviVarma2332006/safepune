# SafePune

SafePune is a women-safety web app for Pune. It shows a safety score for any point on the map. The score is built from crime records, police stations, hospitals, street lighting and the time of day. The app also has a crime heatmap with filters, place search, and safe-route suggestions that rank walking, two-wheeler or driving routes by how safe they are. Users can file incident reports from the map.

Signed-in users also get an SOS flow. It sends their trusted contacts an SMS with a map link to where the alert was sent and the nearest police station. While the alert is active, the app keeps sending the location to SafePune, where the user and the admin roles can see it; the contacts can't. SafePune does not alert the police, and SMS delivery is simulated in development. The app is a mobile-first PWA: it can be installed, it has an offline page with a one-tap "Call 112" button, and its map pages are public so they can be used without logging in.

The app has a dark and a light theme. The switch (Light, Dark or System, which is the default) is in the landing page menu, the avatar menu on the map, and Profile → Appearance. The choice is saved in the browser.

## Architecture

```
 Browser (Next.js 14 PWA, :3000)
   │  MapLibre GL JS for the map (OpenFreeMap tiles, OpenStreetMap data)
   │  REST + cookies (access_token / refresh_token, httpOnly)   Socket.IO (SOS updates)
   ▼
 API (Express + TypeScript, :5000, /api/v1/*)
   │  routes → controllers (Zod) → services → repositories (SQL)
   ├── PostgreSQL 15 + PostGIS   (docker: safepune-db, :5432)
   ├── Redis                     (docker: safepune-redis, :6379; rate limits, OTP, cache, token denylist)
   └── outbound: Photon / Nominatim (search), Valhalla (routing), SMS (console in dev)
```

- `apps/api`: Express API. The safety-score algorithm is in `src/lib/safetyScore.ts`.
- `apps/web`: Next.js App Router frontend.
- `database/migrations`, `database/seeds`: plain SQL, applied in filename order by `scripts/db-reset.js`.
- `docs/api-contract.md`: the API contract (endpoints, envelopes, error codes).

## Prerequisites

- Node.js 18 or newer (`engines` in `package.json`; developed on Node 24). npm 10.
- Docker Desktop, for Postgres/PostGIS and Redis.

## Setup from a fresh clone

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
# edit apps/api/.env: set JWT_SECRET to a random value of at least 32 characters, e.g.
#   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

docker compose up -d        # starts safepune-db and safepune-redis
npm install
npm run db:reset            # drops the public schema, runs all migrations and seeds
```

Database scripts (root):

| Command | What it does |
|---|---|
| `npm run db:reset` | Drop and recreate the schema, then migrate and seed (destroys local data) |
| `npm run db:migrate` | Apply pending files from `database/migrations` |
| `npm run db:seed` | Apply pending files from `database/seeds` |

## Run

```bash
npm run dev                 # turbo: API and web together
```

| What | URL |
|---|---|
| Web app | http://localhost:3000 (start page `/dashboard`) |
| API | http://localhost:5000/api/v1 |
| API health | http://localhost:5000/health |
| Postgres | 127.0.0.1:5432 (postgres / postgres, database `safepune`) |
| Redis | 127.0.0.1:6379 |

Use `127.0.0.1` in `DATABASE_URL` and `REDIS_URL`: on some Windows/Docker setups `localhost` resolves to IPv6 first and can hang.

### Open it from a phone or another laptop on the same Wi-Fi

```bash
npm run lan:info            # this computer's address, the URL to open, the firewall commands
npm run dev:lan             # instead of `npm run dev` (stop that one first)
```

1. Run `npm run lan:info`. It prints the URL, such as `http://192.168.1.20:3000`, and the PowerShell commands that open the Windows Firewall for ports 3000 and 5000 on Private networks and close it again. It only prints them: run them yourself as administrator.
2. Run `npm run dev:lan` and open the URL on the other device. `http://localhost:3000` keeps working on this computer.
3. Afterwards stop the server and remove the firewall rule.

`dev:lan` makes both servers listen on `0.0.0.0` and turns on `ALLOW_LAN_ORIGINS` for that run, so the API accepts the web app from private addresses (`10.x`, `172.16-31.x`, `192.168.x.x`, port 3000). The flag is off by default, and the API refuses to start with it in staging or production. No address has to be configured: a page opened through a private address calls the API on the same address (`apps/web/lib/api-base.ts`). `npm run dev:lan -- --host 192.168.1.20` listens on that address only; `localhost` doesn't work then.

**What does not work over plain `http://` on a network address.** Browsers allow these only on `https://` or `localhost`:

| Feature | On the phone |
|---|---|
| GPS | Blocked, without a permission prompt. The map has no "you are here" dot, and "use my location" fails in Search, Routes and Report: type a place instead |
| **Sending an SOS** | **Not possible, because an alert needs the location.** The page says that location permission is blocked and offers Call 112 |
| Installing the app (PWA), offline page | Not available |
| Sign in with Google | Not available: Google doesn't accept a private address as an origin |

To test GPS and SOS in Chrome on Android or on another laptop, open `chrome://flags/#unsafely-treat-insecure-origin-as-secure` there, enter the URL from step 1, enable the flag and restart Chrome. Remove it after the test. Safari on iPhone has no such setting.

**WARNING: use `dev:lan` only on a network you trust. Everyone on it can open the app, and over plain `http://` others on it can read the traffic, including login codes and cookies. With `PHONE_OTP_MODE=demo` everyone on it can also sign in to the demo accounts and see their contacts, reports and SOS alerts (see the demo mode warning below).**

Before a demo, run `npm run preflight`. It checks the Docker containers, database and Redis latency (500 ms limit), API health, that an uncached score answers in under 2 s, the web app, that every page loads, seed data counts, scores, heatmap, search, routes, and that no SOS alert is still open. It prints PASS or FAIL per line with a fix hint and exits 1 on any failure.

Before and after a demo, run `npm run demo:reset`. It clears the OTP limits of the demo phones, cancels open SOS alerts of the demo users, deletes every report filed by the demo users in the last 24 hours (seeded reports and other users' reports stay), and restores Ananya's seeded contacts and language. It refuses to run with `NODE_ENV=production` or against a non-local database. The full 5-minute walkthrough, with a troubleshooting table, is in [docs/demo-script.md](docs/demo-script.md).

`npm run demo:warm` (or `npm run preflight -- --warm`) pre-computes the demo's route pairs, a score and every heatmap chip, one request after another, and keeps them cached for 6 hours. `scripts/routes-load-test.js` fires 10 uncached route requests while the CPU is busy and reports the 5xx count. Every API 5xx is also written to `apps/api/logs/error.log` (git-ignored) with its correlation id.

## Demo accounts and OTP login

Login is by phone number or email address and a one-time code (the Phone / Email tabs on the login page). In development `SMS_PROVIDER=console` and `EMAIL_PROVIDER=console`, so nothing is sent: the code is printed in the API terminal (the `npm run dev` output) in a bright yellow box with the banner ">>> OTP CODE <<<". Each request is logged on one line; set `LOG_LEVEL=debug` in `apps/api/.env` for full request details. A code is valid for 10 minutes. The API rate-limits OTP requests per phone and per address, with a 60-second cooldown between codes, so don't request codes in a fast loop.

An email login with a new address creates an email-only account (no phone). A phone account and an email account of the same person stay separate; to use both, add the email on the Profile page (it is verified with a code, and refused if another account already has it).

| Phone | Name | Role | Notes |
|---|---|---|---|
| +91 99000 00001 | Arjun Desai | super_admin | |
| +91 99000 00002 | Supriya Patil | city_admin | |
| +91 99000 00003 | Rahul Joshi | moderator | |
| +91 99000 00004 | Meera Kulkarni | ngo_partner | |
| +91 99000 00005 | Priya Sharma | verifier | |
| +91 99000 00006 | Ananya Nair | user | 3 trusted contacts (best for the SOS demo) |
| +91 99000 00007 | Kavita Thorat | user | 2 trusted contacts |
| +91 99000 00008 | Sneha Wagh | user | |

### Phone login: `PHONE_OTP_MODE`

| Mode | What happens |
|---|---|
| `console` (default) | A random code for any number, printed in the API terminal |
| `demo` | No SMS. Only the seeded accounts with the role `user` can sign in (Ananya, Kavita and Sneha above), with the fixed code `DEMO_OTP`, which the login page shows. Every other number, including the admin and other staff accounts, gets `SMS_NOT_ENABLED` and is told to use email |
| `sms` | Reserved for a real SMS provider, not implemented: phone login answers `NOT_IMPLEMENTED` |

For demo mode set `PHONE_OTP_MODE=demo` and `DEMO_OTP=123456` (any 6 digits) in `apps/api/.env`. The API refuses to start in demo mode without `DEMO_OTP`, and logs a warning when demo mode is on. The role is read from the database on every request. The fixed code never works for an email address. Rate limits are the same in every mode, so visitors who share one demo number also share its 5 codes per hour.

**WARNING: never enable demo mode on a real deployment. Everyone who opens the login page can sign in to the demo accounts, and sees whatever other visitors did there: contacts, reports and SOS alerts.**

### Real emails: `EMAIL_PROVIDER=smtp`

Use a throwaway Gmail account, not your own: its address is visible to everyone who gets a code.

1. Create a new Google account and turn on 2-Step Verification (Google Account → Security).
2. Open https://myaccount.google.com/apppasswords, create an app password named "SafePune", and copy the 16 characters without the spaces.
3. Set these in `apps/api/.env` and restart `npm run dev`:

   ```
   EMAIL_PROVIDER=smtp
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=your-throwaway@gmail.com
   SMTP_PASS=the16characterpassword
   SMTP_FROM=SafePune Demo <your-throwaway@gmail.com>
   ```

4. Sign in with an address you can read. The first emails may land in spam.

With `smtp`, codes are not printed in the terminal. If a setting is missing, email login answers `EMAIL_NOT_CONFIGURED` and the API log names the variable (in production the API refuses to start); if the server refuses the message, it answers `EMAIL_FAILED`. Delete the app password in the Google account when the demo is over.

Only `/sos` and `/profile` require a login. The map pages (`/dashboard`, `/search`, `/routes`, `/heatmap`, `/location/*`, `/report`) are public.

## Demo script

1. **Login.** Open http://localhost:3000/login, enter `9900000006` after the +91 prefix (Ananya), copy the code from the API terminal, and verify it. You land on the dashboard.
2. **Score.** Tap anywhere on the map (for example near Budhwar Peth). A safety score with its risk band and breakdown appears.
3. **Heatmap.** Open the heatmap and switch the filter chips (All, Harassment, Assault, Theft, Stalking). The points reload from `GET /maps/heatmap?type=...`.
4. **Safe route.** Open Routes, choose Kothrud to Shivajinagar, walking. Two or more routes appear, ranked by safety, with the safest one highlighted.
5. **Report.** Open Report, pick the incident type and severity, set the place on the map, add a description, and submit. The report is stored as a user report.
6. **SOS.** Open `/sos` and trigger an alert. The API terminal prints one console SMS block per trusted contact, with a Google Maps link to the location. Resolve the alert afterwards: `npm run preflight` fails while an SOS alert is open for a demo user.

## Environment variables

Every variable is listed with a comment in [apps/api/.env.example](apps/api/.env.example) and [apps/web/.env.example](apps/web/.env.example). The API validates its environment at startup (`apps/api/src/lib/env.ts`) and refuses to start with a missing or invalid value.

| Variable | Where | Purpose |
|---|---|---|
| `DATABASE_URL`, `REDIS_URL` | api | Postgres and Redis connections (for example `postgresql://postgres:postgres@127.0.0.1:5432/safepune` and `redis://127.0.0.1:6379`; matches `docker-compose.yml`) |
| `JWT_SECRET` | api | Token signing secret, at least 32 characters |
| `CORS_ORIGINS` | api | Allowed web origins (`http://localhost:3000`) |
| `ALLOW_LAN_ORIGINS` | api | `true` also accepts the web app from private network addresses. Development only, off by default; `npm run dev:lan` turns it on |
| `API_HOST` | api | Address to listen on (optional; set by `npm run dev:lan`) |
| `SMS_PROVIDER` | api | `console` in development, `sns` in production |
| `PHONE_OTP_MODE`, `DEMO_OTP` | api | Phone login: `console` (default), `demo` (fixed code for the seeded ordinary users, **never on a real deployment**) or `sms` (not implemented) |
| `EMAIL_PROVIDER` | api | `console` in development, `smtp` in production (refuses `console` there) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | api | SMTP server and sender for `EMAIL_PROVIDER=smtp` |
| `ROUTING_PROVIDER` | api | `osm` (public Valhalla, default) or `google` (Routes API, needs billing) |
| `GEOCODER_USER_AGENT` | api | User-Agent sent to Photon/Nominatim |
| `NEXT_PUBLIC_API_URL` | web | API base URL (`http://localhost:5000/api`) |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | web | Google Sign-In client id; empty hides the "Continue with Google" button |

Restart `npm run dev` after changing an env file. `NEXT_PUBLIC_*` values are inlined at build time.

## Testing

| Command | What it runs |
|---|---|
| `npm run check` | Dead-link, overclaim and hard-coded-colour checks, the case-conversion self-check (`check:case`, needs Node 22.18 or newer), API `tsc --noEmit`, web `tsc --noEmit`, then the API Jest tests |
| `npm test -w safepune-api` | API Jest tests only. The auth hardening suite needs Docker; `SKIP_DB_TESTS=1` skips it. Works without `apps/api/.env` (test defaults are filled in by `jest.setup-env.js`) |
| `npm run check:case -w safepune-web` | Self-check of the snake_case/camelCase conversion (needs Node 22.18 or newer) |
| `npm run check:report -w safepune-web` | Self-check of the report request body (anonymous flag, location) and the `?lat&lng` handling (same Node version) |
| `npm run check:links` | Finds dead internal links in the web app and this README (offline; add `-- --live` to also request every page from the running web server) |
| `npm run check:colors` | Fails on hard-coded colours in the web app, and if the dark and light themes don't define the same colour tokens |
| `npm run check:copy` | Fails if a phrase that promises more than the app does (listed in `scripts/check-copy.js`) is back in the web app, this README or the demo script |
| `npm run preflight` | Pre-demo checks against the running stack |
| `NEXT_DIST_DIR=.next-build npm run build -w safepune-web` | Production web build into a separate folder, safe while the dev server runs |

Web linting is not configured: there is no ESLint config, so `next lint` would only prompt to create one.

## Known limitations

- **Public map tiles.** The map background comes from the free OpenFreeMap server, which has no uptime guarantee. If it is down, the map background stays plain (dark or light, like the theme), and scores, pins, routes, the heatmap and SOS keep working.
- **Sample data.** The crime and heatmap data is synthetic: 558 generated incidents plus a few hand-written seed records. It is not real Pune police data, and the scores are only as good as this data. The police stations and hospitals are also a seeded sample set (15 police stations, 14 hospitals), not a complete directory of Pune.
- **Public routing and search servers.** Routing uses the public Valhalla server, and search uses the public Photon and Nominatim instances. They have fair-use limits and are not meant for production traffic. The Google Routes provider exists but needs billing.
- **SMS and email.** In development, SMS messages (OTP codes and SOS alerts) and OTP emails are printed to the API console and not sent. `EMAIL_PROVIDER=smtp` sends real emails; there is no real SMS login (`PHONE_OTP_MODE=sms` is not implemented).
- **No account merging.** Signing in by email with a new address creates a separate account; a phone account and an email account of the same person are not merged. An email-only account has no phone number and can't add one yet (there is no phone-linking endpoint).
- **No push notifications.** There is no FCM or web push; SOS contacts are reached by SMS only.
- **No media upload.** Reports are text and location only, with no photos or audio.
- **No moderation UI.** User reports are stored without a moderation screen; the moderator roles exist in the data but have no UI.
- **Stale fallback scores.** When live scoring fails, the API falls back to stored scores, which can be out of date.
- **No onboarding.** New users go straight to the app; there is no `/onboarding` page.
- **OTP limits.** At most 5 codes per phone (or email address) per hour, one per minute, and 10 per network per hour. `npm run demo:reset` clears the per-phone limits; the per-network limit lives in the API process and resets when `npm run dev` restarts.
- **Slow public servers.** Route suggestions call the public Valhalla server one request per second. Each API process plans 2 routes at a time and queues the rest (the page shows the position), so with many people planning at once a request can wait 20–30 s; the page offers Retry after 20 s and gives up at 30 s. The queue is per process, so with several API instances each has its own.
- **Build needs internet.** The web build downloads its Google Fonts at build time (`next/font/google`); an offline build fails.
- **Offline.** The service worker only caches the offline page and static assets. The map, scores and SOS need a network connection; the offline page offers "Call 112" instead.

## More

- API contract: [docs/api-contract.md](docs/api-contract.md)
- Demo script: [docs/demo-script.md](docs/demo-script.md)
- QA log (desktop and mobile walkthrough, security sweep, known issues): [docs/qa-log.md](docs/qa-log.md)
- Working rules for this repo: [CLAUDE.md](CLAUDE.md)
