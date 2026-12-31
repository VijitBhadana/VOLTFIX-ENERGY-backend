import { Body, Controller, Get, HttpCode, Logger, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AdminAccessService, AdminRequest } from './admin-access.service';
import { AuthGuard, CurrentAuth } from './auth.guard';
import {
  SignupInput,
  changePasswordSchema,
  forgotSchema,
  loginSchema,
  resetSchema,
  signupResendSchema,
  signupSchema,
  signupVerifySchema,
} from './auth.schemas';
import { AuthService } from './auth.service';
import type { Auth, AuthedRequest } from './sessions.service';
import { SessionsService } from './sessions.service';
import { SignupsService } from './signups.service';
import { newSessionToken } from './tokens';

const HOUR = 60 * 60_000;

/**
 * /api/auth/*. Per-IP limits sit on top of the per-email limits in the services (failed sign-ins,
 * codes sent), and every POST also passes the CSRF origin check. Limits stay generous enough for
 * many people behind one mobile-network IP.
 */
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly auth: AuthService,
    private readonly signups: SignupsService,
    private readonly sessions: SessionsService,
    private readonly admin: AdminAccessService,
  ) {}

  // → 201 { ok, ticket }. The same answer whether or not the email already has an account.
  @Post('signup')
  @Throttle({ default: { limit: 10, ttl: HOUR } })
  async signup(@Body(new ZodValidationPipe(signupSchema)) body: SignupInput) {
    const { website, ...input } = body;
    if (website) return { ok: true, ticket: newSessionToken() }; // bot: pretend, store nothing
    this.auth.requireMail();
    return { ok: true, ...(await this.signups.start(input)) };
  }

  @Post('signup/resend')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: TEN_MINUTES } })
  async resend(@Body(new ZodValidationPipe(signupResendSchema)) body: { ticket: string }) {
    this.auth.requireMail();
    await this.signups.resend(body.ticket);
    return { ok: true };
  }

  // → 200 { user } and the session cookie
  @Post('signup/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: TEN_MINUTES } })
  async verify(@Body(new ZodValidationPipe(signupVerifySchema)) body: { ticket: string; code: string }, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    return { user: await this.signups.verify(body.ticket, body.code, req, res) };
  }

  // → 200 { user }, or { user: null, admin: true } with ADMIN_EMAIL and ADMIN_PASSWORD
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: TEN_MINUTES } })
  async login(@Body(new ZodValidationPipe(loginSchema)) body: { email: string; password: string }, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    if (this.admin.owns(body.email)) {
      await this.admin.login(body.password, req, res);
      const member = await this.sessions.resolve(req); // one sign-in per browser
      if (member) await this.sessions.destroy(member.sessionId, res);
      return { user: null, admin: true };
    }
    const user = await this.auth.login(body.email, body.password, req, res);
    await this.admin.logout(req, res);
    return { user };
  }

  @Post('logout')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: TEN_MINUTES } })
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req, res);
    await this.admin.logout(req, res);
    return { ok: true };
  }

  @Post('logout-all')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: TEN_MINUTES } })
  async logoutAll(@CurrentAuth() auth: Auth, @Res({ passthrough: true }) res: Response) {
    return { ok: true, signedOut: await this.auth.logoutEverywhere(auth, res) };
  }

  // → { user } or { user: null }, and admin: true in the admin's browser. 200 either way, so a signed-out visitor's console stays clean.
  @Get('me')
  async me(@Req() req: AuthedRequest & AdminRequest) {
    const user = (await this.sessions.resolve(req))?.user ?? null;
    return (await this.admin.resolve(req)) ? { user, admin: true } : { user };
  }

  // → 200 { ok } always. The work runs after the answer, so its timing tells nothing either.
  @Post('password/forgot')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: TEN_MINUTES } })
  forgot(@Body(new ZodValidationPipe(forgotSchema)) body: { email: string }) {
    this.auth.requireMail();
    this.auth.forgotPassword(body.email).catch((e: Error) => this.logger.error(`forgot password: ${e.message}`));
    return { ok: true };
  }

  @Post('password/reset')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: TEN_MINUTES } })
  async reset(@Body(new ZodValidationPipe(resetSchema)) body: { email: string; code: string; password: string }, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    return { user: await this.auth.resetPassword(body.email, body.code, body.password, req, res) };
  }

  @Post('password/change')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: TEN_MINUTES } })
  async change(@Body(new ZodValidationPipe(changePasswordSchema)) body: { currentPassword: string; newPassword: string }, @CurrentAuth() auth: Auth) {
    return { ok: true, signedOut: await this.auth.changePassword(auth, body.currentPassword, body.newPassword) };
  }
}
