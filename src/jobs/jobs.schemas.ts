import { z } from 'zod';
import { SERVICES } from '../common/catalog';
import { REF_PATTERN, city, clean } from '../common/fields';

export const profileSchema = z.object({
  city,
  services: z
    .array(z.enum(SERVICES, { error: 'Pick services from the list' }), { error: 'Pick at least one service' })
    .min(1, 'Pick at least one service')
    .max(SERVICES.length)
    .transform((list) => SERVICES.filter((s) => list.includes(s))), // once each, in the catalogue's order
  experience: z.coerce.number({ error: 'Enter years of experience' }).int('Enter whole years').min(0).max(60),
  license: clean(60).optional().default(''),
  skills: clean(300).optional().default(''),
});
export type ProfileInput = z.output<typeof profileSchema>;

export const availableSchema = z.object({ available: z.boolean() });
export const codeSchema = z.object({
  code: z
    .string({ error: 'Enter the 6-digit code' })
    .transform((v) => v.replace(/\s/g, ''))
    .refine((v) => /^\d{6}$/.test(v), 'Enter the 6-digit code'),
});
export const jobIdSchema = z.uuid();
export const refSchema = z.string().trim().toUpperCase().regex(REF_PATTERN, 'This booking does not exist');
export const rateSchema = z.object({
  stars: z.coerce.number({ error: 'Pick 1 to 5 stars' }).int().min(1, 'Pick 1 to 5 stars').max(5, 'Pick 1 to 5 stars'),
  comment: clean(500).optional().default(''),
});
export const complaintSchema = z.object({ message: clean(1000).min(10, 'Tell us what happened, in at least 10 characters') });
