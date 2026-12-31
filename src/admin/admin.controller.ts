import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AdminAccessService } from '../auth/admin-access.service';
import { AdminGuard } from '../auth/admin.guard';
import { ApiError } from '../common/api-error';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ListInput, UsersInput, banSchema, idSchema, identitySchema, listSchema, usersSchema } from './admin.schemas';
import { AdminService } from './admin.service';

const Id = () => Param('id', new ZodValidationPipe(idSchema));

/** /api/admin/*: everything behind AdminGuard. Signing in is POST /api/auth/login, as for everyone. */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly access: AdminAccessService,
  ) {}

  @Get('overview')
  overview() {
    return this.admin.overview();
  }

  // ?role=customer|pro &status=active|banned &q=name, email or mobile &page=1
  @Get('users')
  users(@Query(new ZodValidationPipe(usersSchema)) query: UsersInput) {
    return this.admin.users(query);
  }

  @Get('users/:id')
  user(@Id() id: string) {
    return this.admin.user(id);
  }

  @Post('users/:id/ban')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: TEN_MINUTES } })
  async ban(@Id() id: string, @Body(new ZodValidationPipe(banSchema)) body: { reason: string }, @Req() req: Request) {
    if (await this.admin.ban(id, body.reason)) await this.access.log('ban', req, id, body.reason);
    return { ok: true };
  }

  @Post('users/:id/unban')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: TEN_MINUTES } })
  async unban(@Id() id: string, @Req() req: Request) {
    if (await this.admin.unban(id)) await this.access.log('unban', req, id);
    return { ok: true };
  }

  // The full Aadhaar number and the photo of the card: the admin password again, and a line in the log.
  @Post('users/:id/identity')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: TEN_MINUTES } })
  async identity(@Id() id: string, @Body(new ZodValidationPipe(identitySchema)) body: { password: string }, @Req() req: Request) {
    const wrong = 'That is not the admin password';
    await this.access.checkPassword(body.password, req, new ApiError(400, wrong, { fields: { password: wrong } }));
    const identity = await this.admin.identity(id);
    await this.access.log('identity_view', req, id);
    return identity;
  }

  @Get('bookings')
  bookings(@Query(new ZodValidationPipe(listSchema)) query: ListInput) {
    return this.admin.bookings(query);
  }

  @Get('applications')
  applications(@Query(new ZodValidationPipe(listSchema)) query: ListInput) {
    return this.admin.applications(query);
  }

  @Get('log')
  log(@Query(new ZodValidationPipe(listSchema)) query: ListInput) {
    return this.admin.log(query);
  }
}
