import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { JobsModule } from '../jobs/jobs.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

@Module({ imports: [JobsModule, BookingsModule], controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}
