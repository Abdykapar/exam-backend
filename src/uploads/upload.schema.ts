import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

/**
 * What an image is for; decides its maximum size. logo/cover: the school's own;
 * post: news covers and pictures in posts; event: event covers; gallery: album photos;
 * staff: teachers' portraits.
 */
export const UPLOAD_PURPOSES = ['logo', 'cover', 'post', 'event', 'gallery', 'staff'] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

/** An image a school uploaded: two WebP files on storage, counted against the school's quota. */
@Schema({ timestamps: true })
export class Upload {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  uploader: Types.ObjectId;
  @Prop({ type: String, enum: UPLOAD_PURPOSES, required: true })
  purpose: UploadPurpose;
  /** Storage key of the large copy; the thumbnail is `smallKey`. */
  @Prop({ required: true }) key: string;
  @Prop({ required: true }) smallKey: string;
  @Prop({ required: true }) width: number;
  @Prop({ required: true }) height: number;
  /** Bytes of both copies together. */
  @Prop({ required: true }) size: number;
  createdAt: Date;
  updatedAt: Date;
}

export type UploadDocument = HydratedDocument<Upload>;
export const UploadSchema = SchemaFactory.createForClass(Upload);

UploadSchema.index({ school: 1 });
UploadSchema.index({ createdAt: 1 });

/** How an image is stored on the document that shows it. */
@Schema({ _id: false })
export class ImageRef {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Upload', required: true })
  upload: Types.ObjectId;
  @Prop({ required: true }) url: string;
  @Prop({ required: true }) smallUrl: string;
  @Prop({ required: true }) width: number;
  @Prop({ required: true }) height: number;
}
export const ImageRefSchema = SchemaFactory.createForClass(ImageRef);
