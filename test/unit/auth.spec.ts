import { loginSchema, resetSchema, signupSchema } from '../../src/auth/auth.schemas';
import { hashPassword, needsRehash, passwordProblem, verifyPassword } from '../../src/auth/password';
import { parseCookies } from '../../src/auth/sessions.service';
import { hashCode, hashToken, limitKey, newCode, newSessionToken, sameBytes } from '../../src/auth/tokens';
import { accountExists, verifyEmailCode } from '../../src/mail/templates';

describe('password hashing (scrypt)', () => {
  jest.setTimeout(20_000);

  test('a hash verifies its password and nothing else', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^scrypt\$32768\$8\$3\$[\w-]{22}\$[\w-]{43}$/);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterY', h)).toBe(false);
    expect(await verifyPassword('', h)).toBe(false);
  });

  test('the same password gets a different salt each time', async () => {
    const [a, b] = await Promise.all([hashPassword('same password 1'), hashPassword('same password 1')]);
    expect(a).not.toBe(b);
  });

  test('malformed or absurd stored hashes are refused, not run', async () => {
    expect(await verifyPassword('x', 'plain-text-password')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$99999999999$8$1$c2FsdA$aGFzaA')).toBe(false);
    expect(await verifyPassword('x', 'bcrypt$10$abc$def$ghi$jkl')).toBe(false);
  });

  test('older, weaker parameters are flagged for re-hashing', () => {
    expect(needsRehash('scrypt$16384$8$1$s$h')).toBe(true);
    expect(needsRehash('scrypt$32768$8$3$s$h')).toBe(false);
  });
});

describe('password rules', () => {
  test('length 8 to 128, any characters', () => {
    expect(passwordProblem('short')).toMatch(/at least 8/);
    expect(passwordProblem('x'.repeat(129))).toMatch(/at most 128/);
    expect(passwordProblem('मेरा पासवर्ड है')).toBeNull();
    expect(passwordProblem('tulsi garden 47')).toBeNull();
  });

  test('common and trivial passwords are refused', () => {
    for (const p of ['password123', 'Password@123', '12345678', 'qwertyuiop', 'aaaaaaaa', 'India@123']) {
      expect(passwordProblem(p)).toMatch(/too common/);
    }
  });

  test('not the email or the name', () => {
    expect(passwordProblem('ravi.kumar@example.com', { email: 'ravi.kumar@example.com' })).toMatch(/email/);
    expect(passwordProblem('ravi.kumar', { email: 'ravi.kumar@example.com' })).toMatch(/email/);
    expect(passwordProblem('Ravi Kumar', { name: 'Ravi Kumar' })).toMatch(/name/);
  });
});

describe('tokens and codes', () => {
  test('session tokens are 256-bit, url-safe and unique', () => {
    const t = newSessionToken();
    expect(t).toMatch(/^[\w-]{43}$/);
    expect(new Set(Array.from({ length: 200 }, newSessionToken)).size).toBe(200);
    expect(hashToken(t)).toHaveLength(32);
  });

  test('codes are 6 digits, leading zeros kept', () => {
    for (let i = 0; i < 500; i++) expect(newCode()).toMatch(/^\d{6}$/);
  });

  test('code hashes depend on the secret and the row, so a database copy cannot be brute-forced', () => {
    const a = hashCode('s'.repeat(32), 'row-1', '123456');
    expect(sameBytes(a, hashCode('s'.repeat(32), 'row-1', '123456'))).toBe(true);
    expect(sameBytes(a, hashCode('t'.repeat(32), 'row-1', '123456'))).toBe(false);
    expect(sameBytes(a, hashCode('s'.repeat(32), 'row-2', '123456'))).toBe(false);
    expect(sameBytes(a, Buffer.alloc(5))).toBe(false);
  });

  test('limit keys never contain the email', () => {
    const k = limitKey('s'.repeat(32), 'login', 'ravi@example.com');
    expect(k).toMatch(/^login:[\w-]{32}$/);
    expect(k).not.toContain('ravi');
  });

  test('cookie header parsing', () => {
    expect(parseCookies('a=1; vf_session=abc-DEF_9; b=x=y')).toEqual({ a: '1', vf_session: 'abc-DEF_9', b: 'x=y' });
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('garbage; =x; vf_session=first; vf_session=second').vf_session).toBe('first');
  });
});

describe('auth request validation', () => {
  const signup = { name: 'Asha Rao', email: ' Asha@Example.com ', phone: '98765 43210', password: 'monsoon-kite-42' };

  test('sign-up: email lower-cased, phone normalised, customer by default', () => {
    const r = signupSchema.safeParse(signup);
    expect(r.success && r.data).toMatchObject({ email: 'asha@example.com', phone: '+919876543210', role: 'customer' });
  });

  test('sign-up: weak password is a field error', () => {
    const r = signupSchema.safeParse({ ...signup, password: 'password123' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].path).toEqual(['password']);
  });

  test('sign-up: only customer or pro', () => {
    expect(signupSchema.safeParse({ ...signup, role: 'admin' }).success).toBe(false);
    expect(signupSchema.safeParse({ ...signup, role: 'pro' }).success).toBe(false); // identity missing: identity.spec.ts
  });

  test('reset: code must be 6 digits', () => {
    expect(resetSchema.safeParse({ email: 'a@b.co', code: '12345', password: 'monsoon-kite-42' }).success).toBe(false);
    expect(resetSchema.safeParse({ email: 'a@b.co', code: ' 012345 ', password: 'monsoon-kite-42' }).success).toBe(true);
  });

  test('login: password is not trimmed or rule-checked (old passwords still work)', () => {
    const r = loginSchema.safeParse({ email: 'a@b.co', password: ' 1234 ' });
    expect(r.success && r.data.password).toBe(' 1234 ');
  });
});

describe('account emails', () => {
  test('names are HTML-escaped; the code is in text and HTML', () => {
    const m = verifyEmailCode('a@b.co', '<img src=x onerror=alert(1)>', '012345', 10);
    expect(m.html).not.toContain('<img');
    expect(m.html).toContain('&lt;img');
    expect(m.text).toContain('012345');
    expect(m.html).toContain('012345');
    expect(m.subject).toContain('012345');
  });

  test('the "account exists" notice links to log in and reset, with no code', () => {
    const m = accountExists('a@b.co', 'Asha', 'https://voltfix.in');
    expect(m.text).toContain('https://voltfix.in/login');
    expect(m.text).toContain('https://voltfix.in/forgot-password');
    expect(m.text).not.toMatch(/\d{6}/);
  });
});
