import { createHmac } from 'node:crypto';

/**
 * The code a customer gives to the professional at the door; entering it starts the job. It follows from
 * the booking's id and AUTH_SECRET, so it is not in the database, and only the customer is ever shown it.
 */
export function startCode(secret: string, bookingId: string): string {
  const n = createHmac('sha256', secret).update(`start-code:${bookingId}`).digest().readUIntBE(0, 6);
  return String(n % 1_000_000).padStart(6, '0');
}
