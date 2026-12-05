import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { ResultsService } from './results.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe.js';
import { Role } from '../users/schemas/user.schema.js';
import type { JwtUser } from '../common/types.js';

export class XlsxQueryDto {
  /** Date#getTimezoneOffset() of the browser, in minutes. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(-840) @Max(840) tz?: number;
}

@ApiTags('results')
@ApiBearerAuth()
@Roles(Role.Instructor, Role.Admin)
@Controller('instructor/exams/:id')
export class ResultsController {
  constructor(private service: ResultsService) {}

  @Get('results')
  async results(@Param('id', ParseObjectIdPipe) id: string, @CurrentUser() u: JwtUser) {
    return { data: await this.service.results(id, u) };
  }

  @Get('results.xlsx')
  async xlsx(
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() q: XlsxQueryDto,
    @CurrentUser() u: JwtUser,
  ) {
    const { buffer, filename } = await this.service.xlsx(id, u, q.tz);
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      // ASCII fallback, plus the UTF-8 name for titles in other alphabets
      disposition: `attachment; filename="results.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
  }
}
