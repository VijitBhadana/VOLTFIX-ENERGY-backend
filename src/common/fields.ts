import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { CITIES } from './catalog';

// Reusable form fields. Messages are shown next to the field in the frontend.
export const clean = (max: number) => z.string().trim().max(max);
export const personName = clean(80).min(2, 'Enter your full name');
export const email = z.string().trim().toLowerCase().max(120).pipe(z.email('Enter a valid email address'));
/**
 * One spelling for all addresses that reach the same mailbox, for bans: without "+tag", and for Gmail
 * without the dots it ignores. Only for comparing, never for sending.
 */
export function canonicalEmail(address: string): string {
  const [name, domain] = address.toLowerCase().split('@');
  const base = name.split('+')[0] || name;
  return domain === 'gmail.com' || domain === 'googlemail.com' ? `${base.replace(/\./g, '')}@gmail.com` : `${base}@${domain}`;
}
export const phone = z
  .string()
  .trim()
  .max(20)
  .transform((v) => v.replace(/[\s\-()]/g, ''))
  .refine((v) => /^(\+91|91|0)?[6-9]\d{9}$/.test(v), 'Enter a valid 10-digit Indian mobile number')
  .transform((v) => '+91' + v.slice(-10));
export const city = z.enum(CITIES, { error: 'Select a city from the list' });
/** Bot trap: hidden from people, so a filled value means a bot. The route then fakes success and stores nothing. */
export const honeypot = z.string().max(200).optional();

/** Today's date in India (YYYY-MM-DD). */
export const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

// Human-friendly booking reference (no 0/O/1/I). Customers use it + their email to look a booking up.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newRef = () => 'VF-' + Array.from(randomBytes(8), (b) => ALPHABET[b % 32]).join('');
export const REF_PATTERN = /^VF-[A-Z0-9]{8}$/;
