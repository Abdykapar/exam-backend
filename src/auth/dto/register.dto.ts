import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Role } from '../../users/schemas/user.schema.js';
import { CreateSchoolDto } from '../../schools/dto/school.dto.js';

export class RegisterDto {
  @IsString() @Length(1, 50) firstName: string;
  @IsString() @Length(1, 50) lastName: string;
  @IsEmail() email: string;
  @IsString() @MinLength(8) password: string;
  // Admins are never self-registered; create them via the seed script or the DB
  @IsIn([Role.Student, Role.Instructor]) role: Role;
  /** Registers a school owned by this user (pending until an admin approves it). Makes the user an instructor. */
  @IsOptional() @ValidateNested() @Type(() => CreateSchoolDto) school?: CreateSchoolDto;
  /** A school's join code: sends a request to join that the owner approves. */
  @IsOptional() @IsString() @Length(4, 20) joinCode?: string;
}
