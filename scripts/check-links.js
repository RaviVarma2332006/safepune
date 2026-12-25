#!/usr/bin/env node
/**
 * SafePune — dead-link checker
 * ============================
 *   npm run check:links             static, offline: every internal link target in the
 *                                   web source, manifest.json and README.md must exist
 *   npm run check:links -- --live   the same, plus a request to every page of the
 *                                   running web server (WEB_URL, default http://localhost:3000)
 *
 * What counts as a link (read from the TypeScript syntax tree, so comments don't):
 *   - href / url in JSX or in an object, and variables called href or …Href
 *   - router.push / replace / prefetch, redirect(), location.assign / replace
 *   - location.href = …, new URL('/path', …), loginUrl('/path')
 * `${…}` in a path matches only a dynamic segment such as /location/[id]. A link
 * whose page name is computed can't be checked and is reported: write it out.
 * ?returnTo= targets and #anchors are checked as well.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT   = path.resolve(__dirname, '..');
const WEB    = path.join(ROOT, 'apps', 'web');
// The web app's own TypeScript: the copy hoisted to the root may lack the parser API.
const ts     = require(require.resolve('typescript', { paths: [WEB] }));
const APP    = path.join(WEB, 'app');
const PUBLIC = path.join(WEB, 'public');
const SOURCE_DIRS = ['app', 'components', 'features', 'hooks', 'lib', 'stores'];
const HOLE = '\u0000';   // stands for a ${…} in a template

const rel  = (f) => path.relative(ROOT, f).replace(/\\/g, '/');
const show = (s) => s.split(HOLE).join('${…}');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p, out); }
    else out.push(p);
  }
  return out;
}

/** Every page under app/, e.g. { route: '/location/[id]', segments, file }. Route groups like (auth) are dropped. */
function listRoutes() {
  return walk(APP)
    .filter((f) => /^page\.(tsx|ts|jsx|js)$/.test(path.basename(f)))
    .map((file) => {
      const segments = path.relative(APP, path.dirname(file)).split(path.sep).filter((s) => s && !/^\(.*\)$/.test(s));
      return { route: `/${segments.join('/')}`, segments, file };
    })
    .sort((a, b) => a.route.localeCompare(b.route));
}

function findRoute(routes, pathname) {
  const want = pathname.split('/').filter(Boolean);
  const fits = (r) => {
    for (let i = 0; i < r.segments.length; i++) {
      const s = r.segments[i];
      if (/^\[\[?\.\.\./.test(s)) return true;                            // catch-all
      if (want[i] === undefined) return false;
      if (/^\[.+\]$/.test(s)) continue;                                   // dynamic: anything
      if (want[i] !== s) return false;
    }
    return want.length === r.segments.length;
  };
  return routes.find((r) => r.route === pathname) ?? routes.find(fits) ?? null;
}

// ── Reading links from the source ───────────────────────────────────────────

const LINK_NAME  = /^(url|href|\w+Href)$/;
const NAV_METHOD = new Set(['push', 'replace', 'prefetch', 'assign']);
const NAV_OBJECT = /(router|location)$/i;                                 // not array.push / string.replace
const NAV_CALL   = new Set(['redirect', 'permanentRedirect', 'loginUrl']);

/** All string values an expression can take, looking through ?:, ||, ??, && and +. */
function strings(node) {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [{ text: node.text, node }];
  if (ts.isTemplateExpression(node)) {
    return [{ text: node.head.text + node.templateSpans.map((s) => HOLE + s.literal.text).join(''), node }];
  }
  if (ts.isConditionalExpression(node)) return [...strings(node.whenTrue), ...strings(node.whenFalse)];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return strings(node.expression);
  if (ts.isJsxExpression(node)) return strings(node.expression);
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return strings(node.left).map((s) => ({ ...s, text: s.text + HOLE }));
    }
    return [...strings(node.left), ...strings(node.right)];
  }
  return [];
}

