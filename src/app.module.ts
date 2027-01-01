import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AuthModule } from './auth/auth.module';
import { BookingsModule } from './bookings/bookings.module';
import { CalculatorModule } from './calculator/calculator.module';
import { OriginGuard } from './common/origin.guard';
import { RateLimitGuard } from './common/rate-limit.guard';
import type { AppConfig } from './config/config';
import { ConfigModule } from './config/config.module';
import { ContactModule } from './contact/contact.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { JobsModule } from './jobs/jobs.module';
import { MailModule } from './mail/mail.module';
import { NotificationsModule } from './notifications/notifications.module';
import { NotifyModule } from './notify/notify.module';
import { RetentionModule } from './retention/retention.module';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.register(config),
        ThrottlerModule.forRoot({
          throttlers: [
            // Per IP and route; routes tighten it with their own @Throttle.
            { name: 'default', ttl: 60_000, limit: 120 },
            // Per IP across the whole API: caps one client hopping between routes.
            { name: 'global', ttl: 60_000, limit: 300, generateKey: (_ctx, tracker, name) => `${name}:${tracker}` },
          ],
        }),
        ScheduleModule.forRoot(),
        DatabaseModule,
        MailModule,
        NotifyModule,
        AuthModule,
        NotificationsModule,
        HealthModule,
        BookingsModule,
        JobsModule,
        ContactModule,
        CalculatorModule,
        AnalyticsModule,
        AdminModule,
        RetentionModule,
      ],
      providers: [
        // Order matters: reject cross-site requests first, then count the request against the rate limit.
        { provide: APP_GUARD, useClass: OriginGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
      ],
    };
  }
}
