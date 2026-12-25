// Self-check for lib/report-payload.ts. Run: npm run check:report -w safepune-web
// Node >= 22.18 / 24 loads the .ts modules directly (type stripping), no build step.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { buildReportPayload } = await import(new URL('../lib/report-payload.ts', import.meta.url).href);
const { snakeizeKeys } = await import(new URL('../lib/case.ts', import.meta.url).href);

const form = {
  type: 'harassment', severity: 3, desc: '  [TEST] text  ', when: '2026-12-25T10:30', anonymous: false,
  place: { lat: 18.52, lng: 73.85, name: 'FC Road' },
};
/** The body as api-client puts it on the wire. */
const wire = (over) => snakeizeKeys(buildReportPayload({ ...form, ...over }));

test('is_anonymous on the wire is the state of the switch, as a boolean', () => {
  assert.strictEqual(wire({ anonymous: true }).is_anonymous, true);
  assert.strictEqual(wire({ anonymous: false }).is_anonymous, false);
});

test('the switch changes nothing else in the body', () => {
  const { is_anonymous: _on, ...on } = wire({ anonymous: true });
  const { is_anonymous: _off, ...off } = wire({ anonymous: false });
  assert.deepEqual(on, off);
  assert.deepEqual(off, {
    report_type: 'harassment', severity: 3, description: '[TEST] text', lat: 18.52, lng: 73.85,
    occurred_at: new Date('2026-12-25T10:30').toISOString(), location_text: 'FC Road',
  });
});

test('empty description and unnamed place become null; long names are cut to 200', () => {
  const body = wire({ desc: '   ', place: { ...form.place, name: null } });
  assert.equal(body.description, null);
  assert.equal(body.location_text, null);
  assert.equal(wire({ place: { ...form.place, name: 'x'.repeat(250) } }).location_text.length, 200);
});
