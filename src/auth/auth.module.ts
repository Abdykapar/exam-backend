import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module.js';
import { MailModule } from '../mail/mail.module.js';
import { SchoolsModule } from '../schools/schools.module.js';
import { EmailCode, EmailCodeSchema } from './schemas/email-code.schema.js';
import { EmailCodesService } from './email-codes.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { GoogleVerifier } from './google-verifier.js';

@Module({
  imports: [
    UsersModule,
    MailModule,
    SchoolsModule,
    MongooseModule.forFeature([{ name: EmailCode.name, schema: EmailCodeSchema }]),
  ],
  controllers: [AuthController],
  providers: [AuthService, GoogleVerifier, EmailCodesService],
})
export class AuthModule {}
