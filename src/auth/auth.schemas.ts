import { z } from 'zod';
import { email, honeypot, personName, phone, todayIST } from '../common/fields';
import { IdentityInput, aadhaarProblem, dobProblem, readPhoto } from './identity';
import { passwordProblem } from './password';

/** A new password: the rules in password.ts, checked against the email and name in the same form. */
const newPassword = z.string({ error: 'Choose a password' }).max(256, 'Use at most 128 characters');
const code = z.string({ error: 'Enter the 6-digit code' }).trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the email');
const ticket = z.string().trim().min(20).max(100).regex(/^[\w-]+$/);

export const signupSchema = z
  .object({
    name: personName,
    email,
    phone,
    password: newPassword,
    role: z.enum(['customer', 'pro'], { error: 'Choose how you will use VoltFix' }).optional().default('customer'),
    website: honeypot,
    // professionals only, and required for them (identity.ts)
    aadhaar: z.string().max(40).optional().default('').transform((v) => v.replace(/[\s-]/g, '')),
    dob: z.string().max(20).optional().default(''),
    aadhaarPhoto: z.string().optional().default(''), // a JPEG data URL; the body limit caps it
    consent: z.string().max(10).optional().default(''),
  })
  .transform(({ aadhaar, dob, aadhaarPhoto, consent, ...v }, ctx) => {
    const fail = (field: string, message: string | null) => { if (message) ctx.addIssue({ code: 'custom', path: [field], message }); };
    fail('password', passwordProblem(v.password, v));
    if (v.role !== 'pro') return { ...v, identity: null as IdentityInput | null };
    fail('aadhaar', aadhaarProblem(aadhaar));
    fail('dob', dobProblem(dob, todayIST()));
    const read = readPhoto(aadhaarPhoto);
    if ('problem' in read) fail('aadhaarPhoto', read.problem);
    if (consent !== 'yes') fail('consent', 'Tick the box so that we may check your identity');
    return { ...v, identity: 'photo' in read ? { number: aadhaar, dob, photo: read.photo } : null };
  });
export type SignupInput = z.output<typeof signupSchema>;

export const signupVerifySchema = z.object({ ticket, code });
export const signupResendSchema = z.object({ ticket });

export const loginSchema = z.object({
  email,
  password: z.string({ error: 'Enter your password' }).min(1, 'Enter your password').max(256),
});

export const forgotSchema = z.object({ email });

export const resetSchema = z
  .object({ email, code, password: newPassword })
  .superRefine((v, ctx) => {
    const problem = passwordProblem(v.password, v);
    if (problem) ctx.addIssue({ code: 'custom', path: ['password'], message: problem });
  });

export const changePasswordSchema = z.object({
  currentPassword: z.string({ error: 'Enter your current password' }).min(1, 'Enter your current password').max(256),
  newPassword,
});
