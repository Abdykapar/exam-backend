import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Model } from 'mongoose';
import bcrypt from 'bcryptjs';
import { Role, User, UserDocument } from '../users/schemas/user.schema.js';
import { RegisterDto } from './dto/register.dto.js';
import { GoogleLoginDto } from './dto/google-login.dto.js';
import { GoogleVerifier } from './google-verifier.js';
import { LoginDto } from './dto/login.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { ResetPasswordDto } from './dto/email-code.dto.js';
import { CODE_TTL_MINUTES, CodePurpose, EmailCodesService } from './email-codes.service.js';
import { MailService } from '../mail/mail.service.js';
import { codeEmail, Locale } from '../mail/templates.js';
import { SchoolsService } from '../schools/schools.service.js';
import { MembersService } from '../schools/members.service.js';

const WRONG_CODE = 'That code is wrong or has expired. Check the email or ask for a new code.';

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    @InjectModel(User.name) private users: Model<User>,
    private jwt: JwtService,
    private google: GoogleVerifier,
    private codes: EmailCodesService,
    private mail: MailService,
    private schools: SchoolsService,
    private members: MembersService,
  ) {}

  async register(dto: RegisterDto, locale: Locale = 'en') {
    const { school, joinCode, ...fields } = dto;
    const email = dto.email.toLowerCase();
    if (school && joinCode) {
      throw new BadRequestException('Register a school or join one with a code, not both');
    }
    if (await this.users.exists({ email })) {
      throw new ConflictException('Email is already registered');
    }
    // Check before creating the account, so a bad subdomain or code doesn't leave a half sign-up
    if (school) await this.schools.assertSubdomainFree(school.subdomain);
    if (joinCode) await this.members.schoolForCode(joinCode);

    let user = await this.users.create({
      ...fields,
      // A school owner creates exams
      role: school ? Role.Instructor : fields.role,
      email,
      password: await bcrypt.hash(dto.password, 10),
    });
    if (school) {
      try {
        user = (await this.schools.createFor(user, school)).user;
      } catch (err) {
        await user.deleteOne();
        throw err;
      }
    }
    if (joinCode) {
      // Checked above; only a race (code turned off meanwhile) fails here, and the account stays
      await this.members.requestJoin(user.id, joinCode, locale).catch((err: Error) =>
        this.log.warn(`Join request for new user ${user.id} failed: ${err.message}`),
      );
    }
    // The account works right away; a failed email only means the user asks for a new code
    await this.sendCode(user, 'verify', locale).catch((err: Error) =>
      this.log.warn(`Confirmation email to new user ${user.id} failed: ${err.message}`),
    );
    return this.issueToken(user);
  }

  // ---------- email confirmation & password reset ----------

  /** Creates a code and emails it. If sending fails the code is dropped, so a retry isn't blocked. */
  private async sendCode(user: UserDocument, purpose: CodePurpose, locale: Locale) {
    const code = await this.codes.issue(user.id, purpose);
    try {
      await this.mail.send(
        codeEmail({ to: user.email, name: user.firstName, code, purpose, locale, minutes: CODE_TTL_MINUTES }),
      );
    } catch (err) {
      await this.codes.discard(user.id, purpose);
      throw err;
    }
  }

  async sendVerification(userId: string, locale: Locale) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.isGuest) throw new BadRequestException('Guest accounts have no email to confirm');
    if (!user.emailVerified) await this.sendCode(user, 'verify', locale);
    return { data: { email: user.email, emailVerified: user.emailVerified } };
  }

  async confirmEmail(userId: string, code: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (!user.emailVerified) {
      if (!(await this.codes.consume(user.id, 'verify', code))) throw new BadRequestException(WRONG_CODE);
      user.emailVerified = true;
      await user.save();
    }
    return { data: { user } };
  }

  /**
   * Emails a reset code if the account exists. Always answers the same way, and swallows
   * cooldown and sending errors, so the response never tells whether an email is registered.
   */
  async forgotPassword(email: string, locale: Locale) {
    const user = await this.users.findOne({ email: email.toLowerCase() });
    if (user && !user.isGuest) {
      await this.sendCode(user, 'reset', locale).catch((err: Error) => {
        if (!(err instanceof HttpException && err.getStatus() === 429)) {
          this.log.warn(`Reset email for user ${user.id} failed: ${err.message}`);
        }
      });
    }
    return { data: { sent: true } };
  }

  /** Sets a new password with an emailed code. Proves the email, and signs the user in. */
  async resetPassword(dto: ResetPasswordDto) {
    const user = await this.users.findOne({ email: dto.email.toLowerCase() });
    if (!user || user.isGuest || !(await this.codes.consume(user.id, 'reset', dto.code))) {
      throw new BadRequestException(WRONG_CODE);
    }
    user.password = await bcrypt.hash(dto.password, 10);
    user.emailVerified = true;
    await user.save();
    return this.issueToken(user);
  }

  async login(dto: LoginDto) {
    const user = await this.users
      .findOne({ email: dto.email.toLowerCase() })
      .select('+password +googleId');
    if (user && !user.password && user.googleId) {
      throw new UnauthorizedException('This account signs in with Google. Use "Continue with Google".');
    }
    if (
      !user?.password ||
      !(await bcrypt.compare(dto.password, user.password))
    ) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return this.issueToken(user);
  }

  googleConfig() {
    return { data: { clientId: this.google.clientId } };
  }

  /**
   * Signs in with a Google ID token. Finds the user by Google id, then by email;
   * creates one if neither exists. A password account with the same email is linked,
   * but only when Google says the email is verified, so no one can claim it.
   *
   * If that account's email was never verified, its password is removed: whoever set it
   * never proved they own the address, and Google just proved who does. Otherwise someone
   * could register with another person's email first and keep a way into their account.
   */
  async googleLogin(dto: GoogleLoginDto) {
    const g = await this.google.verify(dto.credential);
    if (!g.email || !g.emailVerified) {
      throw new UnauthorizedException('Your Google account email is not verified');
    }
    const email = g.email.toLowerCase();

    const user =
      (await this.users.findOne({ googleId: g.sub }).select('+googleId +password')) ??
      (await this.users.findOne({ email }).select('+googleId +password'));

    if (user) {
      if (user.isGuest) throw new UnauthorizedException('This account cannot sign in');
      // Already linked to another Google account: don't silently switch it
      if (user.googleId && user.googleId !== g.sub) {
        throw new ConflictException('This email is linked to a different Google account');
      }
      if (!user.googleId) user.googleId = g.sub;
      if (!user.avatar && g.picture) user.avatar = g.picture;
      if (!user.emailVerified && user.email === email) {
        user.emailVerified = true;
        user.password = undefined;
      }
      if (user.isModified()) await user.save();
      return this.issueToken(user);
    }

    const firstName = (g.givenName || g.name || email.split('@')[0]).slice(0, 50);
    const created = await this.users.create({
      firstName,
      // lastName is required; some Google accounts have only one name
      lastName: (g.familyName || '-').slice(0, 50),
      email,
      googleId: g.sub,
      emailVerified: true,
      avatar: g.picture,
      role: dto.role ?? Role.Student,
    });
    return this.issueToken(created);
  }

  /** A new token with the current role, e.g. after a school approved the user as a teacher. */
  async refresh(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthorizedException('Not authenticated');
    return this.issueToken(user);
  }

  /** The user, and how they can sign in (the hashes themselves never leave the server). */
  async me(userId: string) {
    const user = await this.users.findById(userId).select('+password +googleId');
    if (!user) throw new NotFoundException('User not found');
    return { data: { user, account: { hasPassword: !!user.password, google: !!user.googleId } } };
  }

  /**
   * A new password. Accounts that have one must give the current one; a Google-only account
   * sets its first password (it is already signed in, and Google proved the email).
   * Guests joined an exam by link and have no account to protect.
   */
  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.users.findById(userId).select('+password +googleId');
    if (!user) throw new NotFoundException('User not found');
    if (user.isGuest) throw new ForbiddenException('Guest accounts have no password. Create an account to set one.');
    if (user.password) {
      // 400, not 401: a wrong current password must not sign the user out
      if (!dto.currentPassword || !(await bcrypt.compare(dto.currentPassword, user.password))) {
        throw new BadRequestException('Your current password is incorrect');
      }
      if (await bcrypt.compare(dto.newPassword, user.password)) {
        throw new BadRequestException('The new password is the same as the current one');
      }
    }
    user.password = await bcrypt.hash(dto.newPassword, 10);
    await user.save();
    return { data: { user, account: { hasPassword: true, google: !!user.googleId } } };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const user = await this.users.findByIdAndUpdate(userId, dto, {
      returnDocument: 'after',
      runValidators: true,
    });
    if (!user) throw new NotFoundException('User not found');
    return { data: { user } };
  }

  private async issueToken(user: UserDocument) {
    const token = await this.jwt.signAsync({ sub: user.id, role: user.role });
    return { token, data: { user } };
  }
}
