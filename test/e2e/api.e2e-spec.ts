// End-to-end API tests against a REAL PostgreSQL database (local docker, CI service or a Supabase test project).
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/voltfix_test npm run test:e2e
// The schema is migrated automatically. Rows created here use e2e-*@example.com and are deleted afterwards.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { limitKey } from '../../src/auth/tokens';
import { loadConfig } from '../../src/config/config';
import { DatabaseService } from '../../src/database/database.service';
import { MailService } from '../../src/mail/mail.service';
import { RetentionService } from '../../src/retention/retention.service';

const DB_URL = process.env.TEST_DATABASE_URL;
const ADMIN_TOKEN = 'e2e-admin-token-0123456789';
const FRONTEND = 'http://frontend.test';
const SECRET = 'e2e-api-secret-'.padEnd(40, 'x');
const run = DB_URL ? describe : describe.skip;
if (!DB_URL) console.warn('TEST_DATABASE_URL is not set: skipping API e2e tests');

const inDays = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

run('VoltFix API (e2e, PostgreSQL)', () => {
  let app: NestExpressApplication;
  let db: DatabaseService;
  const http = () => request(app.getHttpServer());
  const email = `e2e-${Date.now()}@example.com`;
  let ref = '';
  let member: ReturnType<typeof request.agent>; // a signed-in customer: booking needs an account

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: DB_URL,
      ADMIN_TOKEN,
      FRONTEND_URL: FRONTEND,
      RETENTION_JOB: 'false',
      AUTH_SECRET: SECRET,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error', 'warn'] });
    configureApp(app, config);
    await app.init();
    db = app.get(DatabaseService);

    member = request.agent(app.getHttpServer());
    const signup = await member.post('/api/auth/signup').send({ name: 'E2E Test', email, phone: '9876543210', password: 'monsoon-kite-42' });
    const code = app.get(MailService).outbox.find((m) => m.to === email)?.text.match(/\n(\d{6})\n/)?.[1];
    const verified = await member.post('/api/auth/signup/verify').send({ ticket: signup.body.ticket, code });
    if (verified.status !== 200) throw new Error(`could not sign up the test customer: ${verified.status}`);
  });

  afterAll(async () => {
    if (db) {
      await db.query('delete from bookings where email like $1', ['e2e-%@example.com']);
      await db.query('delete from users where email = $1', [email]); // its session goes with it
      await db.query('delete from pending_signups where email = $1', [email]);
      await db.query('delete from auth_limits where key = $1', [limitKey(SECRET, 'send:signup', email)]);
      await db.query('delete from electricians where email like $1', ['e2e-%@example.com']);
      await db.query("delete from leads where name = 'E2E Contact'");
      await db.query("delete from events where sid like 'e2e%'");
    }
    await app?.close();
  });

  test('schema: tables exist and Row Level Security is on for all of them', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class
        where relnamespace = 'public'::regnamespace and relkind = 'r'
          and relname in ('bookings','electricians','leads','calculator_reports','events','schema_migrations')
        order by relname`,
    );
    expect(rows.map((r) => r.relname)).toEqual(['bookings', 'calculator_reports', 'electricians', 'events', 'leads', 'schema_migrations']);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  test('health, deep health and status alias', async () => {
    expect((await http().get('/api/health')).body).toMatchObject({ ok: true, service: 'VoltFix' });
    const deep = await http().get('/api/health?deep=1');
    expect(deep.status).toBe(200);
    expect(deep.body.db).toBe('up');
    expect((await http().get('/api/status')).body).toMatchObject({ ok: true, service: 'VoltFix API' });
  });

  test('security headers, no caching, no framework banner', async () => {
    const r = await http().get('/api/health');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  test('unknown API path → JSON 404', async () => {
    const r = await http().get('/api/nope');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Not found' });
  });

  test('calculator returns the plan and stores a report', async () => {
    const before = await db.query<{ n: string }>('select count(*) as n from calculator_reports');
    const r = await http()
      .post('/api/recommend')
      .send({ state: 'Odisha', consumerType: 'Residential', monthlyUnits: 360, monthlyBill: 3200, roofArea: 400, shadowPct: 5 });
    expect(r.status).toBe(200);
    expect(r.body.calc).toMatchObject({ recommendedKw: 3, netCost: 117000 });
    expect(r.body.ai).toBeUndefined(); // the AI integration was removed
    await new Promise((res) => setTimeout(res, 200)); // saved after the response
    const after = await db.query<{ n: string }>('select count(*) as n from calculator_reports');
    expect(Number(after.rows[0].n)).toBe(Number(before.rows[0].n) + 1);
  });

  test('calculator rejects bad input with per-field errors', async () => {
    const r = await http().post('/api/recommend').send({ monthlyUnits: -5, monthlyBill: 'x' });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.fields)).toEqual(expect.arrayContaining(['monthlyUnits', 'monthlyBill']));
  });

  test('booking without an account → 401, and nothing is stored', async () => {
    const guest = `e2e-guest-${Date.now()}@example.com`;
    const r = await http().post('/api/bookings').send({ name: 'E2E Guest', phone: '9876543210', email: guest, service: 'Solar AMC', city: 'Pune', date: inDays(2) });
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'Please log in to continue.' });
    expect((await db.query('select 1 from bookings where email = $1', [guest])).rowCount).toBe(0);
  });

  test('booking is stored with a VF- reference and normalised fields', async () => {
    const r = await member
      .post('/api/bookings')
      .send({ name: 'E2E Test', phone: '98765 43210', email: email.toUpperCase(), service: 'Solar AMC', city: 'Pune', date: inDays(2), website: '' });
    expect(r.status).toBe(201);
    expect(r.body.ok).toBe(true);
    expect(r.body.ref).toMatch(/^VF-[A-Z0-9]{8}$/);
    ref = r.body.ref;
    const { rows } = await db.query(
      "select phone, email, status, company, to_char(service_date, 'YYYY-MM-DD') as d from bookings where ref = $1",
      [ref],
    );
    expect(rows[0]).toEqual({ phone: '+919876543210', email, status: 'new', company: null, d: inDays(2) });
  });

  test('booking validation → 400 with per-field errors', async () => {
    const r = await member.post('/api/bookings').send({ name: 'x', phone: '1', email: 'bad', service: 'nope', city: 'nowhere', date: '2020-01-01' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/highlighted fields/);
    expect(Object.keys(r.body.fields).length).toBeGreaterThanOrEqual(4);
  });

  test('honeypot: bots get a fake success and nothing is stored', async () => {
    const r = await member
      .post('/api/bookings')
      .send({ name: 'Bot', phone: '9876543210', email, service: 'Solar AMC', city: 'Pune', date: inDays(2), website: 'http://spam' });
    expect(r.status).toBe(201);
    const { rows } = await db.query('select 1 from bookings where ref = $1', [r.body.ref]);
    expect(rows).toHaveLength(0);
  });

  test('there is no endpoint that lists bookings by email', async () => {
    const r = await http().get(`/api/bookings?email=${encodeURIComponent(email)}`);
    expect(r.status).toBe(404);
  });

  test('lookup needs ref AND email, and never returns the phone number', async () => {
    const ok = await http().post('/api/bookings/lookup').send({ items: [{ ref: ref.toLowerCase(), email }] });
    expect(ok.status).toBe(200);
    expect(ok.body.bookings).toHaveLength(1);
    expect(ok.body.bookings[0]).toMatchObject({ ref, service: 'Solar AMC', city: 'Pune', status: 'new', date: inDays(2) });
    expect(ok.body.bookings[0].phone).toBeUndefined();
    expect(ok.body.bookings[0].name).toBeUndefined();
    const wrong = await http().post('/api/bookings/lookup').send({ items: [{ ref, email: 'other@example.com' }] });
    expect(wrong.body.bookings).toEqual([]);
  });

  test('electrician application and contact message are stored', async () => {
    const e = await http().post('/api/electricians').send({ name: 'E2E Pro', phone: '9876543210', email, city: 'Delhi NCR', skills: 'wiring', experience: '4' });
    expect(e.status).toBe(201);
    const c = await http().post('/api/contact').send({ name: 'E2E Contact', phone: '9876543210', message: 'Hello there' });
    expect(c.status).toBe(201);
    const { rows } = await db.query('select experience_years from electricians where email = $1', [email]);
    expect(rows[0].experience_years).toBe(4);
  });

  test('CSRF: foreign browser origins are rejected; the site itself and FRONTEND_URL are allowed', async () => {
    const body = { name: 'E2E Contact', phone: '9876543210', message: 'Hello there' };
    expect((await http().post('/api/contact').set('Origin', 'https://evil.example').send(body)).status).toBe(403);
    // through the Next.js proxy: Origin = the site, X-Forwarded-Host = the site
    expect((await http().post('/api/contact').set('Origin', 'https://www.voltfix.in').set('X-Forwarded-Host', 'www.voltfix.in').send(body)).status).toBe(201);
    // a browser calling the API directly from FRONTEND_URL
    const cors = await http().post('/api/contact').set('Origin', FRONTEND).send(body);
    expect(cors.status).toBe(201);
    expect(cors.headers['access-control-allow-origin']).toBe(FRONTEND);
  });

  test('analytics events are stored; unknown names are rejected', async () => {
    const r = await http()
      .post('/api/events')
      .set('User-Agent', 'Mozilla/5.0 (iPhone)')
      .send({ events: [{ name: 'pageview', path: '/', sid: 'e2e12345', props: { source: 'e2e' } }] });
    expect(r.status).toBe(204);
    const { rows } = await db.query("select name, device, props from events where sid = 'e2e12345'");
    expect(rows[0]).toEqual({ name: 'pageview', device: 'mobile', props: { source: 'e2e' } });
    expect((await http().post('/api/events').send({ events: [{ name: 'drop_table', path: '/', sid: 'e2e12345' }] })).status).toBe(400);
  });

  test('analytics summary requires the admin token', async () => {
    expect((await http().get('/api/analytics/summary')).status).toBe(401);
    expect((await http().get('/api/analytics/summary').set('Authorization', 'Bearer wrong-token-wrong-token')).status).toBe(401);
    const r = await http().get('/api/analytics/summary?days=1').set('Authorization', `Bearer ${ADMIN_TOKEN}`);
    expect(r.status).toBe(200);
    expect(r.body.totals.events).toBeGreaterThanOrEqual(1);
    expect(r.body.funnels.customerBooking).toHaveLength(3);
  });

  test('oversized and malformed bodies get clean JSON errors', async () => {
    const big = await http().post('/api/contact').set('Content-Type', 'application/json').send(JSON.stringify({ message: 'x'.repeat(40_000) }));
    expect(big.status).toBe(413);
    expect(big.body).toEqual({ error: 'Request is too large.' });
    const bad = await http().post('/api/contact').set('Content-Type', 'application/json').send('{"name":');
    expect(bad.status).toBe(400);
    expect(typeof bad.body.error).toBe('string');
  });

  test('retention job deletes analytics older than 180 days', async () => {
    await db.query("insert into events (name, path, sid, device, created_at) values ('pageview', '/', 'e2eold1', 'desktop', now() - interval '200 days')");
    const purged = await app.get(RetentionService).purge();
    expect(purged.events).toBeGreaterThanOrEqual(1);
    const { rows } = await db.query("select 1 from events where sid = 'e2eold1'");
    expect(rows).toHaveLength(0);
  });

  // Keep last: it uses up this client's booking allowance.
  test('rate limit: 5 bookings per 10 minutes per visitor, counted per forwarded client IP', async () => {
    const send = (ip?: string) => {
      const r = member.post('/api/bookings');
      if (ip) r.set('X-Forwarded-For', ip);
      return r.send({ name: 'E2E Test', phone: '9876543210', email, service: 'Solar AMC', city: 'Pune', date: inDays(3) });
    };
    let last = await send();
    for (let i = 0; i < 6 && last.status !== 429; i++) last = await send();
    expect(last.status).toBe(429);
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    expect(last.body.retryAfter).toBeGreaterThan(0);
    // Another visitor relayed by the trusted Next.js proxy (loopback) still gets through.
    expect((await send('203.0.113.7')).status).toBe(201);
  });
});
