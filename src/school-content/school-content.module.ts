import { Module, OnModuleInit } from '@nestjs/common';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Post, PostSchema } from './schemas/post.schema.js';
import { SchoolEvent, SchoolEventSchema } from './schemas/event.schema.js';
import { Album, AlbumSchema } from './schemas/album.schema.js';
import { School, SchoolSchema } from '../schools/schemas/school.schema.js';
import { SchoolMember, SchoolMemberSchema } from '../schools/schemas/school-member.schema.js';
import { User, UserSchema } from '../users/schemas/user.schema.js';
import { SchoolsModule } from '../schools/schools.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { MailModule } from '../mail/mail.module.js';
import { ContentAccess } from './content-access.js';
import { PostsService } from './posts.service.js';
import { EventsService } from './events.service.js';
import { AlbumsService } from './albums.service.js';
import { StaffService } from './staff.service.js';
import { PublicContentService } from './public-content.service.js';
import { PublicContentController, SchoolContentController } from './school-content.controller.js';

/** A school site's news, events, gallery and staff page (school profiles, phase 2). */
@Module({
  imports: [
    SchoolsModule,
    UploadsModule,
    MailModule,
    MongooseModule.forFeature([
      { name: Post.name, schema: PostSchema },
      { name: SchoolEvent.name, schema: SchoolEventSchema },
      { name: Album.name, schema: AlbumSchema },
      { name: School.name, schema: SchoolSchema },
      { name: SchoolMember.name, schema: SchoolMemberSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [SchoolContentController, PublicContentController],
  providers: [ContentAccess, PostsService, EventsService, AlbumsService, StaffService, PublicContentService],
})
export class SchoolContentModule implements OnModuleInit {
  constructor(
    private uploads: UploadsService,
    @InjectModel(Post.name) private posts: Model<Post>,
    @InjectModel(SchoolEvent.name) private events: Model<SchoolEvent>,
    @InjectModel(Album.name) private albums: Model<Album>,
    @InjectModel(School.name) private schools: Model<School>,
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
  ) {}

  /** Every place an image can be used, so the cleanup only deletes images nothing shows. */
  onModuleInit() {
    const r = (name: string, fn: () => Promise<unknown[]>) => this.uploads.registerReferences(name, fn);
    r('school logos', () => this.schools.distinct('logo.upload'));
    r('school covers', () => this.schools.distinct('cover.upload'));
    r('post covers', () => this.posts.distinct('cover.upload'));
    r('post images', () => this.posts.distinct('images'));
    r('event covers', () => this.events.distinct('cover.upload'));
    r('album photos', () => this.albums.distinct('photos.image.upload'));
    r('staff photos', () => this.members.distinct('profile.photo.upload'));
  }
}
