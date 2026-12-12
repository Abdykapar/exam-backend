import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { Mail, MailService } from '../src/mail/mail.service.js';
import { Upload } from '../src/uploads/upload.schema.js';

/** A photo with a GPS position in its EXIF, as phones save them. */
const photo = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 80, b: 40 },
    },
  })
    .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '42/1 52/1 0/1' } })
    .jpeg()
    .toBuffer();

describe('School logo and cover (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let dir: string;
  let uploads: Model<Upload>;
  let owner: string;
  let student: string;
  let schoolId: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** Disk path of a /uploads/... URL. */
  const onDisk = (url: string) => join(dir, url.replace(/^\/uploads\//, ''));

  async function register(email: string, extra: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/auth/register')
      .send({
        firstName: 'T',
        lastName: 'U',
        email,
        password: 'password123',
        role: 'student',
        ...extra,
      })
      .expect(201);
    return res.body.token as string;
  }

  const upload = (
    token: string,
    field: string,
    data: Buffer,
    name = 'photo.jpg',
  ) =>
    http()
      .post(`/api/schools/me/images/${field}`)
      .set(auth(token))
      .attach('file', data, name);

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    dir = await mkdtemp(join(tmpdir(), 'uploads-'));
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    process.env.CLIENT_URL = 'https://bilim.biz';
    process.env.UPLOADS_DIR = dir;
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({ send: async (_m: Mail) => undefined })
      .overrideProvider(ThrottlerStorage)
      .useValue({
        increment: async () => ({
          totalHits: 1,
          timeToExpire: 0,
          isBlocked: false,
          timeToBlockExpire: 0,
        }),
      })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    uploads = app.get<Model<Upload>>(getModelToken(Upload.name));

    owner = await register('owner@test.com', {
      school: { name: 'Lyceum 12', subdomain: 'lyceum12' },
    });
    student = await register('student@test.com');
    schoolId = (
      await http().get('/api/schools/me').set(auth(owner)).expect(200)
    ).body.data.school._id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
    delete process.env.UPLOADS_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  it('stores a logo as small WebP copies without the photo metadata', async () => {
    const res = await upload(owner, 'logo', await photo(1200, 800)).expect(200);
    const { logo } = res.body.data.school;
    expect(logo.url).toMatch(
      new RegExp(`^/uploads/schools/${schoolId}/[0-9a-f]{24}\\.webp$`),
    );
    expect(logo.smallUrl).toBe(logo.url.replace('.webp', '-sm.webp'));
    expect(logo).toMatchObject({ width: 512, height: 341 });

    const large = await sharp(await readFile(onDisk(logo.url))).metadata();
    expect(large).toMatchObject({ format: 'webp', width: 512, height: 341 });
    expect(large.exif).toBeUndefined();
    expect(
      (await sharp(await readFile(onDisk(logo.smallUrl))).metadata()).width,
    ).toBe(480);
  });

  it('keeps covers larger, and never enlarges small images', async () => {
    const big = (
      await upload(owner, 'cover', await photo(3000, 1000)).expect(200)
    ).body.data.school.cover;
    expect(big).toMatchObject({ width: 1920, height: 640 });
    const small = (
      await upload(owner, 'cover', await photo(300, 100)).expect(200)
    ).body.data.school.cover;
    expect(small).toMatchObject({ width: 300, height: 100 });
  });

  it('deletes the old files when an image is replaced', async () => {
    const before = (await http().get('/api/schools/me').set(auth(owner))).body
      .data.school.logo;
    const after = (
      await upload(owner, 'logo', await photo(600, 600)).expect(200)
    ).body.data.school.logo;
    expect(after.url).not.toBe(before.url);
    expect(existsSync(onDisk(before.url))).toBe(false);
    expect(existsSync(onDisk(before.smallUrl))).toBe(false);
    expect(existsSync(onDisk(after.url))).toBe(true);
    expect(
      await uploads.countDocuments({ school: schoolId, purpose: 'logo' }),
    ).toBe(1);
  });

  it('rejects files that are not photos, whatever their name says', async () => {
    await upload(owner, 'logo', Buffer.from('not an image'), 'fake.jpg').expect(
      400,
    );
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
    );
    await upload(owner, 'logo', svg, 'logo.svg').expect(400);
    await http()
      .post('/api/schools/me/images/logo')
      .set(auth(owner))
      .expect(400);
    await upload(owner, 'banner', await photo(100, 100)).expect(400);
  });

  it('lets only the owner change the images', async () => {
    await upload(student, 'logo', await photo(100, 100)).expect(403);
    await http()
      .post('/api/schools/me/images/logo')
      .attach('file', await photo(100, 100), 'a.jpg')
      .expect(401);
    await http()
      .delete('/api/schools/me/images/logo')
      .set(auth(student))
      .expect(403);
  });

  it('shows the images on the public page', async () => {
    await activate(app, schoolId);
    const pub = (await http().get('/api/public/schools/lyceum12').expect(200))
      .body.data.school;
    expect(pub.logo.url).toMatch(/^\/uploads\//);
    expect(pub.cover.url).toMatch(/^\/uploads\//);
    expect(pub.logo.upload).toBeDefined();
  });

  it('reports storage use and refuses uploads past the quota', async () => {
    const usage = (
      await http().get('/api/schools/me/storage').set(auth(owner)).expect(200)
    ).body.data;
    expect(usage.used).toBeGreaterThan(0);
    expect(usage.quota).toBe(1024 * 1024 * 1024);

    const filler = await uploads.create({
      school: new Types.ObjectId(schoolId),
      uploader: new Types.ObjectId(),
      purpose: 'cover',
      key: 'x',
      smallKey: 'y',
      width: 1,
      height: 1,
      size: usage.quota,
    });
    await upload(owner, 'cover', await photo(100, 100)).expect(413);
    await filler.deleteOne();
  });

  it('removes an image and its files', async () => {
    const { cover } = (await http().get('/api/schools/me').set(auth(owner)))
      .body.data.school;
    const res = await http()
      .delete('/api/schools/me/images/cover')
      .set(auth(owner))
      .expect(200);
    expect(res.body.data.school.cover).toBeNull();
    expect(existsSync(onDisk(cover.url))).toBe(false);
    expect(
      await uploads.countDocuments({ school: schoolId, purpose: 'cover' }),
    ).toBe(0);
  });
});

/** Approves the school directly, as an admin would. */
async function activate(app: INestApplication, id: string) {
  const schools = app.get<Model<{ status: string }>>(getModelToken('School'));
  await schools.updateOne({ _id: id }, { status: 'active' });
}
