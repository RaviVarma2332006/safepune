# SafePune: 5-minute demo script

**Account:** Ananya Nair, phone `9900000006` (+91 prefix is fixed in the form). She has 3 trusted contacts.
**Screen:** a laptop browser at http://localhost:3000, window at least 1280 px wide. Keep the API terminal (`npm run dev`) visible on a second screen or a split window: the OTP and the SOS messages appear there.

## Before the audience arrives (5 minutes ahead)

1. `docker compose up -d` (Docker Desktop must be running).
2. `npm run dev` in the repo root. Wait for `Ready` from web and the API's "Health" line.
3. `npm run demo:reset`: clears OTP limits for the demo phones, cancels any open SOS, removes `[TEST]` reports, restores Ananya's contacts and language.
4. `npm run preflight -- --warm`: every line must say PASS. `--warm` first runs `npm run demo:warm` (about 1–1.5 minutes), which requests, one after another, the three route pairs below for the current hour and the next 5 hours, the score at Shivajinagar and every heatmap chip, and keeps those cached for 6 hours. So the demo never waits on routing. Run it again if the demo starts more than 5 hours later.
5. Open http://localhost:3000/dashboard once and wait for the map, so the pages are compiled before the demo. Do the same for `/heatmap` and `/routes`. Click **OK** on the Google "can't load Google Maps correctly" dialog if it appears.

Warmed route pairs (walking, pick the suggestion with exactly this name):

| | From | To |
|---|---|---|
| Main | Kothrud | Shivajinagar |
| Backup 1 | Koregaon Park | Shivajinagar |
| Backup 2 | Budhwar Peth | Deccan |
6. Log out if a session is open (Profile, Log out), so the login step is real.

## The demo

| Time | Do this (exact clicks) | Say this | Expected on screen |
|---|---|---|---|
| 0:00 | Open http://localhost:3000/login. Type `9900000006`, click **Send OTP**. | "Login is by phone and a one-time code. In development the SMS is printed in the server log instead of sent." | Six OTP boxes. In the API terminal a boxed block "SMS (SMS_PROVIDER=console, not actually sent)" with a 6-digit code. |
| 0:30 | Type the 6 digits from the terminal. | "No passwords; the session lives in httpOnly cookies." | Redirect to the dashboard map of Pune with coloured score markers. |
| 0:50 | Click an empty spot on the map near the city centre (Shivajinagar / Deccan). | "Tap anywhere: the safety score combines crime records, reports, police and hospital distance, lighting and the time of day." | A bottom sheet with "NN / 100", a place name, a band (Safe / Moderate / ...), "Live score" and a "Sample data" badge. |
| 1:20 | Click the **Police** chip, then **Hospitals**. | "These are the real police stations and hospitals we seeded for Pune." | Blue and red markers appear; the chips turn active. |
| 1:40 | Click **Heatmap** chip (or bottom nav map icon, then Heatmap). Click **Harassment**, **Theft**, then **All**. | "Incident density for the last 6 months. Note the 'Sample data' badge: the incidents are synthetic." | Legend line changes, for example "254 cases · 221 locations" for Harassment, "708 cases · 558 locations" for All. |
| 2:20 | Bottom nav **Routes**. In *From* type `kothrud`, pick **Kothrud**; in *To* type `shivajinagar`, pick **Shivajinagar**. Keep **Walk**. Click **Find safe routes**. | "We fetch alternatives from OpenStreetMap routing and score every stretch, then rank by average safety." | Warmed: the cards appear at once. Otherwise "Planning routes…" for a few seconds first. Then 2–3 cards: "#1 Safest", "#2 Fastest", "#3 Balanced", each with a score and minutes. Coloured lines on the map. |
| 2:50 | Click the second card. | "You can trade a few minutes for a safer path." | The second route is highlighted on the map. |
| 3:10 | Bottom nav **Report**. Click **Harassment**, type `fc road` in the place field and pick **FC Road**, type a description starting with `[TEST]`, click **Submit report**. | "Anyone can report an incident; it feeds the scores. The [TEST] prefix lets our reset script remove demo reports." | "Report submitted" screen. |
| 3:40 | Bottom nav red **SOS** button. Press and hold the big SOS circle until the ring fills (1.5 s). | "SOS needs a deliberate 1.5-second hold, then gives 5 seconds to cancel." | Countdown 5..1, then "EMERGENCY ACTIVE", nearest police station, and the contacts list with "SMS sent". |
| 4:10 | Point at the API terminal. | "Each trusted contact gets an SMS with a Google Maps link to the live location; here they are printed instead of sent." | Three boxed "SMS" blocks: "SafePune SOS: Ananya Nair has raised an emergency alert", with a maps link and the nearest police station. |
| 4:30 | Click **I'm safe now**. | "Contacts are told she's safe, and the alert is closed." | "You're safe" screen; three more SMS blocks in the terminal. |
| 4:50 | Click **Return to map**. | Close. | Dashboard. |

