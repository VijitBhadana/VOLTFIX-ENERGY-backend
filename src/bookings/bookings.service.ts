import { Injectable } from '@nestjs/common';
import { newRef } from '../common/fields';
import { DatabaseService } from '../database/database.service';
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

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class BookingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly notify: NotifyService,
  ) {}

  async create(input: Omit<BookingInput, 'website'>, userId: string): Promise<string> {
    // 32^8 possible references; retry on the (very unlikely) collision.
    for (let attempt = 1; ; attempt++) {
      const ref = newRef();
      try {
        await this.db.query(
          `insert into bookings (ref, name, phone, email, city, service, service_date, company, notes, user_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [ref, input.name, input.phone, input.email, input.city, input.service, input.date, input.company || null, input.notes, userId],
        );
        this.notify.lead({ kind: 'booking', ref, ...input });
        return ref;
      } catch (e) {
        if ((e as { code?: string }).code !== UNIQUE_VIOLATION || attempt >= 3) throw e;
      }
    }
  }

  /** The account's own bookings (made while signed in), newest first. */
  async forUser(userId: string): Promise<BookingSummary[]> {
    const { rows } = await this.db.query<BookingSummary>(
      `select ref, status, service, city, to_char(service_date, 'YYYY-MM-DD') as date, created_at as "createdAt", company
         from bookings where user_id = $1 order by created_at desc limit 100`,
      [userId],
    );
    return rows;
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
