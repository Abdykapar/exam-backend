import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { ImageRef, ImageRefSchema } from '../../uploads/upload.schema.js';

export const MAX_ALBUM_PHOTOS = 300;

@Schema()
export class AlbumPhoto {
  _id: Types.ObjectId;
  @Prop({ type: ImageRefSchema, required: true }) image: ImageRef;
  @Prop({ default: '', trim: true, maxlength: 300 }) caption: string;
}
const AlbumPhotoSchema = SchemaFactory.createForClass(AlbumPhoto);

/** A photo album on a school's site. Shown once it has photos; the first one is its cover. */
@Schema({ timestamps: true })
export class Album {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 120 }) title: string;
  @Prop({ default: '', trim: true, maxlength: 1000 }) description: string;
  /** In display order. */
  @Prop({ type: [AlbumPhotoSchema], default: [] }) photos: Types.DocumentArray<AlbumPhoto>;
  createdAt: Date;
  updatedAt: Date;
}

export type AlbumDocument = HydratedDocument<Album>;
export const AlbumSchema = SchemaFactory.createForClass(Album);

AlbumSchema.index({ school: 1, createdAt: -1 });