After the demo: `npm run demo:reset`.

## If X breaks, do Y

| What you see | Cause | Do this |
|---|---|---|
| `preflight` FAIL on the Docker or Redis lines, or the API logs `ECONNREFUSED 5432/6379` | Docker Desktop not running, containers stopped | Start Docker Desktop, `docker compose up -d`, wait 10 s, `npm run preflight` again. If the API had started without them, stop `npm run dev` (Ctrl+C) and start it again. |
| Google dialog "This page can't load Google Maps correctly" and a "For development purposes only" watermark | The Google Cloud project has no billing; expected | Click **OK** and continue; say "development key without billing". The map, markers and routes still work. On a phone the app's top bar covers the upper half of the OK button: tap its lower edge. |
| Search suggestions stay on "Searching…" | Public Photon server slow or rate-limiting | Wait up to 20 s once. Search falls back to Nominatim automatically. Or use one of the warmed pairs above. |
| "Planning routes…" stays, with "Waiting for the route planner: N requests ahead of you" | Other route requests are being planned first (at most 2 at a time; the public Valhalla server allows 1 request/s) | Wait; the line counts down. After 20 s "This is taking longer than usual" and a **Retry** button appear: Retry cancels and asks again (it rejoins the end of the queue). Better: switch to a warmed pair, which never waits. |
| "Planning took too long", "Route planner is busy", "Routing service is down" or "Safety scores unavailable" | The request waited 30 s, the queue is full (20 waiting), Valhalla is down, or the database is overloaded | Click **Retry** once. If it fails again, use a warmed pair (cached, no routing or scoring needed) or skip to the Report step and come back. |
| A yellow note "Some stretches could not be checked just now" under the route cards | The database was slow, so some stretches were skipped (the response says `partial: true`) | Carry on; the ranking uses the stretches that were scored. Partial answers are not cached, so the next search recomputes them. |
| SOS page shows "Location permission is blocked" | Browser location permission denied | Click the lock icon in the address bar, allow Location, reload. Otherwise use **Call 112** to show the fallback and explain that SOS needs a location. |
| SOS hold does nothing on the first press (phone) | Known: the first hold right after the SOS page loads is sometimes ignored on touch devices | Release and hold again until the red ring fills. |
| No OTP block in the terminal | The terminal shows the wrong task, the code was cut off, or the OTP limit was hit (`429` in the browser) | Scroll the API terminal; search for "verification code". If the page says "Too many OTP requests", run `npm run demo:reset` (clears the per-phone limits). The per-network limit (10 codes/hour) is only cleared by restarting `npm run dev`. |
| "SOS already active" or preflight "No SOS alert left open" FAIL | An earlier rehearsal left an alert open | `npm run demo:reset`. |
| Blank page or a Next.js error overlay | The dev server is recompiling or was restarted | Wait 5 s and reload. Do not run `npm run build` while the demo runs. |
