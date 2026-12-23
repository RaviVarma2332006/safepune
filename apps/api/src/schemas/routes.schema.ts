/**
 * SafePune — POST /routes/suggest body.
 * origin / destination: "lat,lng" or free text (resolved by the server search).
 */

import { z } from 'zod';

import { ROUTE_MODES } from '@/lib/routing';

const place = (name: string) => z
  .string({ required_error: `${name} is required`, invalid_type_error: `${name} must be a string` })
  .trim()
  .min(2, `${name} must be at least 2 characters`)
  .max(200, `${name} must be at most 200 characters`);

export const SuggestRoutesSchema = z.object({
  origin:      place('origin'),
  destination: place('destination'),
  mode:        z.enum(ROUTE_MODES, { errorMap: () => ({ message: `mode must be one of ${ROUTE_MODES.join(', ')}` }) }).default('walking'),
  hour:        z.number().int().min(0).max(23).optional(),
  /** Client-chosen id for GET /routes/queue/:ticket while this request waits. */
  ticket:      z.string().uuid('ticket must be a UUID').optional(),
}).strict();

export type SuggestRoutesBody = z.infer<typeof SuggestRoutesSchema>;

export const QueueTicketParamsSchema = z.object({
  ticket: z.string().uuid('ticket must be a UUID'),
}).strict();
