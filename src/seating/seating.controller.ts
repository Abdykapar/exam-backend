import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SeatingService } from './seating.service.js';
import { SeatingPlanDto } from './dto/seating.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../users/schemas/user.schema.js';
import { Lang, type Locale } from '../common/i18n/locale.js';
import { translate } from '../common/i18n/translate.js';

const xlsxUpload = () =>
  UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }));

type Upload = { buffer: Buffer } | undefined;

function requireFile(file: Upload) {
  if (!file) throw new BadRequestException('Choose an .xlsx file with the students');
  return file.buffer;
}

/** Splits a school's students (from an Excel file) into exam rooms. */
@ApiTags('seating')
@ApiBearerAuth()
@Roles(Role.Instructor, Role.Admin)
@Controller('seating')
export class SeatingController {
  constructor(private service: SeatingService) {}

  /** Reads the file and returns the classes found, so the teacher can check it. */
  @HttpCode(200)
  @Post('students')
  @xlsxUpload()
  async students(@UploadedFile() file: Upload, @Lang() lang: Locale) {
    const { data } = await this.service.students(requireFile(file));
    const issues = data.issues.map((i) => ({ ...i, message: translate(i.message, lang) }));
    return { data: { ...data, issues } };
  }

  /** Returns one student list per room. Random each call: call again to reshuffle. */
  @HttpCode(200)
  @Post('plan')
  @xlsxUpload()
  plan(@UploadedFile() file: Upload, @Body() dto: SeatingPlanDto) {
    return this.service.plan(requireFile(file), dto.rooms);
  }
}
