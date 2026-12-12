import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { School, SchoolSchema } from './schemas/school.schema.js';
import { SchoolMember, SchoolMemberSchema } from './schemas/school-member.schema.js';
import { SchoolInvite, SchoolInviteSchema } from './schemas/school-invite.schema.js';
import { Exam, ExamSchema } from '../exams/schemas/exam.schema.js';
import { UsersModule } from '../users/users.module.js';
import { MailModule } from '../mail/mail.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { SchoolsService } from './schools.service.js';
import { MembersService } from './members.service.js';
import { InvitesService } from './invites.service.js';
import { SchoolAccessService } from './school-access.js';
import {
  AdminSchoolsController,
  PublicSchoolsController,
  SchoolsController,
} from './schools.controller.js';

/**
 * Schools, their members and invites. Doesn't import ExamsModule (which needs
 * SchoolAccessService from here); it registers the Exam model itself for the public page.
 */
@Module({
  imports: [
    UsersModule,
    MailModule,
    UploadsModule,
    MongooseModule.forFeature([
      { name: School.name, schema: SchoolSchema },
      { name: SchoolMember.name, schema: SchoolMemberSchema },
      { name: SchoolInvite.name, schema: SchoolInviteSchema },
      { name: Exam.name, schema: ExamSchema },
    ]),
  ],
  controllers: [SchoolsController, AdminSchoolsController, PublicSchoolsController],
  providers: [SchoolsService, MembersService, InvitesService, SchoolAccessService],
  exports: [SchoolsService, MembersService, SchoolAccessService],
})
export class SchoolsModule {}
