import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../common/api-error';
import { COMMON_PASSWORDS } from './common-passwords';

// scrypt with OWASP's recommended cost (N=2^15, r=8, p=3: 32 MiB, about a quarter of a second).
// The parameters are stored with every hash, so they can be raised later without breaking old ones.
const PARAMS = { N: 2 ** 15, r: 8, p: 3 };
const KEY_LEN = 32;
const maxmem = (N: number, r: number) => 128 * N * r * 2;

// Hashing is deliberately slow and runs on libuv's small thread pool (also used for DNS and file
// access). At most two hashes run at once; a short queue absorbs bursts, and a flood of sign-in
// attempts gets a quick 503 instead of piling up and starving everything else.
const MAX_ACTIVE = 2;
const MAX_QUEUED = 40;
let active = 0;
const queue: Array<() => void> = [];

async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) {
    if (queue.length >= MAX_QUEUED) throw new ApiError(503, 'We are very busy right now. Please try again in a minute.', {}, { 'Retry-After': '30' });
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  active++;
  try {
    return await job();
  } finally {
    active--;
    queue.shift()?.();
  }
}

const derive = (password: string, salt: Buffer, N: number, r: number, p: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_LEN, { N, r, p, maxmem: maxmem(N, r) }, (err, key) => (err ? reject(err) : resolve(key))),
  );

/** `scrypt$N$r$p$salt$hash` (base64url). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { N, r, p } = PARAMS;
  const key = await limited(() => derive(password, salt, N, r, p));
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const N = Number(n), R = Number(r), P = Number(p);
  if (![N, R, P].every(Number.isInteger) || N > 2 ** 20 || R > 32 || P > 16) return false;
  const expected = Buffer.from(hash, 'base64url');
  const key = await limited(() => derive(password, Buffer.from(salt, 'base64url'), N, R, P));
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** True when a hash was made with weaker settings than today's and should be redone at the next sign-in. */
export function needsRehash(stored: string): boolean {
  const [, n, r, p] = stored.split('$');
  return Number(n) < PARAMS.N || Number(r) < PARAMS.r || Number(p) < PARAMS.p;
}

/**
 * Password rules (NIST SP 800-63B): 8 to 128 characters, any characters, no forced mix of
 * symbols, but not a well-known password and not the person's own email or name.
 * Returns a message for the form, or null when the password is fine.
 */
export function passwordProblem(password: string, context: { email?: string; name?: string } = {}): string | null {
  if (password.length < 8) return 'Use at least 8 characters';
  if (password.length > 128) return 'Use at most 128 characters';
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(password) || /^(?:0?1234567890?|abcdefgh\w*|qwertyui\w*)$/.test(lower)) {
    return 'This password is too common. Pick something harder to guess';
  }
  const local = context.email?.split('@')[0]?.toLowerCase();
  if (context.email && (lower === context.email.toLowerCase() || (local && local.length >= 4 && lower === local))) {
    return 'Do not use your email address as the password';
  }
  if (context.name && lower.replace(/\s+/g, '') === context.name.toLowerCase().replace(/\s+/g, '')) {
    return 'Do not use your name as the password';
  }
  return null;
}
