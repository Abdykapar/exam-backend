import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { AppModule } from '../src/app.module.js';
import { Exam } from '../src/exams/schemas/exam.schema.js';
import { makeDocx } from './fixtures/docx.js';

const MINUTE = 60_000;
const inMinutes = (m: number) => new Date(Date.now() + m * MINUTE).toISOString();

describe('Exam schedule, result visibility, results export and Word import (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let instructor: string;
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

  /** Three single-answer questions; option 1 is always correct. */
  async function createExam(title: string, extra: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/exams')
      .set(auth(instructor))
      .send({ title, category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50, ...extra })
      .expect(201);
    const id = res.body.data.exam._id as string;
    await http()
      .post(`/api/exams/${id}/questions/bulk`)
      .set(auth(instructor))
      .send({
        questions: [1, 2, 3].map((n) => ({ text: `Question ${n}`, options: ['a', 'b', 'c'], correctIndex: 1 })),
      })
      .expect(201);
    await http().post(`/api/exams/${id}/publish`).set(auth(instructor)).expect(200);
    return id;
  }

  /** Answers by question text, so shuffled attempts are answered the same way. */
  async function takeExam(token: string, examId: string, picks: Record<string, number>) {
    const start = await http().post(`/api/exams/${examId}/start`).set(auth(token)).send({}).expect(200);
    const { attempt, exam } = start.body.data;
    const answers = exam.questions
      .filter((q: { text: string }) => q.text in picks)
      .map((q: { index: number; text: string }) => ({ questionIndex: q.index, selectedIndex: picks[q.text] }));
    const res = await http().post(`/api/attempts/${attempt._id}/submit`).set(auth(token)).send({ answers }).expect(200);
    return res.body.data;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();

    instructor = await register('teacher@test.com', 'instructor');
    student = await register('student@test.com', 'student');
    const cat = await http().post('/api/categories').set(auth(instructor)).send({ name: 'Maths' }).expect(201);
    categoryId = cat.body.data.category._id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  describe('start and end dates', () => {
    it('rejects an end before the start, and "after end" answers without an end date', async () => {
      const base = { title: 'Bad dates', category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50 };
      const r1 = await http()
        .post('/api/exams')
        .set(auth(instructor))
        .send({ ...base, startsAt: inMinutes(60), endsAt: inMinutes(30) })
        .expect(400);
      expect(r1.body.message).toMatch(/end date must be after/);
      await http().post('/api/exams').set(auth(instructor)).send({ ...base, showAnswers: 'after_end' }).expect(400);

      // null clears a date
      const id = await createExam('Clearable', { endsAt: inMinutes(60) });
      const res = await http().patch(`/api/exams/${id}`).set(auth(instructor)).send({ endsAt: null }).expect(200);
      expect(res.body.data.exam.endsAt).toBeNull();
    });

    it('refuses to start before the start date and after the end date', async () => {
      const early = await createExam('Not yet', { startsAt: inMinutes(60) });
      const r1 = await http().post(`/api/exams/${early}/start`).set(auth(student)).send({}).expect(403);
      expect(r1.body.message).toBe('This exam has not opened yet');

      const late = await createExam('Too late', { endsAt: inMinutes(60) });
      await exams().updateOne({ _id: late }, { endsAt: new Date(Date.now() - MINUTE) });
      const r2 = await http().post(`/api/exams/${late}/start`).set(auth(student)).send({}).expect(403);
      expect(r2.body.message).toBe('This exam has closed');

      // Guests are stopped at the door too
      const guestEarly = await createExam('Guest not yet', { startsAt: inMinutes(60), accessPassword: 'pw' });
      await http()
        .post(`/api/exams/${guestEarly}/join`)
        .send({ firstName: 'A', lastName: 'B', password: 'pw' })
        .expect(403);
    });

    it('cuts attempts off at the end date', async () => {
      const endsAt = inMinutes(2); // before start + 10 minute duration
      const id = await createExam('Ends soon', { endsAt });
      const start = await http().post(`/api/exams/${id}/start`).set(auth(student)).send({}).expect(200);
      expect(new Date(start.body.data.attempt.expiresAt).toISOString()).toBe(endsAt);
    });
  });

  describe('result visibility', () => {
    it('hides the score and answers, and shows them once the teacher allows it', async () => {
      const id = await createExam('Hidden', { showScore: false, showAnswers: 'never' });
      const result = await takeExam(student, id, { 'Question 1': 1, 'Question 2': 0 });
      expect(result.visibility).toEqual({ score: false, answers: false, answersFrom: null });
      expect(result.attempt.score).toBeUndefined();
      expect(result.attempt.passed).toBeUndefined();
      expect(result.review[0]).not.toHaveProperty('correctIndex');
      expect(result.review[0]).not.toHaveProperty('isCorrect');
      expect(result.review[0].selectedIndex).toBe(1); // their own answer is still shown

      const list = await http().get('/api/attempts').set(auth(student)).expect(200);
      const row = list.body.data.attempts.find((a: { _id: string }) => a._id === result.attempt._id);
      expect(row.score).toBeUndefined();
      expect(row.scoreHidden).toBe(true);
      const dash = await http().get('/api/dashboard').set(auth(student)).expect(200);
      const recent = dash.body.data.recentAttempts.find((a: { _id: string }) => a._id === result.attempt._id);
      expect(recent.scoreHidden).toBe(true);
      expect(recent.score).toBeUndefined();

      // Released later: applies to attempts already taken
      await http().patch(`/api/exams/${id}`).set(auth(instructor)).send({ showScore: true, showAnswers: 'after_submit' }).expect(200);
      const again = await http().get(`/api/attempts/${result.attempt._id}`).set(auth(student)).expect(200);
      expect(again.body.data.attempt.score).toBe(33);
      expect(again.body.data.review[1]).toMatchObject({ correctIndex: 1, isCorrect: false });
    });

    it('shows answers only after the end date with "after_end"', async () => {
      const endsAt = inMinutes(30);
      const id = await createExam('After end', { endsAt, showAnswers: 'after_end' });
      const result = await takeExam(student, id, { 'Question 1': 1 });
      expect(result.visibility).toEqual({ score: true, answers: false, answersFrom: endsAt });
      expect(result.attempt.score).toBe(33);
      expect(result.review[0]).not.toHaveProperty('correctIndex');

      await exams().updateOne({ _id: id }, { endsAt: new Date(Date.now() - 1000) });
      const later = await http().get(`/api/attempts/${result.attempt._id}`).set(auth(student)).expect(200);
      expect(later.body.data.visibility.answers).toBe(true);
      expect(later.body.data.review[0]).toMatchObject({ correctIndex: 1, isCorrect: true });
      expect(later.body.data.exam.retakeAllowed).toBe(false); // closed
    });
  });

  describe('one attempt only', () => {
    it('stops guests from retaking by joining again under the same name', async () => {
      const id = await createExam('Once', { maxAttempts: 1, accessPassword: 'pw' });
      const join = await http()
        .post(`/api/exams/${id}/join`)
        .send({ firstName: 'Ann', lastName: 'Lee', password: 'pw' })
        .expect(200);
      const result = await takeExam(join.body.token, id, { 'Question 1': 1 });
      expect(result.exam.retakeAllowed).toBe(false);

      const again = await http()
        .post(`/api/exams/${id}/join`)
        .send({ firstName: ' ann ', lastName: 'LEE', password: 'pw' })
        .expect(403);
      expect(again.body.message).toMatch(/already taken this exam/);

      await http()
        .post(`/api/exams/${id}/join`)
        .send({ firstName: 'Bob', lastName: 'Lee', password: 'pw' })
        .expect(200);
    });

    it('lets a guest who lost their session rejoin and resume', async () => {
      const id = await createExam('Resume', { maxAttempts: 1, accessPassword: 'pw' });
      const first = await http().post(`/api/exams/${id}/join`).send({ firstName: 'Cy', lastName: 'Dee', password: 'pw' }).expect(200);
      const s1 = await http().post(`/api/exams/${id}/start`).set(auth(first.body.token)).send({}).expect(200);
      const second = await http().post(`/api/exams/${id}/join`).send({ firstName: 'Cy', lastName: 'Dee', password: 'pw' }).expect(200);
      const s2 = await http().post(`/api/exams/${id}/start`).set(auth(second.body.token)).send({}).expect(200);
      expect(s2.body.data.attempt._id).toBe(s1.body.data.attempt._id);
    });
  });

  describe('teacher results', () => {
    let examId: string;

    beforeAll(async () => {
      examId = await createExam('Results', { shuffleQuestions: true });
      await takeExam(student, examId, { 'Question 1': 1, 'Question 2': 0 }); // right, wrong, blank
      await takeExam(student, examId, { 'Question 1': 1, 'Question 2': 1, 'Question 3': 1 });
    });

    it('lists every attempt with a mark per question, in the exam order', async () => {
      const res = await http().get(`/api/instructor/exams/${examId}/results`).set(auth(instructor)).expect(200);
      const { questions, rows } = res.body.data;
      expect(questions.map((q: { text: string }) => q.text)).toEqual(['Question 1', 'Question 2', 'Question 3']);
      expect(rows.map((r: { attemptNumber: number; score: number; marks: string[] }) => [r.attemptNumber, r.score, r.marks])).toEqual([
        [1, 33, ['correct', 'wrong', 'blank']],
        [2, 100, ['correct', 'correct', 'correct']],
      ]);
      expect(rows[0].student).toEqual({ name: 'Sam Stone', email: 'student@test.com', isGuest: false });

      await http().get(`/api/instructor/exams/${examId}/results`).set(auth(student)).expect(403);
    });

    it('exports an Excel file', async () => {
      const res = await http()
        .get(`/api/instructor/exams/${examId}/results.xlsx?tz=-360`)
        .set(auth(instructor))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      expect(res.headers['content-disposition']).toContain('Results-results.xlsx');

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.body);
      const sheet = wb.getWorksheet('Results')!;
      const header = (sheet.getRow(1).values as unknown[]).slice(1);
      expect(header.slice(-3)).toEqual(['Q1', 'Q2', 'Q3']);
      const first = (sheet.getRow(2).values as unknown[]).slice(1);
      expect(first[1]).toBe('Sam Stone');
      expect(first.slice(-3)).toEqual([1, 0, 0]);
      // Summary row: % of finished attempts that got each question right
      expect((sheet.getRow(4).values as unknown[]).slice(-3)).toEqual([100, 50, 50]);
      expect(wb.getWorksheet('Questions')!.getRow(2).getCell(4).value).toBe('B) b');
    });
  });

  describe('Word import', () => {
    let examId: string;
    beforeAll(async () => {
      examId = await createExam('Word');
    });

    it('parses a .docx into questions without saving them', async () => {
      const docx = await makeDocx([
        'Quiz title',
        ['What is H2O?', 0],
        'A) Salt',
        'B) Water',
        'Answer: B',
        ['Pick the gases', 0],
        ['Oxygen', 1],
        ['Iron', 1],
        ['Helium', 1],
        'Answer: A, C',
        ['Broken', 0],
        'A) x',
        'Answer: A',
      ]);
      const res = await http()
        .post(`/api/exams/${examId}/questions/import-docx`)
        .set(auth(instructor))
        .attach('file', docx, 'quiz.docx')
        .expect(200);
      const { questions, errors, warnings } = res.body.data;
      expect(questions).toEqual([
        { type: 'single', text: 'What is H2O?', options: ['Salt', 'Water'], correctIndex: 1 },
        { type: 'multiple', text: 'Pick the gases', options: ['Oxygen', 'Iron', 'Helium'], correctIndexes: [0, 2] },
      ]);
      expect(errors).toEqual([{ question: 3, message: 'A question needs 2–6 options' }]);
      expect(warnings[0].message).toMatch(/Quiz title/);

      const exam = await http().get(`/api/instructor/exams/${examId}`).set(auth(instructor)).expect(200);
      expect(exam.body.data.exam.questions).toHaveLength(3); // unchanged until the client calls bulk
    });

    it('rejects files that are not .docx, and other teachers', async () => {
      const bad = await http()
        .post(`/api/exams/${examId}/questions/import-docx`)
        .set(auth(instructor))
        .attach('file', Buffer.from('plain text'), 'quiz.doc')
        .expect(400);
      expect(bad.body.message).toMatch(/not a .docx file/);
      await http().post(`/api/exams/${examId}/questions/import-docx`).set(auth(instructor)).expect(400);

      const other = await register('other@test.com', 'instructor');
      await http()
        .post(`/api/exams/${examId}/questions/import-docx`)
        .set(auth(other))
        .attach('file', await makeDocx(['Q', 'A) a', 'B) b', 'Answer: A']), 'q.docx')
        .expect(403);
    });
  });
});
