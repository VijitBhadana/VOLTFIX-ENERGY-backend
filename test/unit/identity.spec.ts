import { signupSchema } from '../../src/auth/auth.schemas';
import { aadhaarHash, aadhaarProblem, dobProblem, readPhoto, seal, unseal } from '../../src/auth/identity';
import { cardPhoto } from '../helpers';

// Made-up numbers with a correct check digit; 9999 4105 7058 is UIDAI's own published test number.
const VALID = '999941057058';
const KEY = 'ab'.repeat(32);

describe('Aadhaar number', () => {
  test('accepts a correct number', () => expect(aadhaarProblem(VALID)).toBeNull());

  test('catches every single wrong digit and swapped neighbours', () => {
    for (let i = 0; i < 12; i++) for (let d = 0; d < 10; d++) {
      const n = VALID.slice(0, i) + d + VALID.slice(i + 1);
      if (n !== VALID) expect(aadhaarProblem(n)).not.toBeNull();
    }
    for (let i = 0; i < 11; i++) {
      if (VALID[i] !== VALID[i + 1]) expect(aadhaarProblem(VALID.slice(0, i) + VALID[i + 1] + VALID[i] + VALID.slice(i + 2))).not.toBeNull();
    }
  });

  test('says what is wrong', () => {
    expect(aadhaarProblem('')).toMatch(/Enter your 12-digit/);
    expect(aadhaarProblem('12345')).toMatch(/has 12 digits/);
    expect(aadhaarProblem('1234567890123456')).toMatch(/Virtual ID/);
    expect(aadhaarProblem('99994105705a')).toMatch(/has 12 digits/);
    for (const d of '0123456789') expect(aadhaarProblem(d.repeat(12))).not.toBeNull();
  });
});

describe('date of birth', () => {
  test('18 on the day, not the day before', () => {
    expect(dobProblem('2008-12-30', '2026-12-30')).toBeNull();
    expect(dobProblem('2008-12-31', '2026-12-30')).toMatch(/18 or older/);
  });
  test('impossible dates', () => {
    for (const d of ['', '2001-02-30', '30-12-1990', '2001-13-01']) expect(dobProblem(d, '2026-12-30')).toMatch(/Enter your date/);
    expect(dobProblem('1899-01-01', '2026-12-30')).toMatch(/Check the year/);
  });
});

describe('photo of the card', () => {
  test('a readable JPEG', () => expect(readPhoto(cardPhoto())).toHaveProperty('photo'));
  test('missing, not an image, too small, too large', () => {
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    expect(readPhoto('')).toEqual({ problem: expect.stringMatching(/Add a photo/) });
    expect(readPhoto(`data:image/jpeg;base64,${b64('<script>alert(1)</script>')}`)).toEqual({ problem: expect.stringMatching(/could not read/) });
    expect(readPhoto(`data:image/svg+xml;base64,${b64('<svg/>')}`)).toEqual({ problem: expect.stringMatching(/could not read/) });
    expect(readPhoto(cardPhoto(300, 200))).toEqual({ problem: expect.stringMatching(/too small/) });
    expect(readPhoto(cardPhoto(1200, 800, 2.1 * 1024 * 1024))).toEqual({ problem: expect.stringMatching(/too large/) });
  });
});

describe('storage', () => {
  test('encrypted, different every time, and only the right key and use open it', () => {
    const a = seal(KEY, 'details', Buffer.from(VALID)), b = seal(KEY, 'details', Buffer.from(VALID));
    expect(a.equals(b)).toBe(false);
    expect(a.includes(VALID)).toBe(false);
    expect(unseal(KEY, 'details', a).toString()).toBe(VALID);
    expect(() => unseal('cd'.repeat(32), 'details', a)).toThrow();
    expect(() => unseal(KEY, 'photo', a)).toThrow();
    a[a.length - 1] ^= 1;
    expect(() => unseal(KEY, 'details', a)).toThrow();
  });
  test('the number is compared by a keyed hash', () => {
    expect(aadhaarHash(KEY, VALID).equals(aadhaarHash(KEY, VALID))).toBe(true);
    expect(aadhaarHash(KEY, VALID).equals(aadhaarHash('cd'.repeat(32), VALID))).toBe(false);
  });
});

describe('sign-up form', () => {
  const person = { name: 'Ravi Kumar', email: 'ravi@example.com', phone: '9876543210', password: 'monsoon-kite-42' };
  const identity = { aadhaar: '9999 4105 7058', dob: '1995-06-15', aadhaarPhoto: cardPhoto(), consent: 'yes' };

  test('a professional with everything', () => {
    const r = signupSchema.safeParse({ ...person, role: 'pro', ...identity });
    expect(r.success && r.data.identity).toMatchObject({ number: VALID, dob: '1995-06-15' });
  });
  test('each part is required', () => {
    for (const field of ['aadhaar', 'dob', 'aadhaarPhoto', 'consent']) {
      const r = signupSchema.safeParse({ ...person, role: 'pro', ...identity, [field]: undefined });
      expect(r.error?.issues.map((i) => i.path[0])).toEqual([field]);
    }
  });
  test('customers are not asked, and nothing they send is kept', () => {
    const r = signupSchema.safeParse({ ...person, ...identity });
    expect(r.success && r.data.identity).toBeNull();
    expect(JSON.stringify(r.data)).not.toContain('9999');
  });
});