function linksInSource(file) {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const add = (expr) => {
    for (const { text, node } of strings(expr)) {
      found.push({ target: text, file, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
  };
  const nameOf = (n) => (n && (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? n.text : '');

  const visit = (n) => {
    if (ts.isJsxAttribute(n) && LINK_NAME.test(n.name.getText())) add(n.initializer);
    else if ((ts.isPropertyAssignment(n) || ts.isVariableDeclaration(n)) && LINK_NAME.test(nameOf(n.name))) add(n.initializer);
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = ts.isPropertyAccessExpression(n.left) ? n.left.name.text : nameOf(n.left);
      if (LINK_NAME.test(left)) add(n.right);
    } else if (ts.isCallExpression(n)) {
      const f = n.expression;
      if (ts.isIdentifier(f) && NAV_CALL.has(f.text)) add(n.arguments[0]);
      else if (ts.isPropertyAccessExpression(f) && NAV_METHOD.has(f.name.text) && NAV_OBJECT.test(f.expression.getText())) add(n.arguments[0]);
    } else if (ts.isNewExpression(n) && n.expression.getText() === 'URL') add(n.arguments?.[0]);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function linksInManifest() {
  const file = path.join(PUBLIC, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  return [m.start_url, ...(m.shortcuts ?? []).map((s) => s.url), ...(m.icons ?? []).map((i) => i.src)]
    .filter(Boolean).map((target) => ({ target, file, line: 0 }));
}

// ── Checking ────────────────────────────────────────────────────────────────

/** Why an internal target is dead, or null when it is fine. */
function problemWith(target, routes) {
  const [beforeHash, hash] = target.split('#');
  const [pathname, query]  = beforeHash.split('?');
  const clean = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;

  if (!clean.includes(HOLE) && path.extname(clean) && fs.existsSync(path.join(PUBLIC, clean))) return null;
  const route = findRoute(routes, clean);
  if (!route) return clean.includes(HOLE) ? 'computed page name: write the path out so it can be checked' : 'no such page';

  if (hash && !hash.includes(HOLE) && !new RegExp(`\\bid=["']${hash.replace(/[^\w-]/g, '\\$&')}["']`).test(fs.readFileSync(route.file, 'utf8'))) {
    return `${route.route} has no element with id="${hash}"`;
  }
  const back = query && new URLSearchParams(query).get('returnTo');
  if (back && back.startsWith('/')) {
    const p = problemWith(back, routes);
    if (p) return `returnTo=${show(back)}: ${p}`;
  }
  return null;
}

/** GitHub's heading anchor. */
const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

function checkReadme(routes) {
  const file = path.join(ROOT, 'README.md');
  const text = fs.readFileSync(file, 'utf8');
  const api  = fs.readFileSync(path.join(ROOT, 'apps', 'api', 'src', 'app.ts'), 'utf8');
  const apiPaths = [...api.matchAll(/app\.(?:get|use)\('(\/[^']*)'/g)].map((m) => m[1]);
  const anchors  = new Set([...text.matchAll(/^#+\s+(.+)$/gm)].map((m) => slug(m[1])));
  const dead = [];
  const external = [];
  let count = 0;

  text.split(/\r?\n/).forEach((lineText, i) => {
    const fail = (target, why) => dead.push({ target, file, line: i + 1, why });
    for (const [, target] of lineText.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?|mailto|tel):/.test(target)) continue;                  // http is handled below
      count++;
      const [p, hash] = target.split('#');
      if (!p) { if (!anchors.has(hash)) fail(target, 'no such heading'); }
      else if (!fs.existsSync(path.join(ROOT, p))) fail(target, 'no such file');
    }
    for (const [raw] of lineText.matchAll(/https?:\/\/[^\s)>`"'|]+/g)) {
      const u = new URL(raw.replace(/[.,;:]+$/, ''));
      count++;
      if (!/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) external.push(u.href);
      else if (u.port === '3000') {
        const why = problemWith(u.pathname + u.search + u.hash, routes);
        if (why) fail(u.href, why);
      } else if (u.port === '5000') {
        const p = u.pathname.replace(/\/$/, '');                           // a base such as /api/v1 counts
        if (!apiPaths.some((a) => a === p || a.startsWith(`${p}/`) || p.startsWith(`${a}/`))) fail(u.href, 'no such API path in app.ts');
      }
    }
  });
  return { dead, count, external };
}

/** Offline part. */
function checkStatic() {
  const routes = listRoutes();
  const files = SOURCE_DIRS.flatMap((d) => walk(path.join(WEB, d))).concat(path.join(WEB, 'middleware.ts'))
    .filter((f) => /\.(ts|tsx|js|jsx)$/.test(f) && !/\.d\.ts$/.test(f));
  const internal = [...files.flatMap(linksInSource), ...linksInManifest()]
    .filter((l) => /^\/(?!\/)/.test(l.target) && !l.target.startsWith('/' + HOLE + HOLE));
  const readme = checkReadme(routes);
  const dead = internal.map((l) => ({ ...l, why: problemWith(l.target, routes) })).filter((l) => l.why).concat(readme.dead);
  return { routes, links: internal.length + readme.count, dead, external: readme.external };
}

/** One request per page: 200, or for a protected page a redirect to /login. */
async function checkLive(webUrl, routes = listRoutes()) {
  const access = fs.readFileSync(path.join(WEB, 'lib', 'access.ts'), 'utf8');
  const list = access.match(/ALWAYS_PROTECTED\s*=\s*\[([^\]]*)\]/);
  if (!list) throw new Error('ALWAYS_PROTECTED not found in apps/web/lib/access.ts');
  const isProtected = (r) => [...list[1].matchAll(/'([^']+)'/g)].some(([, p]) => r === p || r.startsWith(`${p}/`));

  const results = [];
  for (const { route } of routes.filter((r) => !r.route.includes('['))) {  // one by one: dev compiles on demand
    let status = 0, note = '';
    try {
      const res = await fetch(webUrl + route, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
      status = res.status;
      note = res.headers.get('location') ?? '';
      await res.arrayBuffer();
    } catch (err) { note = err.message; }
    const toLogin = status >= 300 && status < 400 && new URL(note, webUrl).pathname === '/login';
    results.push({ route, status, note, ok: status === 200 || (isProtected(route) && toLogin) });
  }
  return results;
}

module.exports = { checkStatic, checkLive };

async function main() {
  const s = checkStatic();
  for (const d of s.dead) console.log(`DEAD  ${show(d.target)} — ${d.why}\n      ${rel(d.file)}${d.line ? `:${d.line}` : ''}`);
  console.log(`${s.dead.length ? 'FAIL' : 'PASS'}  ${s.links} internal links checked against ${s.routes.length} pages, ${s.dead.length} dead`);
  if (s.external.length) console.log(`      not checked (external): ${s.external.join(', ')}`);
  let failed = s.dead.length > 0;

  if (process.argv.includes('--live')) {
    const web = (process.env.WEB_URL || 'http://localhost:3000').replace(/\/$/, '');
    const live = await checkLive(web, s.routes);
    for (const r of live) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.status || 'ERR'}  ${r.route}${r.note ? ` -> ${r.note}` : ''}`);
    failed = failed || live.some((r) => !r.ok);
  }
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main().catch((err) => { console.error('check-links crashed:', err); process.exitCode = 1; });
