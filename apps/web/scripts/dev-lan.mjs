/** `next dev` on the address chosen by scripts/dev-lan.js (default: every address). */
import { createRequire } from 'node:module';

process.argv.push('dev', '--hostname', process.env.WEB_HOST || '0.0.0.0');
createRequire(import.meta.url)('next/dist/bin/next');
