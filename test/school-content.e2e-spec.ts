import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { Mail, MailService } from '../src/mail/mail.service.js';
import { School } from '../src/schools/schemas/school.schema.js';
import { SchoolMember } from '../src/schools/schemas/school-member.schema.js';
import { Upload } from '../src/uploads/upload.schema.js';
import { UploadsService } from '../src/uploads/uploads.service.js';

const photo = (w = 200, h = 150) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g: 120, b: 200 } } }).jpeg().toBuffer();

const DAY = 24 * 60 * 60 * 1000;

describe('School site content (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let dir: string;
  let schools: Model<School>;
  let members: Model<SchoolMember>;
  let uploads: Model<Upload>;
  const outbox: Mail[] = [];

  let owner: string;
  let teacher: string;
  let colleague: string;
  let outsider: string;
  let schoolId: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const onDisk = (url: string) => join(dir, url.replace(/^\/uploads\//, ''));
  const lastMailTo = (to: string) => [...outbox].reverse().find((m) => m.to === to);
  const flush = () => new Promise((r) => setTimeout(r, 50));
  const pub = (path: string) => http().get(`/api/public/schools/lyceum12${path}`);

  async function register(email: string, extra: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/auth/register')
      .send({ firstName: email.split('@')[0], lastName: 'Test', email, password: 'password123', role: 'student', ...extra })
      .expect(201);
    return res.body.token as string;
  }

  /** Makes a registered user an active teacher of the school. */
  async function addTeacher(token: string) {
    const me = await http().get('/api/auth/me').set(auth(token)).expect(200);
    await members.create({
      school: new Types.ObjectId(schoolId),
      user: new Types.ObjectId(me.body.data.user._id as string),
      role: 'teacher',
      status: 'active',
      joinedVia: 'code',
    });
  }

  const uploadImage = async (token: string, purpose: string) =>
    (
      await http()
        .post('/api/schools/me/uploads')
        .query({ purpose })
        .set(auth(token))
        .attach('file', await photo(), 'p.jpg')
        .expect(201)
    ).body.data.image as { upload: string; url: string; smallUrl: string };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    dir = await mkdtemp(join(tmpdir(), 'content-'));
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    process.env.CLIENT_URL = 'https://bilim.biz';
    process.env.UPLOADS_DIR = dir;
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({ send: async (m: Mail) => void outbox.push(m) })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    schools = app.get<Model<School>>(getModelToken(School.name));
    members = app.get<Model<SchoolMember>>(getModelToken(SchoolMember.name));
    uploads = app.get<Model<Upload>>(getModelToken(Upload.name));

    owner = await register('owner@test.com', { school: { name: 'Lyceum 12', subdomain: 'lyceum12' } });
    schoolId = (await http().get('/api/schools/me').set(auth(owner))).body.data.school._id;
    teacher = await register('teacher@test.com');
    colleague = await register('colleague@test.com');
    await addTeacher(teacher);
    await addTeacher(colleague);
    outsider = await register('other@test.com', { school: { name: 'Other', subdomain: 'other' } });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
    delete process.env.UPLOADS_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  describe('news', () => {
    let postId: string;
    let slug: string;

    it('hides the whole site while the school is pending', async () => {
      await pub('/overview').expect(404);
      await pub('/posts').expect(404);
      await schools.updateOne({ _id: schoolId }, { status: 'active' });
      const o = (await pub('/overview').expect(200)).body.data;
      expect(o.sections).toEqual({ news: false, events: false, gallery: false, staff: false });
    });

    it('lets a teacher write a draft; the HTML is cleaned and own images kept', async () => {
      const img = await uploadImage(teacher, 'post');
      const cover = await uploadImage(teacher, 'post');
      const res = await http()
        .post('/api/schools/me/posts')
        .set(auth(teacher))
        .send({
          title: 'Жаңы окуу жылы',
          cover: cover.upload,
          contentHtml: `<p onclick="x()">Hello <strong>all</strong></p><script>alert(1)</script><img src="${img.url}" alt="hall"><img src="https://evil.com/t.gif">`,
        })
        .expect(201);
      const post = res.body.data.post;
      postId = post._id;
      slug = post.slug;
      expect(post).toMatchObject({ status: 'draft', slug: 'zhangy-okuu-zhyly', summary: 'Hello all', canEdit: true });
      expect(post.contentHtml).toBe(`<p>Hello <strong>all</strong></p><img src="${img.url}" alt="hall" />`);
      expect(post.images).toEqual([img.upload]);
      expect(post.cover.url).toBe(cover.url);
    });

    it("refuses images from another school's storage", async () => {
      const foreign = await uploadImage(outsider, 'post');
      await http().patch(`/api/schools/me/posts/${postId}`).set(auth(teacher)).send({ cover: foreign.upload }).expect(400);
    });

    it('gives a second post with the same title its own address', async () => {
      const res = await http().post('/api/schools/me/posts').set(auth(owner)).send({ title: 'Жаңы окуу жылы', contentHtml: '<p>x</p>' });
      expect(res.body.data.post.slug).toMatch(/^zhangy-okuu-zhyly-[0-9a-f]{6}$/);
      await http().delete(`/api/schools/me/posts/${res.body.data.post._id}`).set(auth(owner)).expect(200);
    });

    it("keeps teachers to their own posts and outsiders out", async () => {
      await http().get(`/api/schools/me/posts/${postId}`).set(auth(colleague)).expect(403);
      await http().patch(`/api/schools/me/posts/${postId}`).set(auth(colleague)).send({ title: 'x' }).expect(403);
      await http().get(`/api/schools/me/posts/${postId}`).set(auth(outsider)).expect(404);
      await http().get('/api/schools/me/posts').query({ scope: 'all' }).set(auth(teacher)).expect(403);
      const mine = (await http().get('/api/schools/me/posts').set(auth(colleague)).expect(200)).body.data.posts;
      expect(mine).toHaveLength(0);
      const own = (await http().get('/api/schools/me/posts').set(auth(teacher)).expect(200)).body.data;
      expect(own.posts).toHaveLength(1);
      expect(own.posts[0]).toMatchObject({ _id: postId, canEdit: true, author: { firstName: 'teacher' } });
      expect(own.pendingCount).toBe(0);
    });

    it('needs the owner to publish a teacher post', async () => {
      await http().post(`/api/schools/me/posts/${postId}/publish`).set(auth(teacher)).expect(403);
      await http().post(`/api/schools/me/posts/${postId}/submit`).set(auth(teacher)).expect(200);
      await flush();
      const mail = lastMailTo('owner@test.com');
      expect(mail?.subject).toContain('Жаңы окуу жылы');
      expect(mail?.text).toContain(`https://bilim.biz/admin/school/news/${postId}`);

      const list = (await http().get('/api/schools/me/posts').set(auth(owner)).expect(200)).body.data;
      expect(list.pendingCount).toBe(1);
      expect(list.posts[0].author).toMatchObject({ firstName: 'teacher' });
      expect(list.posts[0].contentHtml).toBeUndefined();
      expect((await pub('/posts').expect(200)).body.data.total).toBe(0);
    });

    it('sends a post back with a note, and the teacher sends it again', async () => {
      await http().post(`/api/schools/me/posts/${postId}/reject`).set(auth(owner)).send({ note: 'Add a photo caption' }).expect(200);
      await flush();
      expect(lastMailTo('teacher@test.com')?.text).toContain('Add a photo caption');
      const post = (await http().get(`/api/schools/me/posts/${postId}`).set(auth(teacher))).body.data.post;
      expect(post).toMatchObject({ status: 'rejected', reviewNote: 'Add a photo caption' });
      await http().post(`/api/schools/me/posts/${postId}/reject`).set(auth(owner)).send({ note: 'again' }).expect(400);
      await http().post(`/api/schools/me/posts/${postId}/submit`).set(auth(teacher)).expect(200);
    });

    it('publishes it on the site and tells the author', async () => {
      await http().post(`/api/schools/me/posts/${postId}/publish`).set(auth(owner)).expect(200);
      await flush();
      expect(lastMailTo('teacher@test.com')?.text).toContain(`https://lyceum12.bilim.biz/news/${slug}`);

      const list = (await pub('/posts').expect(200)).body.data;
      expect(list).toMatchObject({ total: 1, page: 1, pages: 1 });
      expect(list.posts[0]).toMatchObject({ title: 'Жаңы окуу жылы', summary: 'Hello all', author: { firstName: 'teacher' } });
      expect(list.posts[0].contentHtml).toBeUndefined();
      const one = (await pub(`/posts/${slug}`).expect(200)).body.data.post;
      expect(one.contentHtml).toContain('<strong>all</strong>');
      expect(one.status).toBeUndefined();
      await pub('/posts/nope').expect(404);
      expect((await pub('/overview')).body.data.sections.news).toBe(true);
    });

    it('sends a published post back to review when the teacher edits it', async () => {
      const before = (await pub(`/posts/${slug}`)).body.data.post.publishedAt;
      const res = await http().patch(`/api/schools/me/posts/${postId}`).set(auth(teacher)).send({ excerpt: 'Short intro' }).expect(200);
      expect(res.body.data.post).toMatchObject({ status: 'pending', summary: 'Short intro', slug });
      await pub(`/posts/${slug}`).expect(404);

      await http().post(`/api/schools/me/posts/${postId}/publish`).set(auth(owner)).expect(200);
      expect((await pub(`/posts/${slug}`).expect(200)).body.data.post.publishedAt).toBe(before);
    });

    it("lets the owner edit without review and publish their own posts directly", async () => {
      const res = await http().patch(`/api/schools/me/posts/${postId}`).set(auth(owner)).send({ title: 'New year' }).expect(200);
      expect(res.body.data.post).toMatchObject({ status: 'published', slug });
      const own = (await http().post('/api/schools/me/posts').set(auth(owner)).send({ title: 'Owner news', contentHtml: '<p>hi</p>' })).body.data.post;
      await http().post(`/api/schools/me/posts/${own._id}/submit`).set(auth(owner)).expect(400);
      await http().post(`/api/schools/me/posts/${own._id}/publish`).set(auth(owner)).expect(200);
      expect((await pub('/posts')).body.data.total).toBe(2);
      await http().post(`/api/schools/me/posts/${own._id}/unpublish`).set(auth(owner)).expect(200);
      expect((await pub('/posts')).body.data.total).toBe(1);
    });
  });

  describe('events', () => {
    it('is managed by the owner only', async () => {
      await http().get('/api/schools/me/events').set(auth(teacher)).expect(403);
      await http()
        .post('/api/schools/me/events')
        .set(auth(teacher))
        .send({ title: 'x', startsAt: new Date().toISOString() })
        .expect(403);
      await http().post('/api/schools/me/uploads').query({ purpose: 'event' }).set(auth(teacher))
        .attach('file', await photo(), 'p.jpg').expect(403);
    });

    it('lists upcoming and past events', async () => {
      const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
      const cover = await uploadImage(owner, 'event');
      const create = (body: object) => http().post('/api/schools/me/events').set(auth(owner)).send(body);
      await create({ title: 'Open day', startsAt: at(3), allDay: true, location: 'Main hall', cover: cover.upload }).expect(201);
      await create({ title: 'Olympiad', startsAt: at(10), endsAt: at(11) }).expect(201);
      await create({ title: 'Last year', startsAt: at(-30) }).expect(201);
      // Started yesterday, ends tomorrow: still upcoming
      await create({ title: 'Book fair', startsAt: at(-1), endsAt: at(1) }).expect(201);
      await create({ title: 'Bad', startsAt: at(5), endsAt: at(4) }).expect(400);

      const mine = (await http().get('/api/schools/me/events').set(auth(owner)).expect(200)).body.data;
      expect(mine.upcoming.map((e: { title: string }) => e.title)).toEqual(['Book fair', 'Open day', 'Olympiad']);
      expect(mine.past.map((e: { title: string }) => e.title)).toEqual(['Last year']);

      const list = (await pub('/events').expect(200)).body.data;
      expect(list.upcoming).toHaveLength(3);
      expect(list.upcoming[1]).toMatchObject({ title: 'Open day', allDay: true, location: 'Main hall' });
      expect(list.upcoming[1].cover.url).toBe(cover.url);
      expect(list.past).toHaveLength(1);
      const o = (await pub('/overview')).body.data;
      expect(o.sections.events).toBe(true);
      expect(o.upcomingEvents.map((e: { title: string }) => e.title)).toEqual(['Book fair', 'Open day', 'Olympiad']);
    });

    it('edits and deletes events', async () => {
      const { upcoming } = (await http().get('/api/schools/me/events').set(auth(owner))).body.data;
      const ev = upcoming.find((e: { title: string }) => e.title === 'Open day');
      await http().put(`/api/schools/me/events/${ev._id}`).set(auth(owner)).send({ title: 'Open house', startsAt: ev.startsAt }).expect(200);
      const updated = (await http().get('/api/schools/me/events').set(auth(owner))).body.data.upcoming;
      expect(updated.find((e: { _id: string }) => e._id === ev._id)).toMatchObject({ title: 'Open house', location: '' });
      await http().delete(`/api/schools/me/events/${ev._id}`).set(auth(owner)).expect(200);
      expect(existsSync(onDisk(ev.cover.url))).toBe(false);
    });
  });

  describe('gallery', () => {
    let albumId: string;
    let photoIds: string[];

    it('shows an album once it has photos', async () => {
      await http().post('/api/schools/me/albums').set(auth(teacher)).send({ title: 'x' }).expect(403);
      albumId = (await http().post('/api/schools/me/albums').set(auth(owner)).send({ title: 'Graduation 2026' }).expect(201)).body.data.album._id;
      expect((await pub('/albums')).body.data.albums).toHaveLength(0);
      await pub(`/albums/${albumId}`).expect(404);

      for (const caption of ['first', 'second', 'third']) {
        await http()
          .post(`/api/schools/me/albums/${albumId}/photos`)
          .set(auth(owner))
          .field('caption', caption)
          .attach('file', await photo(), 'p.jpg')
          .expect(201);
      }
      const album = (await http().get(`/api/schools/me/albums/${albumId}`).set(auth(owner))).body.data.album;
      photoIds = album.photos.map((p: { _id: string }) => p._id);
      expect(album.photos.map((p: { caption: string }) => p.caption)).toEqual(['first', 'second', 'third']);

      const list = (await pub('/albums').expect(200)).body.data.albums;
      expect(list[0]).toMatchObject({ title: 'Graduation 2026', photoCount: 3 });
      expect(list[0].cover.url).toBe(album.photos[0].image.url);
      expect((await pub('/overview')).body.data.sections.gallery).toBe(true);
    });

    it('reorders, captions and removes photos', async () => {
      const order = [photoIds[2], photoIds[0], photoIds[1]];
      await http().put(`/api/schools/me/albums/${albumId}/order`).set(auth(owner)).send({ photoIds: order }).expect(200);
      await http().put(`/api/schools/me/albums/${albumId}/order`).set(auth(owner)).send({ photoIds: order.slice(1) }).expect(400);
      await http().patch(`/api/schools/me/albums/${albumId}/photos/${photoIds[0]}`).set(auth(owner)).send({ caption: 'Front row' }).expect(200);

      const before = (await pub(`/albums/${albumId}`).expect(200)).body.data.album;
      expect(before.photos.map((p: { caption: string }) => p.caption)).toEqual(['third', 'Front row', 'second']);
      const gone = before.photos[2];
      await http().delete(`/api/schools/me/albums/${albumId}/photos/${gone._id}`).set(auth(owner)).expect(200);
      expect(existsSync(onDisk(gone.image.url))).toBe(false);
      expect((await pub(`/albums/${albumId}`)).body.data.album.photos).toHaveLength(2);
    });

    it('deletes an album with its photos', async () => {
      const album = (await pub(`/albums/${albumId}`)).body.data.album;
      await http().delete(`/api/schools/me/albums/${albumId}`).set(auth(owner)).expect(200);
      for (const p of album.photos) expect(existsSync(onDisk(p.image.url))).toBe(false);
      expect((await pub('/overview')).body.data.sections.gallery).toBe(false);
    });
  });

  describe('staff page', () => {
    it('shows members who opt in, in the order the owner sets', async () => {
      const portrait = await uploadImage(teacher, 'staff');
      await http()
        .patch('/api/schools/me/staff-profile')
        .set(auth(teacher))
        .send({ showOnSite: true, position: 'Teacher', subject: 'Math', bio: 'Loves numbers', photo: portrait.upload })
        .expect(200);
      await http().patch('/api/schools/me/staff-profile').set(auth(owner)).send({ showOnSite: true, position: 'Director' }).expect(200);
      await http().patch('/api/schools/me/staff-profile').set(auth(colleague)).send({ position: 'Teacher' }).expect(200);

      let staff = (await pub('/staff').expect(200)).body.data.staff;
      expect(staff.map((s: { name: string }) => s.name)).toEqual(['owner Test', 'teacher Test']);
      expect(staff[1]).toMatchObject({ position: 'Teacher', subject: 'Math', bio: 'Loves numbers' });
      expect(staff[1].photo.url).toBe(portrait.url);
      expect(staff[1].user).toBeUndefined();

      const list = (await http().get('/api/schools/me/staff').set(auth(owner)).expect(200)).body.data.members;
      expect(list).toHaveLength(3);
      await http().get('/api/schools/me/staff').set(auth(teacher)).expect(403);
      const teacherMember = list.find((m: { user: { firstName: string } }) => m.user.firstName === 'teacher');
      await http().patch(`/api/schools/me/staff/${teacherMember._id}`).set(auth(owner)).send({ order: -1 }).expect(200);
      staff = (await pub('/staff')).body.data.staff;
      expect(staff[0].name).toBe('teacher Test');

      await http().patch(`/api/schools/me/staff/${teacherMember._id}`).set(auth(owner)).send({ hidden: true }).expect(200);
      expect((await pub('/staff')).body.data.staff.map((s: { name: string }) => s.name)).toEqual(['owner Test']);
    });

    it('replaces the portrait and deletes the old one', async () => {
      const old = (await http().get('/api/schools/me/staff-profile').set(auth(teacher))).body.data.profile.photo;
      const next = await uploadImage(teacher, 'staff');
      await http().patch('/api/schools/me/staff-profile').set(auth(teacher)).send({ photo: next.upload }).expect(200);
      expect(existsSync(onDisk(old.url))).toBe(false);
      expect(existsSync(onDisk(next.url))).toBe(true);
    });

    it('handles members who joined before profiles existed', async () => {
      const before = (await http().get('/api/schools/me/staff').set(auth(owner))).body.data.members;
      const memberId = before.find((x: { user: { firstName: string } }) => x.user.firstName === 'colleague')._id;
      const unset = () => members.collection.updateOne({ _id: new Types.ObjectId(memberId) }, { $unset: { profile: '' } });
      await unset();

      const list = (await http().get('/api/schools/me/staff').set(auth(owner)).expect(200)).body.data.members;
      const legacy = list.find((x: { _id: string }) => x._id === memberId);
      expect(legacy.profile).toMatchObject({ showOnSite: false, hiddenByOwner: false, photo: null, order: 0 });

      const hidden = (await http().patch(`/api/schools/me/staff/${legacy._id}`).set(auth(owner)).send({ hidden: true }).expect(200)).body.data.member;
      expect(hidden.profile).toMatchObject({ hiddenByOwner: true, showOnSite: false, photo: null });
      await unset();
      expect((await http().get('/api/schools/me/staff-profile').set(auth(colleague)).expect(200)).body.data.profile).toBeNull();
      await http().patch('/api/schools/me/staff-profile').set(auth(colleague)).send({ position: 'Teacher' }).expect(200);
    });
  });

  describe('image cleanup', () => {
    it('deletes old images nothing uses, and keeps the rest', async () => {
      const unused = await uploadImage(teacher, 'post');
      const fresh = await uploadImage(teacher, 'post');
      // A deleted post's images become unused too
      const img = await uploadImage(owner, 'post');
      const post = (await http().post('/api/schools/me/posts').set(auth(owner)).send({ title: 'Tmp', contentHtml: `<img src="${img.url}">` })).body.data.post;
      await http().delete(`/api/schools/me/posts/${post._id}`).set(auth(owner)).expect(200);

      const inUse = await uploads
        .find({ school: schoolId, _id: { $nin: [unused.upload, fresh.upload, img.upload] } })
        .select('_id')
        .lean();
      const old = new Date(Date.now() - 2 * DAY);
      await uploads.collection.updateMany({ _id: { $ne: new Types.ObjectId(fresh.upload) } }, { $set: { createdAt: old } });

      const removed = await app.get(UploadsService).sweep();
      // These two, and the image the other school uploaded but never used (see "refuses images")
      expect(removed).toBe(3);
      expect(existsSync(onDisk(unused.url))).toBe(false);
      expect(existsSync(onDisk(img.url))).toBe(false);
      expect(existsSync(onDisk(fresh.url))).toBe(true);
      expect(await uploads.countDocuments({ _id: { $in: inUse.map((u) => u._id) } })).toBe(inUse.length);
      // The published post's pictures are still there
      const live = (await pub('/posts')).body.data.posts[0];
      expect(existsSync(onDisk(live.cover.url))).toBe(true);
    });
  });
});
