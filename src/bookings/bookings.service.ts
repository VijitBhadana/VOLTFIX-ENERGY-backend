import { Inject, Injectable } from '@nestjs/common';
import type { User } from '../auth/sessions.service';
import { ApiError } from '../common/api-error';
import { newRef } from '../common/fields';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { JobsService, niceDate } from '../jobs/jobs.service';
import { startCode } from '../jobs/start-code';
import { NotificationsService } from '../notifications/notifications.service';
import { NotifyService } from '../notify/notify.service';
import type { BookingInput, LookupInput } from './bookings.schemas';

export interface BookingSummary {
  ref: string;
  status: string;
  service: string;
  city: string;
  date: string;
  createdAt: Date;
  company?: string | null;
}
/** What the signed-in customer sees of a booking. */
export interface MyBooking extends BookingSummary {
  payment: string;
  address: string | null;
  /** For the professional at the door; only until the work has started. */
  code: string | null;
  pro: { name: string; phone: string | null; stars: number | null; ratings: number } | null;
  review: { stars: number; comment: string } | null;
  complaint: 'open' | 'resolved' | null;
}

const UNIQUE_VIOLATION = '23505';
/** Requests one account can have waiting: every one of them notifies professionals. */
const MAX_WAITING = 10;

@Injectable()
export class BookingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly notify: NotifyService,
    private readonly jobs: JobsService,
    private readonly notes: NotificationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Buys the service and offers it to the professionals. There is no payment gateway yet, so nothing is charged
   * (bookings.payment stays 'not_charged'). With one: create the order here, and call `offer` only when the
   * gateway has confirmed the payment.
   */
  async create(input: Omit<BookingInput, 'website'>, user: User): Promise<{ ref: string; code: string }> {
    const { rows } = await this.db.query<{ n: number }>("select count(*)::int as n from bookings where user_id = $1 and status = 'new' and service_date >= (now() at time zone 'Asia/Kolkata')::date", [user.id]);
    if (rows[0].n >= MAX_WAITING) throw new ApiError(409, `You have ${MAX_WAITING} bookings waiting for a professional. Cancel one first, or wait until one is accepted.`);
    const { id, ref } = await this.store(input, user.id);
    this.notify.lead({ kind: 'booking', ref, ...input });
    await this.offer(id, ref, input, user);
    return { ref, code: startCode(this.config.auth.secret, id) };
  }

  private async offer(id: string, ref: string, input: Omit<BookingInput, 'website'>, user: User): Promise<void> {
    const told = await this.jobs.announce(id);
    await this.notes.toAdmin(
      { kind: told ? 'booking' : 'no_pro', title: `${told ? 'New booking' : 'Nobody for a booking'}: ${input.service}`, body: `${user.name}, ${input.city}, ${niceDate(input.date)} (${ref}). ${this.jobs.toldText(told)}` },
      user.id,
    );
  }

  private async store(input: Omit<BookingInput, 'website'>, userId: string): Promise<{ id: string; ref: string }> {
    // 32^8 possible references; retry on the (very unlikely) collision.
    for (let attempt = 1; ; attempt++) {
      const ref = newRef();
      try {
        const { rows } = await this.db.query<{ id: string }>(
          `insert into bookings (ref, name, phone, email, city, service, service_date, company, notes, user_id, address)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
          [ref, input.name, input.phone, input.email, input.city, input.service, input.date, input.company || null, input.notes, userId, input.address],
        );
        return { id: rows[0].id, ref };
      } catch (e) {
        if ((e as { code?: string }).code !== UNIQUE_VIOLATION || attempt >= 3) throw e;
      }
    }
  }

  /** The account's own bookings (made while signed in), newest first. */
  async forUser(userId: string): Promise<MyBooking[]> {
    const { rows } = await this.db.query<MyBooking & { id: string }>(
      `select b.id, b.ref, b.status, b.payment, b.service, b.city, b.address, to_char(b.service_date, 'YYYY-MM-DD') as date, b.created_at as "createdAt", b.company,
              case when p.id is not null then json_build_object('name', p.name, 'phone', case when b.status in ('accepted', 'arrived') then p.phone end,
                'stars', (select round(avg(stars), 1)::float from reviews where pro_id = p.id), 'ratings', (select count(*)::int from reviews where pro_id = p.id)) end as pro,
              case when r.stars is not null then json_build_object('stars', r.stars, 'comment', r.comment) end as review,
              (select c.status from complaints c where c.booking_id = b.id order by c.created_at desc limit 1) as complaint
         from bookings b left join users p on p.id = b.pro_id left join reviews r on r.booking_id = b.id
        where b.user_id = $1 order by b.created_at desc limit 100`,
      [userId],
    );
    return rows.map(({ id, ...b }) => ({ ...b, code: b.status === 'new' || b.status === 'accepted' ? startCode(this.config.auth.secret, id) : null }));
  }

  /** Until the work has started. */
  async cancel(user: User, ref: string): Promise<void> {
    const { rows } = await this.db.query<{ service: string; date: string; proId: string | null }>(
      `update bookings set status = 'cancelled', cancelled_at = now() where ref = $1 and user_id = $2 and status in ('new', 'accepted')
       returning service, to_char(service_date, 'YYYY-MM-DD') as date, pro_id as "proId"`,
      [ref, user.id],
    );
    if (!rows[0]) throw new ApiError(409, 'This booking cannot be cancelled any more.');
    await this.tellCancelled(rows[0], ref, user);
  }

  /** The customer was banned: what they still had open is called off. */
  async cancelAll(user: Pick<User, 'id' | 'name'>): Promise<void> {
    const { rows } = await this.db.query<{ ref: string; service: string; date: string; proId: string | null }>(
      `update bookings set status = 'cancelled', cancelled_at = now() where user_id = $1 and status in ('new', 'accepted')
       returning ref, service, to_char(service_date, 'YYYY-MM-DD') as date, pro_id as "proId"`,
      [user.id],
    );
    for (const b of rows) await this.tellCancelled(b, b.ref, user);
  }

  private async tellCancelled(b: { service: string; date: string; proId: string | null }, ref: string, user: Pick<User, 'id' | 'name'>): Promise<void> {
    const body = `${b.service} on ${niceDate(b.date)} (${ref})`;
    if (b.proId) await this.notes.toUsers([b.proId], { kind: 'cancelled', title: 'A job was cancelled', body: `Please do not go: ${body}` });
    await this.notes.toAdmin({ kind: 'cancelled', title: `${user.name}: booking cancelled`, body }, user.id);
  }

  async rate(user: User, ref: string, stars: number, comment: string): Promise<void> {
    const { rows } = await this.db.query<{ proId: string; service: string }>(
      `with done as (select id, pro_id, service from bookings where ref = $1 and user_id = $2 and status = 'completed' and pro_id is not null),
            saved as (insert into reviews (booking_id, pro_id, stars, comment) select id, pro_id, $3::int, $4::text from done on conflict (booking_id) do nothing returning pro_id)
       select s.pro_id as "proId", d.service from saved s, done d`,
      [ref, user.id, stars, comment],
    );
    if (!rows[0]) throw new ApiError(409, 'You can rate a completed booking once.');
    await this.notes.toUsers([rows[0].proId], { kind: 'rated', title: `You got ${stars} star${stars === 1 ? '' : 's'}`, body: `For ${rows[0].service}.` });
  }

  /** Any time after a professional has accepted. The professional is not told. */
  async complain(user: User, ref: string, message: string): Promise<void> {
    const { rows } = await this.db.query<{ id: string; proId: string; service: string; pro: string }>(
      'select b.id, b.pro_id as "proId", b.service, p.name as pro from bookings b join users p on p.id = b.pro_id where b.ref = $1 and b.user_id = $2',
      [ref, user.id],
    );
    const b = rows[0];
    if (!b) throw new ApiError(409, 'You can complain once a professional has accepted the booking.');
    const saved = await this.db.query("insert into complaints (booking_id, pro_id, message) values ($1, $2, $3) on conflict (booking_id) where status = 'open' do nothing", [b.id, b.proId, message]);
    if (!saved.rowCount) throw new ApiError(409, 'We already have your complaint about this booking and are looking into it.');
    await this.notes.toAdmin({ kind: 'complaint', title: `Complaint about ${b.pro}`, body: `From ${user.name}, ${b.service} (${ref})` }, b.proId);
  }

  /**
   * A booking is only returned for its private reference AND the email it was made with,
   * and only non-sensitive fields (no name, phone or notes).
   */
  async lookup(items: LookupInput['items']): Promise<BookingSummary[]> {
    const { rows } = await this.db.query<BookingSummary>(
      `select b.ref, b.status, b.service, b.city, to_char(b.service_date, 'YYYY-MM-DD') as date, b.created_at as "createdAt"
         from unnest($1::text[], $2::text[]) with ordinality as q(ref, email, ord)
         join bookings b on b.ref = q.ref and b.email = q.email
        order by q.ord`,
      [items.map((i) => i.ref), items.map((i) => i.email)],
    );
    return rows;
  }
}
