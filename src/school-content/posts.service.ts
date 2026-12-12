import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Post, PostDocument } from './schemas/post.schema.js';
import { User } from '../users/schemas/user.schema.js';
import { ContentAccess, Member } from './content-access.js';
import { CreatePostDto, PostsQueryDto, UpdatePostDto } from './dto/content.dto.js';
import { excerptOf, htmlToText, sanitizePostHtml, slugFromTitle } from './text.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { SchoolsService } from '../schools/schools.service.js';
import { MailService } from '../mail/mail.service.js';
import { postPublishedEmail, postRejectedEmail, postSubmittedEmail } from '../mail/school-templates.js';
import type { Locale } from '../mail/templates.js';

const LIST_LIMIT = 200;

/**
 * News posts. Any teacher of the school writes drafts and submits them; the owner publishes
 * or sends them back. The owner's own posts can be published directly. A teacher who edits a
 * published post sends it back to review, so nothing reaches the site unreviewed.
 */
@Injectable()
export class PostsService {
  private readonly log = new Logger(PostsService.name);

  constructor(
    @InjectModel(Post.name) private posts: Model<Post>,
    @InjectModel(User.name) private users: Model<User>,
    private access: ContentAccess,
    private uploads: UploadsService,
    private schools: SchoolsService,
    private mail: MailService,
  ) {}

  /** Works on documents and on lean results, with the author populated or not. */
  private canEdit(m: Member, post: { school: unknown; author: unknown }) {
    const id = (x: unknown) => String((x as { _id?: unknown } | null)?._id ?? x);
    return id(post.school) === String(m.school) && (m.role === 'owner' || id(post.author) === String(m.user));
  }

  private async editable(userId: string, id: string) {
    const m = await this.access.member(userId);
    const post = await this.posts.findOne({ _id: id, school: m.school });
    if (!post) throw new NotFoundException('Post not found');
    if (!this.canEdit(m, post)) throw new ForbiddenException('You can only change your own posts');
    return { m, post };
  }

