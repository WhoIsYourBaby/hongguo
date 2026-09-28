import { Module } from '@nestjs/common';

import { UserAuthController } from './auth.controller.js';
import { UserAuthService } from './auth.service.js';

@Module({
  controllers: [UserAuthController],
  providers: [UserAuthService],
  exports: [UserAuthService],
})
export class UserAuthModule {}
