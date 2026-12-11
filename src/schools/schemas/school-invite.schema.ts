import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const INVITE_TTL_DAYS = 7;

/**
 * An emailed link that adds a teacher without approval: the owner already chose them.
 * Only for the invited email; accepting needs an account with that email.
 */
@Schema({ timestamps: true })
export class SchoolInvite {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;
  @Prop({ required: true, lowercase: true, trim: true }) email: string;
  /** SHA-256 of the token in the link; the token itself is never stored. */
  @Prop({ required: true }) tokenHash: string;
  @Prop({ required: true }) expiresAt: Date;
  @Prop({ type: Date, default: null }) acceptedAt: Date | null;
  @Prop({ type: Date, default: null }) revokedAt: Date | null;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  invitedBy: Types.ObjectId;
  createdAt: Date;
}

export type SchoolInviteDocument = HydratedDocument<SchoolInvite>;
export const SchoolInviteSchema = SchemaFactory.createForClass(SchoolInvite);

SchoolInviteSchema.index({ tokenHash: 1 }, { unique: true });
SchoolInviteSchema.index({ school: 1, email: 1 });
