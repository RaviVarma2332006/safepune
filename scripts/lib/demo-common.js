/**
 * SafePune — helpers shared by scripts/demo-reset.js and scripts/demo-warm.js.
 *   readEnv()                    apps/api/.env, then process.env (which wins)
 *   redisCommand(url, args)      one command over RESP/TCP, no dependency;
 *                                single-line replies only (+OK, :<int>, -ERR)
 *   refuseInProduction(env, who) true (and an error message) when NODE_ENV=production
 */

'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const ENV_FILE = path.join(ROOT, 'apps', 'api', '.env');

function readEnv() {
  const env = {};
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return { ...env, ...process.env };
}

function redisCommand(url, args) {
  return new Promise((resolve, reject) => {
    const u = new URL(url || 'redis://localhost:6379');
    const sock = net.createConnection({ host: u.hostname, port: Number(u.port || 6379) });
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('Redis timeout')); }, 5000);
    const encode = (parts) => `*${parts.length}\r\n${parts.map((p) => `$${Buffer.byteLength(String(p))}\r\n${p}\r\n`).join('')}`;
    let buf = '';
    const pending = u.password ? 2 : 1;
    sock.on('connect', () => {
      if (u.password) sock.write(encode(['AUTH', decodeURIComponent(u.password)]));
      sock.write(encode(args));
    });
    sock.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\r\n').filter(Boolean);
      if (lines.length < pending) return;
      clearTimeout(timer);
      sock.end();
      const last = lines[pending - 1];
      if (last.startsWith('-')) reject(new Error(last.slice(1)));
      else resolve(last.startsWith(':') ? Number(last.slice(1)) : last.slice(1));
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function refuseInProduction(env, who) {
  if (env.NODE_ENV !== 'production') return false;
  console.error(`${who}: refusing to run with NODE_ENV=production.`);
  return true;
}

module.exports = { ROOT, ENV_FILE, readEnv, redisCommand, refuseInProduction };
