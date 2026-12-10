import { Module } from '@nestjs/common';

import { AdminAccountController } from './admin-account.controller.js';
import { AdminAccountService } from './admin-account.service.js';

@Module({
  controllers: [AdminAccountController],
  providers: [AdminAccountService],
  exports: [AdminAccountService],
})
export class AdminAccountModule {}
