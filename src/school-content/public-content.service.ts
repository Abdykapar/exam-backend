import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Post } from './schemas/post.schema.js';
import { SchoolEvent } from './schemas/event.schema.js';
import { Album } from './schemas/album.schema.js';
import { SchoolMember } from '../schools/schemas/school-member.schema.js';
import { ContentAccess } from './content-access.js';

const POSTS_PAGE = 12;
const PAST_EVENTS_PAGE = 20;
const UPCOMING_LIMIT = 100;
const HOME_ITEMS = 3;

/** Only what visitors may see: published posts, events, albums with photos, opted-in staff. */
const POST_LIST_FIELDS = 'title slug summary cover publishedAt author';
const EVENT_FIELDS = 'title startsAt endsAt allDay location description cover';

@Injectable()
export class PublicContentService {
  constructor(
    @InjectModel(Post.name) private posts: Model<Post>,
    @InjectModel(SchoolEvent.name) private events: Model<SchoolEvent>,
    @InjectModel(Album.name) private albums: Model<Album>,
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
    private access: ContentAccess,
  ) {}

  private visibleStaff(school: Types.ObjectId) {
    return {
      school,
      status: 'active' as const,
      'profile.showOnSite': true,
      'profile.hiddenByOwner': { $ne: true },
    };
  }

  private publishedPosts(school: Types.ObjectId) {
    return this.posts
      .find({ school, status: 'published' })
      .select(POST_LIST_FIELDS)
      .populate('author', 'firstName lastName')
      .sort({ publishedAt: -1, _id: -1 });
  }

  /** What the home page and the menu need: which sections have content, the latest news, next events. */
  async overview(subdomain: string) {
    const school = await this.access.publicSchool(subdomain);
    const now = new Date();
    const [latestPosts, upcomingEvents, hasPastEvents, hasGallery, hasStaff] = await Promise.all([
      this.publishedPosts(school._id).limit(HOME_ITEMS).lean(),
      this.events
        .find({ school: school._id, endsOrStarts: { $gte: now } })
        .select(EVENT_FIELDS)
        .sort({ startsAt: 1 })
        .limit(HOME_ITEMS)
        .lean(),
      this.events.exists({ school: school._id, endsOrStarts: { $lt: now } }),
      this.albums.exists({ school: school._id, 'photos.0': { $exists: true } }),
      this.members.exists(this.visibleStaff(school._id)),
    ]);
    return {
      data: {
        sections: {
          news: latestPosts.length > 0,
          events: upcomingEvents.length > 0 || !!hasPastEvents,
          gallery: !!hasGallery,
          staff: !!hasStaff,
        },
        latestPosts,
        upcomingEvents,
      },
    };
  }

  async postList(subdomain: string, page = 1) {
    const school = await this.access.publicSchool(subdomain);
    const [posts, total] = await Promise.all([
      this.publishedPosts(school._id)
        .skip((page - 1) * POSTS_PAGE)
        .limit(POSTS_PAGE)
        .lean(),
      this.posts.countDocuments({ school: school._id, status: 'published' }),
    ]);
    return { data: { posts, total, page, pages: Math.max(1, Math.ceil(total / POSTS_PAGE)) } };
  }

  async post(subdomain: string, slug: string) {
    const school = await this.access.publicSchool(subdomain);
    const post = await this.posts
      .findOne({ school: school._id, slug: slug.toLowerCase(), status: 'published' })
      .select(`${POST_LIST_FIELDS} contentHtml updatedAt`)
      .populate('author', 'firstName lastName')
      .lean();
    if (!post) throw new NotFoundException('Post not found');
    return { data: { post } };
  }

  /** All upcoming events, and one page of past ones. */
  async eventList(subdomain: string, page = 1) {
    const school = await this.access.publicSchool(subdomain);
    const now = new Date();
    const pastFilter = { school: school._id, endsOrStarts: { $lt: now } };
    const [upcoming, past, pastTotal] = await Promise.all([
      this.events
        .find({ school: school._id, endsOrStarts: { $gte: now } })
        .select(EVENT_FIELDS)
        .sort({ startsAt: 1 })
        .limit(UPCOMING_LIMIT)
        .lean(),
      this.events
        .find(pastFilter)
        .select(EVENT_FIELDS)
        .sort({ startsAt: -1 })
        .skip((page - 1) * PAST_EVENTS_PAGE)
        .limit(PAST_EVENTS_PAGE)
        .lean(),
      this.events.countDocuments(pastFilter),
    ]);
    return {
      data: { upcoming, past, page, pages: Math.max(1, Math.ceil(pastTotal / PAST_EVENTS_PAGE)) },
    };
  }

  async albumList(subdomain: string) {
    const school = await this.access.publicSchool(subdomain);
    const albums = await this.albums.aggregate([
      { $match: { school: school._id, 'photos.0': { $exists: true } } },
      { $sort: { createdAt: -1 } },
      {
        $project: {
          title: 1,
          description: 1,
          createdAt: 1,
          photoCount: { $size: '$photos' },
          cover: { $arrayElemAt: ['$photos.image', 0] },
        },
      },
    ]);
    return { data: { albums } };
  }

  async album(subdomain: string, id: string) {
    const school = await this.access.publicSchool(subdomain);
    const album = isValidObjectId(id)
      ? await this.albums
          .findOne({ _id: id, school: school._id, 'photos.0': { $exists: true } })
          .select('title description photos createdAt')
          .lean()
      : null;
    if (!album) throw new NotFoundException('Album not found');
    return { data: { album } };
  }

  async staff(subdomain: string) {
    const school = await this.access.publicSchool(subdomain);
    const members = await this.members
      .find(this.visibleStaff(school._id))
      .select('user role profile')
      .populate<{ user: { firstName: string; lastName: string } | null }>('user', 'firstName lastName')
      .lean<(Omit<SchoolMember, 'user'> & { _id: Types.ObjectId; user: { firstName: string; lastName: string } | null })[]>();
    const staff = members
      .filter((m) => m.user)
      .map((m) => ({
        _id: m._id,
        name: `${m.user!.firstName} ${m.user!.lastName}`.trim(),
        position: m.profile.position,
        subject: m.profile.subject,
        bio: m.profile.bio,
        photo: m.profile.photo,
        order: m.profile.order,
      }))
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
      .map(({ order: _order, ...rest }) => rest);
    return { data: { staff } };
  }
}
