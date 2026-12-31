import { Inject, Injectable, Logger } from '@nestjs/common';
import { unseal } from '../auth/identity';
import { ApiError } from '../common/api-error';
import { canonicalEmail } from '../common/fields';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import type { ListInput, UsersInput } from './admin.schemas';

const PAGE = 25;
const NOT_FOUND = 'This account does not exist.';

/** "%text%" for ILIKE, with the text's own wildcards taken literally. null = no search. */
const like = (q: string) => (q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null);
/** Digits of a search, so "98765 43210" finds +919876543210. null when it is not a phone search. */
const digits = (q: string) => (/^[\d\s+()-]{4,}$/.test(q) ? `%${q.replace(/\D/g, '').replace(/^0+/, '')}%` : null);

const BOOKING = `b.id, b.ref, b.status, b.name, b.phone, b.email, b.city, b.service, to_char(b.service_date, 'YYYY-MM-DD') as date,
  b.company, b.notes, b.created_at as "createdAt", b.user_id as "userId"`;
const APPLICATION = `e.id, e.status, e.name, e.phone, e.email, e.city, e.skills, e.experience_years as experience, e.license, e.created_at as "createdAt", e.user_id as "userId"`;

@Injectable()
export class AdminService {
  private readonly logger = new Logger('Admin');

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async overview() {
    const { rows } = await this.db.query(
      `select (select count(*)::int from users where role = 'customer') as buyers,
              (select count(*)::int from users where role = 'pro') as pros,
              (select count(*)::int from bans) as banned,
              (select count(*)::int from bookings) as bookings,
              (select count(*)::int from bookings where created_at > now() - interval '7 days') as "bookingsWeek",
              (select count(*)::int from users where created_at > now() - interval '7 days') as "signupsWeek",
              (select count(*)::int from electricians) as applications,
              (select count(*)::int from admin_log where action = 'login_failed' and created_at > now() - interval '7 days') as "failedLoginsWeek"`,
    );
    const top = await this.db.query('select service, count(*)::int as n from bookings group by service order by n desc, service limit 8');
    const cities = await this.db.query('select city, count(*)::int as n from bookings group by city order by n desc, city limit 8');
    const latest = await this.db.query(`select ${BOOKING} from bookings b order by b.created_at desc limit 5`);
    return { totals: rows[0], services: top.rows, cities: cities.rows, latest: latest.rows };
  }

  async users({ role, status, q, page }: UsersInput) {
    return this.page(
      `select u.id, u.name, u.email, u.phone, u.role, u.created_at as "createdAt", u.last_login_at as "lastLoginAt",
              x.created_at as "bannedAt", x.reason as "banReason",
              (select count(*)::int from bookings b where b.user_id = u.id) as bookings, a.city, a.skills`,
      `from users u left join bans x on x.user_id = u.id
         left join lateral (select city, skills from electricians e where e.user_id = u.id order by e.created_at desc limit 1) a on true
        where ($1::text is null or u.role = $1) and ($2::text is null or ($2 = 'banned') = (x.id is not null))
          and ($3::text is null or u.name ilike $3 or u.email ilike $3 or u.phone like $4)`,
      'order by u.created_at desc, u.id',
      [role ?? null, status ?? null, like(q), digits(q)],
      page,
    );
  }

  async user(id: string) {
    const { rows } = await this.db.query<Record<string, unknown> & { details: Buffer | null }>(
      `select u.id, u.name, u.email, u.phone, u.role, u.created_at as "createdAt", u.last_login_at as "lastLoginAt",
              x.created_at as "bannedAt", x.reason as "banReason", i.details, i.consent_at as "consentAt",
              (select count(*)::int from sessions s where s.user_id = u.id and s.expires_at > now()) as sessions
         from users u left join bans x on x.user_id = u.id left join pro_identities i on i.user_id = u.id where u.id = $1`,
      [id],
    );
    if (!rows[0]) throw new ApiError(404, NOT_FOUND);
    const { details, consentAt, ...user } = rows[0];
    const bookings = await this.db.query(`select ${BOOKING} from bookings b where b.user_id = $1 order by b.created_at desc limit 100`, [id]);
    const applications = await this.db.query(`select ${APPLICATION} from electricians e where e.user_id = $1 order by e.created_at desc limit 20`, [id]);
    // Only the last four digits here; the rest needs the admin password (identity below).
    const known = details && this.readDetails(id, details);
    const identity = details ? { aadhaar: known ? `XXXX XXXX ${known.number.slice(-4)}` : null, dob: known?.dob ?? null, consentAt } : null;
    return { user, identity, bookings: bookings.rows, applications: applications.rows };
  }

