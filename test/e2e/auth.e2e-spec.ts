// Accounts end to end against a REAL PostgreSQL database (see api.e2e-spec.ts for how to run).
// Emails are not sent in tests: MailService keeps them in `outbox`, where the codes are read from.
// Everything created here uses e2e-auth-*@example.com and is deleted afterwards.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { hashToken, limitKey } from '../../src/auth/tokens';
import { aadhaarProblem, unseal } from '../../src/auth/identity';
import { loadConfig } from '../../src/config/config';
import { DatabaseService } from '../../src/database/database.service';
import { MailService } from '../../src/mail/mail.service';
import { cardPhoto } from '../helpers';

const DB_URL = process.env.TEST_DATABASE_URL;
const SECRET = 'e2e-auth-secret-'.padEnd(40, 'x');
const ID_KEY = 'ab'.repeat(32);
const run = DB_URL ? describe : describe.skip;
jest.setTimeout(60_000);

run('Accounts (e2e, PostgreSQL)', () => {
  let app: NestExpressApplication;
  let db: DatabaseService;
  let mail: MailService;
  const stamp = Date.now();
  const email = `e2e-auth-${stamp}@example.com`;
  const lockEmail = `e2e-auth-lock-${stamp}@example.com`;
  const unknown = `e2e-auth-nobody-${stamp}@example.com`;
  const proEmail = `e2e-auth-pro-${stamp}@example.com`, proEmail2 = `e2e-auth-pro2-${stamp}@example.com`;
  const pw1 = 'monsoon-kite-42', pw2 = 'tulsi garden 47', pw3 = 'neem-lantern-88';
  const server = () => app.getHttpServer();
  const tickets: string[] = [];
  const lastCode = (to: string) => [...mail.outbox].reverse().find((m) => m.to === to)?.text.match(/\n(\d{6})\n/)?.[1];
  const sessionCookie = (res: request.Response) => ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('vf_session='));

  beforeAll(async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: DB_URL, FRONTEND_URL: 'http://frontend.test', RETENTION_JOB: 'false', AUTH_SECRET: SECRET, ID_ENCRYPTION_KEY: ID_KEY });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error', 'warn'] });
    configureApp(app, config);
    await app.init();
    db = app.get(DatabaseService);
    mail = app.get(MailService);
  });

  afterAll(async () => {
    if (db) {
      await db.query('delete from bookings where email like $1', ['e2e-auth-%@example.com']);
      await db.query('delete from users where email like $1', ['e2e-auth-%@example.com']); // sessions, codes cascade
      await db.query('delete from pending_signups where email like $1', ['e2e-auth-%@example.com']);
      const keys = [
        ...[email, lockEmail, unknown, proEmail, proEmail2].flatMap((e) => ['login', 'send:signup', 'send:reset_password', 'send:notice'].map((k) => limitKey(SECRET, k, e))),
        ...tickets.flatMap((t) => ['resend', 'resend-hour'].map((k) => limitKey(SECRET, k, hashToken(t).toString('base64url')))),
      ];
      await db.query('delete from auth_limits where key = any($1)', [keys]);
    }
    await app?.close();
  });

  test('new tables exist with Row Level Security on', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
          and relname in ('users','pending_signups','sessions','auth_codes','auth_limits','pro_identities') order by relname`,
    );
    expect(rows.map((r) => r.relname)).toEqual(['auth_codes', 'auth_limits', 'pending_signups', 'pro_identities', 'sessions', 'users']);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  const browser = request.agent;
  const a = () => agentA;
  let agentA: ReturnType<typeof browser>;

  test('sign up: weak password refused; then a ticket, a code by email, no account yet', async () => {
    agentA = browser(server());
    const weak = await a().post('/api/auth/signup').send({ name: 'E2E Auth', email, phone: '9876543210', password: 'password123' });
    expect(weak.status).toBe(400);
    expect(weak.body.fields.password).toMatch(/common/);

    const r = await a().post('/api/auth/signup').send({ name: 'E2E Auth', email: email.toUpperCase(), phone: '98765 43210', password: pw1 });
    expect(r.status).toBe(201);
    expect(r.body.ticket).toMatch(/^[\w-]{43}$/);
    tickets.push(r.body.ticket);
    expect(sessionCookie(r)).toBeUndefined();
    expect(lastCode(email)).toMatch(/^\d{6}$/);
    expect((await db.query('select 1 from users where email = $1', [email])).rowCount).toBe(0);

    const code = lastCode(email)!;
    const wrong = await a().post('/api/auth/signup/verify').send({ ticket: r.body.ticket, code: code === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    const otherBrowser = await request(server()).post('/api/auth/signup/verify').send({ ticket: 'y'.repeat(43), code });
    expect(otherBrowser.status).toBe(400);
    expect(otherBrowser.body.error).toBe(wrong.body.error);
    expect((await a().post('/api/auth/signup/resend').send({ ticket: r.body.ticket })).status).toBe(429);

    const ok = await a().post('/api/auth/signup/verify').send({ ticket: r.body.ticket, code });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ email, name: 'E2E Auth', phone: '+919876543210', role: 'customer', emailVerified: true });
    const cookie = sessionCookie(ok)!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect((await a().post('/api/auth/signup/verify').send({ ticket: r.body.ticket, code })).status).toBe(400);
    expect((await a().get('/api/auth/me')).body.user.email).toBe(email);
  });

  test('the database never holds the password, session token or code in clear', async () => {
    const { rows } = await db.query<{ password_hash: string }>('select password_hash from users where email = $1', [email]);
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(rows[0].password_hash).not.toContain(pw1);
    const s = await db.query<{ token_hash: Buffer }>('select s.token_hash from sessions s join users u on u.id = s.user_id where u.email = $1', [email]);
    expect(s.rows[0].token_hash).toHaveLength(32);
  });

  test('signing up again with a taken email answers the same and only notifies the owner', async () => {
    const before = mail.outbox.length;
    const r = await request(server()).post('/api/auth/signup').send({ name: 'Someone Else', email, phone: '9123456789', password: 'other-pass-99' });
    expect(r.status).toBe(201);
    tickets.push(r.body.ticket);
    expect(r.body.ticket).toMatch(/^[\w-]{43}$/);
    const sent = mail.outbox.slice(before).filter((m) => m.to === email);
    expect(sent.map((m) => m.subject)).toEqual([expect.stringMatching(/already have/)]);
    expect(sent[0].text).not.toMatch(/\n\d{6}\n/);
  });

  test('bookings made while signed in belong to the account', async () => {
    const date = new Date(Date.now() + 5.5 * 3600e3 + 2 * 86400e3).toISOString().slice(0, 10);
    const b = await a().post('/api/bookings').send({ name: 'E2E Auth', phone: '9876543210', email, service: 'AC repair', address: '12 MG Road 411001', city: 'Pune', date });
    expect(b.status).toBe(201);
    const mine = await a().get('/api/bookings/mine');
    expect(mine.body.bookings.map((x: { ref: string }) => x.ref)).toEqual([b.body.ref]);
    expect((await request(server()).get('/api/bookings/mine')).status).toBe(401);
  });

  test('log in and out; wrong email and wrong password look the same', async () => {
    expect((await a().post('/api/auth/logout').send({})).status).toBe(200);
    expect((await a().get('/api/auth/me')).body.user).toBeNull();
    const wrongPw = await a().post('/api/auth/login').send({ email, password: 'not-my-password' });
    const noUser = await a().post('/api/auth/login').send({ email: unknown, password: 'not-my-password' });
    expect([wrongPw.status, noUser.status]).toEqual([401, 401]);
    expect(wrongPw.body).toEqual(noUser.body);
    const ok = await a().post('/api/auth/login').send({ email, password: pw1 });
    expect(ok.status).toBe(200);
    expect(sessionCookie(ok)).toBeDefined();
  });

  test('changing the password signs out the other devices only', async () => {
    const phone = browser(server());
    expect((await phone.post('/api/auth/login').send({ email, password: pw1 })).status).toBe(200);
    const bad = await a().post('/api/auth/password/change').send({ currentPassword: 'nope-nope-1', newPassword: pw2 });
    expect(bad.status).toBe(400);
    expect(bad.body.fields.currentPassword).toBeDefined();
    const r = await a().post('/api/auth/password/change').send({ currentPassword: pw1, newPassword: pw2 });
    expect(r.body).toEqual({ ok: true, signedOut: 1 });
    expect((await a().get('/api/auth/me')).body.user.email).toBe(email);
    expect((await phone.get('/api/auth/me')).body.user).toBeNull();
    expect(mail.outbox.at(-1)?.subject).toMatch(/password was changed/);
  });

  test('forgot / reset password by code ends every session', async () => {
    const stranger = browser(server());
    expect((await stranger.post('/api/auth/password/forgot').send({ email: unknown })).body).toEqual({ ok: true });
    expect((await stranger.post('/api/auth/password/forgot').send({ email })).body).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 1500)); // the work runs after the answer
    const code = lastCode(email)!;
    expect(mail.outbox.filter((m) => m.to === unknown)).toEqual([]);
    expect((await stranger.post('/api/auth/password/reset').send({ email, code: code === '123123' ? '321321' : '123123', password: pw3 })).status).toBe(400);
    const r = await stranger.post('/api/auth/password/reset').send({ email, code, password: pw3 });
    expect(r.status).toBe(200);
    expect((await a().get('/api/auth/me')).body.user).toBeNull();
    expect((await request(server()).post('/api/auth/login').send({ email, password: pw2 })).status).toBe(401);
    expect((await request(server()).post('/api/auth/login').send({ email, password: pw3 })).status).toBe(200);
    expect((await stranger.post('/api/auth/logout-all').send({})).body.signedOut).toBeGreaterThanOrEqual(1);
  });

  test('a professional needs valid Aadhaar details; they are stored encrypted, one account per number', async () => {
    // a number nobody can have on file already: random digits plus the check digit that fits
    const base = `9${String(stamp).slice(-10)}`;
    const number = [...'0123456789'].map((d) => base + d).find((n) => !aadhaarProblem(n))!;
    const pro = { name: 'E2E Pro', email: proEmail, phone: '9876543210', password: pw1, role: 'pro' };
    const identity = { aadhaar: number.replace(/(\d{4})(?=\d)/g, '$1 '), dob: '1995-06-15', aadhaarPhoto: cardPhoto(1200, 800, 1.5 * 1024 * 1024), consent: 'yes' };
    const signup = (body: object) => request(server()).post('/api/auth/signup').send(body);

    const without = await signup(pro);
    expect(without.status).toBe(400);
    expect(Object.keys(without.body.fields).sort()).toEqual(['aadhaar', 'aadhaarPhoto', 'consent', 'dob']);
    expect((await db.query('select 1 from pending_signups where email = $1', [proEmail])).rowCount).toBe(0);
    expect((await signup({ ...pro, ...identity, aadhaarPhoto: cardPhoto(1200, 800, 4 * 1024 * 1024) })).status).toBe(413);

    const r = await signup({ ...pro, ...identity });
    expect(r.status).toBe(201);
    tickets.push(r.body.ticket);
    const ok = await request(server()).post('/api/auth/signup/verify').send({ ticket: r.body.ticket, code: lastCode(proEmail) });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ email: proEmail, role: 'pro' });
    expect(JSON.stringify(ok.body)).not.toContain(number);

    const { rows } = await db.query<{ details: Buffer; photo: Buffer }>('select i.* from pro_identities i join users u on u.id = i.user_id where u.email = $1', [proEmail]);
    expect(rows).toHaveLength(1);
    expect(rows[0].details.includes(number)).toBe(false);
    expect(JSON.parse(unseal(ID_KEY, 'details', rows[0].details).toString())).toEqual({ number, dob: '1995-06-15' });
    expect(`data:image/jpeg;base64,${unseal(ID_KEY, 'photo', rows[0].photo).toString('base64')}`).toBe(identity.aadhaarPhoto);
    expect((await db.query('select 1 from pending_signups where email = $1', [proEmail])).rowCount).toBe(0);

    // the same card for a second account: refused after the code, and no account is left behind
    const second = await signup({ ...pro, ...identity, email: proEmail2 });
    expect(second.status).toBe(201);
    tickets.push(second.body.ticket);
    const used = await request(server()).post('/api/auth/signup/verify').send({ ticket: second.body.ticket, code: lastCode(proEmail2) });
    expect(used.status).toBe(409);
    expect(used.body.reason).toBe('aadhaar');
    expect((await db.query('select 1 from users where email = $1', [proEmail2])).rowCount).toBe(0);

    // a taken email answers the same, and keeps nothing
    const taken = await signup({ ...pro, ...identity });
    expect(taken.status).toBe(201);
    tickets.push(taken.body.ticket);
    await new Promise((res) => setTimeout(res, 300));
    expect((await db.query('select 1 from pending_signups where email = $1', [proEmail])).rowCount).toBe(0);
  });

  test('cross-site POSTs are refused before anything happens', async () => {
    const r = await request(server()).post('/api/auth/login').set('Origin', 'https://evil.example').send({ email, password: pw3 });
    expect(r.status).toBe(403);
  });

  test('10 wrong passwords lock that email for a while (also for addresses without an account)', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await request(server()).post('/api/auth/login').send({ email: lockEmail, password: `wrong-${i}-password` })).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
  });
});
