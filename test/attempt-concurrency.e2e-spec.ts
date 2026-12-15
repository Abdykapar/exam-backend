import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { Attempt } from '../src/attempts/schemas/attempt.schema.js';

/** Requests for the same attempt that overlap, as many students' browsers will send. */
describe('Overlapping requests on one attempt (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let teacher: string;
  let categoryId: string;
  let n = 0;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const attempts = () => app.get<Model<Attempt>>(getModelToken(Attempt.name));

  async function register(role: 'student' | 'instructor') {
    const res = await http()
      .post('/api/auth/register')
      .send({ firstName: 'Sam', lastName: 'Stone', email: `u${++n}@test.com`, password: 'password123', role })
      .expect(201);
    return res.body.token as string;
  }

  /** Four questions; option 0 is right. */
  async function createExam(extra: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/exams')
      .set(auth(teacher))
      .send({ title: 'Busy', category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50, ...extra })
      .expect(201);
    const id = res.body.data.exam._id as string;
    await http()
      .post(`/api/exams/${id}/questions/bulk`)
      .set(auth(teacher))
      .send({ questions: [1, 2, 3, 4].map((i) => ({ text: `Q${i}`, options: ['right', 'wrong'], correctIndex: 0, timeLimit: 60 })) })
      .expect(201);
    await http().post(`/api/exams/${id}/publish`).set(auth(teacher)).expect(200);
    return id;
  }

  async function start(examId: string) {
    const token = await register('student');
    const res = await http().post(`/api/exams/${examId}/start`).set(auth(token)).send({}).expect(200);
    return { token, attemptId: res.body.data.attempt._id as string };
  }

  /** Answers for questions 0..count-1, all right or all wrong. */
  const picks = (count: number, choice = 0) =>
    Array.from({ length: count }, (_, i) => ({ questionIndex: i, selectedIndex: choice }));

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
    await app?.close();
    await mongod?.stop();
  });

  it('accepts many saves at once without errors', async () => {
    const { token, attemptId } = await start(await createExam());
    const statuses = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        http().patch(`/api/attempts/${attemptId}/answers`).set(auth(token)).send({ answers: picks((i % 4) + 1) }).then((r) => r.status),
      ),
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('never lets an older save replace a newer one', async () => {
    const { token, attemptId } = await start(await createExam());
    const save = (rev: number, choice: number) =>
      http().patch(`/api/attempts/${attemptId}/answers`).set(auth(token)).send({ answers: picks(4, choice), rev }).expect(200);
    await save(200, 0);
    await save(100, 1); // arrives late: dropped, still 200
    const stored = await attempts().findById(attemptId).lean();
    expect(stored!.answers.map((a) => a.selectedIndex)).toEqual([0, 0, 0, 0]);
    expect(stored!.answersRev).toBe(200);
    // The exam room gets it, to tell whether its own copy is newer
    const view = await http().get(`/api/attempts/${attemptId}`).set(auth(token)).expect(200);
    expect(view.body.data.attempt.answersRev).toBe(200);
  });

  it('grades the answers that are stored when saves and submits overlap', async () => {
    const { token, attemptId } = await start(await createExam());
    const results = await Promise.all([
      ...Array.from({ length: 6 }, () =>
        http().patch(`/api/attempts/${attemptId}/answers`).set(auth(token)).send({ answers: picks(4, 1) }).then((r) => r.status),
      ),
      ...Array.from({ length: 3 }, () =>
        http().post(`/api/attempts/${attemptId}/submit`).set(auth(token)).send({ answers: picks(4, 0) }).then((r) => r.status),
      ),
    ]);
    // Saves after the submit get 409; nothing fails with a server error
    expect(results.every((s) => s === 200 || s === 409)).toBe(true);
    const stored = await attempts().findById(attemptId).lean();
    expect(stored!.status).toBe('submitted');
    const right = stored!.answers.filter((a) => a.selectedIndex === 0).length;
    expect(stored!.correctCount).toBe(right);
    expect(stored!.score).toBe(Math.round((right / 4) * 100));

    await http().patch(`/api/attempts/${attemptId}/answers`).set(auth(token)).send({ answers: picks(4) }).expect(409);
  });

  it('gives every submit of the same attempt the same result', async () => {
    const { token, attemptId } = await start(await createExam());
    const res = await Promise.all(
      Array.from({ length: 5 }, () => http().post(`/api/attempts/${attemptId}/submit`).set(auth(token)).send({ answers: picks(2) })),
    );
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(new Set(res.map((r) => r.body.data.attempt?.score ?? r.body.data.score)).size).toBe(1);
  });

  it('moves to the next question once on a double click', async () => {
    const { token, attemptId } = await start(await createExam({ perQuestionTiming: true }));
    const res = await Promise.all(
      Array.from({ length: 4 }, () =>
        http().post(`/api/attempts/${attemptId}/next`).set(auth(token)).send({ index: 0, answers: picks(1) }),
      ),
    );
    expect(res.every((r) => r.status === 200)).toBe(true);
    const stored = await attempts().findById(attemptId).lean();
    expect(stored!.currentQuestion).toBe(1);
    expect(stored!.answers).toHaveLength(1);
  });

  it('finishes a per-question exam once when the last question is answered twice at once', async () => {
    const { token, attemptId } = await start(await createExam({ perQuestionTiming: true }));
    for (let i = 0; i < 3; i++) {
      await http().post(`/api/attempts/${attemptId}/next`).set(auth(token)).send({ index: i, answers: [{ questionIndex: i, selectedIndex: 0 }] }).expect(200);
    }
    const res = await Promise.all(
      Array.from({ length: 3 }, () =>
        http().post(`/api/attempts/${attemptId}/next`).set(auth(token)).send({ index: 3, answers: [{ questionIndex: 3, selectedIndex: 0 }] }),
      ),
    );
    expect(res.every((r) => r.status === 200)).toBe(true);
    const stored = await attempts().findById(attemptId).lean();
    expect(stored!.status).toBe('submitted');
    expect(stored!.correctCount).toBe(4);
  });
});
