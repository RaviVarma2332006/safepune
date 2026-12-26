/**
 * SafePune — Environment Variable Validation
 * ==========================================
 * Uses Zod to parse and validate all process.env variables at startup.
 *
 * WHY THIS MATTERS:
 * Without this file, a missing DATABASE_URL would cause the first database
 * query to fail with a cryptic "Cannot read property of undefined" error
 * deep inside a controller. With this file, the process refuses to start
 * and prints exactly which variable is missing and what format it expects.
 *
 * USAGE:
 *   import { env } from '@/lib/env';
 *   env.DATABASE_URL  // fully typed, guaranteed to exist
 *
 * Never import process.env directly anywhere else in the codebase.
 * Always import from this module so you get type safety and validation.
 */

import { z } from 'zod';
import type { SignOptions } from 'jsonwebtoken';

/** Duration string type jsonwebtoken accepts for `expiresIn` (ms format, e.g. '15m'). */
export type JwtDuration = Exclude<NonNullable<SignOptions['expiresIn']>, number>;

/**
 * JWT lifetime: digits plus a required unit (s|m|h|d), e.g. '15m', '7d'.
 * The unit is mandatory because jsonwebtoken reads a bare number string as
 * milliseconds while jwt.ts parseDurationToSeconds() reads it as seconds.
 * The regex guarantees the value is a valid ms StringValue, which is what
 * makes the narrowing cast below safe.
 */
const jwtDuration = (fallback: string) =>
  z
    .string()
    .regex(/^\d+[smhd]$/, { message: 'must be a number plus unit s|m|h|d, e.g. 15m or 7d' })
    .default(fallback)
    .transform((v) => v as JwtDuration);

/** `NAME=` (empty, as in .env.example) counts as not set. */
const emptyAsUnset = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema);

