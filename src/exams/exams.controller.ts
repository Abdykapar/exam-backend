import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ExamsService } from './exams.service.js';
import {
  CreateExamDto,
  DuplicateExamDto,
  ListExamsQueryDto,
  UpdateExamDto,
} from './dto/exam.dto.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe.js';
import { Role } from '../users/schemas/user.schema.js';
import type { JwtUser } from '../common/types.js';

@ApiTags('exams')
@ApiBearerAuth()
@Controller()
export class ExamsController {
  constructor(private service: ExamsService) {}

  @Public()
  @Get('exams')
  list(@Query() q: ListExamsQueryDto) {
    return this.service.listPublished(q);
  }

  /** Find a published exam by the short code its teacher shared. Declared before exams/:id. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('exams/by-code/:code')
  byCode(@Param('code') code: string) {
    return this.service.findByCode(code);
  }

  @Public()
  @Get('exams/:id')
  get(@Param('id', ParseObjectIdPipe) id: string) {
    return this.service.getPublished(id);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Get('instructor/exams')
  mine(@CurrentUser() u: JwtUser) {
    return this.service.listMine(u);
  }

  /** All exams of the caller's school; colleagues' exams are read-only. */
  @Roles(Role.Instructor, Role.Admin)
  @Get('instructor/school-exams')
  school(@CurrentUser() u: JwtUser) {
    return this.service.listSchool(u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Get('instructor/school-exams/:id')
  viewSchoolExam(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.getForView(id, u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Post('exams/:id/duplicate')
  duplicate(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: DuplicateExamDto,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.duplicate(id, u, dto.owner);
  }

  /** Give the exam a new code; the old one stops working. */
  @Roles(Role.Instructor, Role.Admin)
  @HttpCode(200)
  @Post('exams/:id/code')
  newCode(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.newCode(id, u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Get('instructor/exams/:id')
  getForEdit(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.getForEdit(id, u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Post('exams')
  create(@Body() dto: CreateExamDto, @CurrentUser() u: JwtUser) {
    return this.service.create(dto, u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Patch('exams/:id')
  update(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateExamDto,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.update(id, dto, u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @Delete('exams/:id')
  remove(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.remove(id, u);
  }

  @Roles(Role.Instructor, Role.Admin)
  @HttpCode(200)
  @Post('exams/:id/publish')
  publish(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.setPublished(id, u, true);
  }

  @Roles(Role.Instructor, Role.Admin)
  @HttpCode(200)
  @Post('exams/:id/unpublish')
  unpublish(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.setPublished(id, u, false);
  }
}
