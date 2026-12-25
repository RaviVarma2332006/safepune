#!/usr/bin/env node
/**
 * SafePune — overclaim check
 * ==========================
 *   npm run check:copy     offline; part of `npm run check`
 *
 * Fails when a phrase that promises more than SafePune does comes back into
 * the web app's text, the manifest, README.md or docs/demo-script.md. For a
 * safety app such a claim is dangerous: someone may wait for help that was
 * never called. In the source only strings and JSX text are read, not comments.
 *
 * If a feature is really built, change its rule here together with
 * /learn-more, which describes what SOS does.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB  = path.join(ROOT, 'apps', 'web');
// The web app's own TypeScript: the copy hoisted to the root may lack the parser API.
const ts   = require(require.resolve('typescript', { paths: [WEB] }));

/** `example` must match its rule and `fine` must not: checked on every run. */
const BANNED = [
  { re: /(?<!\b(?:not|never|doesn['’]t|don['’]t|won['’]t|can['’]t)\s)\balert(?:s|ed|ing)?\s+(?:the\s+)?(?:nearest\s+)?police\b/i,
    why: 'SafePune does not contact the police',
    example: 'SOS will alert the police', fine: 'SafePune does not alert the police' },
  { re: /\bpolice(?:\s+stations?)?\s+(?:(?:is|are|will\s+be|has\s+been|have\s+been)\s+(?:alerted|notified|informed)|(?:will\s+)?(?:receives?|gets?)\b)/i,
    why: 'SafePune does not contact the police',
    example: 'The nearest Pune Police station receives an alert', fine: 'The nearest police station is shown here' },
  { re: /\bhelp\s+(?:is\s+)?on\s+(?:the|its)\s+way\b/i,
    why: 'nobody is sent',
    example: 'HELP ON THE WAY', fine: 'If you need help now, call 112' },
  { re: /\bresponders?\b/i,
    why: 'there are no responders',
    example: 'Responder acknowledged', fine: 'No response from the server' },
  { re: /\breal[-\s]?time\b/i,
    why: 'contacts get one fixed map link, and scores come from stored sample data',
    example: 'view your real-time location', fine: 'adjusted for the time of day' },
  { re: /\blive\s+location\b/i,
    why: 'contacts get the place where the alert was sent, not a live location',
    example: 'an SMS with your live location', fine: 'location updates' },
  { re: /\bnotified\s+first\b/i,
    why: 'all contacts are texted at the same time',
    example: 'The primary contact is notified first', fine: 'The primary contact is listed first' },
  { re: /\bnever\s+shares?\b/i,
    why: 'an SOS shares the location with contacts; searches and routes use outside services',
    example: 'SafePune never shares your data', fine: 'Your phone number is never shown publicly' },
  { re: /\b24\s?\/\s?7\b|\bround[-\s]the[-\s]clock\b/i,
    why: 'nobody is on duty',
    example: 'Monitored 24/7', fine: 'Open 24 hr' },
  { re: /\b(?:monitored|monitoring)\b/i,
    why: 'nobody watches the alerts',
    example: 'Your alert is monitored', fine: 'Your alert is active' },
  { re: /\bguaranteed?\b(?!\s*\.\s*If it is down)/i,
    why: 'SafePune guarantees nothing',
    example: 'Guaranteed delivery', fine: 'which has no uptime guarantee. If it is down' },
  { re: /\bend-to-end\b|\bencrypt(?:ed|ion)\b|\b(?:bank|military)-grade\b/i,
    why: 'no such protection is built',
    example: 'end-to-end encrypted', fine: 'Cookies keep you logged in' },
];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p, out); }
    else out.push(p);
  }
  return out;
}

/** Every string and piece of JSX text in a source file, with its line. */
function textsInSource(file) {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const visit = (n) => {
    let text = null;
    if (ts.isJsxText(n) || ts.isStringLiteralLike(n)) text = n.text;
    else if (ts.isTemplateExpression(n)) text = n.head.text + n.templateSpans.map((s) => ` … ${s.literal.text}`).join('');
    if (text && /\s/.test(text.trim())) {
      out.push({ text: text.replace(/\s+/g, ' ').trim(), line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const textsInPlainFile = (file) =>
  fs.readFileSync(file, 'utf8').split(/\r?\n/).map((text, i) => ({ text, line: i + 1 }));

function main() {
  for (const r of BANNED) {
    if (!r.re.test(r.example) || r.re.test(r.fine)) throw new Error(`rule ${r.re} is broken: check its example / fine text`);
  }

  const sources = ['app', 'components', 'features', 'hooks', 'lib', 'stores']
    .flatMap((d) => walk(path.join(WEB, d))).filter((f) => /\.(ts|tsx|js|jsx)$/.test(f));
  const plain = [path.join(WEB, 'public', 'manifest.json'), path.join(ROOT, 'README.md'), path.join(ROOT, 'docs', 'demo-script.md')];

  let found = 0;
  const check = (file, texts) => {
    for (const { text, line } of texts) {
      for (const r of BANNED) {
        const m = text.match(r.re);
        if (!m) continue;
        found++;
        console.log(`OVERCLAIM  "${m[0]}" — ${r.why}\n      ${path.relative(ROOT, file).replace(/\\/g, '/')}:${line}`);
      }
    }
  };
  for (const f of sources) check(f, textsInSource(f));
  for (const f of plain) check(f, textsInPlainFile(f));

  console.log(`${found ? 'FAIL' : 'PASS'}  ${BANNED.length} banned phrases, ${sources.length + plain.length} files, ${found} found`);
  process.exitCode = found ? 1 : 0;
}

main();
