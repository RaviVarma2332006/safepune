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

// ── lib/report-place.ts ──────────────────────────────────────────────────────

const { fallbackName, makePlace, placeFromParams, placeToQuery, coordsText } =
  await import(new URL('../lib/report-place.ts', import.meta.url).href);
const fromUrl = (q) => placeFromParams(new URLSearchParams(q));

test('card, URL and body hold the same rounded point', () => {
  const place = makePlace(18.520431234567, 73.856743987654, 'FC Road', 'search');
  const body = wire({ place });
  assert.equal(coordsText(place), '18.52043, 73.85674');
  assert.deepEqual([body.lat, body.lng, body.location_text], [18.52043, 73.85674, 'FC Road']);
  assert.deepEqual(fromUrl(placeToQuery(place)), { kind: 'ok', place });
});

test('URL names: location or locationName; stand-ins are not names', () => {
  assert.equal(fromUrl('lat=18.52&lng=73.85&location=FC%20Road').place.name, 'FC Road');
  assert.equal(fromUrl('lat=18.52&lng=73.85&locationName=FC%20Road').place.name, 'FC Road');
  const current = fromUrl('lat=18.52&lng=73.85&location=Current%20location').place;
  assert.equal(current.name, null);
  assert.equal(fallbackName(current), 'Current location (18.52000, 73.85000)');
  assert.equal(fromUrl('lat=18.52&lng=73.85&location=18.5200%2C%2073.8500').place.name, null);
});

test('outside Pune is refused; missing or broken coordinates are no place', () => {
  assert.equal(makePlace(18.574, 73.9947, null, 'gps'), null);
  assert.equal(fromUrl('lat=18.5740&lng=73.9947&location=Current%20location').kind, 'outside');
  assert.equal(fromUrl('').kind, 'none');
  assert.equal(fromUrl('lat=18.52').kind, 'none');
  assert.equal(fromUrl('lat=abc&lng=73.85').kind, 'none');
});
