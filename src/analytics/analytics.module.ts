import { Module } from '@nestjs/common';
import { AdminTokenGuard } from './admin-token.guard';
import { AnalyticsController } from './analytics.controller';

@Module({
  controllers: [AnalyticsController],
  providers: [AdminTokenGuard],
})
export class AnalyticsModule {}
