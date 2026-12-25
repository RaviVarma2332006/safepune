#!/usr/bin/env node
/**
 * SafePune — hard-coded colour check
 * ==================================
 *   npm run check:colors     offline; part of `npm run check`
 *
 * Every colour of the web app is a token with a dark and a light value in
 * apps/web/app/globals.css. A hex value, an rgb() with numbers or a class from
 * Tailwind's own palette looks right in one theme and wrong in the other, so
 * this check fails on them. Comments are skipped.
 *
 * It also checks that both themes define the same tokens and that
 * tailwind.config.js lists only tokens that exist.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const WEB = path.resolve(__dirname, '..', 'apps', 'web');

/** Colours that are the same in both themes on purpose. */
const ALLOWED = [
  { file: 'lib/map-style.ts',             re: /#[0-9A-F]{6}/i,  why: 'map palettes, one per theme' },
  { file: 'lib/theme-script.ts',          re: /THEME_COLOR/,    why: 'browser UI colour, one per theme' },
  { file: 'lib/theme.ts',                 re: /'score-[a-z-]+'/, why: 'score colours as the API sends them' },
  { file: 'app/(auth)/heatmap/page.tsx',  re: /^\s*\[\d\.\d\d, '#|addColorStop\(/, why: 'heat ramp and its alpha stamp' },
  { file: 'app/login/page.tsx',           re: /<path fill="#/,  why: 'Google logo' },
  { file: 'app/(auth)/routes/page.tsx',   re: /fill="#fff">\$\{letter\}/, why: 'white letter on a filled pin' },
];

const PALETTE = 'white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const UTILITY = 'bg|text|border(?:-[trblxy])?|ring|ring-offset|outline|divide|placeholder|caret|accent|shadow|from|via|to|fill|stroke|decoration';
const RULES = [
  { re: /(?<![&\w])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i, what: 'hex colour' },
  { re: /\b(?:rgb|hsl)a?\(\s*\d/i, what: 'rgb()/hsl() with numbers' },
  { re: new RegExp(`(?<![\\w-])(?:${UTILITY})-(?:${PALETTE})(?:-\\d{2,3})?(?![\\w-])`), what: "Tailwind's own palette" },
];

function sourceFiles(dir) {
  return fs.readdirSync(path.join(WEB, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? sourceFiles(rel) : /\.(tsx?|css)$/.test(e.name) ? [rel] : [];
  });
}

/** Blanks comments but keeps the line numbers. A // after a colon is a URL. */
const withoutComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:"'`])\/\/[^\n]*/g, '$1');

const problems = [];

for (const file of ['app', 'components', 'features', 'hooks', 'lib', 'stores'].filter((d) => fs.existsSync(path.join(WEB, d))).flatMap(sourceFiles)) {
  if (file === 'lib/utils.ts') continue;   // generic colour helpers with example values; no page uses them
  const lines = withoutComments(fs.readFileSync(path.join(WEB, file), 'utf8')).split('\n');
  lines.forEach((line, i) => {
    if (ALLOWED.some((a) => a.file === file && a.re.test(line))) return;
    for (const { re, what } of RULES) {
      const m = re.exec(line);
      if (m) problems.push(`${file}:${i + 1}  ${what}: ${m[0]}`);
    }
  });
}

const css = withoutComments(fs.readFileSync(path.join(WEB, 'app/globals.css'), 'utf8'));
const tokensIn = (block) => new Set([...block.matchAll(/--([\w-]+):\s*\d+ \d+ \d+;/g)].map((m) => m[1]));
const dark  = tokensIn(/:root \{\s*color-scheme: dark;[\s\S]*?\n\}/.exec(css)?.[0] ?? '');
const light = tokensIn(/:root\[data-theme='light'\] \{[\s\S]*?\n\}/.exec(css)?.[0] ?? '');
if (dark.size === 0) problems.push('app/globals.css: no colour tokens found');
for (const t of dark)  if (!light.has(t)) problems.push(`app/globals.css: --${t} has no light value`);
for (const t of light) if (!dark.has(t))  problems.push(`app/globals.css: --${t} has no dark value`);
const { theme } = require(path.join(WEB, 'tailwind.config.js'));
for (const t of Object.keys(theme.extend.colors)) if (!dark.has(t)) problems.push(`tailwind.config.js: --${t} is not defined in app/globals.css`);

if (problems.length > 0) {
  console.error(`Hard-coded colours (${problems.length}). Use a token: see app/globals.css and lib/theme.ts.\n`);
  problems.forEach((p) => console.error(`  ${p}`));
  process.exit(1);
}
console.log(`check:colors OK: ${dark.size} colour tokens, each with a dark and a light value; no hard-coded colours.`);
