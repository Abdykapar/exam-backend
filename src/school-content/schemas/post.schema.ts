import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { ImageRef, ImageRefSchema } from '../../uploads/upload.schema.js';

/**
 * draft: being written. pending: a teacher submitted it; the owner reviews.
 * published: on the school's site. rejected: sent back with a note.
 */
export const POST_STATUSES = ['draft', 'pending', 'published', 'rejected'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

/** A news post on a school's site. */
@Schema({ timestamps: true })
export class Post {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  author: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 200 }) title: string;
  /** Part of the post's URL; set when the post is created and kept, so links stay valid. */
  @Prop({ required: true }) slug: string;
  /** Short text the author wrote for lists; may be empty. */
  @Prop({ default: '', maxlength: 300 }) excerpt: string;
  /** What lists show: the excerpt, or the start of the text. */
  @Prop({ default: '' }) summary: string;
  /** Sanitized HTML from the editor. */
  @Prop({ default: '' }) contentHtml: string;
  @Prop({ type: ImageRefSchema, default: null }) cover: ImageRef | null;
  /** Uploads shown inside the content, so unused images can be cleaned up. */
  @Prop({ type: [MongooseSchema.Types.ObjectId], default: [] }) images: Types.ObjectId[];
  @Prop({ type: String, enum: POST_STATUSES, default: 'draft' }) status: PostStatus;
  /** Why the owner sent it back. */
  @Prop({ default: '', maxlength: 500 }) reviewNote: string;
  @Prop({ type: Date, default: null }) submittedAt: Date | null;
  /** First publication; kept when a post is edited and published again. */
  @Prop({ type: Date, default: null }) publishedAt: Date | null;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  reviewedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PostDocument = HydratedDocument<Post>;
export const PostSchema = SchemaFactory.createForClass(Post);

PostSchema.index({ school: 1, slug: 1 }, { unique: true });
PostSchema.index({ school: 1, status: 1, publishedAt: -1 });
PostSchema.index({ school: 1, author: 1, updatedAt: -1 });
