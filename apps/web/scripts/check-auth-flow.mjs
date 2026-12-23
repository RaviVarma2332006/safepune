// Live end-to-end check of lib/api-client.ts + stores/auth-store.ts against
// the running API (no browser). Loads the real TypeScript sources via Node
// type stripping, with:
//   - a cookie-jar axios adapter standing in for the browser cookie store
//     (Path-scoped, honours Max-Age=0 / Expires in the past),
//   - window.location / localStorage / sessionStorage stubs, counting redirects.
//
// Usage (API on :5000 with SMS_PROVIDER=console, its stdout in a file):
//   node apps/web/scripts/check-auth-flow.mjs --api-log <path-to-api-stdout> [--phone +919900000006]
import { register } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import assert from 'node:assert/strict';

register(new URL('./web-alias-hooks.mjs', import.meta.url));

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const API_LOG = arg('--api-log');
const PHONE   = arg('--phone', '+919900000006');
if (!API_LOG) { console.error('--api-log <file> is required (the API terminal output, to read the console-SMS OTP)'); process.exit(2); }

process.env.NEXT_PUBLIC_API_URL ??= 'http://localhost:5000/api';

// ── Browser stubs ────────────────────────────────────────────────────────────
class MemoryStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
  clear() { this.#m.clear(); }
}
const redirects = [];
const location = {
  pathname: '/login',
  search:   '',
  get href() { return `http://localhost:3000${this.pathname}${this.search}`; },
  set href(v) {
    redirects.push(v);
    const u = new URL(v, 'http://localhost:3000');
    this.pathname = u.pathname; this.search = u.search;
  },
};
globalThis.window = { location, localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage() };

// ── Cookie jar adapter (the "browser") ───────────────────────────────────────
const { default: axios } = await import('axios');
const httpAdapter = axios.getAdapter('http');
const jar = new Map(); // name -> { value, path }
const requests = [];

function storeSetCookies(headers) {
  const raw = headers?.['set-cookie'];
  for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq), value = pair.slice(eq + 1);
    const attr = Object.fromEntries(attrs.map((a) => { const [k, ...v] = a.split('='); return [k.toLowerCase(), v.join('=') || true]; }));
    const expired = attr['max-age'] === '0' || (attr.expires && new Date(attr.expires) <= new Date()) || value === '';
    if (expired) jar.delete(name); else jar.set(name, { value, path: attr.path || '/' });
  }
}

axios.defaults.adapter = async (config) => {
  const url = new URL(axios.getUri(config));
  const sent = [...jar].filter(([, c]) => url.pathname.startsWith(c.path)).map(([n, c]) => `${n}=${c.value}`);
  if (sent.length) config.headers.set('Cookie', sent.join('; '));
  const entry = {
    req: `${config.method.toUpperCase()} ${url.pathname}${url.search}`,
    withCredentials: config.withCredentials === true,
    cookies: sent.map((c) => c.split('=')[0]),
    body: typeof config.data === 'string' ? config.data : undefined,
  };
  requests.push(entry);
  try {
    const res = await httpAdapter(config);
    storeSetCookies(res.headers); entry.status = res.status;
    return res;
  } catch (err) {
    storeSetCookies(err.response?.headers); entry.status = err.response?.status ?? 'ERR';
    throw err;
  }
};

// ── Load the real modules (after the adapter is in place) ────────────────────
const api = await import('@/lib/api-client');
const { useAuthStore } = await import('@/stores/auth-store');
const session = await import('@/lib/auth-session');

const mask = (t) => (typeof t === 'string' ? `${t.slice(0, 12)}…` : t);
const settle = () => new Promise((r) => setTimeout(r, 50)); // let lazy imports / promise chains finish
const showRequests = (from) => requests.slice(from).forEach((r) =>
  console.log(`    ${r.req.padEnd(28)} -> ${r.status}  withCredentials=${r.withCredentials}  cookies=[${r.cookies.join(',')}]${r.body ? `  body=${r.body.replace(/"(otp)":"\d+"/, '"$1":"******"')}` : ''}`));
const resetBrowser = (path = '/login') => {
  jar.clear(); window.localStorage.clear(); window.sessionStorage.clear();
  useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: false, initError: null });
  location.pathname = path; location.search = ''; redirects.length = 0;
};

