// From a professional's application to the finished, rated job, against a REAL PostgreSQL database
// (see api.e2e-spec.ts for how to run). Rows made here use e2e-job-* addresses and are deleted afterwards.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { hashToken } from '../../src/auth/tokens';
import { loadConfig } from '../../src/config/config';
import { DatabaseService } from '../../src/database/database.service';
import { MailService } from '../../src/mail/mail.service';

const DB_URL = process.env.TEST_DATABASE_URL;
const run = DB_URL ? describe : describe.skip;
jest.setTimeout(60_000);

const stamp = Date.now();
const ADMIN = { email: `e2e-job-boss-${stamp}@example.com`, password: 'Boss@e2e-password-1' };
const PROXY_SECRET = 'e2e-proxy-secret-'.padEnd(40, 'p');
const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

run('Jobs (e2e, PostgreSQL)', () => {
  let app: NestExpressApplication, db: DatabaseService, mail: MailService;
  let ipCount = 0;
  const browser = (cookie = '') => {
    const agent = request.agent(app.getHttpServer());
    // A new address each time: these tests are not about the limits per visitor.
    const via = (r: request.Test) => {
      r.set('X-Proxy-Secret', PROXY_SECRET).set('X-Client-Ip', `198.18.${Math.floor(++ipCount / 250)}.${(ipCount % 250) + 1}`);
      return cookie ? r.set('Cookie', cookie) : r;
    };
    return { get: (p: string) => via(agent.get(p)), post: (p: string, body: object = {}) => via(agent.post(p)).send(body) };
  };
  type Browser = ReturnType<typeof browser>;
  interface Person { id: string; name: string; email: string; b: Browser }
  let people = 0;
  /** An account with a session, straight into the database: signing up is covered by auth.e2e-spec.ts. */
  const person = async (role: 'customer' | 'pro', name: string): Promise<Person> => {
    const n = ++people, email = `e2e-job-${n}-${stamp}@example.com`, token = `e2e-job-token-${n}-${stamp}`;
    const { rows } = await db.query<{ id: string }>("insert into users (email, name, phone, role, password_hash) values ($1, $2, $3, $4, 'x') returning id", [email, name, `+9198765${String(n).padStart(5, '0')}`, role]);
    await db.query("insert into sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 day')", [rows[0].id, hashToken(token)]);
    return { id: rows[0].id, name, email, b: browser(`vf_session=${token}`) };
  };
  const apply = (p: Person, services: string[], city = 'Delhi NCR') => p.b.post('/api/jobs/profile', { city, services, experience: 3 });
  const booking = { name: 'Asha Rao', phone: '9812345678', email: 'e2e-job-typed@example.com', address: '7 Lajpat Nagar, 110024', city: 'Delhi NCR', service: 'AC repair', notes: 'Third floor' };
  const buy = async (p: Person, extra: object = {}) => {
    const r = await p.b.post('/api/bookings', { ...booking, date: day(1), ...extra });
    expect(r.status).toBe(201);
    return r.body as { ref: string; code: string };
  };
  const board = async (p: Person) => (await p.b.get('/api/jobs')).body;
  const openIds = async (p: Person): Promise<string[]> => (await board(p)).open.map((o: { id: string }) => o.id);
  const mine = async (p: Person, ref: string) => (await p.b.get('/api/bookings/mine')).body.bookings.find((x: { ref: string }) => x.ref === ref);
  const bell = async (p: { b: Browser }) => (await p.b.get('/api/notifications')).body;
  const adminBell = async () => (await admin.get('/api/admin/notifications')).body.rows as { kind: string; title: string; body: string; about: string }[];
  const idOf = async (ref: string) => (await db.query<{ id: string }>('select id from bookings where ref = $1', [ref])).rows[0].id;
  const mode = (approval: string) => admin.post('/api/admin/settings', { approval });

  let admin: Browser, buyer: Person, ravi: Person, sana: Person, tariq: Person, mumbai: Person, plumber: Person;

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test', DATABASE_URL: DB_URL, FRONTEND_URL: 'http://frontend.test', RETENTION_JOB: 'false',
      AUTH_SECRET: 'e2e-job-secret-'.padEnd(40, 'x'), ID_ENCRYPTION_KEY: 'cd'.repeat(32), ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, PROXY_SECRET,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error', 'warn'] });
    configureApp(app, config);
    await app.init();
    db = app.get(DatabaseService);
    mail = app.get(MailService);
    await clean();
    admin = browser();
    expect((await admin.post('/api/auth/login', ADMIN)).status).toBe(200);
    [buyer, ravi, sana, tariq, mumbai, plumber] = [
      await person('customer', 'Asha Buyer'), await person('pro', 'Ravi Kumar'), await person('pro', 'Sana Khan'), await person('pro', 'Tariq Ali'), await person('pro', 'Meera Mumbai'), await person('pro', 'Paul Plumber'),
    ];
  });

  const clean = async () => {
    for (const sql of ["delete from bookings where user_id in (select id from users where email like 'e2e-job-%')", "delete from electricians where email like 'e2e-job-%'", "delete from bans where email like 'e2e-job-%'",
      "delete from notifications where user_id is null", "delete from users where email like 'e2e-job-%'", "delete from admin_log where ip like '198.18.%'", "delete from auth_limits where key like 'admin-%'",
      "update settings set value = 'manual' where key = 'pro_approval'"]) await db.query(sql);
  };
  afterAll(async () => {
    if (db) await clean();
    await app?.close();
  });

  test('new tables have Row Level Security on', async () => {
    const { rows } = await db.query("select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity");
    expect(rows).toEqual([]);
  });

  test('only professional accounts reach /api/jobs', async () => {
    for (const p of ['', '/profile', '/available', `/${buyer.id}/accept`, `/${buyer.id}/arrive`]) {
      const ask = (b: Browser) => (p ? b.post(`/api/jobs${p}`) : b.get('/api/jobs'));
      expect([p, (await ask(browser())).status, (await ask(buyer.b)).status]).toEqual([p, 401, 403]);
    }
    expect((await browser().get('/api/notifications')).status).toBe(401);
  });

  test('application: checked, and the services kept once each', async () => {
    expect((await apply(ravi, [])).body.fields.services).toBeDefined();
    expect((await apply(ravi, ['Rocket repair'])).status).toBe(400);
    const r = await apply(ravi, ['AC repair', 'AC repair', 'AC installation']);
    expect(r.body).toEqual({ ok: true, status: 'new' }); // manual is the default
    expect((await board(ravi)).profile).toMatchObject({ status: 'new', city: 'Delhi NCR', services: ['AC repair', 'AC installation'], available: true });
    expect((await adminBell())[0]).toMatchObject({ kind: 'application', about: ravi.id });
  });

  test('manual: no requests until the admin approves', async () => {
    const { ref } = await buy(buyer);
    expect((await adminBell())[0]).toMatchObject({ kind: 'no_pro' });
    expect(await openIds(ravi)).toEqual([]);
    expect((await ravi.b.post(`/api/jobs/${await idOf(ref)}/accept`)).status).toBe(409);
    const waiting = (await admin.get('/api/admin/applications?status=new&q=Ravi')).body.rows;
    expect(waiting).toHaveLength(1);
    expect((await admin.post(`/api/admin/applications/${waiting[0].id}/review`, { approve: true })).status).toBe(200);
    expect((await bell(ravi)).rows[0]).toMatchObject({ kind: 'approved', read: false });
    expect(await openIds(ravi)).toEqual([await idOf(ref)]); // a request from before is offered too
    expect((await buyer.b.post(`/api/bookings/${ref}/cancel`)).status).toBe(200);
    expect(await openIds(ravi)).toEqual([]);
  });

  test('automatic: listed at once; more services under manual need approval again, fewer do not', async () => {
    expect((await mode('whatever')).status).toBe(400);
    expect((await mode('auto')).status).toBe(200);
    for (const [p, services, city] of [[sana, ['AC repair'], 'Delhi NCR'], [tariq, ['AC repair'], 'Delhi NCR'], [mumbai, ['AC repair'], 'Mumbai'], [plumber, ['Leakage repair'], 'Delhi NCR']] as const) {
      expect((await apply(p, [...services], city)).body.status).toBe('approved');
    }
    expect((await adminBell())[0]).toMatchObject({ kind: 'listed', about: plumber.id });
    await mode('manual');
    expect((await apply(ravi, ['AC repair'])).body.status).toBe('approved');
    expect((await apply(ravi, ['AC repair', 'Waxing'])).body.status).toBe('new');
    await mode('auto');
    expect((await apply(ravi, ['AC repair'])).body.status).toBe('approved');
  });

  test('a booking tells every professional of that service in that city, and nobody else, on the website only', async () => {
    const before = mail.outbox.length;
    expect((await tariq.b.post('/api/jobs/available', { available: false })).status).toBe(200); // switched off
    const { ref, code } = await buy(buyer);
    expect((await adminBell())[0]).toMatchObject({ kind: 'booking', body: expect.stringContaining('2 professionals were told') });
    for (const [p, told] of [[ravi, true], [sana, true], [tariq, false], [mumbai, false], [plumber, false]] as const) {
      expect([p.name, (await bell(p)).rows[0]?.kind === 'request', (await openIds(p)).length]).toEqual([p.name, told, told ? 1 : 0]);
    }
    // Before accepting there is nothing about the customer in it, and never the code.
    const seen = JSON.stringify([(await board(ravi)).open, await bell(ravi)]);
    for (const secret of ['Asha', '9812345678', 'Lajpat', 'Third floor', ref, code]) expect(seen).not.toContain(secret);
    expect(await mine(buyer, ref)).toMatchObject({ status: 'new', code, pro: null, payment: 'not_charged' });

    // Two accept at the same moment: one gets it.
    const id = await idOf(ref);
    const answers = await Promise.all([ravi.b.post(`/api/jobs/${id}/accept`), sana.b.post(`/api/jobs/${id}/accept`)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const [winner, loser] = answers[0].status === 200 ? [ravi, sana] : [sana, ravi];
    expect(await openIds(loser)).toEqual([]);
    const job = (await board(winner)).jobs[0];
    expect(job).toMatchObject({ id, status: 'accepted', name: 'Asha Rao', phone: '+919812345678', address: booking.address, notes: 'Third floor' });
    expect(JSON.stringify(await board(winner))).not.toContain(code);
    expect((await adminBell())[0]).toMatchObject({ kind: 'accepted', about: winner.id });
    expect((await mine(buyer, ref)).pro).toMatchObject({ name: winner.name });
    expect((await bell(buyer)).rows[0]).toMatchObject({ kind: 'accepted', body: expect.stringContaining('+9198765') });

    // Not free that day any more: told all the same, but cannot accept. Free on another day.
    const count = (await bell(winner)).unread;
    const same = await buy(buyer), later = await buy(buyer, { date: day(2) });
    expect((await bell(winner)).unread).toBe(count + 2);
    expect((await board(winner)).open).toMatchObject([{ id: await idOf(same.ref), busy: true }, { id: await idOf(later.ref), busy: false }]);
    expect((await winner.b.post(`/api/jobs/${await idOf(same.ref)}/accept`)).body.error).toMatch(/already have a job/);
    for (const b of [same, later]) await buyer.b.post(`/api/bookings/${b.ref}/cancel`);

    // Only the winner, only with the right code, and 5 wrong ones pause it.
    expect((await loser.b.post(`/api/jobs/${id}/arrive`, { code })).status).toBe(404);
    expect((await winner.b.post(`/api/jobs/${id}/complete`)).status).toBe(409);
    expect((await buyer.b.post(`/api/bookings/${ref}/rate`, { stars: 5 })).status).toBe(409);
    const wrong = code === '123456' ? '654321' : '123456';
    const tries: number[] = [];
    for (let i = 0; i < 6; i++) tries.push((await winner.b.post(`/api/jobs/${id}/arrive`, { code: wrong })).status);
    expect(tries).toEqual([400, 400, 400, 400, 400, 429]);
    expect((await winner.b.post(`/api/jobs/${id}/arrive`, { code })).status).toBe(429);
    await db.query("delete from auth_limits where key like 'start-code:%'");
    expect((await winner.b.post(`/api/jobs/${id}/arrive`, { code: `${code.slice(0, 3)} ${code.slice(3)}` })).status).toBe(200);
    expect((await adminBell())[0]).toMatchObject({ kind: 'arrived', about: winner.id });
    expect(await mine(buyer, ref)).toMatchObject({ status: 'arrived', code: null });
    expect((await buyer.b.post(`/api/bookings/${ref}/cancel`)).status).toBe(409);
    expect((await winner.b.post(`/api/jobs/${id}/release`)).status).toBe(409);

    expect((await winner.b.post(`/api/jobs/${id}/complete`)).status).toBe(200);
    expect((await adminBell())[0]).toMatchObject({ kind: 'completed', about: winner.id });
    expect((await board(winner)).jobs[0]).toMatchObject({ status: 'completed', phone: null, address: null, notes: null });
    expect((await mine(buyer, ref)).pro.phone).toBeNull();

    // Rating and complaint: the customer of that booking only, once.
    const stranger = await person('customer', 'Someone Else');
    expect((await stranger.b.post(`/api/bookings/${ref}/rate`, { stars: 1 })).status).toBe(409);
    expect((await stranger.b.post(`/api/bookings/${ref}/complain`, { message: 'Not my booking at all' })).status).toBe(409);
    expect((await buyer.b.post(`/api/bookings/${ref}/rate`, { stars: 6 })).status).toBe(400);
    expect((await buyer.b.post(`/api/bookings/${ref}/rate`, { stars: 4, comment: 'Good' })).status).toBe(200);
    expect((await buyer.b.post(`/api/bookings/${ref}/rate`, { stars: 1 })).status).toBe(409);
    expect((await board(winner)).rating).toEqual({ stars: 4, n: 1 });
    expect((await buyer.b.post(`/api/bookings/${ref}/complain`, { message: 'Left the panel open' })).status).toBe(200);
    expect((await buyer.b.post(`/api/bookings/${ref}/complain`, { message: 'Left the panel open' })).status).toBe(409);
    expect(await mine(buyer, ref)).toMatchObject({ review: { stars: 4, comment: 'Good' }, complaint: 'open' });
    expect((await adminBell())[0]).toMatchObject({ kind: 'complaint', about: winner.id });
    const c = (await admin.get(`/api/admin/complaints?status=open&q=${ref}`)).body.rows[0];
    expect(c).toMatchObject({ message: 'Left the panel open', proId: winner.id, userId: buyer.id });
    expect((await admin.post(`/api/admin/complaints/${c.id}/resolve`)).status).toBe(200);
    expect((await mine(buyer, ref)).complaint).toBe('resolved');
    const sheet = (await admin.get(`/api/admin/users/${winner.id}`)).body;
    expect(sheet).toMatchObject({ rating: { stars: 4, n: 1 }, jobs: [{ ref, stars: 4 }], complaints: [{ ref, status: 'resolved' }] });
    expect((await admin.get(`/api/admin/bookings?status=completed&q=${encodeURIComponent(winner.name)}`)).body.rows[0]).toMatchObject({ ref, proName: winner.name });
    expect((await admin.get('/api/admin/overview')).body.totals).toMatchObject({ bookingsDone: expect.any(Number), complaintsOpen: expect.any(Number) });
    await tariq.b.post('/api/jobs/available', { available: true });
    expect(mail.outbox).toHaveLength(before); // no step of a job sends an email
  });

  test('saying no hides a request; giving a job back offers it to the others', async () => {
    const { ref, code } = await buy(buyer, { date: day(3) });
    const id = await idOf(ref);
    await tariq.b.post(`/api/jobs/${id}/pass`);
    expect(await openIds(tariq)).toEqual([]);
    expect((await ravi.b.post(`/api/jobs/${id}/accept`)).status).toBe(200);
    expect((await sana.b.post(`/api/jobs/${id}/release`)).status).toBe(409);
    expect((await ravi.b.post(`/api/jobs/${id}/release`)).status).toBe(200);
    expect(await openIds(ravi)).toEqual([]);
    expect(await openIds(sana)).toEqual([id]);
    expect(await mine(buyer, ref)).toMatchObject({ status: 'new', pro: null, code });
    expect((await bell(buyer)).rows[0]).toMatchObject({ kind: 'released' });
    // Cancelled after somebody accepted: they are told.
    await sana.b.post(`/api/jobs/${id}/accept`);
    await buyer.b.post(`/api/bookings/${ref}/cancel`);
    expect((await bell(sana)).rows[0]).toMatchObject({ kind: 'cancelled' });
    expect((await sana.b.post(`/api/jobs/${id}/arrive`, { code })).status).toBe(409);
  });

  test('two jobs on one day cannot be taken at the same moment', async () => {
    const [a, b] = [await buy(buyer, { date: day(4) }), await buy(buyer, { date: day(4) })];
    const ids = [await idOf(a.ref), await idOf(b.ref)];
    const r = await Promise.all(ids.map((id) => sana.b.post(`/api/jobs/${id}/accept`)));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    for (const x of [a, b]) await buyer.b.post(`/api/bookings/${x.ref}/cancel`);
  });

  test('a professional cannot take their own booking, nor one of the past', async () => {
    const own = await buy(ravi, { date: day(5) });
    expect((await ravi.b.post(`/api/jobs/${await idOf(own.ref)}/accept`)).status).toBe(409);
    await db.query('update bookings set service_date = $2 where ref = $1', [own.ref, day(-1)]);
    expect((await sana.b.post(`/api/jobs/${await idOf(own.ref)}/accept`)).status).toBe(409);
  });

  test('turned down: jobs go back, and automatic approval does not let them in again', async () => {
    const { ref } = await buy(buyer, { date: day(6) });
    const id = await idOf(ref);
    await ravi.b.post(`/api/jobs/${id}/accept`);
    const a = (await admin.get('/api/admin/applications?q=Ravi')).body.rows[0];
    await admin.post(`/api/admin/applications/${a.id}/review`, { approve: false });
    expect(await mine(buyer, ref)).toMatchObject({ status: 'new', pro: null });
    expect(await openIds(sana)).toEqual([id]);
    for (let i = 0; i < 2; i++) expect((await apply(ravi, ['AC repair'])).body.status).toBe('new'); // the mode is 'auto'
    expect((await admin.get('/api/admin/log')).body.rows.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['approve', 'reject', 'approval_mode', 'complaint_resolved']));

    // Banned professional: the same. Banned customer: the booking is cancelled and the professional told.
    await sana.b.post(`/api/jobs/${id}/accept`);
    expect((await admin.post(`/api/admin/users/${sana.id}/ban`, { reason: 'Rude' })).status).toBe(200);
    expect(await openIds(tariq)).toEqual([id]);
    await tariq.b.post(`/api/jobs/${id}/accept`);
    await admin.post(`/api/admin/users/${buyer.id}/ban`, { reason: 'Fake bookings' });
    expect((await db.query('select status from bookings where id = $1', [id])).rows[0].status).toBe('cancelled');
    expect((await bell(tariq)).rows[0]).toMatchObject({ kind: 'cancelled' });
  });

  test('the bell: read up to what was on screen, only your own', async () => {
    const { unread, rows } = await bell(tariq);
    expect(unread).toBeGreaterThan(1);
    expect((await tariq.b.post('/api/notifications/read', { upTo: rows[1].id })).status).toBe(200);
    expect((await bell(tariq)).unread).toBe(1);
    const others = (await bell(mumbai)).unread;
    await tariq.b.post('/api/notifications/read', { upTo: '999999999999' });
    expect([(await bell(tariq)).unread, (await bell(mumbai)).unread]).toEqual([0, others]);
    expect((await adminBell()).length).toBeGreaterThan(5);
  });

  test('ten bookings can wait at a time', async () => {
    const many = await person('customer', 'Many Bookings');
    for (let i = 0; i < 10; i++) await buy(many, { service: 'Termite control', date: day(i + 1) });
    expect((await many.b.post('/api/bookings', { ...booking, service: 'Termite control', date: day(20) })).status).toBe(409);
  });
});