  /** Cleans the HTML and lists the uploads it shows. Only the school's own images are kept. */
  private content(school: Types.ObjectId, html: string) {
    const contentHtml = sanitizePostHtml(html, (src) => !!this.uploads.uploadIdInUrl(school, src));
    const ids = new Set<string>();
    for (const [, src] of contentHtml.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)) {
      const id = this.uploads.uploadIdInUrl(school, src);
      if (id) ids.add(id);
    }
    return { contentHtml, images: [...ids].map((id) => new Types.ObjectId(id)) };
  }

  private async uniqueSlug(school: Types.ObjectId, title: string, id: Types.ObjectId) {
    const base = slugFromTitle(title) || 'post';
    const taken = await this.posts.exists({ school, slug: base });
    return taken ? `${base}-${id.toString().slice(-6)}` : base;
  }

  private async apply(post: PostDocument, m: Member, dto: UpdatePostDto) {
    if (dto.title !== undefined) post.title = dto.title.trim();
    if (dto.contentHtml !== undefined) post.set(this.content(m.school, dto.contentHtml));
    if (dto.cover !== undefined) post.cover = dto.cover ? await this.uploads.refFor(m.school, dto.cover) : null;
    if (dto.excerpt !== undefined) post.excerpt = dto.excerpt.trim();
    post.summary = post.excerpt || excerptOf(htmlToText(post.contentHtml));
  }

  private view(post: PostDocument | Post, m: Member) {
    const p = 'toObject' in post ? (post as PostDocument).toObject() : post;
    return { ...p, canEdit: this.canEdit(m, post) };
  }

  // ---------- writing ----------

  /** Teachers see their own posts; the owner sees every post of the school. */
  async list(userId: string, q: PostsQueryDto) {
    const m = await this.access.member(userId);
    const scope = q.scope ?? (m.role === 'owner' ? 'all' : 'mine');
    if (scope === 'all' && m.role !== 'owner') throw new ForbiddenException('Only the school owner can see all posts');
    const filter = {
      school: m.school,
      ...(scope === 'mine' ? { author: m.user } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [posts, pendingCount] = await Promise.all([
      this.posts
        .find(filter)
        .select('-contentHtml -images')
        .populate('author', 'firstName lastName')
        .sort({ updatedAt: -1 })
        .limit(LIST_LIMIT)
        .lean(),
      m.role === 'owner' ? this.posts.countDocuments({ school: m.school, status: 'pending' }) : Promise.resolve(0),
    ]);
    return { data: { posts: posts.map((p) => ({ ...p, canEdit: this.canEdit(m, p) })), pendingCount } };
  }

  async get(userId: string, id: string) {
    const { m, post } = await this.editable(userId, id);
    await post.populate('author', 'firstName lastName');
    return { data: { post: this.view(post, m) } };
  }

  async create(userId: string, dto: CreatePostDto) {
    const m = await this.access.member(userId);
    const _id = new Types.ObjectId();
    const post = new this.posts({
      _id,
      school: m.school,
      author: m.user,
      title: dto.title.trim(),
      slug: await this.uniqueSlug(m.school, dto.title, _id),
    });
    await this.apply(post, m, { contentHtml: dto.contentHtml ?? '', excerpt: dto.excerpt, cover: dto.cover });
    await post.save();
    return { data: { post: this.view(post, m) } };
  }

  async update(userId: string, id: string, dto: UpdatePostDto, locale: Locale) {
    const { m, post } = await this.editable(userId, id);
    await this.apply(post, m, dto);
    const backToReview = m.role !== 'owner' && post.status === 'published';
    if (backToReview) {
      post.status = 'pending';
      post.submittedAt = new Date();
    }
    await post.save();
    if (backToReview) this.notifySubmitted(post, locale);
    return { data: { post: this.view(post, m) } };
  }

  /** A teacher asks the owner to publish. */
  async submit(userId: string, id: string, locale: Locale) {
    const { m, post } = await this.editable(userId, id);
    if (m.role === 'owner') throw new BadRequestException('You own the school: publish the post instead');
    if (post.status === 'pending') throw new BadRequestException('This post is already waiting for review');
    if (post.status === 'published') throw new BadRequestException('This post is already published');
    if (!post.contentHtml) throw new BadRequestException('Write the post before sending it');
    post.status = 'pending';
    post.submittedAt = new Date();
    await post.save();
    this.notifySubmitted(post, locale);
    return { data: { post: this.view(post, m) } };
  }

  async publish(userId: string, id: string, locale: Locale) {
    const { m, post } = await this.editable(userId, id);
    if (m.role !== 'owner') throw new ForbiddenException('Only the school owner can publish posts');
    if (post.status === 'published') throw new BadRequestException('This post is already published');
    if (!post.contentHtml) throw new BadRequestException('Write the post before publishing it');
    post.status = 'published';
    post.publishedAt ??= new Date();
    post.reviewNote = '';
    post.reviewedBy = m.user;
    await post.save();
    if (!post.author.equals(m.user)) this.notifyAuthor(post, 'published', locale);
    return { data: { post: this.view(post, m) } };
  }

  async reject(userId: string, id: string, note: string, locale: Locale) {
    const { m, post } = await this.editable(userId, id);
    if (m.role !== 'owner') throw new ForbiddenException('Only the school owner can review posts');
    if (post.status !== 'pending') throw new BadRequestException('Only posts waiting for review can be sent back');
    post.status = 'rejected';
    post.reviewNote = note.trim();
    post.reviewedBy = m.user;
    await post.save();
    this.notifyAuthor(post, 'rejected', locale);
    return { data: { post: this.view(post, m) } };
  }

  /** Takes a post off the site; it becomes a draft again. */
  async unpublish(userId: string, id: string) {
    const { m, post } = await this.editable(userId, id);
    if (post.status !== 'published') throw new BadRequestException('This post is not published');
    post.status = 'draft';
    await post.save();
    return { data: { post: this.view(post, m) } };
  }

  /** Its images are removed by the regular cleanup once nothing else uses them. */
  async remove(userId: string, id: string) {
    const { post } = await this.editable(userId, id);
    await post.deleteOne();
    return { data: {} };
  }

  // ---------- emails (failures only mean nobody is told) ----------

  private notifySubmitted(post: PostDocument, locale: Locale) {
    void (async () => {
      const { owner: ownerId } = (await this.access.schoolOwner(post.school)) ?? {};
      const [owner, author] = await Promise.all([
        ownerId && this.users.findById(ownerId).select('firstName email').lean(),
        this.users.findById(post.author).select('firstName lastName').lean(),
      ]);
      if (!owner || !author) return;
      await this.mail.send(
        postSubmittedEmail({
          to: owner.email,
          owner: owner.firstName,
          author: `${author.firstName} ${author.lastName}`,
          title: post.title,
          url: this.schools.appUrl(`/admin/school/news/${post.id}`),
          locale,
        }),
      );
    })().catch((err: Error) => this.log.warn(`Review email for post ${post.id} failed: ${err.message}`));
  }

  private notifyAuthor(post: PostDocument, outcome: 'published' | 'rejected', locale: Locale) {
    void (async () => {
      const author = await this.users.findById(post.author).select('firstName email').lean();
      if (!author) return;
      if (outcome === 'rejected') {
        await this.mail.send(
          postRejectedEmail({
            to: author.email,
            name: author.firstName,
            title: post.title,
            note: post.reviewNote,
            url: this.schools.appUrl(`/admin/school/news/${post.id}`),
            locale,
          }),
        );
        return;
      }
      const school = await this.access.schoolName(post.school);
      await this.mail.send(
        postPublishedEmail({
          to: author.email,
          name: author.firstName,
          title: post.title,
          school: school.name,
          url: `${this.schools.schoolUrl(school.subdomain)}/news/${post.slug}`,
          locale,
        }),
      );
    })().catch((err: Error) => this.log.warn(`Email about post ${post.id} failed: ${err.message}`));
  }
}
