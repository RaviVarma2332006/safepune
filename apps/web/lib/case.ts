/**
 * SafePune — key-case conversion for the API wire format
 * =======================================================
 * The API speaks snake_case (docs/api-contract.md §6); the frontend uses
 * camelCase. lib/api-client.ts runs these on request bodies/params
 * (camel → snake) and on the response `data` payload (snake → camel).
 *
 * Rules:
 *   - Only KEYS change. Values (strings, ISO dates, numbers, null) are never touched.
 *   - Recurses into plain objects and arrays only. Anything else — Date,
 *     FormData, Blob, File, URLSearchParams, class instances — is returned as-is.
 *   - Idempotent: keys already in the target case pass through unchanged
 *     (e.g. the auth `user` object, which is camelCase on the wire).
 *   - Digits are not word boundaries: `is_24hr` → `is24hr`, but `is24hr` → `is24hr`.
 *     Avoid snake keys with an underscore before a digit if they must round-trip.
 */

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** `full_name` → `fullName`. Leading underscores are kept (`_id` stays `_id`). */
export function snakeToCamelKey(key: string): string {
  return key.replace(/([^_])_+([a-z0-9])/g, (_m, before: string, ch: string) => before + ch.toUpperCase());
}

/** `fullName` → `full_name`. Already-snake keys are unchanged. */
export function camelToSnakeKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function convertKeysDeep(value: unknown, convertKey: (key: string) => string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => convertKeysDeep(item, convertKey));
  }
  if (isPlainObject(value)) {
    const out: PlainObject = {};
    for (const [key, inner] of Object.entries(value)) {
      out[convertKey(key)] = convertKeysDeep(inner, convertKey);
    }
    return out;
  }
  return value;
}

/** Deep-convert object keys snake_case → camelCase (response payloads). */
export function camelizeKeys<T = unknown>(value: unknown): T {
  return convertKeysDeep(value, snakeToCamelKey) as T;
}

/** Deep-convert object keys camelCase → snake_case (request bodies / params). */
export function snakeizeKeys<T = unknown>(value: unknown): T {
  return convertKeysDeep(value, camelToSnakeKey) as T;
}

/** True for values the converters will walk (plain objects and arrays). */
export function isConvertible(value: unknown): boolean {
  return Array.isArray(value) || isPlainObject(value);
}