// ── Schema definition ─────────────────────────────────────────────────────────
/** Exported for tests (lib/__tests__); everything else uses `env`. */
export const envSchema = z.object({

  // ── Application ──────────────────────────────────────────────────────────
  NODE_ENV: z
    .enum(['development', 'test', 'staging', 'production'])
    .default('development'),

  PORT: z
    .string()
    .default('5000')
    .transform(Number)
    .pipe(z.number().min(1024).max(65535)),

  // ── PostgreSQL ────────────────────────────────────────────────────────────
  // Full connection string: postgresql://user:password@host:port/database
  DATABASE_URL: z
    .string()
    .url()
    .startsWith('postgresql://', {
      message: 'DATABASE_URL must start with postgresql://',
    }),

  // Maximum number of clients in the connection pool.
  // Increase for production; keep low for development to avoid exhausting
  // the database's max_connections setting.
  DATABASE_POOL_MAX: z
    .string()
    .default('20')
    .transform(Number)
    .pipe(z.number().min(1).max(100)),

  // How long (ms) a query is allowed to run before being cancelled.
  DATABASE_STATEMENT_TIMEOUT_MS: z
    .string()
    .default('30000')
    .transform(Number)
    .pipe(z.number().min(1000)),

  // How long (ms) a client can sit idle before being released from the pool.
  DATABASE_IDLE_TIMEOUT_MS: z
    .string()
    .default('10000')
    .transform(Number)
    .pipe(z.number().min(1000)),

  // ── Redis ─────────────────────────────────────────────────────────────────
  // Connection string: redis://[:password@]host[:port]
  REDIS_URL: z
    .string()
    .min(1, { message: 'REDIS_URL is required' }),

  // All SafePune Redis keys are prefixed with this string to avoid collisions
  // when sharing a Redis instance with other applications.
  REDIS_KEY_PREFIX: z
    .string()
    .default('sp:'),

  // ── JWT Authentication ────────────────────────────────────────────────────
  // Generate with: node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
  // Must be at least 32 characters (64 recommended).
  JWT_SECRET: z
    .string()
    .min(32, { message: 'JWT_SECRET must be at least 32 characters' }),

  JWT_ACCESS_EXPIRES_IN: jwtDuration('15m'),

  JWT_REFRESH_EXPIRES_IN: jwtDuration('7d'),

  // ── Google Maps ───────────────────────────────────────────────────────────
  // Server-side key: restricted to your server IP, never exposed to browser.
  // Enables: Geocoding API, Places API, Directions API.
  GOOGLE_MAPS_SERVER_KEY: z
    .string()
    .startsWith('AIza', { message: 'GOOGLE_MAPS_SERVER_KEY must start with AIza' })
    .optional(),

  // ── Geocoding (OpenStreetMap: Photon, Nominatim fallback) ────────────────
  // No key needed. Nominatim's usage policy requires an identifying
  // User-Agent; requests to it are throttled to 1/s by the API.
  GEOCODER_USER_AGENT: z
    .string()
    .min(3)
    .default('SafePune/1.0 (student project)'),

  // Base URLs, overridable for self-hosting or testing the fallback chain.
  PHOTON_URL: z
    .string()
    .url()
    .default('https://photon.komoot.io'),

  NOMINATIM_URL: z
    .string()
    .url()
    .default('https://nominatim.openstreetmap.org'),

  // ── Routing (POST /routes/suggest) ───────────────────────────────────────
  // osm    = public Valhalla server (keyless; walking, two-wheeler, driving)
  // google = Routes API computeRoutes with GOOGLE_MAPS_SERVER_KEY (needs billing)
  ROUTING_PROVIDER: z
    .enum(['osm', 'google'])
    .default('osm'),

  VALHALLA_URL: z
    .string()
    .url()
    .default('https://valhalla1.openstreetmap.de'),

  GOOGLE_ROUTES_URL: z
    .string()
    .url()
    .default('https://routes.googleapis.com'),

  // ── AWS ───────────────────────────────────────────────────────────────────
  AWS_REGION: z
    .string()
    .default('ap-south-1'),

  AWS_ACCESS_KEY_ID: z
    .string()
    .optional(),

  AWS_SECRET_ACCESS_KEY: z
    .string()
    .optional(),

  S3_BUCKET_MEDIA: z
    .string()
    .default('safepune-media-dev'),

  SNS_TOPIC_SOS: z
    .string()
    .optional(),

  // ── reCAPTCHA (anonymous report verification) ─────────────────────────────
  RECAPTCHA_SECRET_KEY: z
    .string()
    .optional(),

  // ── ERSS 112 Integration (optional) ──────────────────────────────────────
  ERSS_API_URL: emptyAsUnset(z.string().url().optional()),

  ERSS_API_KEY: z
    .string()
    .optional(),

  // ── Logging ───────────────────────────────────────────────────────────────
  // 'fatal'|'error'|'warn'|'info'|'debug'|'trace'
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),

  // ── CORS ──────────────────────────────────────────────────────────────────
  // Comma-separated browser origins allowed to call the API with cookies,
  // e.g. "http://localhost:3000,https://safepune.in". Exact origins only:
  // scheme + host (+ port), no path or trailing slash (browsers send none).
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((value) => value.split(',').map((o) => o.trim()).filter(Boolean))
    .pipe(
      z.array(
        z.string().regex(/^https?:\/\/[^/\s]+$/, {
          message: 'each CORS_ORIGINS entry must be an origin like http://localhost:3000 (no path or trailing slash)',
        }),
      ).min(1, { message: 'CORS_ORIGINS must list at least one origin' }),
    ),

  // Development only: also accept the web app opened through a private IPv4
  // address on port 3000 (lib/origins.ts). `npm run dev:lan` turns it on.
  ALLOW_LAN_ORIGINS: emptyAsUnset(z.enum(['true', 'false']).default('false'))
    .transform((value) => value === 'true'),

  // Address to listen on. Unset: Node's default. Set by `npm run dev:lan`.
  API_HOST: emptyAsUnset(z.string().ip().optional()),

  // ── SMS (OTP delivery) ────────────────────────────────────────────────────
  // console: print the message in the API terminal (development)
  // sns:     send via AWS SNS (needs AWS_REGION and credentials)
  // Defaults to console outside production and sns in production.
  SMS_PROVIDER: z
    .enum(['console', 'sns'])
    .optional(),

  // ── Phone login codes ─────────────────────────────────────────────────────
  // console: random code, handed to SMS_PROVIDER (printed in the API terminal)
  // demo:    no SMS; only seeded accounts with the role "user" (lib/demo-login.ts)
  //          can sign in, with the fixed code DEMO_OTP. NEVER on a real deployment.
  // sms:     reserved for a real SMS provider; answers NOT_IMPLEMENTED
  PHONE_OTP_MODE: emptyAsUnset(z.enum(['console', 'demo', 'sms']).default('console')),

  // The fixed code of demo mode. No default on purpose: demo mode refuses to
  // start until it is set.
  DEMO_OTP: emptyAsUnset(
    z.string().regex(/^\d{6}$/, { message: 'DEMO_OTP must be exactly 6 digits' }).optional(),
  ),

  // ── Email (OTP delivery, lib/mailer.ts) ───────────────────────────────────
  // console: print the message in the API terminal (development)
  // smtp:    send with nodemailer
  // Defaults to console outside production and smtp in production.
  EMAIL_PROVIDER: z
    .enum(['console', 'smtp'])
    .optional(),

  // SMTP server for EMAIL_PROVIDER=smtp. Port 465 uses implicit TLS; any
  // other port (587 default) upgrades with STARTTLS. SMTP_USER and SMTP_PASS
  // go together (both empty = no authentication). Missing values stop the
  // start in production; elsewhere the API starts and email login answers
  // EMAIL_NOT_CONFIGURED (see missingSmtpVars).
  SMTP_HOST: emptyAsUnset(z.string().optional()),
  SMTP_PORT: emptyAsUnset(
    z
      .string()
      .default('587')
      .transform(Number)
      .pipe(z.number().int().min(1).max(65535)),
  ),
  SMTP_USER: emptyAsUnset(z.string().optional()),
  SMTP_PASS: emptyAsUnset(z.string().optional()),

  // Sender address, e.g. "SafePune <no-reply@safepune.in>".
  SMTP_FROM: emptyAsUnset(z.string().min(3).optional()),
})
  .superRefine((value, ctx) => {
    const prod = value.NODE_ENV === 'production';
    if (value.ALLOW_LAN_ORIGINS && (prod || value.NODE_ENV === 'staging')) {
      ctx.addIssue({
        code:    z.ZodIssueCode.custom,
        path:    ['ALLOW_LAN_ORIGINS'],
        message: 'ALLOW_LAN_ORIGINS=true is for development only',
      });
    }
    if (prod && value.SMS_PROVIDER === 'console') {
      ctx.addIssue({
        code:    z.ZodIssueCode.custom,
        path:    ['SMS_PROVIDER'],
        message: 'SMS_PROVIDER=console would print OTPs to the logs; use sns in production',
      });
    }
    if (prod && value.EMAIL_PROVIDER === 'console') {
      ctx.addIssue({
        code:    z.ZodIssueCode.custom,
        path:    ['EMAIL_PROVIDER'],
        message: 'EMAIL_PROVIDER=console would print OTPs to the logs; use smtp in production',
      });
    }
    const emailProvider = value.EMAIL_PROVIDER ?? (prod ? 'smtp' : 'console');
    if (prod && emailProvider === 'smtp') {
      for (const name of missingSmtpVars(value)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [name], message: 'required when EMAIL_PROVIDER=smtp' });
      }
    }
    if (value.PHONE_OTP_MODE === 'demo' && !value.DEMO_OTP) {
      ctx.addIssue({
        code:    z.ZodIssueCode.custom,
        path:    ['DEMO_OTP'],
        message: 'must be set explicitly when PHONE_OTP_MODE=demo (6 digits, e.g. 123456)',
      });
    }
  })
  .transform((value) => {
    const prod = value.NODE_ENV === 'production';
    const smsProvider: SmsProvider = value.SMS_PROVIDER ?? (prod ? 'sns' : 'console');
    const emailProvider: EmailProvider = value.EMAIL_PROVIDER ?? (prod ? 'smtp' : 'console');
    return { ...value, SMS_PROVIDER: smsProvider, EMAIL_PROVIDER: emailProvider };
  });

