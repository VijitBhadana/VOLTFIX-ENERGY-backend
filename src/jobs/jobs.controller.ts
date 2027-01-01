import { Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Injectable, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, CurrentAuth } from '../auth/auth.guard';
import type { Auth, AuthedRequest } from '../auth/sessions.service';
import { ApiError } from '../common/api-error';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ProfileInput, availableSchema, codeSchema, jobIdSchema, profileSchema } from './jobs.schemas';
import { JobsService } from './jobs.service';

/** After AuthGuard: only accounts signed up as a professional, whose identity details we have. */
@Injectable()
export class ProGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.switchToHttp().getRequest<AuthedRequest>().auth?.user.role === 'pro') return true;
    throw new ApiError(403, 'This needs a professional account.');
  }
}

const Id = () => Param('id', new ZodValidationPipe(jobIdSchema));

/** /api/jobs/*: everything a professional does. */
@Controller('jobs')
@UseGuards(AuthGuard, ProGuard)
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  // GET /api/jobs → { profile, rating, open: requests I can take, jobs: mine }
  @Get()
  board(@CurrentAuth() auth: Auth) {
    return this.jobs.board(auth.user.id);
  }

  // POST /api/jobs/profile { city, services, experience, license?, skills? } → { ok, status }
  @Post('profile')
  @HttpCode(200)
  @Throttle({ default: { limit: 15, ttl: TEN_MINUTES } })
  async profile(@CurrentAuth() auth: Auth, @Body(new ZodValidationPipe(profileSchema)) body: ProfileInput) {
    return { ok: true, status: await this.jobs.saveProfile(auth.user, body) };
  }

  @Post('available')
  @HttpCode(200)
  async available(@CurrentAuth() auth: Auth, @Body(new ZodValidationPipe(availableSchema)) body: { available: boolean }) {
    await this.jobs.setAvailable(auth.user.id, body.available);
    return { ok: true };
  }

  @Post(':id/accept')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: TEN_MINUTES } })
  async accept(@CurrentAuth() auth: Auth, @Id() id: string) {
    await this.jobs.accept(auth.user, id);
    return { ok: true };
  }

  @Post(':id/pass')
  @HttpCode(200)
  async pass(@CurrentAuth() auth: Auth, @Id() id: string) {
    await this.jobs.pass(auth.user.id, id);
    return { ok: true };
  }

  @Post(':id/release')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: TEN_MINUTES } })
  async release(@CurrentAuth() auth: Auth, @Id() id: string) {
    await this.jobs.release(auth.user, id);
    return { ok: true };
  }

  @Post(':id/arrive')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: TEN_MINUTES } })
  async arrive(@CurrentAuth() auth: Auth, @Id() id: string, @Body(new ZodValidationPipe(codeSchema)) body: { code: string }) {
    await this.jobs.arrive(auth.user, id, body.code);
    return { ok: true };
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(@CurrentAuth() auth: Auth, @Id() id: string) {
    await this.jobs.complete(auth.user, id);
    return { ok: true };
  }
}
