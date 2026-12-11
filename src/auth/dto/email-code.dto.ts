import { IsEmail, IsString, Matches, MinLength } from 'class-validator';

const CODE = /^\d{6}$/;
const CODE_MSG = 'The code has 6 digits';

export class ConfirmEmailDto {
  @IsString() @Matches(CODE, { message: CODE_MSG }) code: string;
}

export class ForgotPasswordDto {
  @IsEmail() email: string;
}

export class ResetPasswordDto {
  @IsEmail() email: string;
  @IsString() @Matches(CODE, { message: CODE_MSG }) code: string;
  @IsString() @MinLength(8) password: string;
}
