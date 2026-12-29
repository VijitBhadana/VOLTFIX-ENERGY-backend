import { CanActivate, ExecutionContext, Injectable, createParamDecorator } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import { AuthedRequest, SessionsService } from './sessions.service';

/** Route needs a signed-in user: 401 otherwise. The session is then available as @CurrentAuth(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly sessions: SessionsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (await this.sessions.resolve(req)) return true;
    throw new ApiError(401, 'Please log in to continue.');
  }
}

export const CurrentAuth = createParamDecorator((_data: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<AuthedRequest>().auth);
