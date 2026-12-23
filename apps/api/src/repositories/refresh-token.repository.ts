/**
 * SafePune — refresh_tokens repository
 * =====================================
 * All SQL for refresh-token storage. Only SHA-256 hashes are stored.
 * Functions that take a `client` run inside the caller's transaction.
 */

import type { QueryResult, QueryResultRow } from 'pg';

import { db } from '@/lib/db';

export type RevokedReason = 'rotated' | 'logout' | 'reuse' | 'admin';

/** db (pool) or a transaction's PoolClient: both accept (text, values). */
interface Runner {
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
}

export interface NewRefreshToken {
  userId:     string;
  tokenHash:  string;
  userAgent?: string | null;
  ip?:        string | null;
  expiresAt:  Date;
}

/** What is known about a token that could not be claimed. */
export interface RefreshTokenState {
  id:            string;
  userId:        string;
  revoked:       boolean;
  revokedReason: RevokedReason | null;
  /** revoked by rotation less than `graceSeconds` ago */
  inGrace:       boolean;
  expired:       boolean;
}

async function insert(t: NewRefreshToken, runner: Runner = db): Promise<void> {
  await runner.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, device_info, issued_from_ip, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      t.userId,
      t.tokenHash,
      t.userAgent ? JSON.stringify({ userAgent: t.userAgent }) : null,
      t.ip ?? null,
      t.expiresAt,
    ],
  );
}

/**
 * Atomically consume a live token: one UPDATE ... WHERE revoked_at IS NULL.
 * Of two concurrent calls with the same hash, Postgres lets exactly one
 * update the row (the other re-checks the WHERE after the first commits and
 * matches nothing). Returns the row's owner, or null when nothing was claimed.
 */
async function claimForRotation(client: Runner, tokenHash: string): Promise<{ id: string; userId: string } | null> {
  const r = await client.query<{ id: string; user_id: string }>(
    `UPDATE refresh_tokens
        SET revoked_at = NOW(), revoked_reason = 'rotated'
      WHERE token_hash = $1
        AND revoked_at IS NULL
        AND expires_at > NOW()
      RETURNING id, user_id`,
    [tokenHash],
  );
  const row = r.rows[0];
  return row ? { id: row.id, userId: row.user_id } : null;
}

async function findState(tokenHash: string, graceSeconds: number): Promise<RefreshTokenState | null> {
  const r = await db.query<{
    id: string; user_id: string; revoked: boolean; revoked_reason: RevokedReason | null; in_grace: boolean; expired: boolean;
  }>(
    `SELECT id, user_id,
            revoked_at IS NOT NULL                                   AS revoked,
            revoked_reason,
            COALESCE(revoked_reason = 'rotated'
                     AND revoked_at > NOW() - make_interval(secs => $2::int), FALSE) AS in_grace,
            expires_at <= NOW()                                      AS expired
       FROM refresh_tokens
      WHERE token_hash = $1`,
    [tokenHash, graceSeconds],
  );
  const row = r.rows[0];
  return row
    ? { id: row.id, userId: row.user_id, revoked: row.revoked, revokedReason: row.revoked_reason, inGrace: row.in_grace, expired: row.expired }
    : null;
}

async function revokeAllForUser(userId: string, reason: RevokedReason): Promise<number> {
  const r = await db.query(
    `UPDATE refresh_tokens SET revoked_at = NOW(), revoked_reason = $2
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
  return r.rowCount ?? 0;
}

async function revokeOne(userId: string, tokenHash: string, reason: RevokedReason): Promise<boolean> {
  const r = await db.query(
    `UPDATE refresh_tokens SET revoked_at = NOW(), revoked_reason = $3
      WHERE user_id = $1 AND token_hash = $2 AND revoked_at IS NULL`,
    [userId, tokenHash, reason],
  );
  return r.rowCount === 1;
}

export const refreshTokenRepository = {
  insert,
  claimForRotation,
  findState,
  revokeAllForUser,
  revokeOne,
};