  async identity(id: string): Promise<{ number: string; dob: string; photo: string }> {
    const { rows } = await this.db.query<{ details: Buffer; photo: Buffer }>('select details, photo from pro_identities where user_id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, 'There are no Aadhaar details for this account.');
    const known = this.readDetails(id, rows[0].details);
    if (!known) throw new ApiError(503, 'The Aadhaar details cannot be read: ID_ENCRYPTION_KEY is missing or has changed.');
    return { ...known, photo: `data:image/jpeg;base64,${unseal(this.config.identityKey!, 'photo', rows[0].photo).toString('base64')}` };
  }

  private readDetails(id: string, details: Buffer): { number: string; dob: string } | null {
    if (!this.config.identityKey) return null;
    try {
      return JSON.parse(unseal(this.config.identityKey, 'details', details).toString()) as { number: string; dob: string };
    } catch {
      this.logger.error(`identity of ${id} cannot be decrypted`);
      return null;
    }
  }

  /** Permanent, until lifted here. Ends every sign-in at once. Returns false when it was banned already. */
  async ban(id: string, reason: string): Promise<boolean> {
    const { rows } = await this.db.query<{ email: string }>('select email from users where id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, NOT_FOUND);
    const r = await this.db.query(
      `insert into bans (user_id, email, phone, aadhaar_hash, reason)
       select u.id, $2, u.phone, i.aadhaar_hash, $3 from users u left join pro_identities i on i.user_id = u.id where u.id = $1
       on conflict (user_id) do nothing`,
      [id, canonicalEmail(rows[0].email), reason],
    );
    await this.db.query('delete from sessions where user_id = $1', [id]);
    await this.db.query('update auth_codes set used_at = now() where user_id = $1 and used_at is null', [id]);
    return r.rowCount === 1;
  }

  async unban(id: string): Promise<boolean> {
    return (await this.db.query('delete from bans where user_id = $1', [id])).rowCount === 1;
  }

  async bookings({ q, page }: ListInput) {
    return this.page(
      `select ${BOOKING}, x.id is not null as banned`,
      `from bookings b left join bans x on x.user_id = b.user_id
        where $1::text is null or b.ref ilike $1 or b.name ilike $1 or b.email ilike $1 or b.city ilike $1 or b.service ilike $1 or b.phone like $2`,
      'order by b.created_at desc, b.id',
      [like(q), digits(q)],
      page,
    );
  }

  // Applications are open to people without an account, so a ban is matched by mobile and email too.
  async applications({ q, page }: ListInput) {
    return this.page(
      `select ${APPLICATION}, exists (select 1 from bans x where x.user_id = e.user_id or x.phone = e.phone or x.email = e.email) as banned`,
      `from electricians e
        where $1::text is null or e.name ilike $1 or e.email ilike $1 or e.city ilike $1 or e.skills ilike $1 or e.phone like $2`,
      'order by e.created_at desc, e.id',
      [like(q), digits(q)],
      page,
    );
  }

  async log({ page }: ListInput) {
    return this.page(
      'select l.id::text, l.action, l.detail, l.ip, l.created_at as "createdAt", l.user_id as "userId", u.name, u.email',
      'from admin_log l left join users u on u.id = l.user_id',
      'order by l.id desc',
      [],
      page,
    );
  }

  private async page(select: string, from: string, order: string, params: unknown[], page: number) {
    const n = params.length;
    const [rows, count] = await Promise.all([
      this.db.query(`${select} ${from} ${order} limit $${n + 1} offset $${n + 2}`, [...params, PAGE, (page - 1) * PAGE]),
      this.db.query<{ n: number }>(`select count(*)::int as n ${from}`, params),
    ]);
    return { rows: rows.rows, total: count.rows[0].n, page, pages: Math.max(1, Math.ceil(count.rows[0].n / PAGE)) };
  }
}
