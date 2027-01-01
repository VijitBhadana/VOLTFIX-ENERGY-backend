import { z } from 'zod';
import { COMPANY_SLUGS, SERVICES } from '../common/catalog';
import { REF_PATTERN, city, clean, email, honeypot, personName, phone, todayIST } from '../common/fields';

const inAYear = () => new Date(Date.parse(todayIST()) + 366 * 86400e3).toISOString().slice(0, 10);

export const bookingSchema = z.object({
  name: personName,
  phone,
  email,
  city,
  address: clean(300).min(8, 'Enter the full address: house, street, area and PIN code'),
  service: z.enum(SERVICES, { error: 'Select a service' }),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date')
    .refine((d) => !Number.isNaN(Date.parse(d)) && d >= todayIST(), 'Pick today or a future date')
    .refine((d) => d <= inAYear(), 'Pick a date within the next year'),
  company: z.enum([...COMPANY_SLUGS, ''], { error: 'Pick an installer from the list' }).optional().default(''),
  notes: clean(1000).optional().default(''),
  website: honeypot,
});
export type BookingInput = z.output<typeof bookingSchema>;

export const lookupSchema = z.object({
  items: z
    .array(
      z.object({
        ref: z.string().trim().toUpperCase().regex(REF_PATTERN, 'Reference looks like VF-ABCD2345'),
        email,
      }),
    )
    .min(1)
    .max(10),
});
export type LookupInput = z.output<typeof lookupSchema>;
