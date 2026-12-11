import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DIFFICULTIES, SHOW_ANSWERS } from '../schemas/exam.schema.js';

export const EXAM_OWNERS = ['personal', 'school'] as const;
export type ExamOwner = (typeof EXAM_OWNERS)[number];

/** All fields are required so a PATCH replaces the whole setting consistently. */
export class ProctoringDto {
  @IsBoolean() enabled: boolean;
  @IsInt() @Min(1) @Max(20) maxViolations: number;
  @IsBoolean() requireFullscreen: boolean;
}

export class CreateExamDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsMongoId() category: string;
  @IsIn(DIFFICULTIES) difficulty: string;
  @IsInt() @Min(1) @Max(600) duration: number;
  @IsInt() @Min(0) @Max(100) passingScore: number;
  @IsOptional() @IsString() @MaxLength(8) emoji?: string;
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];
  @IsOptional() @IsBoolean() shuffleQuestions?: boolean;
  @IsOptional() @IsBoolean() shuffleOptions?: boolean;
  /** 0 = every student gets all questions. */
  @IsOptional() @IsInt() @Min(0) @Max(1000) questionsPerAttempt?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) maxAttempts?: number;
  @IsOptional() @IsBoolean() perQuestionTiming?: boolean;
  /** Empty string removes the password. */
  @IsOptional() @IsString() @MaxLength(64) accessPassword?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => ProctoringDto)
  proctoring?: ProctoringDto;
  /** ISO dates; null removes the limit. */
  @IsOptional() @IsDateString() startsAt?: string | null;
  @IsOptional() @IsDateString() endsAt?: string | null;
  @IsOptional() @IsBoolean() showScore?: boolean;
  @IsOptional() @IsIn(SHOW_ANSWERS) showAnswers?: (typeof SHOW_ANSWERS)[number];
  /**
   * Who owns the exam. Defaults to the school for its members. A personal exam can be
   * moved into the school, but a school exam can't be taken out.
   */
  @IsOptional() @IsIn(EXAM_OWNERS) owner?: ExamOwner;
  /** List it on the school's public page. School exams only. */
  @IsOptional() @IsBoolean() showOnProfile?: boolean;
}

export class DuplicateExamDto {
  @IsOptional() @IsIn(EXAM_OWNERS) owner?: ExamOwner;
}

export class UpdateExamDto extends PartialType(CreateExamDto) {}

export class ListExamsQueryDto {
  @IsOptional() @IsString() category?: string; // category slug
  @IsOptional() @IsIn(DIFFICULTIES) difficulty?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}
