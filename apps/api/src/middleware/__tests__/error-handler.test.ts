/**
 * Global error handler: what reaches the client per NODE_ENV.
 * No DB/Redis needed (the 5xx logger is mocked).
 */
import type { NextFunction, Request, Response } from 'express';

jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }));

import { ApiError } from '@/lib/errors';
import { createErrorHandler } from '@/middleware/error-handler';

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
});
