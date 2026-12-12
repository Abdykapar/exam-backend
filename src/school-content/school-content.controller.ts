import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe.js';
import { localeFromCookie } from '../mail/templates.js';
import type { JwtUser } from '../common/types.js';
import { MAX_UPLOAD_BYTES, UploadsService } from '../uploads/uploads.service.js';
import { ContentAccess } from './content-access.js';
import { PostsService } from './posts.service.js';
import { EventsService } from './events.service.js';
import { AlbumsService } from './albums.service.js';
import { StaffService } from './staff.service.js';
import { PublicContentService } from './public-content.service.js';
import {
  AlbumDto,
  CreatePostDto,
  EventDto,
  PageQueryDto,
  PhotoCaptionDto,
  PhotoOrderDto,
  PostsQueryDto,
  RejectPostDto,
  StaffProfileDto,
  StaffSettingsDto,
  UpdateAlbumDto,
  UpdatePostDto,
  UploadQueryDto,
} from './dto/content.dto.js';

type File = { buffer: Buffer } | undefined;
const oneImage = () =>
  UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }));
const id = new ParseObjectIdPipe();

/** Site content a school's members manage: news, events, gallery, staff page. */
@ApiTags('school content')
@ApiBearerAuth()
@Controller('schools/me')
export class SchoolContentController {
  constructor(
    private access: ContentAccess,
    private uploads: UploadsService,
    private posts: PostsService,
    private events: EventsService,
    private albums: AlbumsService,
    private staff: StaffService,
  ) {}

  /** An image for a post, an event or a staff profile; returns how to refer to it (`upload`). */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('uploads')
  @oneImage()
  async upload(@CurrentUser() u: JwtUser, @Query() q: UploadQueryDto, @UploadedFile() file: File) {
    const m = q.purpose === 'event' ? await this.access.owner(u.sub) : await this.access.member(u.sub);
    return { data: { image: await this.uploads.saveImage(m.school, u.sub, q.purpose, file) } };
  }

  // ---------- news ----------

  @Get('posts')
  listPosts(@CurrentUser() u: JwtUser, @Query() q: PostsQueryDto) {
    return this.posts.list(u.sub, q);
  }

  @Post('posts')
  createPost(@CurrentUser() u: JwtUser, @Body() dto: CreatePostDto) {
    return this.posts.create(u.sub, dto);
  }

  @Get('posts/:id')
  getPost(@CurrentUser() u: JwtUser, @Param('id', id) postId: string) {
    return this.posts.get(u.sub, postId);
  }

  @Patch('posts/:id')
  updatePost(
    @CurrentUser() u: JwtUser,
    @Param('id', id) postId: string,
    @Body() dto: UpdatePostDto,
    @Headers('cookie') cookie?: string,
  ) {
    return this.posts.update(u.sub, postId, dto, localeFromCookie(cookie));
  }

  @HttpCode(200)
  @Post('posts/:id/submit')
  submitPost(@CurrentUser() u: JwtUser, @Param('id', id) postId: string, @Headers('cookie') cookie?: string) {
    return this.posts.submit(u.sub, postId, localeFromCookie(cookie));
  }

  @HttpCode(200)
  @Post('posts/:id/publish')
  publishPost(@CurrentUser() u: JwtUser, @Param('id', id) postId: string, @Headers('cookie') cookie?: string) {
    return this.posts.publish(u.sub, postId, localeFromCookie(cookie));
  }

  @HttpCode(200)
  @Post('posts/:id/reject')
  rejectPost(
    @CurrentUser() u: JwtUser,
    @Param('id', id) postId: string,
    @Body() dto: RejectPostDto,
    @Headers('cookie') cookie?: string,
  ) {
    return this.posts.reject(u.sub, postId, dto.note, localeFromCookie(cookie));
  }

  @HttpCode(200)
  @Post('posts/:id/unpublish')
  unpublishPost(@CurrentUser() u: JwtUser, @Param('id', id) postId: string) {
    return this.posts.unpublish(u.sub, postId);
  }

  @Delete('posts/:id')
  removePost(@CurrentUser() u: JwtUser, @Param('id', id) postId: string) {
    return this.posts.remove(u.sub, postId);
  }

  // ---------- events ----------

  @Get('events')
  listEvents(@CurrentUser() u: JwtUser) {
    return this.events.list(u.sub);
  }

  @Post('events')
  createEvent(@CurrentUser() u: JwtUser, @Body() dto: EventDto) {
    return this.events.create(u.sub, dto);
  }

