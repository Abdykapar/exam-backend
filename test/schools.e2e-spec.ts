import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { Mail, MailService } from '../src/mail/mail.service.js';
import { Role, User } from '../src/users/schemas/user.schema.js';
import { School } from '../src/schools/schemas/school.schema.js';

describe('Schools (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let users: Model<User>;
  let schools: Model<School>;
  const outbox: Mail[] = [];

  let admin: string;
  let owner: string;
  let teacher: string;
  let colleague: string;
  let categoryId: string;
  let schoolId: string;
  let joinCode: string;
  let teacherExam: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const lastMailTo = (to: string) => [...outbox].reverse().find((m) => m.to === to);

  async function register(email: string, extra: Record<string, unknown> = {}, status = 201) {
    const res = await http()
      .post('/api/auth/register')
      .send({ firstName: 'T', lastName: email.split('@')[0], email, password: 'password123', role: 'student', ...extra })
      .expect(status);
    return res.body.token as string;
  }

  const refresh = async (token: string) =>
    (await http().post('/api/auth/refresh').set(auth(token)).expect(200)).body.token as string;

  async function createExam(token: string, title: string, extra: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/exams')
      .set(auth(token))
      .send({ title, category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50, ...extra })
      .expect(201);
    return res.body.data.exam as { _id: string; school: string | null };
  }

  async function publish(token: string, id: string) {
    await http()
      .post(`/api/exams/${id}/questions/bulk`)
      .set(auth(token))
      .send({ questions: [{ text: '1+1?', options: ['1', '2'], correctIndex: 1 }] })
      .expect(201);
    await http().post(`/api/exams/${id}/publish`).set(auth(token)).expect(200);
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    process.env.CLIENT_URL = 'https://bilim.biz';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({ send: async (m: Mail) => void outbox.push(m) })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    users = app.get<Model<User>>(getModelToken(User.name));
    schools = app.get<Model<School>>(getModelToken(School.name));

    await register('admin@test.com');
    await users.updateOne({ email: 'admin@test.com' }, { role: Role.Admin });
    admin = (await http().post('/api/auth/login').send({ email: 'admin@test.com', password: 'password123' }).expect(200))
      .body.token;
    const cat = await http().post('/api/categories').set(auth(admin)).send({ name: 'Math' }).expect(201);
    categoryId = cat.body.data.category._id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  it('checks subdomains: format, reserved names and availability', async () => {
    const check = async (name: string) =>
      (await http().get('/api/schools/check-subdomain').query({ name }).expect(200)).body.data;
    expect(await check('a')).toMatchObject({ available: false, reason: 'format' });
    expect(await check('admin')).toMatchObject({ available: false, reason: 'reserved' });
    expect(await check('Lyceum12')).toMatchObject({ available: true, subdomain: 'lyceum12' });
  });

  it('registers a school owner: an instructor with a pending school', async () => {
    owner = await register('owner@test.com', { school: { name: 'Lyceum 12', subdomain: 'Lyceum12', city: 'Bishkek' } });
    const me = await http().get('/api/auth/me').set(auth(owner)).expect(200);
    expect(me.body.data.user.role).toBe('instructor');

    const mine = (await http().get('/api/schools/me').set(auth(owner)).expect(200)).body.data;
    expect(mine.school).toMatchObject({ name: 'Lyceum 12', subdomain: 'lyceum12', status: 'pending', url: 'https://lyceum12.bilim.biz' });
    expect(mine.membership.role).toBe('owner');
    schoolId = mine.school._id;

    expect((await http().get('/api/schools/check-subdomain').query({ name: 'lyceum12' })).body.data.reason).toBe('taken');
  });

  it('refuses a taken subdomain at sign-up without creating the account', async () => {
    await register('copycat@test.com', { school: { name: 'Fake', subdomain: 'lyceum12' } }, 409);
    await register('bad@test.com', { school: { name: 'Bad', subdomain: 'www' } }, 400);
    expect(await users.exists({ email: { $in: ['copycat@test.com', 'bad@test.com'] } })).toBeNull();
  });

  it('keeps a pending school private until an admin approves it', async () => {
    await http().get('/api/public/schools/lyceum12').expect(404);
    await http().get('/api/internal/domain-check').query({ domain: 'lyceum12.bilim.biz' }).expect(404);
    await http().get('/api/admin/schools').set(auth(owner)).expect(403);

    const list = await http().get('/api/admin/schools').query({ status: 'pending' }).set(auth(admin)).expect(200);
    expect(list.body.data.schools).toHaveLength(1);
    expect(list.body.data.schools[0]).toMatchObject({ memberCount: 1, owner: { email: 'owner@test.com' } });
    expect(list.body.data.schools[0].joinCode).toBeUndefined();

    await http().patch(`/api/admin/schools/${schoolId}`).set(auth(admin)).send({ status: 'active' }).expect(200);
    expect(lastMailTo('owner@test.com')?.text).toContain('https://lyceum12.bilim.biz');

    const pub = await http().get('/api/public/schools/LYCEUM12').expect(200);
    expect(pub.body.data).toMatchObject({ school: { name: 'Lyceum 12' }, teacherCount: 1, exams: [] });
    expect(pub.body.data.school.joinCode).toBeUndefined();
    expect(pub.body.data.school.owner).toBeUndefined();
  });

  it('allows certificates only for the main site and active schools', async () => {
    const check = (domain: string) => http().get('/api/internal/domain-check').query({ domain });
    await check('lyceum12.bilim.biz').expect(200);
    await check('bilim.biz').expect(200);
    await check('www.bilim.biz').expect(200);
    await check('nope.bilim.biz').expect(404);
    await check('a.lyceum12.bilim.biz').expect(404);
    await check('lyceum12.evil.com').expect(404);
  });

  it('lets the owner edit the profile, but not the subdomain or status', async () => {
    const res = await http()
      .patch('/api/schools/me')
      .set(auth(owner))
      .send({ description: 'Best school', socials: { instagram: '@lyceum12' }, primaryColor: '#112233' })
      .expect(200);
    expect(res.body.data.school).toMatchObject({ description: 'Best school', socials: { instagram: '@lyceum12' } });
    await http().patch('/api/schools/me').set(auth(owner)).send({ subdomain: 'other' }).expect(400);
    await http().patch('/api/schools/me').set(auth(owner)).send({ status: 'active' }).expect(400);
  });

  it('joins by code at sign-up: a request the owner approves', async () => {
    joinCode = (await http().get('/api/schools/me/join-code').set(auth(owner)).expect(200)).body.data.joinCode.code;
    expect(joinCode).toMatch(/^[A-Z0-9]{5}-[A-Z0-9]{4}$/);

    await register('wrongcode@test.com', { joinCode: 'ZZZZZ-ZZZZ' }, 400);
    expect(await users.exists({ email: 'wrongcode@test.com' })).toBeNull();

    // Typed in lower case without the hyphen
    teacher = await register('teacher@test.com', { joinCode: joinCode.replace('-', '').toLowerCase() });
    const mine = (await http().get('/api/schools/me').set(auth(teacher)).expect(200)).body.data;
    expect(mine.school).toBeNull();
    expect(mine.pendingRequest.school.name).toBe('Lyceum 12');
    expect(lastMailTo('owner@test.com')?.subject).toContain('wants to join');

    // A student can't create exams before approval
    await http().post('/api/exams').set(auth(teacher)).send({}).expect(403);

    const pending = (await http().get('/api/schools/me/members').query({ status: 'pending' }).set(auth(owner)).expect(200))
      .body.data.members;
    expect(pending).toHaveLength(1);
    await http().post(`/api/schools/me/members/${pending[0]._id}/approve`).set(auth(teacher)).expect(403);
    await http().post(`/api/schools/me/members/${pending[0]._id}/approve`).set(auth(owner)).expect(200);
    expect(lastMailTo('teacher@test.com')?.subject).toContain('joined Lyceum 12');

    teacher = await refresh(teacher);
    const me = (await http().get('/api/auth/me').set(auth(teacher)).expect(200)).body.data.user;
    expect(me).toMatchObject({ role: 'instructor', school: schoolId });
    expect((await schools.findById(schoolId))?.joinCode.uses).toBe(1);
  });

  it('joins by code after sign-up, and blocks a second school', async () => {
    colleague = await register('colleague@test.com');
    await http().post('/api/schools/join').set(auth(colleague)).send({ code: 'nope' }).expect(400);
    await http().post('/api/schools/join').set(auth(colleague)).send({ code: joinCode }).expect(201);
    await http().post('/api/schools/join').set(auth(colleague)).send({ code: joinCode }).expect(409);
    // Cancel and ask again
    await http().delete('/api/schools/join').set(auth(colleague)).expect(200);
    await http().post('/api/schools/join').set(auth(colleague)).send({ code: joinCode }).expect(201);

    const pending = (await http().get('/api/schools/me/members').query({ status: 'pending' }).set(auth(owner))).body.data
      .members;
    await http().post(`/api/schools/me/members/${pending[0]._id}/approve`).set(auth(owner)).expect(200);
    colleague = await refresh(colleague);

    // Members can't join again or create another school
    await http().post('/api/schools/join').set(auth(teacher)).send({ code: joinCode }).expect(409);
    await http().post('/api/schools').set(auth(teacher)).send({ name: 'Mine', subdomain: 'mine-school' }).expect(409);
  });

  it('makes new exams school exams and shows chosen ones on the public page', async () => {
    const exam = await createExam(teacher, 'Algebra');
    expect(exam.school).toBe(schoolId);
    teacherExam = exam._id;
    await publish(teacher, teacherExam);
    await http().patch(`/api/exams/${teacherExam}`).set(auth(teacher)).send({ showOnProfile: true }).expect(200);

    const pub = await http().get('/api/public/schools/lyceum12').expect(200);
    expect(pub.body.data.teacherCount).toBe(3);
    expect(pub.body.data.exams.map((e: { title: string }) => e.title)).toEqual(['Algebra']);
    expect(JSON.stringify(pub.body)).not.toContain('correctIndex');
  });

  it('keeps personal exams personal, and school exams in the school', async () => {
    const personal = await createExam(teacher, 'My notes', { owner: 'personal' });
    expect(personal.school).toBeNull();
    await http().patch(`/api/exams/${personal._id}`).set(auth(teacher)).send({ showOnProfile: true }).expect(400);
    await http().patch(`/api/exams/${teacherExam}`).set(auth(teacher)).send({ owner: 'personal' }).expect(400);
    const moved = await http().patch(`/api/exams/${personal._id}`).set(auth(teacher)).send({ owner: 'school' }).expect(200);
    expect(moved.body.data.exam.school).toBe(schoolId);

    const outsider = await register('outsider@test.com', { role: 'instructor' });
    await http().post('/api/exams').set(auth(outsider)).send({
      title: 'X exam', category: categoryId, difficulty: 'Beginner', duration: 10, passingScore: 50, owner: 'school',
    }).expect(400);
    const own = await createExam(outsider, 'Outsider exam');
    expect(own.school).toBeNull();
    await http().get('/api/instructor/school-exams').set(auth(outsider)).expect(403);
    await http().get(`/api/instructor/school-exams/${teacherExam}`).set(auth(outsider)).expect(403);
  });

  it('lets colleagues view and copy, and the owner edit and see results', async () => {
    const list = (await http().get('/api/instructor/school-exams').set(auth(colleague)).expect(200)).body.data.exams;
    const algebra = list.find((e: { _id: string }) => e._id === teacherExam);
    expect(algebra).toMatchObject({ canEdit: false, instructor: { lastName: 'teacher' } });

    const view = await http().get(`/api/instructor/school-exams/${teacherExam}`).set(auth(colleague)).expect(200);
    expect(view.body.data).toMatchObject({ canEdit: false, exam: { title: 'Algebra' } });
    expect(view.body.data.exam.questions[0].correctIndex).toBe(1);

    await http().patch(`/api/exams/${teacherExam}`).set(auth(colleague)).send({ title: 'Hacked' }).expect(403);
    await http().get(`/api/instructor/exams/${teacherExam}/results`).set(auth(colleague)).expect(403);

    const copy = await http().post(`/api/exams/${teacherExam}/duplicate`).set(auth(colleague)).send({}).expect(201);
    expect(copy.body.data.exam).toMatchObject({ title: 'Algebra (copy)', isPublished: false, showOnProfile: false, school: schoolId });
    expect(copy.body.data.exam.questions).toHaveLength(1);
    await http().patch(`/api/exams/${copy.body.data.exam._id}`).set(auth(colleague)).send({ title: 'My algebra' }).expect(200);

    await http().patch(`/api/exams/${teacherExam}`).set(auth(owner)).send({ title: 'Algebra I' }).expect(200);
    await http().get(`/api/instructor/exams/${teacherExam}/results`).set(auth(owner)).expect(200);
    await http().get(`/api/instructor/exams/${teacherExam}/results`).set(auth(teacher)).expect(200);
  });

  it('adds a teacher by email invite without approval', async () => {
    await http().post('/api/schools/me/invites').set(auth(teacher)).send({ email: 'invited@test.com' }).expect(403);
    await http().post('/api/schools/me/invites').set(auth(owner)).send({ email: 'Invited@Test.com' }).expect(201);
    const mail = lastMailTo('invited@test.com');
    const token = /\/join\/([A-Za-z0-9_-]+)/.exec(mail?.text ?? '')?.[1];
    expect(token).toBeTruthy();

    const invites = (await http().get('/api/schools/me/invites').set(auth(owner)).expect(200)).body.data.invites;
    expect(invites.map((i: { email: string }) => i.email)).toEqual(['invited@test.com']);

    const preview = await http().get(`/api/schools/invites/${token}`).expect(200);
    expect(preview.body.data).toMatchObject({ school: { name: 'Lyceum 12' }, email: 'i******@test.com' });

    const someoneElse = await register('someone@test.com');
    await http().post(`/api/schools/invites/${token}/accept`).set(auth(someoneElse)).expect(403);

    const invited = await register('invited@test.com');
    const accepted = await http().post(`/api/schools/invites/${token}/accept`).set(auth(invited)).expect(200);
    const me = (await http().get('/api/auth/me').set(auth(accepted.body.token)).expect(200)).body.data.user;
    expect(me).toMatchObject({ role: 'instructor', school: schoolId });
    await http().post(`/api/schools/invites/${token}/accept`).set(auth(invited)).expect(410);
    await http().get('/api/schools/invites/not-a-real-token-at-all-xx').expect(404);
  });

  it('lets a teacher leave; their school exams stay with the school', async () => {
    await http().post('/api/schools/leave').set(auth(owner)).expect(400);
    await http().post('/api/schools/leave').set(auth(teacher)).expect(200);

    await http().patch(`/api/exams/${teacherExam}`).set(auth(teacher)).send({ title: 'Mine now' }).expect(403);
    const mine = (await http().get('/api/instructor/exams').set(auth(teacher)).expect(200)).body.data.exams;
    expect(mine.map((e: { _id: string }) => e._id)).not.toContain(teacherExam);
    const schoolExams = (await http().get('/api/instructor/school-exams').set(auth(owner)).expect(200)).body.data.exams;
    expect(schoolExams.find((e: { _id: string }) => e._id === teacherExam)?.canEdit).toBe(true);
    expect((await users.findOne({ email: 'teacher@test.com' }))?.school).toBeNull();
  });

  it('lets the owner remove a teacher and turn off or replace the code', async () => {
    const members = (await http().get('/api/schools/me/members').set(auth(owner)).expect(200)).body.data.members;
    const col = members.find((m: { user: { email: string } }) => m.user.email === 'colleague@test.com');
    const own = members.find((m: { role: string }) => m.role === 'owner');
    await http().delete(`/api/schools/me/members/${own._id}`).set(auth(owner)).expect(400);
    await http().delete(`/api/schools/me/members/${col._id}`).set(auth(owner)).expect(200);
    await http().get('/api/instructor/school-exams').set(auth(colleague)).expect(403);

    await http().patch('/api/schools/me/join-code').set(auth(owner)).send({ enabled: false }).expect(200);
    const late = await register('late@test.com');
    await http().post('/api/schools/join').set(auth(late)).send({ code: joinCode }).expect(400);

    await http().patch('/api/schools/me/join-code').set(auth(owner)).send({ enabled: true }).expect(200);
    const fresh = (await http().post('/api/schools/me/join-code/regenerate').set(auth(owner)).expect(200)).body.data.joinCode;
    expect(fresh.code).not.toBe(joinCode);
    await http().post('/api/schools/join').set(auth(late)).send({ code: joinCode }).expect(400);
    // A removed teacher can ask again with the new code
    await http().post('/api/schools/join').set(auth(colleague)).send({ code: fresh.code }).expect(201);
  });

  it('hides a suspended school and stops its certificates', async () => {
    await http().patch(`/api/admin/schools/${schoolId}`).set(auth(admin)).send({ status: 'suspended' }).expect(200);
    await http().get('/api/public/schools/lyceum12').expect(404);
    await http().get('/api/internal/domain-check').query({ domain: 'lyceum12.bilim.biz' }).expect(404);
  });
});
