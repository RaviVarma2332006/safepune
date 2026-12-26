#!/usr/bin/env node
/**
 * SafePune — dev servers for other devices on the same network
 *
 *   npm run dev:lan                          listen on every address (0.0.0.0)
 *   npm run dev:lan -- --host 192.168.1.20   listen on one address only
 *
 * The same as `npm run dev` plus: both servers listen on the address above, and
 * the API accepts the web app on private addresses (ALLOW_LAN_ORIGINS=true).
 * Development only. Stop `npm run dev` first: both use ports 3000 and 5000.
 */

'use strict';

const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const { readEnv, refuseInProduction } = require('./lib/demo-common');
const { lanAddresses } = require('./lan-info');

/**
 * Does a server answer on this port? Binding it is no proof: Windows allows
 * 0.0.0.0 next to a server on [::] (plain `next dev`), and then either may answer.
 */
const answers = (port, host) => new Promise((resolve) => {
  const s = net.connect({ port, host, timeout: 2000 });
  const done = (yes) => { s.destroy(); resolve(yes); };
  s.once('connect', () => done(true)).once('timeout', () => done(false)).once('error', () => done(false));
});

async function main() {
  const env = readEnv();
  if (refuseInProduction(env, 'dev:lan')) { process.exitCode = 1; return; }

  const at = process.argv.indexOf('--host');
  const host = at === -1 ? '0.0.0.0' : process.argv[at + 1];
  if (!net.isIPv4(host ?? '')) throw new Error('--host needs an IPv4 address, e.g. --host 192.168.1.20');

  for (const port of [3000, Number(env.PORT || 5000)]) {
    const hosts = host === '0.0.0.0' ? ['127.0.0.1', '::1'] : [host];
    if ((await Promise.all(hosts.map((h) => answers(port, h)))).includes(true)) {
      throw new Error(`port ${port} is already in use. Stop the running dev server (Ctrl+C in its terminal), then try again.`);
    }
  }

  const list = await lanAddresses();
  const address = host === '0.0.0.0' ? list[0]?.address : host;
  console.log(`\nOn a phone or laptop on the same Wi-Fi, open:  http://${address ?? '<this computer>'}:3000`);
  console.log('Blocked by the firewall, or the wrong address?  npm run lan:info');
  if (env.PHONE_OTP_MODE === 'demo') {
    console.log('WARNING: demo login is on. Everyone on this network can sign in to the demo accounts with the fixed code.');
  }
  console.log('');

  const turbo = path.join(path.dirname(require.resolve('turbo/package.json')), 'bin', 'turbo');
  const child = spawn(process.execPath, [turbo, 'dev:lan'], {
    stdio: 'inherit',
    env: { ...process.env, ALLOW_LAN_ORIGINS: 'true', API_HOST: host, WEB_HOST: host },
  });
  child.on('exit', (code) => { process.exitCode = code ?? 1; });
  // Ctrl+C reaches turbo as well: wait for it instead of leaving it behind.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
}

main().catch((err) => { console.error(`dev:lan: ${err.message}`); process.exitCode = 1; });
