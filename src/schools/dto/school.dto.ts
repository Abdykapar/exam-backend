import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { SCHOOL_STATUSES, SCHOOL_TEMPLATES, type SchoolStatus, type SchoolTemplate } from '../schemas/school.schema.js';
import { MEMBER_STATUSES, type MemberStatus } from '../schemas/school-member.schema.js';

/** What creating a school needs, at sign-up or later. The subdomain rules are checked by the service. */
export class CreateSchoolDto {
  @IsString() @Length(2, 120) name: string;
  @IsString() @Length(1, 63) subdomain: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
}

export class SchoolSocialsDto {
  @IsOptional() @IsString() @MaxLength(200) instagram?: string;
  @IsOptional() @IsString() @MaxLength(200) telegram?: string;
  @IsOptional() @IsString() @MaxLength(200) facebook?: string;
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

/** The subdomain and status can't be changed here. */
export class UpdateSchoolDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(200) address?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  /** Empty string removes it. */
  @IsOptional() @ValidateIf((o: UpdateSchoolDto) => !!o.email) @IsEmail() email?: string;
  @IsOptional() @ValidateNested() @Type(() => SchoolSocialsDto) socials?: SchoolSocialsDto;
  @IsOptional() @IsString() @Length(1, 8) emoji?: string;
  @IsOptional() @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'Use a colour like #2563eb' }) primaryColor?: string;
  @IsOptional() @IsIn(SCHOOL_TEMPLATES) template?: SchoolTemplate;
}

export class CheckSubdomainQueryDto {
  @IsString() @MaxLength(63) name: string;
}

export class JoinCodeSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  /** ISO date; null removes the expiry. */
  @IsOptional() @IsDateString() expiresAt?: string | null;
  /** 0 = unlimited. */
  @IsOptional() @IsInt() @Min(0) @Max(1000) maxUses?: number;
}

export class JoinSchoolDto {
  @IsString() @Length(4, 20) code: string;
}

export class MembersQueryDto {
  @IsOptional() @IsIn(MEMBER_STATUSES) status?: MemberStatus;
}

export class InviteDto {
  @IsEmail() email: string;
}

export class AdminSchoolsQueryDto {
  @IsOptional() @IsIn(SCHOOL_STATUSES) status?: SchoolStatus;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

export class SchoolStatusDto {
  @IsIn(SCHOOL_STATUSES) status: SchoolStatus;
}

export class DomainCheckQueryDto {
  @IsString() @MaxLength(253) domain: string;
}
