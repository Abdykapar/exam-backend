import {
  ConflictException,
  Injectable,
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

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private users: Model<User>,
    private jwt: JwtService,
    private google: GoogleVerifier,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    if (await this.users.exists({ email })) {
      throw new ConflictException('Email is already registered');
    }
    const user = await this.users.create({
      ...dto,
      email,
      password: await bcrypt.hash(dto.password, 10),
    });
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

  async me(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    return { data: { user } };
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
