import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import { AdminAccessService, AdminRequest } from './admin-access.service';

/** Route needs the admin's session: 401 otherwise, also for signed-in customers and professionals. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly admin: AdminAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (await this.admin.resolve(context.switchToHttp().getRequest<AdminRequest>())) return true;
    throw new ApiError(401, 'Please log in as the admin.');
  }
}
