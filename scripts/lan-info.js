#!/usr/bin/env node
/**
 * SafePune — how to open the app from a phone or another laptop
 *
 *   npm run lan:info
 *
 * Prints this computer's private IPv4 addresses, the URL to open, and the
 * PowerShell commands for the Windows Firewall. Changes nothing itself.
 */

'use strict';

const dgram = require('dgram');
const os = require('os');
const { execFileSync } = require('child_process');

const RULE = 'SafePune dev (LAN)';
const PRIVATE = /^(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/;

/** The address used for outgoing traffic: the Wi-Fi / LAN one, not a virtual adapter. Sends no packet. */
function primaryAddress() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (a) => { s.close(); resolve(a); };
    s.once('error', () => done(null));
    s.connect(53, '192.0.2.1', () => done(s.address().address));
  });
}

/** [{ name, address, primary }], the primary address first. */
async function lanAddresses() {
  const primary = await primaryAddress();
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).map((i) => ({ name, ...i })))
    .filter((i) => (i.family === 'IPv4' || i.family === 4) && !i.internal && PRIVATE.test(i.address))
    .map(({ name, address }) => ({ name, address, primary: address === primary }))
    .sort((a, b) => b.primary - a.primary);
}

/** Windows network category of an adapter (Public / Private / …), or null. */
function networkCategory(alias) {
  if (process.platform !== 'win32') return null;
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command',
      '(Get-NetConnectionProfile -InterfaceAlias $env:SP_ALIAS -ErrorAction Stop).NetworkCategory'],
    { env: { ...process.env, SP_ALIAS: alias }, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
  } catch { return null; }
}

async function main() {
  const list = await lanAddresses();
  if (!list.length) {
    console.log('No private IPv4 address found: connect this computer to the Wi-Fi first.');
    process.exitCode = 1;
    return;
  }
  const best = list[0];
  console.log('Addresses of this computer:');
  for (const a of list) console.log(`  ${a.address.padEnd(16)} ${a.name}${a.primary ? '   <- use this one' : '   (probably a virtual adapter)'}`);
  console.log(`
On the phone or other laptop (same Wi-Fi), with \`npm run dev:lan\` running here, open:

  http://${best.address}:3000

Windows Firewall: run these yourself, in PowerShell as administrator.

  Allow ports 3000 and 5000 on Private networks only:
    New-NetFirewallRule -DisplayName "${RULE}" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000,5000 -Profile Private -RemoteAddress LocalSubnet

  Remove the rule afterwards:
    Remove-NetFirewallRule -DisplayName "${RULE}"`);

  const category = networkCategory(best.name);
  if (category === 'Public') {
    console.log(`
NOTE: Windows treats "${best.name}" as a PUBLIC network, so the rule above has no effect yet.
  Only if this is your own trusted Wi-Fi, mark it as Private:
    Set-NetConnectionProfile -InterfaceAlias "${best.name}" -NetworkCategory Private
  Undo it afterwards:
    Set-NetConnectionProfile -InterfaceAlias "${best.name}" -NetworkCategory Public`);
  }
  console.log(`
Over plain http:// the browser blocks GPS on the phone, so an SOS can't be sent from it
without the workaround in README.md, "Open it from a phone".`);
}

module.exports = { lanAddresses };

if (require.main === module) main().catch((err) => { console.error('lan:info failed:', err.message); process.exitCode = 1; });