/**
 * The SMTP variables that EMAIL_PROVIDER=smtp still needs; empty = complete.
 * SMTP_USER and SMTP_PASS count as missing only when the other one is set.
 */
export function missingSmtpVars(
  v: { SMTP_HOST?: string; SMTP_USER?: string; SMTP_PASS?: string; SMTP_FROM?: string },
): string[] {
  const missing: string[] = [];
  if (!v.SMTP_HOST) missing.push('SMTP_HOST');
  if (!v.SMTP_USER && v.SMTP_PASS) missing.push('SMTP_USER');
  if (v.SMTP_USER && !v.SMTP_PASS) missing.push('SMTP_PASS');
  if (!v.SMTP_FROM) missing.push('SMTP_FROM');
  return missing;
}

export type SmsProvider = 'console' | 'sns';
export type EmailProvider = 'console' | 'smtp';

// ── Parse and export ──────────────────────────────────────────────────────────

/**
 * Parse process.env against the schema.
 * Throws a ZodError with human-readable field errors if validation fails.
 * In all cases, logs the specific missing/invalid field before exiting.
 */
function parseEnv() {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error('\n❌  SafePune API failed to start — invalid environment variables:\n');

    result.error.issues.forEach((issue) => {
      console.error(`   ${issue.path.join('.')}: ${issue.message}`);
    });

    console.error('\n   Copy .env.example to .env and fill in the missing values.\n');

    // Exit immediately — do not attempt to start the server
    process.exit(1);
  }

  return result.data;
}

/**
 * Validated, typed environment configuration.
 * Import this instead of process.env throughout the codebase.
 *
 * @example
 * import { env } from '@/lib/env';
 * const pool = new Pool({ connectionString: env.DATABASE_URL });
 */
export const env = parseEnv();

/**
 * Derived helpers computed once from the validated env.
 */
export const isDev  = env.NODE_ENV === 'development';
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';

// Re-export the type so other files can use it without importing zod
export type Env = z.infer<typeof envSchema>;
