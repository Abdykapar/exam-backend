import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { Exam } from '../src/exams/schemas/exam.schema.js';
import { ExamsService } from '../src/exams/exams.service.js';
import { CODE_ALPHABET, normalizeExamCode } from '../src/exams/exam-code.js';

const CODE = new RegExp(`^[${CODE_ALPHABET}]{6}$`);

describe('Exam codes (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let teacher: string;
  let other: string;
  let student: string;
  let categoryId: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const exams = () => app.get<Model<Exam>>(getModelToken(Exam.name));

  async function register(email: string, role: 'student' | 'instructor') {
    const res = await http()
      .post('/api/auth/register')
      .send({ firstName: 'Sam', lastName: 'Stone', email, password: 'password123', role })
      .expect(201);
    return res.body.token as string;
  }

  async function createExam(extra: Record<string, unknown> = {}, publish = true) {
    const res = await http()
      .post('/api/exams')
      .set(auth(teacher))
      .send({ title: 'Algebra', category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50, ...extra })
      .expect(201);
    const exam = res.body.data.exam as { _id: string; code: string };
    await http()
      .post(`/api/exams/${exam._id}/questions/bulk`)
      .set(auth(teacher))
      .send({ questions: [{ text: 'Q', options: ['a', 'b'], correctIndex: 0 }] })
      .expect(201);
    if (publish) await http().post(`/api/exams/${exam._id}/publish`).set(auth(teacher)).expect(200);
    return exam;
  }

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
    await exams().syncIndexes();

    teacher = await register('teacher@test.com', 'instructor');
    other = await register('other@test.com', 'instructor');
    student = await register('student@test.com', 'student');
    const cat = await http().post('/api/categories').set(auth(teacher)).send({ name: 'Maths' }).expect(201);
    categoryId = cat.body.data.category._id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  it('reads codes typed in any case, with a dash or spaces', () => {
    expect(normalizeExamCode('k7m-2qx')).toBe('K7M2QX');
    expect(normalizeExamCode(' K7M 2QX ')).toBe('K7M2QX');
    expect(normalizeExamCode('K7M2Q')).toBeNull();
    expect(normalizeExamCode('K7M2Q0')).toBeNull(); // 0 is not in the alphabet
  });

  it('gives every new exam a code and finds it by that code', async () => {
    const exam = await createExam();
    expect(exam.code).toMatch(CODE);

    const dashed = `${exam.code.slice(0, 3)}-${exam.code.slice(3)}`.toLowerCase();
    const res = await http().get(`/api/exams/by-code/${dashed}`).expect(200);
    expect(res.body.data.exam).toEqual({ _id: exam._id, title: 'Algebra', requiresPassword: false });

    await http().get('/api/exams/by-code/ZZZZZZ').expect(404);
    const bad = await http().get('/api/exams/by-code/not-a-code').expect(404);
    expect(bad.body.message).toBe('No exam with this code');
  });

  it('finds password exams (the password is still needed) but not unpublished ones', async () => {
    const locked = await createExam({ accessPassword: 'secret' });
    const res = await http().get(`/api/exams/by-code/${locked.code}`).expect(200);
    expect(res.body.data.exam.requiresPassword).toBe(true);
    await http().post(`/api/exams/${locked._id}/start`).set(auth(student)).send({}).expect(403);

    const draft = await createExam({}, false);
    await http().get(`/api/exams/by-code/${draft.code}`).expect(404);
  });

  it('lets the owner replace the code, and only the owner', async () => {
    const exam = await createExam();
    await http().post(`/api/exams/${exam._id}/code`).set(auth(other)).expect(403);
    await http().post(`/api/exams/${exam._id}/code`).set(auth(student)).expect(403);

    const res = await http().post(`/api/exams/${exam._id}/code`).set(auth(teacher)).expect(200);
    const code = res.body.data.code as string;
    expect(code).toMatch(CODE);
    expect(code).not.toBe(exam.code);
    await http().get(`/api/exams/by-code/${exam.code}`).expect(404);
    await http().get(`/api/exams/by-code/${code}`).expect(200);

    const edit = await http().get(`/api/instructor/exams/${exam._id}`).set(auth(teacher)).expect(200);
    expect(edit.body.data.exam.code).toBe(code);
  });

  it('gives a copy its own code', async () => {
    const exam = await createExam();
    const res = await http().post(`/api/exams/${exam._id}/duplicate`).set(auth(teacher)).send({}).expect(201);
    expect(res.body.data.exam.code).toMatch(CODE);
    expect(res.body.data.exam.code).not.toBe(exam.code);
  });

  it('gives older exams without a code one', async () => {
    const _id = new Types.ObjectId();
    await exams().collection.insertOne({
      _id, title: 'Old', category: new Types.ObjectId(categoryId), duration: 10,
      instructor: new Types.ObjectId(), questions: [], isPublished: true,
    });
    expect(await app.get(ExamsService).backfillCodes()).toBe(1);
    const old = await exams().findById(_id).lean();
    expect(old?.code).toMatch(CODE);
    await http().get(`/api/exams/by-code/${old!.code}`).expect(200);
  });
});
