import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const SCHOOL_ROLES = ['owner', 'teacher'] as const;
export type SchoolRole = (typeof SCHOOL_ROLES)[number];

/** pending: asked with the join code, waiting for the owner. removed: left or was removed. */
export const MEMBER_STATUSES = ['pending', 'active', 'rejected', 'removed'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const JOINED_VIA = ['owner', 'code', 'invite'] as const;
export type JoinedVia = (typeof JOINED_VIA)[number];

/**
 * A user's link to a school. One document per school and user: asking again after
 * being rejected or removed reuses it. User.school mirrors the active membership.
 */
@Schema({ timestamps: true })
export class SchoolMember {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  user: Types.ObjectId;
  @Prop({ type: String, enum: SCHOOL_ROLES, default: 'teacher' }) role: SchoolRole;
  @Prop({ type: String, enum: MEMBER_STATUSES, default: 'pending' }) status: MemberStatus;
  @Prop({ type: String, enum: JOINED_VIA, required: true }) joinedVia: JoinedVia;
  @Prop({ type: Date, default: () => new Date() }) requestedAt: Date;
  /** When the owner approved or rejected, or the member left or was removed. */
  @Prop({ type: Date, default: null }) decidedAt: Date | null;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  decidedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SchoolMemberDocument = HydratedDocument<SchoolMember>;
export const SchoolMemberSchema = SchemaFactory.createForClass(SchoolMember);

SchoolMemberSchema.index({ school: 1, user: 1 }, { unique: true });
SchoolMemberSchema.index({ school: 1, status: 1 });
SchoolMemberSchema.index({ user: 1, status: 1 });
// A user is an active member of at most one school
SchoolMemberSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_school' },
);
