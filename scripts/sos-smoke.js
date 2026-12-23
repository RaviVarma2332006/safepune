#!/usr/bin/env node
/**
 * SafePune — SOS end-to-end smoke test (no browser)
 * ==================================================
 * REST via fetch with a per-user cookie jar, live updates via socket.io-client
 * authenticated by the same httpOnly access_token cookie the browser uses.
 *
 *   node scripts/sos-smoke.js
 *
 * Needs the API running (default http://localhost:5000, override with
 * SOS_SMOKE_API) with SMS_PROVIDER=console, and the Docker container
 * safepune-db (pings are checked in the database with docker exec psql).
 *
 * LOGIN: OTPs are printed only in the API terminal (console SMS provider;
 * Redis stores a hash). The script requests an OTP for each test user, then
 * waits for it:
 *   - typed on stdin when run in a terminal, or
 *   - from a file  $SOS_SMOKE_OTP_DIR/<phone>.otp  (default ./.sos-smoke-otp/)
 *
 * Users: +919900000006 (owner, Ananya), +919900000007 (another user),
 *        +919900000001 (super_admin).
 *
 * Set SOS_SMOKE_JAR_DIR to keep each user's cookies between runs: a saved,
 * still-valid jar is reused instead of a new OTP (the OTP limit is 10/hour/IP).
 *
 * The alerts it creates are printed at the end (CREATED_ALERTS=...) so they
 * can be removed afterwards. Exit code 0 = every check passed.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const { io } = require('socket.io-client');

const API = process.env.SOS_SMOKE_API || 'http://localhost:5000';
const REST = `${API}/api/v1`;
const OTP_DIR = process.env.SOS_SMOKE_OTP_DIR || path.join(process.cwd(), '.sos-smoke-otp');
const COOKIE_OUT = process.env.SOS_SMOKE_COOKIE_OUT || '';
const JAR_DIR = process.env.SOS_SMOKE_JAR_DIR || '';

const OWNER = '+919900000006';
const OTHER = '+919900000007';
const ADMIN = '+919900000001';

// Inside Pune (FC Road / Deccan area) and one outside the city bounds.
const START = { lat: 18.5204, lng: 73.8567 };
const PINGS = [
  { lat: 18.5210, lng: 73.8575, accuracy_m: 12, battery_level: 81 },
  { lat: 18.7000, lng: 73.8000, accuracy_m: 25, speed_mps: 13.5, heading_deg: 350 }, // north of Pune: allowed for pings
  { lat: 18.5225, lng: 73.8590, accuracy_m: 9 },                                   // sent over the socket
];

const created = [];
let failures = 0;

// ── output ───────────────────────────────────────────────────────────────────

function pass(msg) { console.log(`  PASS  ${msg}`); }
function fail(msg) { failures += 1; console.log(`  FAIL  ${msg}`); }
function check(cond, msg) { (cond ? pass : fail)(msg); return cond; }
function section(t) { console.log(`\n== ${t}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b) => Math.abs(a - b) < 1e-6;

// ── HTTP with a cookie jar ───────────────────────────────────────────────────

class Client {
  constructor(label) { this.label = label; this.jar = new Map(); }

  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }

  storeCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const line of list) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '' || /max-age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  async call(method, url, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.jar.size) headers.Cookie = this.cookieHeader();
    const res = await fetch(`${REST}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    this.storeCookies(res);
    let json = null;
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json };
  }
}

// ── OTP login ────────────────────────────────────────────────────────────────

async function readOtp(phone) {
  const file = path.join(OTP_DIR, `${phone}.otp`);
  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const otp = await new Promise((r) => rl.question(`  OTP for ${phone} (from the API terminal): `, r));
    rl.close();
    return otp.trim();
  }
  console.log(`  waiting for ${file} ...`);
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) {
      const otp = fs.readFileSync(file, 'utf8').trim();
      fs.unlinkSync(file);
      if (otp) return otp;
    }
    await sleep(500);
  }
  throw new Error(`no OTP for ${phone} within 5 minutes`);
}

const jarFile = (phone) => path.join(JAR_DIR, `${phone}.cookies.json`);

async function login(label, phone) {
  const c = new Client(label);
  if (JAR_DIR && fs.existsSync(jarFile(phone))) {
    c.jar = new Map(JSON.parse(fs.readFileSync(jarFile(phone), 'utf8')));
    const me = await c.call('GET', '/users/me');
    if (me.status === 200) return { c, phone, reused: true };
    const refreshed = await c.call('POST', '/auth/refresh', {});
    if (refreshed.status === 200 && (await c.call('GET', '/users/me')).status === 200) return { c, phone, reused: true };
    c.jar.clear();
  }
  const r = await c.call('POST', '/auth/request-otp', { phone });
  if (r.status !== 200) throw new Error(`request-otp ${phone} → ${r.status} ${JSON.stringify(r.json)}`);
  console.log(`  OTP requested for ${label} ${phone}`);
  return { c, phone };
}

async function finishLogin({ c, phone, reused }) {
  if (reused) {
    pass(`${c.label} reused saved session (cookies: ${[...c.jar.keys()].join(', ')})`);
    return c;
  }
  const otp = await readOtp(phone);
  const r = await c.call('POST', '/auth/verify-otp', { phone, otp });
  if (r.status !== 200 || !c.jar.has('access_token')) {
    throw new Error(`verify-otp ${phone} → ${r.status} ${r.json?.error?.code ?? ''}`);
  }
  if (JAR_DIR) {
    fs.mkdirSync(JAR_DIR, { recursive: true });
    fs.writeFileSync(jarFile(phone), JSON.stringify([...c.jar]));
  }
  pass(`${c.label} logged in (cookies: ${[...c.jar.keys()].join(', ')})`);
  return c;
}

// ── sockets ──────────────────────────────────────────────────────────────────

function connect(client, opts = {}) {
  const extraHeaders = client ? { Cookie: client.cookieHeader() } : {};
  const socket = io(API, {
    transports: ['websocket'],
    extraHeaders,
    reconnection: false,
    timeout: 5000,
    ...opts,
  });
  socket.events = [];
  for (const ev of ['sos:location_update', 'sos:status_update', 'sos:contacts_update']) {
    socket.on(ev, (p) => socket.events.push({ ev, p }));
  }
  return new Promise((resolve) => {
    socket.once('connect', () => resolve({ socket, error: null }));
    socket.once('connect_error', (err) => resolve({ socket, error: err }));
  });
}

const emitAck = (socket, ev, payload) =>
  new Promise((resolve) => socket.timeout(5000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: { code: 'ACK_TIMEOUT' } } : res)));

async function waitFor(socket, pred, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred(socket.events)) return true;
    await sleep(50);
  }
  return pred(socket.events);
}

const updates = (socket, alertId) =>
  socket.events.filter((e) => e.ev === 'sos:location_update' && e.p.sosAlertId === alertId).map((e) => e.p);

function psql(sql) {
  return execFileSync('docker', ['exec', 'safepune-db', 'psql', '-U', 'postgres', '-d', 'safepune', '-At', '-F', '|', '-c', sql], { encoding: 'utf8' }).trim();
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`SOS smoke test against ${API}`);
  fs.mkdirSync(OTP_DIR, { recursive: true });

  section('unauthenticated socket');
  {
    const { socket, error } = await connect(null);
    check(error && error.message === 'UNAUTHENTICATED', `no cookie → connect_error ${error ? error.message : '(connected!)'}`);
    socket.close();
    const bad = await connect(null, { auth: { token: 'not-a-jwt' } });
    check(bad.error && bad.error.message !== 'UNAUTHENTICATED', `bad auth.token → connect_error ${bad.error ? bad.error.message : '(connected!)'}`);
    bad.socket.close();
  }

  section('login (OTP from the API terminal)');
  // One user at a time, so the newest SMS block in the API log is the one wanted.
  const owner = await finishLogin(await login('owner', OWNER));
  const other = await finishLogin(await login('other', OTHER));
  const admin = await finishLogin(await login('admin', ADMIN));
  if (COOKIE_OUT) fs.writeFileSync(COOKIE_OUT, owner.cookieHeader());

  section('pre-check');
  {
    const r = await owner.call('GET', '/sos/me/active');
    check(r.status === 200, `GET /sos/me/active → ${r.status}`);
    if (r.json?.data?.alert) {
      console.log(`  owner already has open alert ${r.json.data.alert.id}; cancelling it first`);
      await owner.call('POST', `/sos/${r.json.data.alert.id}/cancel`, { cancelled_reason: 'smoke pre-clean' });
    }
    const oob = await owner.call('POST', '/sos', { trigger_source: 'button', lat: 19.076, lng: 72.8777 });
    check(oob.status === 400 && oob.json?.error?.code === 'OUT_OF_BOUNDS', `trigger outside Pune → ${oob.status} ${oob.json?.error?.code}`);
    const badBody = await owner.call('POST', '/sos', { lat: 'x', lng: 73.85 });
    check(badBody.status === 400 && badBody.json?.error?.code === 'VALIDATION_ERROR', `trigger with bad body → ${badBody.status} ${badBody.json?.error?.code}`);
  }

  section('trigger');
  const t1 = await owner.call('POST', '/sos', { trigger_source: 'button', ...START });
  if (!check(t1.status === 201 && t1.json?.data?.alert?.status === 'active', `POST /sos → ${t1.status} status=${t1.json?.data?.alert?.status}`)) {
    throw new Error(`cannot continue: ${JSON.stringify(t1.json)}`);
  }
  const alert = t1.json.data.alert;
  created.push(alert.id);
  console.log(`  alert ${alert.id}; nearest police: ${alert.nearest_police_station?.name} (${alert.nearest_police_station?.distance_m} m)`);
  check(alert.is_existing === undefined && t1.json.data.is_existing === false, 'is_existing=false');
  check(!!alert.nearest_police_station?.name, 'nearest_police_station present');

  const t2 = await owner.call('POST', '/sos', { trigger_source: 'button', ...START });
  check(t2.status === 409 && t2.json?.error?.code === 'SOS_ALREADY_ACTIVE' && t2.json?.data?.alert?.id === alert.id && t2.json?.data?.is_existing === true,
    `second POST /sos → ${t2.status} ${t2.json?.error?.code}, returns the same alert`);
  const mine = await owner.call('GET', '/sos/me/active');
  check(mine.json?.data?.alert?.id === alert.id, 'GET /sos/me/active returns it');

  section('REST access control');
  {
    const a = await other.call('GET', `/sos/${alert.id}`);
    check(a.status === 403, `other user GET /sos/:id → ${a.status}`);
    const b = await admin.call('GET', `/sos/${alert.id}`);
    check(b.status === 200, `admin GET /sos/:id → ${b.status}`);
    const c = await owner.call('GET', '/sos/active');
    check(c.status === 403, `owner GET /sos/active (admin only) → ${c.status}`);
    const d = await admin.call('GET', '/sos/active');
    check(d.status === 200 && d.json.data.alerts.some((x) => x.id === alert.id), `admin GET /sos/active → ${d.status}, lists the alert`);
    const e = await other.call('POST', `/sos/${alert.id}/ping`, { lat: 18.52, lng: 73.85 });
    check(e.status === 403, `other user ping → ${e.status}`);
    const f = await other.call('POST', `/sos/${alert.id}/cancel`, {});
    check(f.status === 403, `other user cancel → ${f.status}`);
  }

  section('sockets: rooms');
  const so = await connect(owner);
  check(!so.error, `owner socket connected with the cookie${so.error ? ` (${so.error.message})` : ''}`);
  const sx = await connect(other);
  check(!sx.error, 'other user socket connected');
  const sa = await connect(admin);
  check(!sa.error, 'admin socket connected');

  const jo = await emitAck(so.socket, 'sos:join', { sosAlertId: alert.id });
  check(jo.ok === true && jo.alert?.status === 'active', `owner sos:join → ok=${jo.ok}`);
  const jx = await emitAck(sx.socket, 'sos:join', { sosAlertId: alert.id });
  check(jx.ok === false && jx.error?.code === 'FORBIDDEN', `other user sos:join → ${jx.error?.code ?? 'ok!'}`);
  const ja = await emitAck(sa.socket, 'sos:join', { sosAlertId: alert.id });
  check(ja.ok === true, `admin sos:join → ok=${ja.ok}`);

  section('pings → location_update');
  {
    const p1 = await owner.call('POST', `/sos/${alert.id}/ping`, PINGS[0]);
    check(p1.status === 201, `REST ping 1 → ${p1.status}`);
    const tooFast = await owner.call('POST', `/sos/${alert.id}/ping`, PINGS[0]);
    check(tooFast.status === 429 && tooFast.json?.error?.code === 'PING_TOO_FAST', `immediate second ping → ${tooFast.status} ${tooFast.json?.error?.code}`);
    await sleep(1100);
    const p2 = await owner.call('POST', `/sos/${alert.id}/ping`, PINGS[1]);
    check(p2.status === 201, `REST ping 2 (outside Pune, allowed) → ${p2.status}`);
    await sleep(1100);
    const p3 = await emitAck(so.socket, 'sos:ping', { sosAlertId: alert.id, lat: PINGS[2].lat, lng: PINGS[2].lng, accuracyMeters: PINGS[2].accuracy_m });
    check(p3.ok === true, `socket sos:ping 3 → ok=${p3.ok}${p3.ok ? '' : ` ${p3.error?.code}`}`);
    const badPing = await owner.call('POST', `/sos/${alert.id}/ping`, { lat: 95, lng: 73.85 });
    check(badPing.status === 400, `ping with lat=95 → ${badPing.status}`);

    for (const [label, s] of [['owner', so.socket], ['admin', sa.socket]]) {
      await waitFor(s, () => updates(s, alert.id).length >= 3);
      const got = updates(s, alert.id);
      const coordsOk = got.length === 3 && got.every((u, i) => near(u.lat, PINGS[i].lat) && near(u.lng, PINGS[i].lng));
      check(coordsOk, `${label} received ${got.length} location_update: ${got.map((u) => `${u.lat},${u.lng}`).join(' | ')}`);
    }
    check(updates(sx.socket, alert.id).length === 0, `other user received ${updates(sx.socket, alert.id).length} location_update`);
  }

  section('contact notifications (background)');
  {
    await sleep(500);
    const r = await owner.call('GET', `/sos/${alert.id}`);
    const sent = (r.json?.data?.alert?.contacts_notified ?? []).filter((c) => c.kind === 'alert');
    check(sent.length > 0 && sent.every((c) => c.status === 'sent'), `contacts_notified: ${sent.map((c) => `${c.name}=${c.status}`).join(', ')}`);
    // The alert SMSes usually finish before the socket joins, so the join ack
    // carries the results; the live event is checked after resolve below.
    check(jo.alert?.contactsNotified?.length > 0 || so.socket.events.some((e) => e.ev === 'sos:contacts_update'),
      `owner saw contact results (join ack: ${jo.alert?.contactsNotified?.length ?? 0})`);
  }

  section('resolve');
  {
    const r = await owner.call('POST', `/sos/${alert.id}/resolve`, {});
    check(r.status === 200 && r.json?.data?.alert?.status === 'resolved', `POST /resolve → ${r.status} ${r.json?.data?.alert?.status}`);
    for (const [label, s] of [['owner', so.socket], ['admin', sa.socket]]) {
      const ok = await waitFor(s, (evs) => evs.some((e) => e.ev === 'sos:status_update' && e.p.sosAlertId === alert.id && e.p.status === 'resolved'));
      check(ok, `${label} received status_update resolved`);
    }
    const safeSms = await waitFor(so.socket, (evs) => evs.some((e) => e.ev === 'sos:contacts_update' && e.p.sosAlertId === alert.id
      && e.p.contactsNotified.some((c) => c.kind === 'resolved' && c.status === 'sent')));
    check(safeSms, 'owner received sos:contacts_update for the "safe" SMS');
    const g = await owner.call('GET', `/sos/${alert.id}`);
    check(g.json?.data?.alert?.status === 'resolved' && g.json?.data?.recent_pings?.length === 3, `GET /sos/:id → ${g.json?.data?.alert?.status}, ${g.json?.data?.recent_pings?.length} pings`);
    const again = await owner.call('POST', `/sos/${alert.id}/resolve`, {});
    check(again.status === 409 && again.json?.error?.code === 'SOS_NOT_OPEN', `resolve again → ${again.status} ${again.json?.error?.code}`);
    await sleep(1100);
    const late = await owner.call('POST', `/sos/${alert.id}/ping`, PINGS[0]);
    check(late.status === 409 && late.json?.error?.code === 'SOS_NOT_OPEN', `ping after resolve → ${late.status} ${late.json?.error?.code}`);
    const lateSock = await emitAck(so.socket, 'sos:ping', { sosAlertId: alert.id, lat: 18.52, lng: 73.85 });
    check(lateSock.ok === false && lateSock.error?.code === 'SOS_NOT_OPEN', `socket ping after resolve → ${lateSock.error?.code ?? 'ok!'}`);

    const row = psql(`SELECT a.status, a.resolved_by = u.id, a.last_lat, a.last_lng, (SELECT count(*) FROM sos_location_pings p WHERE p.alert_id = a.id)
                        FROM sos_alerts a JOIN users u ON u.id = a.user_id WHERE a.id = '${alert.id}'`);
    const [st, byOwner, lastLat, lastLng, count] = row.split('|');
    check(st === 'resolved' && byOwner === 't' && count === '3' && near(+lastLat, PINGS[2].lat) && near(+lastLng, PINGS[2].lng),
      `DB row: status=${st} resolved_by_owner=${byOwner} last=${lastLat},${lastLng} pings=${count}`);
    const pingRows = psql(`SELECT lat, lng FROM sos_location_pings WHERE alert_id = '${alert.id}' ORDER BY recorded_at`);
    console.log(`  DB pings: ${pingRows.split('\n').join(' | ')}`);
  }

  section('cancel (separate alert)');
  {
    const t = await owner.call('POST', '/sos', { trigger_source: 'widget', lat: 18.5308, lng: 73.8475 });
    check(t.status === 201, `new POST /sos after resolve → ${t.status}`);
    const id = t.json?.data?.alert?.id;
    if (id) {
      created.push(id);
      const j = await emitAck(so.socket, 'sos:join', { sosAlertId: id });
      check(j.ok === true, 'owner joined the new room');
      const c = await owner.call('POST', `/sos/${id}/cancel`, { cancelled_reason: 'smoke test: pressed by mistake' });
      check(c.status === 200 && c.json?.data?.alert?.status === 'cancelled' && c.json?.data?.alert?.cancelled_reason === 'smoke test: pressed by mistake',
        `POST /cancel → ${c.status} ${c.json?.data?.alert?.status}`);
      const ok = await waitFor(so.socket, (evs) => evs.some((e) => e.ev === 'sos:status_update' && e.p.sosAlertId === id && e.p.status === 'cancelled'));
      check(ok, 'owner received status_update cancelled');
      const r = await admin.call('POST', `/sos/${id}/resolve`, {});
      check(r.status === 409, `resolve a cancelled alert → ${r.status}`);
      const none = await owner.call('GET', '/sos/me/active');
      check(none.json?.data?.alert === null, 'GET /sos/me/active → null');
    }
  }

  for (const s of [so, sx, sa]) s.socket.close();
}

main()
  .catch((err) => { fail(`aborted: ${err.message}`); })
  .finally(() => {
    console.log(`\nCREATED_ALERTS=${created.join(',')}`);
    console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  });
