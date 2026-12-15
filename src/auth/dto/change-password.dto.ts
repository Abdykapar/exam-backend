import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ChangePasswordDto {
  /** Required when the account has a password; Google-only accounts set their first one without it. */
  @IsOptional() @IsString() @MaxLength(200) currentPassword?: string;
  /** Same rule as at sign-up. */
  @IsString() @MinLength(8) @MaxLength(200) newPassword: string;
}
