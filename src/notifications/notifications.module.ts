import { Global, Module } from '@nestjs/common';
import { AdminNotificationsController, NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Global()
@Module({ controllers: [NotificationsController, AdminNotificationsController], providers: [NotificationsService], exports: [NotificationsService] })
export class NotificationsModule {}
