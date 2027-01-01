import { Inject, Injectable } from '@nestjs/common';
import { Limit, LimitsService } from '../auth/limits.service';
import type { User } from '../auth/sessions.service';
import { sameBytes } from '../auth/tokens';
import { ApiError } from '../common/api-error';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { type Note, NotificationsService } from '../notifications/notifications.service';
import { NotifyService } from '../notify/notify.service';
import type { ProfileInput } from './jobs.schemas';
import { startCode } from './start-code';

export type Approval = 'manual' | 'auto';
export type ProStatus = 'new' | 'approved' | 'rejected';

const TODAY = `(now() at time zone 'Asia/Kolkata')::date`;
/** Booking b can still be taken. */
const OPEN = `b.status = 'new' and b.service_date >= ${TODAY} and not exists (select 1 from bans x where x.user_id = b.user_id)`;
/** Professional e (a listing) does this kind of job: listed, switched on, same city and service. All of them are told. */
const FITS = `e.user_id is not null and e.status = 'approved' and e.available and e.city = b.city and b.service = any(e.services)
  and e.user_id is distinct from b.user_id
  and not exists (select 1 from bans x where x.user_id = e.user_id)
  and not exists (select 1 from job_passes p where p.booking_id = b.id and p.user_id = e.user_id)`;
/** They have an unfinished job on that day: they see the request, but can accept it only once they are free. */
const TAKEN = `exists (select 1 from bookings j where j.pro_id = e.user_id and j.service_date = b.service_date and j.status in ('accepted', 'arrived'))`;

/** Wrong start codes for one booking. */
const CODE_TRIES: Limit = { kind: 'start-code', max: 5, windowSeconds: 15 * 60 };

const UNIQUE_VIOLATION = '23505';
const GONE = 'This request is no longer open: somebody else took it, or the customer cancelled.';
const BUSY = 'You already have a job on that day. Finish it first, then you can take another one.';

interface Job {
  id: string;
  ref: string;
  service: string;
  city: string;
  date: string;
  userId: string | null;
}
const JOB = `b.id, b.ref, b.service, b.city, to_char(b.service_date, 'YYYY-MM-DD') as date, b.user_id as "userId"`;

/** "5 Jan 2027" */
export const niceDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const what = (j: Pick<Job, 'service' | 'city' | 'date'>) => `${j.service} in ${j.city} on ${niceDate(j.date)}`;

