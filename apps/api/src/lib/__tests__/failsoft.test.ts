/**
 * Fail-soft building blocks for POST /routes/suggest (no DB / Redis / network):
 * plan queue, settled mapping with a deadline, transient-error retry,
 * provider body parsing, and the 5xx error log.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/logger', () => ({ mapsLogger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { isTransientDbError, mapSettledWithin, retryTransient } from '@/lib/concurrency';
import { createErrorLog, sanitiseMessage } from '@/lib/error-log';
import { PlanQueue, QueueAbortedError, QueueFullError } from '@/lib/plan-queue';
import { googleToCandidate, tripToCandidate } from '@/lib/routing';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise((r) => setImmediate(r));

describe('PlanQueue', () => {
  test('runs at most `concurrency` jobs; the rest wait in order with their position', async () => {
    const q = new PlanQueue(2, 10);
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const started: number[] = [];
    const jobs = gates.map((g, i) => q.run(async (info) => { started.push(i); await g.promise; return info.positionAtArrival; }, { ticket: `t${i}` }));
    await tick();
    expect(started).toEqual([0, 1]);
    expect(q.status('t2')).toMatchObject({ state: 'waiting', position: 1 });
    expect(q.status('t3')).toMatchObject({ state: 'waiting', position: 2 });
    expect(q.status('t0')).toMatchObject({ state: 'planning', planning: 2, waiting: 2 });
    expect(q.status('nope')).toMatchObject({ state: 'unknown' });

    gates[0].resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    // A newcomer arriving right after a hand-off must queue behind t3, not jump ahead.
    const late = q.run(async () => 'late', { ticket: 'late' });
    expect(q.status('late')).toMatchObject({ state: 'waiting', position: 2 });

    gates.slice(1).forEach((g) => g.resolve());
    expect(await Promise.all(jobs)).toEqual([0, 0, 1, 2]);
    expect(await late).toBe('late');
    expect(q.planning).toBe(0);
    expect(q.waiting).toBe(0);
  });

  test('full queue → QueueFullError; an aborted waiter is removed and never runs', async () => {
    const q = new PlanQueue(1, 1);
    const gate = deferred();
    const first = q.run(() => gate.promise);
    const ac = new AbortController();
    const ran = jest.fn();
    const waiting = q.run(async () => { ran(); }, { signal: ac.signal, ticket: 'w' });
    await expect(q.run(async () => undefined)).rejects.toBeInstanceOf(QueueFullError);

    ac.abort();
    await expect(waiting).rejects.toBeInstanceOf(QueueAbortedError);
    expect(q.status('w').state).toBe('unknown');
    gate.resolve();
    await first;
    expect(ran).not.toHaveBeenCalled();
    expect(q.planning).toBe(0);
  });

  test('a job that throws frees its slot', async () => {
    const q = new PlanQueue(1, 5);
    await expect(q.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(q.run(async () => 'next')).resolves.toBe('next');
  });
});

describe('mapSettledWithin', () => {
  test('one failing item does not abort the others', async () => {
    const onError = jest.fn();
    const run = await mapSettledWithin([1, 2, 3, 4], 2, async (n) => {
      if (n === 2) throw new Error('bad sample');
      return n * 10;
    }, { deadlineMs: 1000, onError });
    expect(run.results).toEqual([10, undefined, 30, 40]);
    expect(run.failed).toBe(1);
    expect(run.timedOut).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test('deadline returns what finished so far', async () => {
    const started = Date.now();
    const run = await mapSettledWithin([1, 2, 3, 4, 5], 2, (n) =>
      n <= 2 ? Promise.resolve(n) : new Promise<number>(() => undefined),   // 3.. never settle
    { deadlineMs: 50 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(run.timedOut).toBe(true);
    expect(run.results.slice(0, 2)).toEqual([1, 2]);
    expect(run.unfinished).toBe(3);
    expect(run.failed).toBe(0);
  });
});

describe('isTransientDbError / retryTransient', () => {
  test('recognises pool wait timeouts and statement timeouts, not bugs', () => {
    expect(isTransientDbError(new Error('timeout exceeded when trying to connect'))).toBe(true);
    expect(isTransientDbError(new Error('Connection terminated due to connection timeout'))).toBe(true);
    expect(isTransientDbError(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))).toBe(true);
    expect(isTransientDbError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isTransientDbError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
    expect(isTransientDbError(Object.assign(new Error('syntax'), { code: '42601' }))).toBe(false);
  });

  test('retries transient failures up to the number of delays, rethrows a permanent one at once', async () => {
    const pool = () => new Error('timeout exceeded when trying to connect');
    const flaky = jest.fn().mockRejectedValueOnce(pool()).mockRejectedValueOnce(pool()).mockResolvedValueOnce('ok');
    await expect(retryTransient(flaky, isTransientDbError, [1, 1])).resolves.toBe('ok');
    expect(flaky).toHaveBeenCalledTimes(3);

    const down = jest.fn().mockRejectedValue(pool());
    await expect(retryTransient(down, isTransientDbError, [1, 1])).rejects.toThrow('timeout exceeded');
    expect(down).toHaveBeenCalledTimes(3);

    const broken = jest.fn().mockRejectedValue(new TypeError('bug'));
    await expect(retryTransient(broken, isTransientDbError, [1, 1])).rejects.toThrow('bug');
    expect(broken).toHaveBeenCalledTimes(1);
  });
});

describe('provider body parsing', () => {
  // Google's documented example polyline (3 points), valid at any precision.
  const GOOD = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

  test('Valhalla trip: valid → candidate; missing or malformed parts → null', () => {
    expect(tripToCandidate({ summary: { length: 2.5, time: 1800 }, legs: [{ shape: GOOD }] }))
      .toMatchObject({ distanceM: 2500, durationS: 1800 });
    expect(tripToCandidate(undefined)).toBeNull();
    expect(tripToCandidate({ summary: { length: 2.5, time: 1800 } })).toBeNull();                       // no legs
    expect(tripToCandidate({ legs: [{ shape: GOOD }] })).toBeNull();                                      // no summary
    expect(tripToCandidate({ summary: { length: 'x', time: 1 }, legs: [{ shape: GOOD }] })).toBeNull();  // bad number
    expect(tripToCandidate({ summary: { length: 1, time: 1 }, legs: [{ shape: GOOD.slice(0, 7) }] })).toBeNull();   // truncated polyline
    expect(tripToCandidate({ summary: { length: 1, time: 1 }, legs: [{}] })).toBeNull();
  });

  test('Google route: valid → candidate; malformed → null', () => {
    expect(googleToCandidate({ distanceMeters: 900, duration: '165s', polyline: { encodedPolyline: GOOD } }))
      .toMatchObject({ distanceM: 900, durationS: 165 });
    expect(googleToCandidate({ distanceMeters: 900, duration: '165s' })).toBeNull();
    expect(googleToCandidate({ distanceMeters: 900, polyline: { encodedPolyline: GOOD } })).toBeNull();
    expect(googleToCandidate(null)).toBeNull();
  });
});

describe('error log (apps/api/logs/error.log)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-errlog-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('writes one JSON line with correlation id and stack frames, never the message header or input', () => {
    const log = createErrorLog({ dir });
    const err = Object.assign(new Error('invalid input syntax for type uuid: "+919812345678"'), { code: '22P02' });
    log.write({ correlationId: 'cid-9', method: 'POST', route: '/api/v1/routes/suggest', status: 500, code: 'SERVER_ERROR', err });
    const lines = fs.readFileSync(log.file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]);
    expect(entry).toMatchObject({ correlation_id: 'cid-9', route: '/api/v1/routes/suggest', status: 500, error_code: '22P02', error_name: 'Error' });
    expect(entry.stack.length).toBeGreaterThan(0);
    expect(entry.stack.every((l: string) => l.startsWith('at '))).toBe(true);
    expect(lines[0]).not.toContain('919812345678');
    expect(entry.message).toBe('invalid input syntax for type uuid: "…"');
  });

  test('writes the cause behind a typed error (e.g. the DB error behind a 503)', () => {
    const log = createErrorLog({ dir });
    const cause = new Error('Connection terminated due to connection timeout');
    const err = Object.assign(new Error('Safety scores could not be computed'), { cause });
    log.write({ correlationId: 'c', method: 'POST', route: '/r', status: 503, code: 'SCORING_UNAVAILABLE', err });
    const entry = JSON.parse(fs.readFileSync(log.file, 'utf8'));
    expect(entry.cause).toMatchObject({ error_name: 'Error', message: 'Connection terminated due to connection timeout' });
    expect(entry.cause.stack.length).toBeGreaterThan(0);
  });

  test('keeps library messages readable and strips keys and phone numbers', () => {
    expect(sanitiseMessage('timeout exceeded when trying to connect')).toBe('timeout exceeded when trying to connect');
    expect(sanitiseMessage('bad key=AIzaSyA1234567890abcdefghijklmnopqrstuv')).not.toMatch(/AIza[0-9A-Za-z_-]{10}/);
    expect(sanitiseMessage('call +91 98123 45678 now')).toBe('call #… now');
  });

  test('rotates when the file would pass maxBytes, keeping `keep` old files', () => {
    const log = createErrorLog({ dir, maxBytes: 600, keep: 2 });
    for (let i = 0; i < 12; i++) {
      const err = new Error('e');
      err.stack = 'Error: e\n    at handler (src/x.ts:1:1)';   // ~250-byte lines
      log.write({ correlationId: `c${i}`, method: 'GET', route: '/r', status: 503, code: 'X', err });
    }
    expect(fs.existsSync(log.file)).toBe(true);
    expect(fs.existsSync(`${log.file}.1`)).toBe(true);
    expect(fs.existsSync(`${log.file}.2`)).toBe(true);
    expect(fs.existsSync(`${log.file}.3`)).toBe(false);
    expect(fs.statSync(log.file).size).toBeLessThanOrEqual(600);
  });
});
