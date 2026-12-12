import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { ImageRef, ImageRefSchema } from '../../uploads/upload.schema.js';

/** A dated event on a school's site: an open day, an olympiad, a meeting. */
@Schema({ timestamps: true })
export class SchoolEvent {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 200 }) title: string;
  @Prop({ required: true }) startsAt: Date;
  @Prop({ type: Date, default: null }) endsAt: Date | null;
  /** Dates only: the times are not shown. */
  @Prop({ default: false }) allDay: boolean;
  @Prop({ default: '', trim: true, maxlength: 200 }) location: string;
  @Prop({ default: '', trim: true, maxlength: 3000 }) description: string;
  @Prop({ type: ImageRefSchema, default: null }) cover: ImageRef | null;
  /** When it is over: endsAt, or startsAt for a single moment. Kept for queries. */
  @Prop({ required: true }) endsOrStarts: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type SchoolEventDocument = HydratedDocument<SchoolEvent>;
export const SchoolEventSchema = SchemaFactory.createForClass(SchoolEvent);

SchoolEventSchema.index({ school: 1, endsOrStarts: 1 });
SchoolEventSchema.pre('validate', function () {
  this.endsOrStarts = this.endsAt ?? this.startsAt;
});
