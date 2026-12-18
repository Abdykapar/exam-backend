import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { QuestionsService } from './questions.service.js';
import {
  BulkQuestionsDto,
  QuestionDto,
  ReorderQuestionsDto,
  UpdateQuestionDto,
} from './dto/question.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe.js';
import { Role } from '../users/schemas/user.schema.js';
import type { JwtUser } from '../common/types.js';
import { Lang, type Locale } from '../common/i18n/locale.js';
import { translate } from '../common/i18n/translate.js';

@ApiTags('questions')
@ApiBearerAuth()
@Roles(Role.Instructor, Role.Admin)
@Controller('exams/:id/questions')
export class QuestionsController {
  constructor(private service: QuestionsService) {}

  @Post()
  add(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: QuestionDto,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.add(id, dto, u);
  }

  @Post('bulk')
  bulk(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: BulkQuestionsDto,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.bulk(id, dto.questions, u);
  }

  /** Parses a Word file into questions without saving them; the client previews, then calls bulk. */
  @HttpCode(200)
  @Post('import-docx')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }),
  )
  async importDocx(
    @Param('id', ParseObjectIdPipe) id: string,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @CurrentUser() u: JwtUser,
    @Lang() lang: Locale,
  ) {
    if (!file) throw new BadRequestException('Choose a .docx file to upload');
    const { data } = await this.service.importDocx(id, file.buffer, u);
    const tr = <T extends { message: string }>(list: T[]) =>
      list.map((e) => ({ ...e, message: translate(e.message, lang) }));
    return { data: { ...data, errors: tr(data.errors), warnings: tr(data.warnings) } };
  }

  @Put('reorder')
  reorder(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: ReorderQuestionsDto,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.reorder(id, dto.order, u);
  }

  @Patch(':qid')
  update(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('qid', ParseObjectIdPipe) qid: string,
    @Body() dto: UpdateQuestionDto,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.update(id, qid, dto, u);
  }

  @Delete(':qid')
  remove(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('qid', ParseObjectIdPipe) qid: string,
    @CurrentUser() u: JwtUser,
  ) {
    return this.service.remove(id, qid, u);
  }
}