/** Simulate page loads: each load runs initializeAuth (as providers.tsx does); a redirect = a new load. */
async function loadPages(startPath, maxLoads = 6) {
  location.pathname = startPath; location.search = '';
  let loads = 0;
  for (; loads < maxLoads; loads++) {
    const before = redirects.length;
    useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: false, initError: null }); // fresh page, empty tab storage
    window.sessionStorage.clear();
    await useAuthStore.getState().initializeAuth();
    await settle();
    if (redirects.length === before) break;
  }
  return { loads: loads + 1, redirects: [...redirects], finalPath: location.pathname, state: useAuthStore.getState() };
}

async function readOtp(offset) {
  for (let i = 0; i < 50; i++) {
    // offset is a byte position (statSync size); slice the Buffer, not the
    // decoded string — the box-drawing characters are multi-byte.
    const text = readFileSync(API_LOG).subarray(offset).toString('utf8');
    const m = [...text.matchAll(new RegExp(`To:\\s+\\${PHONE}[\\s\\S]*?code is (\\d{6})`, 'g'))].pop();
    if (m) return m[1];
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('OTP not found in API log');
}

let failures = 0;
async function step(title, fn) {
  console.log(`\n▶ ${title}`);
  try { await fn(); console.log('  ✔ pass'); }
  catch (e) { failures++; console.log(`  ✘ FAIL: ${e.message}`); }
}

// ── A. Login through the api-client ──────────────────────────────────────────
resetBrowser('/login');
let user;
await step('A1 request-otp + verify-otp via apiPost (request bodies snake_cased, response camelCased)', async () => {
  const mark = requests.length;
  const offset = statSync(API_LOG).size;
  const otpRes = await api.apiPost('/auth/request-otp', { phone: PHONE });
  console.log('    request-otp data:', JSON.stringify(otpRes));
  assert.deepEqual(Object.keys(otpRes).sort(), ['expiresIn', 'message', 'retryAfter']);
  const otp = await readOtp(offset);
  const v = await api.apiPost('/auth/verify-otp', { phone: PHONE, otp });
  console.log('    verify-otp data keys:', Object.keys(v).join(', '));
  console.log('    accessToken:', mask(v.accessToken), ' isNewUser:', v.isNewUser, ' user:', JSON.stringify({ fullName: v.user.fullName, role: v.user.role, isVerified: v.user.isVerified }));
  assert.equal(typeof v.accessToken, 'string'); assert.equal(typeof v.isNewUser, 'boolean');
  assert.equal(v.user.fullName, 'Ananya Nair');
  assert.equal(session.hasSessionHint(), true, 'session hint set after verify-otp');
  user = v.user;
  useAuthStore.getState().setSession(user); // what login/page.tsx does
  console.log('    cookie jar now:', [...jar].map(([n, c]) => `${n}(Path=${c.path})`).join(', '));
  showRequests(mark);
});

await step('A2 GET /users/me through apiGet returns camelCase fields', async () => {
  const mark = requests.length;
  const me = await api.apiGet('/users/me');
  console.log('    data:', JSON.stringify(me));
  assert.ok(me.user && me.user.fullName === 'Ananya Nair' && me.user.preferredLanguage && 'lastActiveAt' in me.user);
  showRequests(mark);
});

await step('A3 "hard reload": profile restored from persisted storage, and from the API in a fresh tab', async () => {
  const stored = window.sessionStorage.getItem('safepune-auth');
  const persisted = JSON.parse(stored);
  console.log('    sessionStorage[safepune-auth] =', JSON.stringify({ version: persisted.version, user: { fullName: persisted.state.user.fullName, role: persisted.state.user.role } }));
  // Reload = in-memory state gone, tab storage kept. (persist writes on every
  // setState, so put the stored value back after wiping memory.)
  useAuthStore.setState({ user: null, isAuthenticated: false });
  window.sessionStorage.setItem('safepune-auth', stored);
  await useAuthStore.persist.rehydrate();                              // zustand rehydrates on load
  let s = useAuthStore.getState();
  console.log('    after rehydrate:', JSON.stringify({ isAuthenticated: s.isAuthenticated, fullName: s.user?.fullName, role: s.user?.role }));
  assert.equal(s.user?.fullName, 'Ananya Nair');
  const mark = requests.length;
  window.sessionStorage.clear();                                       // new tab: no tab storage, cookies still there
  useAuthStore.setState({ user: null, isAuthenticated: false });
  await useAuthStore.getState().initializeAuth();
  s = useAuthStore.getState();
  console.log('    fresh tab initializeAuth:', JSON.stringify({ isAuthenticated: s.isAuthenticated, fullName: s.user?.fullName, role: s.user?.role, initError: s.initError }));
  assert.equal(s.user?.fullName, 'Ananya Nair'); assert.equal(s.user?.role, 'user'); assert.equal(s.isAuthenticated, true);
  showRequests(mark);
});

// ── B. Access cookie gone, refresh cookie kept → one transparent refresh ─────
await step('B1 delete access_token, keep refresh_token: 3 concurrent protected calls -> exactly 1 refresh, all succeed', async () => {
  jar.delete('access_token');
  console.log('    cookie jar:', [...jar.keys()].join(', '));
  const mark = requests.length;
  const results = await Promise.all([api.apiGet('/users/me'), api.apiGet('/users/me'), api.apiGet('/users/me')]);
  showRequests(mark);
  const slice = requests.slice(mark);
  const refreshes = slice.filter((r) => r.req.startsWith('POST /api/v1/auth/refresh'));
  assert.equal(refreshes.length, 1, `expected 1 refresh, got ${refreshes.length}`);
  assert.ok(results.every((r) => r.user.fullName === 'Ananya Nair'));
  assert.ok(jar.has('access_token'), 'new access cookie stored');
  assert.equal(redirects.length, 0);
});

await step('B2 logout via the store: body sent as all_devices, cookies cleared, hint cleared', async () => {
  const mark = requests.length;
  location.pathname = '/dashboard';
  // logout() ends with window.location.replace('/login'); stub it and count it separately
  let replaced = null; window.location.replace = (v) => { replaced = v; };
  await useAuthStore.getState().logout(false);
  showRequests(mark);
  console.log('    cookie jar after logout:', JSON.stringify([...jar.keys()]), ' hint:', session.hasSessionHint(), ' location.replace ->', replaced);
  assert.equal(jar.size, 0); assert.equal(session.hasSessionHint(), false);
  assert.ok(requests.slice(mark).some((r) => r.body === '{"all_devices":false}'));
});

// ── C. No cookies → logged out, no redirect loop ─────────────────────────────
await step('C1 no cookies, no hint, page loads starting at /login: no refresh call, 0 redirects', async () => {
  resetBrowser('/login');
  const mark = requests.length;
  const r = await loadPages('/login');
  showRequests(mark);
  console.log(`    page loads=${r.loads} redirects=${r.redirects.length} final=${r.finalPath} isAuthenticated=${r.state.isAuthenticated} initError=${r.state.initError}`);
  assert.equal(r.redirects.length, 0); assert.equal(r.state.isAuthenticated, false); assert.equal(r.state.initError, null);
  assert.ok(!requests.slice(mark).some((r2) => r2.req.includes('/auth/refresh')));
});

await step('C2 no cookies, no hint, starting at /dashboard (public in demo mode): 0 redirects', async () => {
  resetBrowser('/dashboard');
  const r = await loadPages('/dashboard');
  console.log(`    page loads=${r.loads} redirects=${r.redirects.length} final=${r.finalPath} isAuthenticated=${r.state.isAuthenticated}`);
  assert.equal(r.redirects.length, 0);
});

await step('C3 stale hint, no cookies, on /login: one refresh attempt fails, 0 redirects', async () => {
  resetBrowser('/login'); session.markSessionActive();
  const mark = requests.length;
  const r = await loadPages('/login');
  showRequests(mark);
  console.log(`    page loads=${r.loads} redirects=${r.redirects.length} final=${r.finalPath} hint=${session.hasSessionHint()} isAuthenticated=${r.state.isAuthenticated}`);
  assert.equal(r.redirects.length, 0); assert.equal(session.hasSessionHint(), false);
});

await step('C4 stale hint, no cookies, on /sos (needs a session): exactly 1 redirect to /login, then it stops', async () => {
  resetBrowser('/sos'); session.markSessionActive();
  const mark = requests.length;
  const r = await loadPages('/sos');
  showRequests(mark);
  console.log(`    page loads=${r.loads} redirects=${JSON.stringify(r.redirects)} final=${r.finalPath}`);
  assert.equal(r.redirects.length, 1); assert.equal(r.redirects[0], '/login?returnTo=%2Fsos'); assert.equal(r.finalPath, '/login');
});

await step('every request carried withCredentials=true', async () => {
  const bad = requests.filter((r) => !r.withCredentials);
  console.log(`    ${requests.length} requests, ${bad.length} without withCredentials`);
  assert.equal(bad.length, 0);
});

console.log(failures ? `\n${failures} step(s) FAILED` : '\nALL STEPS PASSED');
process.exit(failures ? 1 : 0);
