import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { ImageRef, ImageRefSchema } from '../../uploads/upload.schema.js';

/** pending: waiting for an admin; only active schools get a public page. */
export const SCHOOL_STATUSES = ['pending', 'active', 'suspended'] as const;
export type SchoolStatus = (typeof SCHOOL_STATUSES)[number];

/** The look of the school's public site; every template shows the same pages. */
export const SCHOOL_TEMPLATES = ['classic', 'smart', 'prestige', 'playful'] as const;
export type SchoolTemplate = (typeof SCHOOL_TEMPLATES)[number];

@Schema({ _id: false })
export class SchoolSocials {
  @Prop({ trim: true }) instagram?: string;
  @Prop({ trim: true }) telegram?: string;
  @Prop({ trim: true }) facebook?: string;
  @Prop({ trim: true }) website?: string;
}
const SchoolSocialsSchema = SchemaFactory.createForClass(SchoolSocials);

/** The code teachers enter to ask to join. Using it creates a request the owner approves. */
@Schema({ _id: false })
export class SchoolJoinCode {
  /** Uppercase, e.g. "LYC12-7KQ4". Unset until the owner first opens the members page. */
  @Prop({ uppercase: true, trim: true }) code?: string;
  @Prop({ default: true }) enabled: boolean;
  @Prop({ type: Date, default: null }) expiresAt: Date | null;
  /** 0 = unlimited. Counts approved requests, not attempts. */
  @Prop({ default: 0, min: 0 }) maxUses: number;
  @Prop({ default: 0, min: 0 }) uses: number;
}
const SchoolJoinCodeSchema = SchemaFactory.createForClass(SchoolJoinCode);

@Schema({ timestamps: true })
export class School {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  owner: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 120 }) name: string;
  /** <subdomain>.bilim.biz. Fixed after creation. */
  @Prop({ required: true, lowercase: true, trim: true })
  subdomain: string;
  @Prop({ type: String, enum: SCHOOL_STATUSES, default: 'pending', index: true })
  status: SchoolStatus;
  @Prop({ default: '', maxlength: 2000 }) description: string;
  @Prop({ default: '', trim: true, maxlength: 80 }) city: string;
  @Prop({ default: '', trim: true, maxlength: 200 }) address: string;
  @Prop({ default: '', trim: true, maxlength: 40 }) phone: string;
  @Prop({ default: '', lowercase: true, trim: true, maxlength: 120 }) email: string;
  @Prop({ type: SchoolSocialsSchema, default: () => ({}) }) socials: SchoolSocials;
  /** Shown where there is no logo. */
  @Prop({ default: '🏫' }) emoji: string;
  @Prop({ type: ImageRefSchema, default: null }) logo: ImageRef | null;
  /** Wide banner at the top of the school's site. */
  @Prop({ type: ImageRefSchema, default: null }) cover: ImageRef | null;
  @Prop({ default: '#2563eb', match: /^#[0-9a-fA-F]{6}$/ }) primaryColor: string;
  @Prop({ type: String, enum: SCHOOL_TEMPLATES, default: 'classic' }) template: SchoolTemplate;
  @Prop({ type: SchoolJoinCodeSchema, default: () => ({}) }) joinCode: SchoolJoinCode;
  createdAt: Date;
  updatedAt: Date;
}

export type SchoolDocument = HydratedDocument<School>;
export const SchoolSchema = SchemaFactory.createForClass(School);

SchoolSchema.index({ subdomain: 1 }, { unique: true });
// One school per owner for now
SchoolSchema.index({ owner: 1 }, { unique: true });
SchoolSchema.index({ 'joinCode.code': 1 }, { unique: true, sparse: true });
