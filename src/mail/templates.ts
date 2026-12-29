import type { Email } from './mail.service';

// Account emails. Plain text first (it is what spam filters and many people read), plus a simple
// HTML version. Everything a user typed (their name) is HTML-escaped.

const BRAND = 'VoltFix Energy';
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function layout(title: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Arial,Helvetica,sans-serif;color:#18201c">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:10px;border:1px solid #e1e6e3">
<tr><td style="padding:24px 28px 8px;font-size:15px;font-weight:bold;letter-spacing:.04em">VOLTFIX <span style="color:#197f3e">ENERGY</span></td></tr>
<tr><td style="padding:8px 28px 28px;font-size:15px;line-height:1.55">
<h1 style="font-size:20px;margin:8px 0 16px">${esc(title)}</h1>
${body}
</td></tr></table>
<p style="font-size:12px;color:#7b8681;margin:16px 0 0">${BRAND} · Home services at your doorstep</p>
</td></tr></table></body></html>`;
}

const codeBlock = (code: string) =>
  `<p style="font-size:30px;font-weight:bold;letter-spacing:.3em;margin:20px 0;padding:14px 0;text-align:center;background:#eef6f1;border-radius:8px;color:#103820">${code}</p>`;

const ignore = 'If this was not you, ignore this email: nothing changes until the code is entered.';

export function verifyEmailCode(to: string, name: string, code: string, minutes: number): Email {
  return {
    to,
    subject: `${code} is your ${BRAND} verification code`,
    text: `Hi ${name},\n\nYour code to finish creating your ${BRAND} account is:\n\n${code}\n\nIt works for ${minutes} minutes. Never share it: we will never ask you for it.\n\n${ignore}`,
    html: layout(
      'Confirm your email',
      `<p>Hi ${esc(name)},</p><p>Enter this code to finish creating your ${BRAND} account:</p>${codeBlock(code)}<p>It works for ${minutes} minutes. Never share it: we will never ask you for it.</p><p style="color:#5b6661;font-size:13px">${ignore}</p>`,
    ),
  };
}

export function resetPasswordCode(to: string, name: string, code: string, minutes: number): Email {
  return {
    to,
    subject: `${code} is your ${BRAND} password reset code`,
    text: `Hi ${name},\n\nSomeone asked to reset the password of your ${BRAND} account. Your code is:\n\n${code}\n\nIt works for ${minutes} minutes. Never share it: we will never ask you for it.\n\nIf this was not you, ignore this email: your password stays the same.`,
    html: layout(
      'Reset your password',
      `<p>Hi ${esc(name)},</p><p>Someone asked to reset the password of your ${BRAND} account. Your code is:</p>${codeBlock(code)}<p>It works for ${minutes} minutes. Never share it: we will never ask you for it.</p><p style="color:#5b6661;font-size:13px">If this was not you, ignore this email: your password stays the same.</p>`,
    ),
  };
}

/** Sent when someone tries to sign up with an address that already has an account. */
export function accountExists(to: string, name: string, siteUrl: string): Email {
  return {
    to,
    subject: `You already have a ${BRAND} account`,
    text: `Hi ${name},\n\nSomeone tried to create a ${BRAND} account with this email address, but you already have one.\n\nLog in: ${siteUrl}/login\nForgot your password? ${siteUrl}/forgot-password\n\nIf this was not you, you can ignore this email.`,
    html: layout(
      'You already have an account',
      `<p>Hi ${esc(name)},</p><p>Someone tried to create a ${BRAND} account with this email address, but you already have one.</p><p><a href="${siteUrl}/login" style="color:#197f3e">Log in</a> · <a href="${siteUrl}/forgot-password" style="color:#197f3e">Reset your password</a></p><p style="color:#5b6661;font-size:13px">If this was not you, you can ignore this email.</p>`,
    ),
  };
}

export function passwordChanged(to: string, name: string, siteUrl: string): Email {
  return {
    to,
    subject: `Your ${BRAND} password was changed`,
    text: `Hi ${name},\n\nThe password of your ${BRAND} account was just changed, and every other device was signed out.\n\nIf this was not you, reset your password now: ${siteUrl}/forgot-password`,
    html: layout(
      'Your password was changed',
      `<p>Hi ${esc(name)},</p><p>The password of your ${BRAND} account was just changed, and every other device was signed out.</p><p>If this was not you, <a href="${siteUrl}/forgot-password" style="color:#197f3e">reset your password now</a>.</p>`,
    ),
  };
}
