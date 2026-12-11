import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

/** A one-time 6-digit code sent by email. At most one per user and purpose. */
@Schema({ timestamps: true })
export class EmailCode {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true }) user: Types.ObjectId;
  @Prop({ required: true, enum: ['verify', 'reset'] }) purpose: 'verify' | 'reset';
  /** HMAC of the code; the code itself is never stored. */
  @Prop({ required: true }) codeHash: string;
  @Prop({ required: true }) expiresAt: Date;
  /** Wrong guesses so far; the code is dropped after MAX_ATTEMPTS. */
  @Prop({ default: 0 }) attempts: number;
  createdAt: Date;
}

export const EmailCodeSchema = SchemaFactory.createForClass(EmailCode);
EmailCodeSchema.index({ user: 1, purpose: 1 }, { unique: true });
// MongoDB deletes codes once they expire
EmailCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
