import { bookingSchema, lookupSchema } from '../../src/bookings/bookings.schemas';
import { calcSchema } from '../../src/calculator/calculator.controller';
import { ApiError } from '../../src/common/api-error';
import { REF_PATTERN, newRef, phone, todayIST } from '../../src/common/fields';
import { parseOrThrow } from '../../src/common/zod-validation.pipe';
import { eventsSchema } from '../../src/analytics/events.schema';

const inDays = (n: number) => new Date(Date.parse(todayIST()) + n * 86400e3).toISOString().slice(0, 10);
const booking = { name: 'Asha Rao', phone: '98765 43210', email: 'Asha@Example.com ', city: 'Pune', service: 'Solar AMC', address: '12 MG Road, Kothrud 411038', date: inDays(2) };

describe('validation', () => {
  test('phone numbers are normalised to +91XXXXXXXXXX', () => {
    expect(phone.parse('98765 43210')).toBe('+919876543210');
    expect(phone.parse('+91-98765-43210')).toBe('+919876543210');
    expect(phone.parse('09876543210')).toBe('+919876543210');
    expect(phone.safeParse('12345').success).toBe(false);
    expect(phone.safeParse('5876543210').success).toBe(false); // Indian mobiles start with 6-9
  });

  test('a valid booking is cleaned up', () => {
    const b = bookingSchema.parse(booking);
    expect(b.email).toBe('asha@example.com');
    expect(b.phone).toBe('+919876543210');
    expect(b.company).toBe('');
    expect(b.notes).toBe('');
  });

  test('booking dates must be today .. one year ahead', () => {
    expect(bookingSchema.safeParse({ ...booking, date: inDays(-1) }).success).toBe(false);
    expect(bookingSchema.safeParse({ ...booking, date: inDays(400) }).success).toBe(false);
    expect(bookingSchema.safeParse({ ...booking, date: todayIST() }).success).toBe(true);
  });

  test('bad input becomes a 400 with one message per field', () => {
    try {
      parseOrThrow(bookingSchema, { name: 'x', phone: '1', email: 'bad', service: 'nope', city: 'nowhere', date: '2020-01-01' });
      throw new Error('expected a validation error');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const body = (e as ApiError).getResponse() as { error: string; fields: Record<string, string> };
      expect((e as ApiError).getStatus()).toBe(400);
      expect(Object.keys(body.fields).sort()).toEqual(['address', 'city', 'date', 'email', 'name', 'phone', 'service']);
    }
  });

  test('booking references are unambiguous and match the lookup pattern', () => {
    for (let i = 0; i < 200; i++) {
      const ref = newRef();
      expect(ref).toMatch(REF_PATTERN);
      expect(ref.slice(3)).not.toMatch(/[01IO]/);
    }
    expect(lookupSchema.parse({ items: [{ ref: 'vf-abcd2345', email: 'A@B.co' }] }).items[0]).toEqual({ ref: 'VF-ABCD2345', email: 'a@b.co' });
  });

  test('calculator input: defaults, coercion and limits', () => {
    expect(calcSchema.parse({ monthlyUnits: '350', monthlyBill: 3200 })).toEqual({
      state: 'Odisha',
      consumerType: 'Residential',
      monthlyUnits: 350,
      monthlyBill: 3200,
      roofArea: 0,
      shadowPct: 0,
    });
    expect(calcSchema.safeParse({ monthlyUnits: -5, monthlyBill: 'x' }).success).toBe(false);
    expect(calcSchema.safeParse({ monthlyUnits: 100, monthlyBill: 100, shadowPct: 80 }).success).toBe(false);
  });

  test('events: unknown names and too many props are rejected', () => {
    const ok = { name: 'pageview', path: '/', sid: 'abc123' };
    expect(eventsSchema.safeParse({ events: [ok] }).success).toBe(true);
    expect(eventsSchema.safeParse({ events: [{ ...ok, name: 'drop_table' }] }).success).toBe(false);
    expect(eventsSchema.safeParse({ events: [{ ...ok, name: 'bill_upload' }] }).success).toBe(false); // AI feature removed
    const props = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, i]));
    expect(eventsSchema.safeParse({ events: [{ ...ok, props }] }).success).toBe(false);
  });
});
