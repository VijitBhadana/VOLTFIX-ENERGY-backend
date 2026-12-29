import { Module } from '@nestjs/common';
import { ElectriciansController } from './electricians.controller';

@Module({ controllers: [ElectriciansController] })
export class ElectriciansModule {}
