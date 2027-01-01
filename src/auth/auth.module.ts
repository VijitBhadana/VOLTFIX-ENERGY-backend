import { Global, Module } from '@nestjs/common';
import { AdminAccessService } from './admin-access.service';
import { AdminGuard } from './admin.guard';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { CodesService } from './codes.service';
import { LimitsService } from './limits.service';
import { SessionsService } from './sessions.service';
import { SignupsService } from './signups.service';

/** Global so other modules can read the signed-in user (SessionsService) or require one (AuthGuard). */
@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, SignupsService, SessionsService, CodesService, LimitsService, AuthGuard, AdminAccessService, AdminGuard],
  exports: [SessionsService, LimitsService, AuthGuard, AdminAccessService, AdminGuard],
})
export class AuthModule {}
