import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { POST_STATUSES, type PostStatus } from '../schemas/post.schema.js';
import { MAX_ALBUM_PHOTOS } from '../schemas/album.schema.js';

/** Image fields take an upload id from POST /schools/me/uploads; null removes the image. */

// ---------- news ----------

export class CreatePostDto {
  @IsString() @Length(1, 200) title: string;
  @IsOptional() @IsString() @MaxLength(100_000) contentHtml?: string;
  /** Empty: made from the start of the text. */
  @IsOptional() @IsString() @MaxLength(300) excerpt?: string;
  @IsOptional() @IsMongoId() cover?: string | null;
}

export class UpdatePostDto {
  @IsOptional() @IsString() @Length(1, 200) title?: string;
  @IsOptional() @IsString() @MaxLength(100_000) contentHtml?: string;
  @IsOptional() @IsString() @MaxLength(300) excerpt?: string;
  @IsOptional() @IsMongoId() cover?: string | null;
}

export class RejectPostDto {
  @IsString() @Length(1, 500) note: string;
}

export class PostsQueryDto {
  /** mine: the caller's posts. all: every post of the school (owner only). */
  @IsOptional() @IsIn(['mine', 'all']) scope?: 'mine' | 'all';
  @IsOptional() @IsIn(POST_STATUSES) status?: PostStatus;
}

export class PageQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
}

// ---------- events ----------

export class EventDto {
  @IsString() @Length(1, 200) title: string;
  @IsDateString() startsAt: string;
  @IsOptional() @IsDateString() endsAt?: string | null;
  @IsOptional() @IsBoolean() allDay?: boolean;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @MaxLength(3000) description?: string;
  @IsOptional() @IsMongoId() cover?: string | null;
}

export class EventsQueryDto extends PageQueryDto {
  @IsOptional() @IsIn(['upcoming', 'past']) when?: 'upcoming' | 'past';
}

// ---------- gallery ----------

export class AlbumDto {
  @IsString() @Length(1, 120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
}

export class UpdateAlbumDto {
  @IsOptional() @IsString() @Length(1, 120) title?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
}

export class PhotoCaptionDto {
  @IsString() @MaxLength(300) caption: string;
}

export class PhotoOrderDto {
  @IsArray() @ArrayMaxSize(MAX_ALBUM_PHOTOS) @IsMongoId({ each: true }) photoIds: string[];
}

// ---------- staff ----------

export class StaffProfileDto {
  @IsOptional() @IsBoolean() showOnSite?: boolean;
  @IsOptional() @IsString() @MaxLength(80) position?: string;
  @IsOptional() @IsString() @MaxLength(80) subject?: string;
  @IsOptional() @IsString() @MaxLength(600) bio?: string;
  @IsOptional() @IsMongoId() photo?: string | null;
}

/** What the owner controls on the staff page. */
export class StaffSettingsDto {
  @IsOptional() @IsBoolean() hidden?: boolean;
  @IsOptional() @IsInt() @Min(-1000) @Max(1000) order?: number;
}

// ---------- uploads ----------

export const CONTENT_UPLOAD_PURPOSES = ['post', 'event', 'staff'] as const;
export type ContentUploadPurpose = (typeof CONTENT_UPLOAD_PURPOSES)[number];

export class UploadQueryDto {
  @IsIn(CONTENT_UPLOAD_PURPOSES) purpose: ContentUploadPurpose;
}
