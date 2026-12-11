import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { Role } from '../../users/schemas/user.schema.js';

export class GoogleLoginDto {
  /** The ID token (JWT) Google Identity Services gives the browser. */
  @IsString() @Length(1, 4096) credential: string;
  /** Only used when this creates a new account, as on the register page. */
  @IsOptional() @IsIn([Role.Student, Role.Instructor]) role?: Role;
}
