import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  RESULT_SORTS,
  ResultsService,
  type ResultSort,
} from './results.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe.js';
import { Role } from '../users/schemas/user.schema.js';
import type { JwtUser } from '../common/types.js';
import { Lang, type Locale } from '../common/i18n/locale.js';

export class XlsxQueryDto {
  /** Date#getTimezoneOffset() of the browser, in minutes. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(-840) @Max(840) tz?: number;
}

export class ResultsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(RESULT_SORTS) sort?: ResultSort;
}

@ApiTags('results')
@ApiBearerAuth()
@Roles(Role.Instructor, Role.Admin)
@Controller('instructor/exams/:id')
export class ResultsController {
  constructor(private service: ResultsService) {}

  /** One page of attempts. */
  @Get('results')
  async results(
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() q: ResultsQueryDto,
    @CurrentUser() u: JwtUser,
  ) {
    return { data: await this.service.page(id, u, q) };
  }

  /** Questions and exam-wide stats: load once, then page through the rows. */
  @Get('results/summary')
  async summary(
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() u: JwtUser,
  ) {
    return { data: await this.service.summary(id, u) };
  }

  @Get('results.xlsx')
  async xlsx(
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() q: XlsxQueryDto,
    @CurrentUser() u: JwtUser,
    @Lang() lang: Locale,
  ) {
    const { buffer, filename } = await this.service.xlsx(id, u, q.tz, lang);
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      // ASCII fallback, plus the UTF-8 name for titles in other alphabets
      disposition: `attachment; filename="results.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
  }
}
