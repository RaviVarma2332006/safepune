#!/usr/bin/env node
/**
 * SafePune — database runner (Node + pg only)
 *
 *   node scripts/db-reset.js reset    drop + recreate the public schema, then migrate + seed
 *   node scripts/db-reset.js migrate  apply pending migrations   (database/migrations/*.sql)
 *   node scripts/db-reset.js seed     apply pending seeds        (database/seeds/*.sql)
 *
 * - DATABASE_URL is read from apps/api/.env (an already-set environment variable wins).
 * - Files run in filename order, each inside its own transaction, and are recorded in
 *   public.schema_runs so `migrate` / `seed` skip files that were already applied.
 * - Stops at the first failing file and prints the file, the SQL line and Postgres' message.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, 'apps', 'api', '.env');
const DIRS = {
  migration: path.join(ROOT, 'database', 'migrations'),
  seed: path.join(ROOT, 'database', 'seeds'),
};

// ── helpers ──────────────────────────────────────────────────────────────────

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (!fs.existsSync(ENV_FILE)) {
    fail(`DATABASE_URL is not set and ${path.relative(ROOT, ENV_FILE)} does not exist.\n` +
         '  Copy apps/api/.env.example to apps/api/.env first.');
  }
  for (const raw of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)\s*$/);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2');
  }
  fail(`DATABASE_URL not found in ${path.relative(ROOT, ENV_FILE)}.`);
}

/** Database URL with the password masked, safe to print. */
function redact(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '(unparseable DATABASE_URL)';
  }
}

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function sqlFiles(kind) {
  const dir = DIRS[kind];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
}

/** Turn a 1-based character offset into "line N" plus the offending source line. */
function locate(sql, position) {
  const offset = Number(position);
  if (!offset) return null;
  const before = sql.slice(0, offset - 1);
  const line = before.split('\n').length;
  const text = sql.split('\n')[line - 1] ?? '';
  return { line, text: text.trim() };
}

function describeError(err, file, sql) {
  const lines = [`${file} failed: ${err.message}`];
  const at = locate(sql, err.position);
  if (at) lines.push(`  at line ${at.line}: ${at.text}`);
  if (err.detail) lines.push(`  detail: ${err.detail}`);
  if (err.hint) lines.push(`  hint:   ${err.hint}`);
  if (err.where) lines.push(`  where:  ${err.where.split('\n')[0]}`);
  if (err.table || err.column || err.constraint) {
    lines.push(`  object: ${[err.table, err.column, err.constraint].filter(Boolean).join(' / ')}`);
  }
  if (err.code) lines.push(`  sqlstate: ${err.code}`);
  return lines.join('\n');
}

/**
 * Connect, retrying for a few seconds: on a fresh docker volume the postgres
 * image restarts once after its init scripts, refusing connections briefly.
 */
async function connectWithRetry(url, attempts = 15, delayMs = 1000) {
  for (let i = 1; ; i++) {
    const client = new Client({ connectionString: url });
    // Seeds print NOTICEs (e.g. "type already exists — skipping"); keep them quiet.
    client.on('notice', () => {});
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => {});
      if (i >= attempts) {
        fail(`Cannot connect to the database: ${err.message}\n` +
             '  Is it running? Try: docker compose up -d --wait');
      }
      if (i === 1) console.log(`• Waiting for the database (${err.message})…`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

// ── steps ────────────────────────────────────────────────────────────────────

async function resetSchema(client) {
  console.log('• Dropping and recreating schema "public"');
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.query('GRANT ALL ON SCHEMA public TO public');
  await client.query('COMMENT ON SCHEMA public IS \'standard public schema\'');
}

async function ensureRunsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_runs (
      kind        TEXT        NOT NULL CHECK (kind IN ('migration', 'seed')),
      filename    TEXT        NOT NULL,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (kind, filename)
    )`);
}

async function runKind(client, kind) {
  await ensureRunsTable(client);
  const done = new Set(
    (await client.query('SELECT filename FROM public.schema_runs WHERE kind = $1', [kind]))
      .rows.map((r) => r.filename),
  );
  const files = sqlFiles(kind);
  const pending = files.filter((f) => !done.has(f));
  console.log(`• ${kind}s: ${files.length} file(s), ${pending.length} pending`);

  for (const file of pending) {
    const rel = path.relative(ROOT, path.join(DIRS[kind], file)).replace(/\\/g, '/');
    const sql = fs.readFileSync(path.join(DIRS[kind], file), 'utf8');
    const started = Date.now();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO public.schema_runs (kind, filename) VALUES ($1, $2)',
        [kind, file],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      fail(describeError(err, rel, sql) + '\n  (this file was rolled back; nothing after it ran)');
    }
    console.log(`  ✔ ${rel}  (${Date.now() - started} ms)`);
  }
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const command = process.argv[2];
  if (!['reset', 'migrate', 'seed'].includes(command)) {
    fail('Usage: node scripts/db-reset.js <reset|migrate|seed>');
  }

  const url = loadDatabaseUrl();
  console.log(`• Database: ${redact(url)}`);
  const client = await connectWithRetry(url);

  try {
    if (command === 'reset') await resetSchema(client);
    if (command === 'reset' || command === 'migrate') await runKind(client, 'migration');
    if (command === 'reset' || command === 'seed') await runKind(client, 'seed');
    console.log(`\n✔ db:${command} complete\n`);
  } finally {
    await client.end();
  }
}

main().catch((err) => fail(err.stack || String(err)));
