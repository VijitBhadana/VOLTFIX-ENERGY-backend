import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** 32 random bytes for the session cookie (256 bits: not guessable, not enumerable). */
export const newSessionToken = () => randomBytes(32).toString('base64url');

/** What the sessions table stores: a hash, so a leaked table cannot be replayed as cookies. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** A six-digit one-time code, uniformly random. */
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/**
 * Codes have only a million values, so a plain hash could be reversed from a copy of the database.
 * A keyed hash (AUTH_SECRET) over the code row's id and the code cannot.
 */
export const hashCode = (secret: string, codeId: string, code: string) => createHmac('sha256', secret).update(`${codeId}:${code}`).digest();

export const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Key for the auth_limits table: a keyed hash, so the table never holds an email address. */
export const limitKey = (secret: string, kind: string, value: string) =>
  `${kind}:${createHmac('sha256', secret).update(`${kind}:${value}`).digest('base64url').slice(0, 32)}`;
