import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard, CurrentAuth } from '../auth/auth.guard';
import type { Auth } from '../auth/sessions.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotificationsService } from './notifications.service';

const Read = () => Body(new ZodValidationPipe(z.object({ upTo: z.string().regex(/^\d{1,18}$/) })));

@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(private readonly notes: NotificationsService) {}

  // GET /api/notifications → { unread, rows } of the signed-in account
  @Get()
  list(@CurrentAuth() auth: Auth) {
    return this.notes.list(auth.user.id);
  }

  @Post('read')
  @HttpCode(200)
  async read(@CurrentAuth() auth: Auth, @Read() body: { upTo: string }) {
    await this.notes.read(auth.user.id, body.upTo);
    return { ok: true };
  }
}

@Controller('admin/notifications')
@UseGuards(AdminGuard)
export class AdminNotificationsController {
  constructor(private readonly notes: NotificationsService) {}

  // Asked every half minute by the open panel: AdminAccessService does not count it as activity.
  @Get()
  list() {
    return this.notes.list(null);
  }

  @Post('read')
  @HttpCode(200)
  async read(@Read() body: { upTo: string }) {
    await this.notes.read(null, body.upTo);
    return { ok: true };
  }
}