/** From a professional's listing to the finished job. What the customer does with a booking is in BookingsService. */
@Injectable()
export class JobsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly limits: LimitsService,
    private readonly notes: NotificationsService,
    private readonly notify: NotifyService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ── The listing ───────────────────────────────────────────────────────────

  async approval(): Promise<Approval> {
    const { rows } = await this.db.query<{ value: string }>("select value from settings where key = 'pro_approval'");
    return rows[0]?.value === 'auto' ? 'auto' : 'manual';
  }

  async setApproval(value: Approval): Promise<void> {
    await this.db.query("insert into settings (key, value) values ('pro_approval', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [value]);
  }

  /**
   * Saves the application. Listed at once when approval is automatic, otherwise once the admin approves it.
   * A listed professional may drop services freely; new ones, or another city, need approval again. Whoever
   * the admin turned down is never listed automatically.
   */
  async saveProfile(user: User, input: ProfileInput): Promise<ProStatus> {
    const before = (
      await this.db.query<{ status: ProStatus; services: string[]; city: string; refused: boolean }>(
        'select status, services, city, rejected_at is not null as refused from electricians where user_id = $1',
        [user.id],
      )
    ).rows[0];
    const less = before?.status === 'approved' && before.city === input.city && input.services.every((s) => before.services.includes(s));
    const status: ProStatus = less || (!before?.refused && (await this.approval()) === 'auto') ? 'approved' : 'new';
    await this.db.query(
      `insert into electricians as e (user_id, name, phone, email, city, services, skills, experience_years, license, status, approved_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text, case when $10::text = 'approved' then now() end)
       on conflict (user_id) do update set name = $2, phone = $3, email = $4, city = $5, services = $6, skills = $7, experience_years = $8, license = $9,
         status = $10::text, approved_at = case when $10::text = 'approved' then coalesce(e.approved_at, now()) end, updated_at = now()`,
      [user.id, user.name, user.phone, user.email, input.city, input.services, input.skills, input.experience, input.license, status],
    );
    if (!less) {
      const offers = `${input.services.length} service${input.services.length === 1 ? '' : 's'} in ${input.city}`;
      await this.notes.toAdmin(
        status === 'approved' ? { kind: 'listed', title: `${user.name} is now listed`, body: `${offers}, approved automatically.` } : { kind: 'application', title: `${user.name} is waiting for your approval`, body: offers },
        user.id,
      );
    }
    if (!before) {
      this.notify.lead({ kind: 'electrician', name: user.name, city: input.city, phone: user.phone, email: user.email, skills: input.services.join(', '), experience: input.experience, license: input.license });
    }
    return status;
  }

  async setAvailable(userId: string, available: boolean): Promise<void> {
    const r = await this.db.query('update electricians set available = $2 where user_id = $1', [userId, available]);
    if (!r.rowCount) throw new ApiError(404, 'Send your application first.');
  }

  // ── The professional's page ───────────────────────────────────────────────

  async board(userId: string) {
    const [profile, rating, open, mine] = await Promise.all([
      this.db.query('select status, city, services, skills, experience_years as experience, license, available from electricians where user_id = $1', [userId]),
      this.db.query('select round(avg(stars), 1)::float as stars, count(*)::int as n from reviews where pro_id = $1', [userId]),
      // Nothing about the customer before the job is accepted.
      this.db.query(
        `select b.id, b.service, b.city, to_char(b.service_date, 'YYYY-MM-DD') as date, b.created_at as "createdAt", ${TAKEN} as busy
           from bookings b join electricians e on e.user_id = $1 where ${OPEN} and ${FITS} order by b.service_date, b.created_at limit 50`,
        [userId],
      ),
      // Contact details only while there is a job to do.
      this.db.query(
        `select b.id, b.ref, b.status, b.service, b.city, to_char(b.service_date, 'YYYY-MM-DD') as date, b.name, r.stars, b.completed_at as "completedAt",
                case when a.active then b.phone end as phone, case when a.active then b.address end as address, case when a.active then b.notes end as notes
           from bookings b left join reviews r on r.booking_id = b.id cross join lateral (select b.status in ('accepted', 'arrived') as active) a
          where b.pro_id = $1 order by a.active desc, case when a.active then b.service_date end, b.service_date desc, b.created_at desc limit 60`,
        [userId],
      ),
    ]);
    return { profile: profile.rows[0] ?? null, rating: rating.rows[0], open: open.rows, jobs: mine.rows };
  }

  // ── A request and its answers ─────────────────────────────────────────────

  /** Tells every professional of that city who offers the service. On the website only: no emails about jobs. Returns how many. */
  async announce(bookingId: string): Promise<number> {
    const { rows } = await this.db.query<Job & { proId: string }>(
      `select ${JOB}, e.user_id as "proId" from bookings b cross join electricians e where b.id = $1 and ${OPEN} and ${FITS}`,
      [bookingId],
    );
    if (!rows.length) return 0;
    await this.notes.toUsers(rows.map((r) => r.proId), { kind: 'request', title: `New request: ${rows[0].service}`, body: `${rows[0].city}, ${niceDate(rows[0].date)}. The first to accept gets it.` });
    return rows.length;
  }

  async accept(user: User, id: string): Promise<void> {
    let job: Job | undefined;
    try {
      // One statement: of two professionals who accept at the same moment, only one finds the booking still 'new'.
      const { rows } = await this.db.query<Job>(
        `update bookings b set status = 'accepted', pro_id = $2, accepted_at = now() from electricians e
          where b.id = $1 and e.user_id = $2 and ${OPEN} and ${FITS} and not ${TAKEN} returning ${JOB}`,
        [id, user.id],
      );
      job = rows[0];
    } catch (e) {
      if ((e as { code?: string }).code !== UNIQUE_VIOLATION) throw e;
      throw new ApiError(409, BUSY);
    }
    if (!job) {
      const busy = await this.db.query("select 1 from bookings j join bookings b on b.id = $1 and b.status = 'new' where j.pro_id = $2 and j.service_date = b.service_date and j.status in ('accepted', 'arrived')", [id, user.id]);
      throw new ApiError(409, busy.rowCount ? BUSY : GONE);
    }
    await this.notes.toAdmin({ kind: 'accepted', title: `${user.name} accepted a job`, body: `${what(job)} (${job.ref})` }, user.id);
    await this.toCustomer(job, { kind: 'accepted', title: `${user.name} will do your ${job.service}`, body: `${niceDate(job.date)}. Mobile ${user.phone}. Give your start code only when they are at your door.` });
  }

  /** "Not for me": the request leaves this professional's list. */
  async pass(userId: string, id: string): Promise<void> {
    await this.db.query("insert into job_passes (booking_id, user_id) select id, $2 from bookings where id = $1 and status = 'new' on conflict do nothing", [id, userId]);
  }

  /** The professional cannot go after all: the booking is offered to the others again. */
  async release(user: User, id: string): Promise<void> {
    if (!(await this.giveBack(user, id))) throw new ApiError(409, 'This job cannot be given back any more.');
  }

  /** For a ban, or a listing the admin takes down: every job not started yet goes back to the others. */
  async releaseAll(user: Pick<User, 'id' | 'name'>): Promise<void> {
    await this.giveBack(user, null);
  }

  private async giveBack(user: Pick<User, 'id' | 'name'>, id: string | null): Promise<number> {
    const { rows } = await this.db.query<Job>(
      `with back as (
         update bookings b set status = 'new', pro_id = null, accepted_at = null
          where b.pro_id = $1 and b.status = 'accepted' and ($2::uuid is null or b.id = $2) returning ${JOB}
       ), pass as (insert into job_passes (booking_id, user_id) select id, $1 from back on conflict do nothing)
       select * from back`,
      [user.id, id],
    );
    for (const job of rows) {
      const told = await this.announce(job.id);
      await this.notes.toAdmin({ kind: told ? 'released' : 'no_pro', title: `${user.name} is not going any more`, body: `${what(job)} (${job.ref}). ${this.toldText(told)}` }, user.id);
      await this.toCustomer(job, { kind: 'released', title: `${user.name} cannot come`, body: `We are asking the others for ${what(job)}. Your start code stays the same.` });
    }
    return rows.length;
  }

  /** At the door: the customer's code starts the job. */
  async arrive(user: User, id: string, code: string): Promise<void> {
    const { rows } = await this.db.query<{ status: string }>('select status from bookings where id = $1 and pro_id = $2', [id, user.id]);
    if (!rows[0]) throw new ApiError(404, 'This is not one of your jobs.');
    if (rows[0].status !== 'accepted') throw new ApiError(409, 'This job has already started or is over.');
    if (!(await this.limits.take(CODE_TRIES, id))) {
      const wait = (await this.limits.blockedFor(CODE_TRIES, id)) || 60;
      throw new ApiError(429, `Too many wrong codes. Try again in ${Math.ceil(wait / 60)} minutes.`, { retryAfter: wait }, { 'Retry-After': String(wait) });
    }
    if (!sameBytes(Buffer.from(code), Buffer.from(startCode(this.config.auth.secret, id)))) {
      const wrong = 'That is not the code of this booking. Ask the customer to read it again.';
      throw new ApiError(400, wrong, { fields: { code: wrong } });
    }
    const job = await this.step(id, user.id, 'accepted', 'arrived');
    await this.limits.clear(CODE_TRIES, id);
    await this.notes.toAdmin({ kind: 'arrived', title: `${user.name} has reached the customer`, body: `${what(job)} (${job.ref})` }, user.id);
    if (job.userId) await this.notes.toUsers([job.userId], { kind: 'arrived', title: 'The work has started', body: `${user.name} entered your code for ${job.service}.` });
  }

  async complete(user: User, id: string): Promise<void> {
    const job = await this.step(id, user.id, 'arrived', 'completed');
    await this.notes.toAdmin({ kind: 'completed', title: `${user.name} finished a job`, body: `${what(job)} (${job.ref})` }, user.id);
    await this.toCustomer(job, { kind: 'completed', title: `How was ${user.name}?`, body: `${job.service} is done. Rate it, or tell us if something went wrong.` });
  }

  private async step(id: string, proId: string, from: 'accepted' | 'arrived', to: 'arrived' | 'completed'): Promise<Job> {
    const { rows } = await this.db.query<Job>(`update bookings b set status = $4, ${to}_at = now() where b.id = $1 and b.pro_id = $2 and b.status = $3 returning ${JOB}`, [id, proId, from, to]);
    if (!rows[0]) throw new ApiError(409, to === 'completed' ? 'Enter the customer’s code first. Then you can complete the job.' : 'This job has already started or is over.');
    return rows[0];
  }

  /** For the admin's message about a booking. */
  toldText(n: number): string {
    return n ? `${n} professional${n === 1 ? ' was' : 's were'} told.` : 'No professional is listed for this there.';
  }

  private async toCustomer(job: Job, note: Note): Promise<void> {
    if (job.userId) await this.notes.toUsers([job.userId], note);
  }
}
