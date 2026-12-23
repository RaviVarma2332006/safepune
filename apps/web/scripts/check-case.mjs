// Self-check for lib/case.ts. Run: node apps/web/scripts/check-case.mjs
// Node >= 22.18 / 24 loads the .ts module directly (type stripping), no build step.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { camelizeKeys, snakeizeKeys, snakeToCamelKey, camelToSnakeKey } =
  await import(new URL('../lib/case.ts', import.meta.url).href);

test('single keys', () => {
  assert.equal(snakeToCamelKey('full_name'), 'fullName');
  assert.equal(snakeToCamelKey('contacts_notified'), 'contactsNotified');
  assert.equal(snakeToCamelKey('fullName'), 'fullName');       // already camel: unchanged
  assert.equal(snakeToCamelKey('_id'), '_id');                 // leading underscore kept
  assert.equal(snakeToCamelKey('lat'), 'lat');
  assert.equal(camelToSnakeKey('fullName'), 'full_name');
  assert.equal(camelToSnakeKey('allDevices'), 'all_devices');
  assert.equal(camelToSnakeKey('location_id'), 'location_id'); // already snake: unchanged
});

test('nested objects and arrays, values untouched', () => {
  const wire = {
    access_token: 'eyJ.abc_def',            // value contains "_": must not change
    expires_in: 900,
    user: { fullName: 'Ananya Nair', is_verified: true, last_active_at: null },
    routes: [
      { avg_score: 71.5, way_points: [{ lat: 18.52, lng: 73.85, recorded_at: '2026-12-23T08:00:00.000Z' }] },
      [ { nested_in_array: 1 } ],
    ],
    tags: ['snake_value', 'x'],
    empty_list: [],
    nothing: null,
  };
  assert.deepEqual(camelizeKeys(wire), {
    accessToken: 'eyJ.abc_def',
    expiresIn: 900,
    user: { fullName: 'Ananya Nair', isVerified: true, lastActiveAt: null },
    routes: [
      { avgScore: 71.5, wayPoints: [{ lat: 18.52, lng: 73.85, recordedAt: '2026-12-23T08:00:00.000Z' }] },
      [ { nestedInArray: 1 } ],
    ],
    tags: ['snake_value', 'x'],
    emptyList: [],
    nothing: null,
  });
});

test('round trip camel -> snake -> camel and snake -> camel -> snake', () => {
  const camel = { triggerSource: 'button', lat: 18.5, contactsNotified: [{ contactId: 'a', notifiedAt: '2026-12-23T08:00:00Z' }], cancelledReason: null };
  assert.deepEqual(camelizeKeys(snakeizeKeys(camel)), camel);
  const snake = { trigger_source: 'button', contacts_notified: [{ contact_id: 'a' }], resolved_at: null };
  assert.deepEqual(snakeizeKeys(camelizeKeys(snake)), snake);
});

test('primitives, null, Date strings and non-plain objects pass through', () => {
  assert.equal(camelizeKeys(null), null);
  assert.equal(camelizeKeys(undefined), undefined);
  assert.equal(camelizeKeys('some_string'), 'some_string');
  assert.equal(camelizeKeys(42), 42);
  assert.equal(camelizeKeys('2026-12-23T08:00:00.000Z'), '2026-12-23T08:00:00.000Z');
  const date = new Date('2026-12-23T08:00:00Z');
  assert.equal(snakeizeKeys(date), date);                       // same instance, not walked
  const form = new FormData(); form.append('some_field', 'v');
  assert.equal(snakeizeKeys(form), form);
  const blob = new Blob(['x']);
  assert.equal(snakeizeKeys(blob), blob);
  const params = new URLSearchParams({ someKey: '1' });
  assert.equal(snakeizeKeys(params), params);
  // A Date nested inside a plain object is kept as a Date
  const out = snakeizeKeys({ occurredAt: date });
  assert.ok(out.occurred_at instanceof Date);
});

test('does not mutate its input', () => {
  const input = { full_name: 'x', inner_list: [{ a_b: 1 }] };
  const copy = structuredClone(input);
  camelizeKeys(input);
  assert.deepEqual(input, copy);
});
