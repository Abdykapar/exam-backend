import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';

/** Published exams are cached for a class starting together; teachers' edits must still show at once. */
describe('Exam cache (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let teacher: string;
  let categoryId: string;
  let n = 0;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function register(role: 'student' | 'instructor') {
    const res = await http()
      .post('/api/auth/register')
      .send({ firstName: 'Sam', lastName: 'Stone', email: `c${++n}@test.com`, password: 'password123', role })
      .expect(201);
    return res.body.token as string;
  }

  async function createExam(extra: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/exams')
      .set(auth(teacher))
      .send({ title: 'Cached', category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50, ...extra })
      .expect(201);
    const id = res.body.data.exam._id as string;
    await http()
      .post(`/api/exams/${id}/questions/bulk`)
      .set(auth(teacher))
      .send({ questions: [{ text: 'Q1', options: ['a', 'b'], correctIndex: 0 }] })
      .expect(201);
    await http().post(`/api/exams/${id}/publish`).set(auth(teacher)).expect(200);
    return id;
  }

  const join = (id: string, password: string, name = `G${++n}`) =>
    http().post(`/api/exams/${id}/join`).send({ firstName: name, lastName: 'Guest', password });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    teacher = await register('instructor');
    const cat = await http().post('/api/categories').set(auth(teacher)).send({ name: 'Maths' }).expect(201);
    categoryId = cat.body.data.category._id;
  }, 120_000);

  afterAll(async () => {
    mongoose.set('debug', false);
    await app?.close();
    await mongod?.stop();
  });

  it('reads the exam once when a class opens and starts it together', async () => {
    const id = await createExam({ accessPassword: 'class-5b' });
    let reads = 0;
    mongoose.set('debug', (coll: string, method: string) => {
      if (coll === 'exams' && method === 'findOne') reads++;
    });
    const page = await Promise.all(Array.from({ length: 30 }, () => http().get(`/api/exams/${id}`)));
    const joined = await Promise.all(Array.from({ length: 30 }, () => join(id, 'class-5b')));
    const started = await Promise.all(
      joined.map((j) => http().post(`/api/exams/${id}/start`).set(auth(j.body.token)).send({})),
    );
    mongoose.set('debug', false);
    expect(page.every((r) => r.status === 200)).toBe(true);
    expect(joined.every((r) => r.status === 200)).toBe(true);
    expect(started.every((r) => r.status === 200)).toBe(true);
    // One read for the exam page, one for joining and starting (instead of 90)
    expect(reads).toBe(2);
  });

  it('shows edits on the exam page at once', async () => {
    const id = await createExam();
    expect((await http().get(`/api/exams/${id}`).expect(200)).body.data.exam.title).toBe('Cached');
    await http().patch(`/api/exams/${id}`).set(auth(teacher)).send({ title: 'Renamed' }).expect(200);
    expect((await http().get(`/api/exams/${id}`).expect(200)).body.data.exam.title).toBe('Renamed');
  });

  it('stops new starts at once when the exam is unpublished, and allows them again when republished', async () => {
    const id = await createExam();
    const [student, other] = [await register('student'), await register('student')];
    await http().get(`/api/exams/${id}`).expect(200);
    await http().post(`/api/exams/${id}/start`).set(auth(other)).send({}).expect(200);
    await http().post(`/api/exams/${id}/unpublish`).set(auth(teacher)).expect(200);
    await http().get(`/api/exams/${id}`).expect(404);
    await http().post(`/api/exams/${id}/start`).set(auth(student)).send({}).expect(404);
    await http().post(`/api/exams/${id}/publish`).set(auth(teacher)).expect(200);
    await http().post(`/api/exams/${id}/start`).set(auth(student)).send({}).expect(200);
  });

  it('uses a new password at once', async () => {
    const id = await createExam({ accessPassword: 'old-pass' });
    await join(id, 'old-pass').expect(200);
    await http().patch(`/api/exams/${id}`).set(auth(teacher)).send({ accessPassword: 'new-pass' }).expect(200);
    await join(id, 'old-pass').expect(403);
    await join(id, 'new-pass').expect(200);
  });

  it('gives later students questions added after others started', async () => {
    const id = await createExam();
    const [s1, s2] = [await register('student'), await register('student')];
    const first = await http().post(`/api/exams/${id}/start`).set(auth(s1)).send({}).expect(200);
    expect(first.body.data.exam.questions).toHaveLength(1);
    await http()
      .post(`/api/exams/${id}/questions`)
      .set(auth(teacher))
      .send({ text: 'Q2', options: ['a', 'b'], correctIndex: 1 })
      .expect(201);
    const later = await http().post(`/api/exams/${id}/start`).set(auth(s2)).send({}).expect(200);
    expect(later.body.data.exam.questions).toHaveLength(2);
  });
});
