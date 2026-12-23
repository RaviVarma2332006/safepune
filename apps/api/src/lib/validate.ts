/**
 * SafePune — Zod at the boundary
 * ===============================
 * parseOrThrow(schema, req.query) → typed data, or a 400 VALIDATION_ERROR
 * ApiError with a per-field `fields` map (rendered by the global handler).
 */

import { ZodError, ZodTypeAny, z } from 'zod';
import { badRequest } from '@/lib/errors';

export function zodFields(error: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(query)';
    fields[path] ??= issue.message;
  }
  return fields;
}

export function parseOrThrow<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw badRequest('VALIDATION_ERROR', 'Request validation failed', zodFields(result.error));
  }
  return result.data;
}
