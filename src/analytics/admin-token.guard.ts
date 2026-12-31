import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { AdminAccessService } from '../auth/admin-access.service';
import { ApiError } from '../common/api-error';
import { sameSecret } from '../common/client-ip';
import { APP_CONFIG, AppConfig } from '../config/config';

/** The admin's session, or `Authorization: Bearer <ADMIN_TOKEN>` (for scripts), compared in constant time. */
@Injectable()
export class AdminTokenGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly admin: AdminAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (await this.admin.resolve(req)) return true;
    const expected = this.config.adminToken;
    if (!expected || expected.length < 16) throw new ApiError(503, 'ADMIN_TOKEN is not configured.');
    const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!sameSecret(given, expected)) throw new ApiError(401, 'Unauthorised.');
    return true;
  }
}
