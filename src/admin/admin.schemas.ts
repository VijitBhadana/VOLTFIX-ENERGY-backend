import { z } from 'zod';
import { clean } from '../common/fields';

const page = z.coerce.number().int().min(1).max(10_000).catch(1);
const q = z.string().trim().max(100).catch('');

export const listSchema = z.object({ page, q });
export type ListInput = z.output<typeof listSchema>;

export const usersSchema = listSchema.extend({
  role: z.enum(['customer', 'pro']).optional().catch(undefined),
  status: z.enum(['active', 'banned']).optional().catch(undefined),
});
export type UsersInput = z.output<typeof usersSchema>;

export const applicationsSchema = listSchema.extend({ status: z.enum(['new', 'approved', 'rejected']).optional().catch(undefined) });
export type ApplicationsInput = z.output<typeof applicationsSchema>;
export const bookingsSchema = listSchema.extend({ status: z.enum(['new', 'accepted', 'arrived', 'completed', 'cancelled']).optional().catch(undefined) });
export type BookingsInput = z.output<typeof bookingsSchema>;
export const complaintsSchema = listSchema.extend({ status: z.enum(['open', 'resolved']).optional().catch(undefined) });
export type ComplaintsInput = z.output<typeof complaintsSchema>;
export const approvalSchema = z.object({ approval: z.enum(['manual', 'auto']) });
export const reviewSchema = z.object({ approve: z.boolean() });

export const idSchema = z.uuid();
export const banSchema = z.object({ reason: clean(300).min(3, 'Write a short reason') });
export const identitySchema = z.object({ password: z.string({ error: 'Enter the admin password' }).min(1, 'Enter the admin password').max(256) });
