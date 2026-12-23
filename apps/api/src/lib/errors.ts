/**
 * SafePune — HTTP error type
 * ===========================
 * Throw an ApiError anywhere below a controller; express-async-errors hands
 * it to the global error handler in app.ts, which writes the standard
 * envelope { success: false, error: { code, message, fields?, correlationId } }
 * using `status`, `code` and `fields` — the same contract the auth and users
 * error classes already follow.
 */

export class ApiError extends Error {
  public readonly status: number;
  public readonly code:   string;
  /** Per-field messages for VALIDATION_ERROR (wire / snake_case field names). */
  public readonly fields?: Record<string, string>;

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name   = 'ApiError';
    this.status = status;
    this.code   = code;
    this.fields = fields;
  }
}

export const badRequest = (code: string, message: string, fields?: Record<string, string>) =>
  new ApiError(400, code, message, fields);

export const notFound = (code: string, message: string) => new ApiError(404, code, message);
