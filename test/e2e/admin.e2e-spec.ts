// The admin panel's API, bans and the website-only rule, against a REAL PostgreSQL database
// (see api.e2e-spec.ts for how to run). Rows made here use e2e-adm-* addresses and are deleted afterwards.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { aadhaarProblem } from '../../src/auth/identity';
import { loadConfig } from '../../src/config/config';
import { DatabaseService } from '../../src/database/database.service';
import { MailService } from '../../src/mail/mail.service';
import { cardPhoto } from '../helpers';

const DB_URL = process.env.TEST_DATABASE_URL;
const run = DB_URL ? describe : describe.skip;
jest.setTimeout(60_000);

const stamp = Date.now();
const ADMIN = { email: `e2e-adm-boss-${stamp}@example.com`, password: 'Boss@e2e-password-1' };
const PROXY_SECRET = 'e2e-proxy-secret-'.padEnd(40, 'p');
const env = {
  NODE_ENV: 'test', DATABASE_URL: DB_URL, FRONTEND_URL: 'http://frontend.test', RETENTION_JOB: 'false', ADMIN_TOKEN: 'e2e-admin-token-0123456789',
  AUTH_SECRET: 'e2e-adm-secret-'.padEnd(40, 'x'), ID_ENCRYPTION_KEY: 'cd'.repeat(32), ADMIN_EMAIL: ADMIN.email.toUpperCase(), ADMIN_PASSWORD: ADMIN.password, PROXY_SECRET,
};

async function start(extra: Record<string, string> = {}) {
  const config = loadConfig({ ...env, ...extra });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error', 'warn'] });
  configureApp(app, config);
  await app.init();
  return app;
}

