/**
 * Global error handler: what reaches the client per NODE_ENV.
 * No DB/Redis needed (the 5xx logger is mocked).
 */
import type { NextFunction, Request, Response } from 'express';

jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }));

import { ApiError } from '@/lib/errors';
import { createErrorHandler, routeForLog } from '@/middleware/error-handler';

interface Sent { status: number; body: { success: boolean; error: Record<string, unknown> } }

function run(nodeEnv: string, err: Error): Sent {
  const out = {} as Sent;
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: Sent['body']) { out.body = body; return this; },
  } as unknown as Response;
  const req = { correlationId: 'cid-1', path: '/x' } as unknown as Request;
  createErrorHandler(nodeEnv)(err as Parameters<ReturnType<typeof createErrorHandler>>[0], req, res, (() => undefined) as NextFunction);
  return out;
}

/** Looks like a node-postgres error that quotes user input. */
function pgError(): Error {
  return Object.assign(new Error('invalid input syntax for type uuid: "+919812345678 secret"'), { code: '22P02', severity: 'ERROR' });
}

describe('createErrorHandler', () => {
  test('unexpected (DB) error in development: generic message, frames only, no user data', () => {
    const { status, body } = run('development', pgError());
    expect(status).toBe(500);
    expect(body.error.code).toBe('SERVER_ERROR');
    expect(body.error.message).toBe('An unexpected error occurred. Our team has been notified.');
    expect(typeof body.error.stack).toBe('string');
    expect(JSON.stringify(body)).not.toContain('919812345678');
    expect(JSON.stringify(body)).not.toContain('invalid input syntax');
    expect((body.error.stack as string).split('\n').every((l) => /^\s+at /.test(l))).toBe(true);
  });

  test.each(['production', 'test', 'staging'])('no stack outside development (%s)', (nodeEnv) => {
    expect(run(nodeEnv, pgError()).body.error.stack).toBeUndefined();
    expect(run(nodeEnv, new ApiError(503, 'ROUTING_UNAVAILABLE', 'down')).body.error.stack).toBeUndefined();
  });

  test('app errors keep their status, code and message', () => {
    const { status, body } = run('production', new ApiError(400, 'OUT_OF_BOUNDS', 'outside Pune'));
    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: 'OUT_OF_BOUNDS', message: 'outside Pune', correlationId: 'cid-1' });
  });

  test('a 5xx app error hides its message in production only', () => {
    expect(run('production', new ApiError(503, 'ROUTING_UNAVAILABLE', 'Valhalla down')).body.error.message)
      .toBe('An unexpected error occurred. Our team has been notified.');
    expect(run('development', new ApiError(503, 'ROUTING_UNAVAILABLE', 'Valhalla down')).body.error.message)
      .toBe('Valhalla down');
  });

  test('an axios error (has status + code) is treated as unexpected', () => {
    const axiosLike = Object.assign(new Error('Request failed with status code 403'), { status: 403, code: 'ERR_BAD_REQUEST', isAxiosError: true });
    const { status, body } = run('development', axiosLike);
    expect(status).toBe(500);
    expect(body.error.code).toBe('SERVER_ERROR');
  });

  test('a pool timeout is a typed 503 DATABASE_BUSY, not a generic 500', () => {
    for (const msg of ['timeout exceeded when trying to connect', 'Connection terminated due to connection timeout']) {
      const { status, body } = run('development', new Error(msg));
      expect(status).toBe(503);
      expect(body.error.code).toBe('DATABASE_BUSY');
      expect(body.error.message).toBe('SafePune is very busy right now. Please try again in a moment.');
    }
    expect(run('development', new TypeError('bug')).status).toBe(500);
  });

  test('routeForLog keeps route words and masks ids, tickets and query strings', () => {
    expect(routeForLog('/api/v1/routes/suggest?origin=Koregaon%20Park')).toBe('/api/v1/routes/suggest');
    expect(routeForLog('/api/v1/routes/queue/7d5f9de5-0a0b-422f-85bf-0ba0c93458b4')).toBe('/api/v1/routes/queue/:param');
    expect(routeForLog('/api/v1/users/+919812345678')).toBe('/api/v1/users/:param');
  });

  test('every 5xx goes to the error log with correlation id and route pattern; 4xx do not', () => {
    const sink = { file: 'mem', write: jest.fn() };
    const res = { status() { return this; }, json() { return this; } } as unknown as Response;
    const req = {
      correlationId: 'cid-5', method: 'POST', path: '/suggest', originalUrl: '/api/v1/routes/suggest?o=secret',
      baseUrl: '', route: { path: '/suggest' },
    } as unknown as Request;
    const handler = createErrorHandler('development', sink);
    const next = (() => undefined) as NextFunction;

    handler(pgError() as Parameters<typeof handler>[0], req, res, next);
    expect(sink.write).toHaveBeenCalledTimes(1);
    expect(sink.write.mock.calls[0][0]).toMatchObject({
      correlationId: 'cid-5', method: 'POST', route: '/api/v1/routes/suggest', status: 500, code: 'SERVER_ERROR',
    });

    handler(new ApiError(503, 'ROUTES_BUSY', 'busy') as Parameters<typeof handler>[0], req, res, next);
    expect(sink.write).toHaveBeenCalledTimes(2);

    handler(new ApiError(422, 'NO_ROUTE', 'no route') as Parameters<typeof handler>[0], req, res, next);
    handler(new ApiError(499, 'CLIENT_CLOSED_REQUEST', 'gone') as Parameters<typeof handler>[0], req, res, next);
    expect(sink.write).toHaveBeenCalledTimes(2);
  });
});
