import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { EmailCode } from './schemas/email-code.schema.js';

export type CodePurpose = 'verify' | 'reset';

export const CODE_TTL_MINUTES = 15;
export const RESEND_COOLDOWN_SECONDS = 60;
export const MAX_ATTEMPTS = 5;

/** Issues and checks one-time email codes. */
@Injectable()
export class EmailCodesService {
  private readonly secret: string;

  constructor(
    @InjectModel(EmailCode.name) private codes: Model<EmailCode>,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('JWT_SECRET');
  }

  private hash(userId: string, purpose: CodePurpose, code: string) {
    return createHmac('sha256', this.secret).update(`${purpose}:${userId}:${code}`).digest('hex');
  }

  /** Seconds until a new code may be sent, or 0. */
  async cooldown(userId: string, purpose: CodePurpose): Promise<number> {
    const last = await this.codes.findOne({ user: userId, purpose }).select('createdAt').lean();
    if (!last) return 0;
    const wait = RESEND_COOLDOWN_SECONDS - (Date.now() - new Date(last.createdAt).getTime()) / 1000;
    return Math.max(0, Math.ceil(wait));
  }

  /** Creates a new code, replacing any earlier one. Throws 429 during the resend cooldown. */
  async issue(userId: string, purpose: CodePurpose): Promise<string> {
    const wait = await this.cooldown(userId, purpose);
    if (wait > 0) {
      throw new HttpException(`Please wait ${wait} seconds before asking for a new code.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const user = new Types.ObjectId(userId);
    await this.codes.deleteOne({ user, purpose });
    await this.codes.create({
      user,
      purpose,
      codeHash: this.hash(userId, purpose, code),
      expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
    });
    return code;
  }

  /** Drops a code, e.g. when its email could not be sent, so the user can retry at once. */
  async discard(userId: string, purpose: CodePurpose) {
    await this.codes.deleteOne({ user: userId, purpose });
  }

  /** Checks a code. A correct code is used up; too many wrong ones void it. */
  async consume(userId: string, purpose: CodePurpose, code: string): Promise<boolean> {
    // Count the try first, atomically, so parallel guesses can't get past the limit
    const doc = await this.codes.findOneAndUpdate(
      { user: userId, purpose, attempts: { $lt: MAX_ATTEMPTS }, expiresAt: { $gt: new Date() } },
      { $inc: { attempts: 1 } },
    );
    if (!doc) return false;
    const expected = Buffer.from(doc.codeHash, 'hex');
    const given = Buffer.from(this.hash(userId, purpose, code), 'hex');
    if (expected.length === given.length && timingSafeEqual(expected, given)) {
      // Only one request can delete it, so a code works once even under parallel use
      const used = await this.codes.deleteOne({ _id: doc._id });
      return used.deletedCount === 1;
    }
    return false;
  }
}