  @Put('events/:id')
  updateEvent(@CurrentUser() u: JwtUser, @Param('id', id) eventId: string, @Body() dto: EventDto) {
    return this.events.update(u.sub, eventId, dto);
  }

  @Delete('events/:id')
  removeEvent(@CurrentUser() u: JwtUser, @Param('id', id) eventId: string) {
    return this.events.remove(u.sub, eventId);
  }

  // ---------- gallery ----------

  @Get('albums')
  listAlbums(@CurrentUser() u: JwtUser) {
    return this.albums.list(u.sub);
  }

  @Post('albums')
  createAlbum(@CurrentUser() u: JwtUser, @Body() dto: AlbumDto) {
    return this.albums.create(u.sub, dto);
  }

  @Get('albums/:id')
  getAlbum(@CurrentUser() u: JwtUser, @Param('id', id) albumId: string) {
    return this.albums.get(u.sub, albumId);
  }

  @Patch('albums/:id')
  updateAlbum(@CurrentUser() u: JwtUser, @Param('id', id) albumId: string, @Body() dto: UpdateAlbumDto) {
    return this.albums.update(u.sub, albumId, dto);
  }

  @Delete('albums/:id')
  removeAlbum(@CurrentUser() u: JwtUser, @Param('id', id) albumId: string) {
    return this.albums.remove(u.sub, albumId);
  }

  /** Multipart: "file", optional "caption". Several photos are sent one request each. */
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post('albums/:id/photos')
  @oneImage()
  addPhoto(
    @CurrentUser() u: JwtUser,
    @Param('id', id) albumId: string,
    @UploadedFile() file: File,
    @Body('caption') caption?: string,
  ) {
    return this.albums.addPhoto(u.sub, albumId, file, typeof caption === 'string' ? caption : '');
  }

  @Patch('albums/:id/photos/:photoId')
  setCaption(
    @CurrentUser() u: JwtUser,
    @Param('id', id) albumId: string,
    @Param('photoId', id) photoId: string,
    @Body() dto: PhotoCaptionDto,
  ) {
    return this.albums.setCaption(u.sub, albumId, photoId, dto.caption);
  }

  @Delete('albums/:id/photos/:photoId')
  removePhoto(@CurrentUser() u: JwtUser, @Param('id', id) albumId: string, @Param('photoId', id) photoId: string) {
    return this.albums.removePhoto(u.sub, albumId, photoId);
  }

  @Put('albums/:id/order')
  reorder(@CurrentUser() u: JwtUser, @Param('id', id) albumId: string, @Body() dto: PhotoOrderDto) {
    return this.albums.reorder(u.sub, albumId, dto.photoIds);
  }

  // ---------- staff ----------

  @Get('staff-profile')
  myProfile(@CurrentUser() u: JwtUser) {
    return this.staff.myProfile(u.sub);
  }

  @Patch('staff-profile')
  updateMyProfile(@CurrentUser() u: JwtUser, @Body() dto: StaffProfileDto) {
    return this.staff.updateMyProfile(u.sub, dto);
  }

  @Get('staff')
  listStaff(@CurrentUser() u: JwtUser) {
    return this.staff.list(u.sub);
  }

  @Patch('staff/:memberId')
  updateStaff(
    @CurrentUser() u: JwtUser,
    @Param('memberId', id) memberId: string,
    @Body() dto: StaffSettingsDto,
  ) {
    return this.staff.updateSettings(u.sub, memberId, dto);
  }
}

/** What a school's public site shows. 404 for schools that are not active. */
@ApiTags('public')
@Public()
@Controller('public/schools/:subdomain')
export class PublicContentController {
  constructor(private content: PublicContentService) {}

  @Get('overview')
  overview(@Param('subdomain') subdomain: string) {
    return this.content.overview(subdomain);
  }

  @Get('posts')
  posts(@Param('subdomain') subdomain: string, @Query() q: PageQueryDto) {
    return this.content.postList(subdomain, q.page);
  }

  @Get('posts/:slug')
  post(@Param('subdomain') subdomain: string, @Param('slug') slug: string) {
    return this.content.post(subdomain, slug);
  }

  @Get('events')
  events(@Param('subdomain') subdomain: string, @Query() q: PageQueryDto) {
    return this.content.eventList(subdomain, q.page);
  }

  @Get('albums')
  albums(@Param('subdomain') subdomain: string) {
    return this.content.albumList(subdomain);
  }

  @Get('albums/:id')
  album(@Param('subdomain') subdomain: string, @Param('id') albumId: string) {
    return this.content.album(subdomain, albumId);
  }

  @Get('staff')
  staffList(@Param('subdomain') subdomain: string) {
    return this.content.staff(subdomain);
  }
}
