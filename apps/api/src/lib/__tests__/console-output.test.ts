/** The development console: OTP boxes and the one-line request log. */
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';

import { formatConsoleBox, printConsoleBox } from '@/lib/console-box';
import { createCompactHttpLogger } from '@/lib/http-log';

const otp = { title: 'SMS (x)', fields: ['To: 1'], text: 'Your SafePune verification code is 300716. Valid for 10 minutes. Do not share this code with anyone.' };
const sos = { title: 'SMS (x)', fields: ['To: 1'], text: 'SOS: https://maps.google.com/?q=18.520412,73.856712 code 123456' };

describe('console box', () => {
  test('a one-time code gets the banner and its own line', () => {
    const box = formatConsoleBox(otp, false);
    expect(box).toContain('>>> OTP CODE <<<');
    expect(box).toContain('3 0 0 7 1 6');
    expect(box).toContain('300716');
  });

  test('an SOS message with six-digit coordinates is not shown as a code', () => {
    const box = formatConsoleBox(sos, false);
    expect(box).not.toContain('OTP CODE');
    expect(box).toContain('>>> MESSAGE <<<');
  });

  test('all lines have the same width, and each is coloured and reset', () => {
    expect(new Set(formatConsoleBox(otp, false).split('\n').map((l) => l.length)).size).toBe(1);
    for (const line of formatConsoleBox(otp, true).split('\n')) expect(line).toMatch(/^\x1b\[[\d;]+m.*\x1b\[0m$/);
  });

  test('the box is written in one call, so nothing can be printed inside it', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    printConsoleBox(otp);
    const calls = log.mock.calls.length;
    log.mockRestore();
    expect(calls).toBe(1);
  });
});

describe('one-line request log', () => {
  const run = (url: string, statusCode: number, writableFinished = true) => {
    const log  = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const next = jest.fn();
    const res  = Object.assign(new EventEmitter(), { statusCode, writableFinished, getHeader: () => 'abc-1' });
    createCompactHttpLogger(log, (r) => r.url === '/health')(
      { method: 'GET', url } as IncomingMessage, res as unknown as ServerResponse, next);
    res.emit('close');
    expect(next).toHaveBeenCalledTimes(1);
    return log;
  };

  test('method, path without the query, status, time and correlation id', () => {
    const log = run('/api/v1/scores?lat=18.52&lng=73.85', 200);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls[0][0]).toMatch(/^GET \/api\/v1\/scores 200 \d+ms cid=abc-1$/);
  });

  test('4xx is a warning, 5xx an error, health checks are silent', () => {
    expect(run('/x', 404).warn).toHaveBeenCalledTimes(1);
    expect(run('/x', 503).error).toHaveBeenCalledTimes(1);
    expect(run('/health', 200).info).not.toHaveBeenCalled();
  });

  test('says so when the client went away first', () => {
    expect(run('/x', 200, false).info.mock.calls[0][0]).toContain('client closed the connection');
  });
});