run('Admin panel (e2e, PostgreSQL)', () => {
  let app: NestExpressApplication, db: DatabaseService, mail: MailService;
  let ipCount = 0;
  const newIp = () => `198.51.100.${++ipCount}`;
  /** A browser on the website: its server adds the secret and the visitor's address. */
  const browser = (ip = newIp(), server = app) => {
    const agent = request.agent(server.getHttpServer());
    const via = (r: request.Test) => r.set('X-Proxy-Secret', PROXY_SECRET).set('X-Client-Ip', ip);
    return { get: (p: string) => via(agent.get(p)), post: (p: string, body: object = {}) => via(agent.post(p)).send(body) };
  };
  type Browser = ReturnType<typeof browser>;
  const codeFor = (to: string) => [...mail.outbox].reverse().find((m) => m.to === to)?.text.match(/\n(\d{6})\n/)?.[1];
  const signUp = async (b: Browser, body: Record<string, unknown> & { email: string }) => {
    const r = await b.post('/api/auth/signup', { name: 'E2E Adm', phone: '9876500001', password: 'monsoon-kite-42', ...body });
    expect(r.status).toBe(201);
    return b.post('/api/auth/signup/verify', { ticket: r.body.ticket, code: codeFor(body.email) ?? '000000' });
  };
  const cookies = (r: request.Response) => ([] as string[]).concat(r.headers['set-cookie'] ?? []);

  const buyer = { email: `e2e-adm-buyer-${stamp}@example.com`, name: 'E2E Buyer 100%', phone: '9876500011' };
  const pro = { email: `e2e-adm-pro-${stamp}@example.com`, name: 'E2E Pro', phone: '9876500022' };
  const number = [...'0123456789'].map((d) => `8${String(stamp).slice(-10)}${d}`).find((n) => !aadhaarProblem(n))!;
  let admin: Browser, buyerBrowser: Browser, proBrowser: Browser;
  let buyerId = '', proId = '';

  beforeAll(async () => {
    app = await start();
    db = app.get(DatabaseService);
    mail = app.get(MailService);
    await forgetTries();
    admin = browser(); buyerBrowser = browser(); proBrowser = browser();
    buyerId = (await signUp(buyerBrowser, buyer)).body.user.id;
    proId = (await signUp(proBrowser, { ...pro, role: 'pro', aadhaar: number, dob: '1990-01-02', aadhaarPhoto: cardPhoto(), consent: 'yes' })).body.user.id;
  });

  afterAll(async () => {
    if (db) {
      await db.query("delete from bookings where email like 'e2e-adm-%'");
      await db.query("delete from electricians where email like 'e2e-adm-%'");
      await db.query("delete from bans where email like 'e2e-adm-%'");
      await db.query("delete from users where email like 'e2e-adm-%'");
      await db.query("delete from pending_signups where email like 'e2e-adm-%'");
      await forgetTries();
      await db.query("delete from admin_log where ip like '198.51.100.%'");
    }
    await app?.close();
  });

  test('new tables have Row Level Security on', async () => {
    const { rows } = await db.query("select relrowsecurity as on from pg_class where relnamespace = 'public'::regnamespace and relname in ('bans','admin_sessions','admin_log')");
    expect(rows).toEqual([{ on: true }, { on: true }, { on: true }]);
  });

  test('only the website can call the API; health stays open', async () => {
    const direct = request(app.getHttpServer());
    expect((await direct.get('/api/health')).status).toBe(200);
    expect((await direct.get('/api/auth/me')).status).toBe(403);
    expect((await direct.get('/api/auth/me').set('X-Proxy-Secret', 'x'.repeat(40)).set('X-Forwarded-For', '203.0.113.9')).status).toBe(403);
    expect((await direct.post('/api/auth/login').send(ADMIN)).status).toBe(403);
    expect((await browser().get('/api/auth/me')).status).toBe(200);
  });

  test('limits follow the address the website reports, not X-Forwarded-For', async () => {
    const b = browser();
    const left = async (xff: string) => Number((await b.get('/api/auth/me').set('X-Forwarded-For', xff)).headers['x-ratelimit-remaining']);
    const first = await left('203.0.113.1');
    expect(await left('203.0.113.2')).toBe(first - 1);
    expect(await left('203.0.113.3')).toBe(first - 2);
  });

  // Counted per address for 15 minutes: a run right after another one must not start with the old count.
  const forgetTries = () => db.query("delete from auth_limits where key like 'admin-ip:%' or key like 'admin-all:%'");
  const reads = ['overview', 'users', 'bookings', 'applications', 'log', 'complaints', 'settings', 'notifications'];
  test('every admin route refuses visitors, customers and professionals', async () => {
    for (const b of [browser(), buyerBrowser, proBrowser]) {
      for (const p of [...reads, `users/${buyerId}`]) expect([p, (await b.get(`/api/admin/${p}`)).status]).toEqual([p, 401]);
      for (const p of ['ban', 'unban', 'identity']) expect([p, (await b.post(`/api/admin/users/${buyerId}/${p}`, { reason: 'x x x', password: ADMIN.password })).status]).toEqual([p, 401]);
      for (const p of ['settings', 'notifications/read', `applications/${buyerId}/review`, `complaints/${buyerId}/resolve`]) expect([p, (await b.post(`/api/admin/${p}`, { approval: 'auto', approve: true, upTo: '1' })).status]).toEqual([p, 401]);
      expect((await b.get('/api/analytics/summary')).status).toBe(401);
    }
    const forged = await browser().get('/api/admin/users').set('Cookie', `vf_admin=${'A'.repeat(43)}; vf_session=${'A'.repeat(43)}`);
    expect(forged.status).toBe(401);
  });

  test('the normal login opens the admin panel with the right password only; 5 wrong ones pause that address', async () => {
    const guesser = browser();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await guesser.post('/api/auth/login', { email: ADMIN.email, password: `guess-${i}` })).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await guesser.post('/api/auth/login', ADMIN)).status).toBe(429);

    const r = await admin.post('/api/auth/login', { email: ADMIN.email.toUpperCase(), password: ADMIN.password });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ user: null, admin: true });
    const cookie = cookies(r).find((c) => c.startsWith('vf_admin='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect((await admin.get('/api/auth/me')).body).toEqual({ user: null, admin: true });
    for (const p of reads) expect([p, (await admin.get(`/api/admin/${p}`)).status]).toEqual([p, 200]);
    expect((await admin.get('/api/analytics/summary?days=1')).status).toBe(200);
  });

  test("nobody can sign up with the admin's address, or reset its password", async () => {
    const before = mail.outbox.length;
    const b = browser();
    const r = await b.post('/api/auth/signup', { name: 'Fake Boss', email: ADMIN.email, phone: '9876500033', password: 'monsoon-kite-42' });
    expect(r.status).toBe(201); // the same answer as always
    expect((await b.post('/api/auth/password/forgot', { email: ADMIN.email })).status).toBe(200);
    await new Promise((done) => setTimeout(done, 400));
    expect(mail.outbox).toHaveLength(before);
    expect((await db.query('select 1 from pending_signups where email = $1', [ADMIN.email])).rowCount).toBe(0);
  });

  test('lists, search and details of buyers and professionals', async () => {
    const date = new Date(Date.now() + 5.5 * 3600e3 + 2 * 86400e3).toISOString().slice(0, 10);
    const booked = await buyerBrowser.post('/api/bookings', { ...buyer, service: 'AC repair', address: '12 MG Road 411001', city: 'Pune', date, notes: '<b>gate 2</b>' });
    expect(booked.status).toBe(201);
    expect((await proBrowser.post('/api/jobs/profile', { city: 'Pune', services: ['Wiring & rewiring'], skills: 'wiring', experience: 4 })).status).toBe(200);

    const find = async (q: string) => (await admin.get(`/api/admin/users?${q}`)).body.rows.map((u: { id: string }) => u.id);
    expect(await find(`role=customer&q=${encodeURIComponent(buyer.email)}`)).toEqual([buyerId]);
    expect(await find(`role=pro&q=${encodeURIComponent(buyer.email)}`)).toEqual([]);
    expect(await find('q=98765%2000022')).toContain(proId);
    expect(await find('q=100%25')).toEqual([buyerId]); // % is a character here, not a wildcard
    expect(await find(`q=${encodeURIComponent("' or 1=1 --")}`)).toEqual([]);
    expect((await admin.get('/api/admin/users?page=-1&role=boss&status=x')).status).toBe(200);
    expect((await admin.get('/api/admin/users/not-an-id')).status).toBe(400);
    expect((await admin.get('/api/admin/users/00000000-0000-4000-8000-000000000000')).status).toBe(404);

    const b = (await admin.get(`/api/admin/users/${buyerId}`)).body;
    expect(b.user).toMatchObject({ ...buyer, phone: '+919876500011', role: 'customer', bannedAt: null, sessions: 1 });
    expect(b.identity).toBeNull();
    expect(b.bookings).toMatchObject([{ ref: booked.body.ref, service: 'AC repair', city: 'Pune', date }]);
    const p = await admin.get(`/api/admin/users/${proId}`);
    expect(p.body.identity).toMatchObject({ aadhaar: `XXXX XXXX ${number.slice(-4)}`, dob: '1990-01-02' });
    expect(p.body.applications).toMatchObject([{ skills: 'wiring', city: 'Pune', experience: 4 }]);
    expect(p.text).not.toContain(number);
    expect(p.text).not.toMatch(/scrypt|password/i);
    expect((await admin.get(`/api/admin/bookings?q=${booked.body.ref}`)).body).toMatchObject({ total: 1, rows: [{ ref: booked.body.ref, banned: false }] });
    expect((await admin.get('/api/admin/applications?q=wiring')).body.rows[0]).toMatchObject({ skills: 'wiring' });
  });

  test('the full Aadhaar number needs the password again and is logged', async () => {
    const wrong = await admin.post(`/api/admin/users/${proId}/identity`, { password: 'nope' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.fields.password).toBeDefined();
    const r = await admin.post(`/api/admin/users/${proId}/identity`, { password: ADMIN.password });
    expect(r.body).toMatchObject({ number, dob: '1990-01-02' });
    expect(r.body.photo).toBe(cardPhoto());
    expect((await admin.post(`/api/admin/users/${buyerId}/identity`, { password: ADMIN.password })).status).toBe(404);
    expect((await admin.get('/api/admin/log')).body.rows[0]).toMatchObject({ action: 'identity_view', userId: proId });
  });

  test('a ban ends the session, and login, reset and booking stop working', async () => {
    expect((await buyerBrowser.get('/api/auth/me')).body.user.id).toBe(buyerId);
    expect((await admin.post(`/api/admin/users/${buyerId}/ban`, { reason: '' })).status).toBe(400);
    expect((await admin.post(`/api/admin/users/${buyerId}/ban`, { reason: 'Abusive on site' }).set('Origin', 'https://evil.example')).status).toBe(403);
    expect((await admin.post(`/api/admin/users/${buyerId}/ban`, { reason: 'Abusive on site' })).status).toBe(200);
    expect((await admin.post(`/api/admin/users/${buyerId}/ban`, { reason: 'Again' })).status).toBe(200); // harmless twice

    expect((await buyerBrowser.get('/api/auth/me')).body.user).toBeNull();
    expect((await buyerBrowser.get('/api/bookings/mine')).status).toBe(401);
    const login = await browser().post('/api/auth/login', { email: buyer.email, password: 'monsoon-kite-42' });
    expect(login.status).toBe(403);
    expect(login.body.reason).toBe('banned');
    expect(cookies(login).filter((c) => /^vf_session=[\w-]{20}/.test(c))).toEqual([]);
    expect((await browser().post('/api/auth/login', { email: buyer.email, password: 'wrong-password' })).status).toBe(401); // does not tell strangers

    const before = mail.outbox.length;
    await browser().post('/api/auth/password/forgot', { email: buyer.email });
    await new Promise((done) => setTimeout(done, 400));
    expect(mail.outbox).toHaveLength(before);
    const banned = (await admin.get(`/api/admin/users?status=banned&q=${encodeURIComponent(buyer.email)}`)).body.rows;
    expect(banned).toMatchObject([{ id: buyerId, banReason: 'Abusive on site' }]);
  });

  test('a session row that slips in after the ban is worth nothing', async () => {
    const { hashToken } = await import('../../src/auth/tokens');
    await db.query("insert into sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 day')", [buyerId, hashToken('late-session-token')]);
    expect((await browser().get('/api/auth/me').set('Cookie', 'vf_session=late-session-token')).body.user).toBeNull();
  });

  test('banned people cannot come back with another spelling, the same mobile or the same Aadhaar', async () => {
    const refused = async (body: Record<string, unknown> & { email: string }) => {
      const r = await signUp(browser(), body);
      expect(r.status).toBe(403);
      expect(r.body.reason).toBe('banned');
      expect((await db.query('select 1 from users where email = $1', [body.email])).rowCount).toBe(0);
    };
    await refused({ email: buyer.email.replace('@', '+again@') });
    await refused({ email: `e2e-adm-new-${stamp}@example.com`, phone: buyer.phone });

    await admin.post(`/api/admin/users/${proId}/ban`, { reason: 'Fake card' });
    expect((await proBrowser.get('/api/auth/me')).body.user).toBeNull();
    await db.query('delete from users where id = $1', [proId]); // the ban outlives the account
    await refused({ email: `e2e-adm-pro2-${stamp}@example.com`, phone: '9876500044', role: 'pro', aadhaar: number, dob: '1990-01-02', aadhaarPhoto: cardPhoto(), consent: 'yes' });
  });

  test('lifting a ban lets them log in again', async () => {
    expect((await admin.post(`/api/admin/users/${buyerId}/unban`)).status).toBe(200);
    expect((await browser().post('/api/auth/login', { email: buyer.email, password: 'monsoon-kite-42' })).status).toBe(200);
    const log = (await admin.get('/api/admin/log')).body.rows.map((l: { action: string }) => l.action);
    expect(log.slice(0, 3)).toEqual(['unban', 'ban', 'ban']);
    expect(log).toEqual(expect.arrayContaining(['login', 'login_failed']));
  });

  test('logging out ends the admin session; so does a new password in the environment', async () => {
    const second = browser();
    const cookie = cookies(await second.post('/api/auth/login', ADMIN)).find((c) => c.startsWith('vf_admin='))!.split(';')[0];
    const changed = await start({ ADMIN_PASSWORD: 'Another@e2e-password-2' });
    try {
      expect((await browser(newIp(), changed).get('/api/admin/overview').set('Cookie', cookie)).status).toBe(401);
    } finally {
      await changed.close();
    }
    expect((await second.get('/api/admin/overview')).status).toBe(200);
    expect((await second.post('/api/auth/logout')).status).toBe(200);
    expect((await browser().get('/api/admin/overview').set('Cookie', cookie)).status).toBe(401);
    // the open panel asking for notifications does not keep the admin signed in
    await db.query("update admin_sessions set last_seen_at = now() - interval '50 minutes'");
    expect((await admin.get('/api/admin/notifications')).status).toBe(200);
    expect((await db.query("select 1 from admin_sessions where last_seen_at > now() - interval '40 minutes'")).rowCount).toBe(0);
    await db.query("update admin_sessions set last_seen_at = now() - interval '61 minutes'");
    expect((await admin.get('/api/admin/overview')).status).toBe(401); // idle for an hour
  });

  test('without ADMIN_EMAIL there is no admin at all', async () => {
    const none = await start({ ADMIN_EMAIL: '', ADMIN_PASSWORD: '' });
    try {
      expect((await browser(newIp(), none).post('/api/auth/login', ADMIN)).status).toBe(401);
      expect((await browser(newIp(), none).get('/api/admin/users')).status).toBe(401);
    } finally {
      await none.close();
    }
  });
});
