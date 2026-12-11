import { Test } from '@nestjs/testing';
import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { GoogleProfile, GoogleVerifier } from '../src/auth/google-verifier.js';
import { User } from '../src/users/schemas/user.schema.js';

/** Fake Google: each "credential" string maps to a profile. */
const profiles: Record<string, GoogleProfile> = {
  newUser: { sub: 'g-1', email: 'New.Person@gmail.com', emailVerified: true, givenName: 'New', familyName: 'Person', picture: 'https://pic/1' },
  existing: { sub: 'g-2', email: 'pw@test.com', emailVerified: true, givenName: 'Pw', familyName: 'User' },
  existingOtherGoogle: { sub: 'g-9', email: 'pw@test.com', emailVerified: true },
  unverified: { sub: 'g-3', email: 'unverified@test.com', emailVerified: false },
  teacher: { sub: 'g-4', email: 'teach@gmail.com', emailVerified: true, name: 'Single' },
};

describe('Google sign-in (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let users: Model<User>;
  const http = () => request(app.getHttpServer());
  const google = (credential: string, role?: string) =>
    http().post('/api/auth/google').send(role ? { credential, role } : { credential });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GoogleVerifier)
      .useValue({
        clientId: 'test-client.apps.googleusercontent.com',
        verify: async (token: string) => {
          const p = profiles[token];
          if (!p) throw new UnauthorizedException('Google sign-in failed. Please try again.');
          return p;
        },
      })
      // These tests sign in more often than the 10/min limit allows
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    users = app.get<Model<User>>(getModelToken(User.name));

    await http()
      .post('/api/auth/register')
      .send({ firstName: 'Pw', lastName: 'User', email: 'pw@test.com', password: 'password123', role: 'student' })
      .expect(201);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  it('exposes the public client id', async () => {
    const res = await http().get('/api/auth/google/config').expect(200);
    expect(res.body.data.clientId).toBe('test-client.apps.googleusercontent.com');
  });

  it('creates a student account on first sign-in, then reuses it', async () => {
    const first = await google('newUser').expect(200);
    expect(first.body.token).toEqual(expect.any(String));
    const u = first.body.data.user;
    expect(u).toMatchObject({ email: 'new.person@gmail.com', firstName: 'New', lastName: 'Person', role: 'student', avatar: 'https://pic/1' });
    expect(u.googleId).toBeUndefined();
    expect(u.password).toBeUndefined();

    const again = await google('newUser').expect(200);
    expect(again.body.data.user._id).toBe(u._id);
    expect(await users.countDocuments({ email: 'new.person@gmail.com' })).toBe(1);

    const me = await http().get('/api/auth/me').set({ Authorization: `Bearer ${again.body.token}` }).expect(200);
    expect(me.body.data.user.email).toBe('new.person@gmail.com');
  });

  it('marks Google-created accounts as verified', async () => {
    const stored = await users.findOne({ email: 'new.person@gmail.com' });
    expect(stored?.emailVerified).toBe(true);
  });

  it('links an unverified password account and removes its password', async () => {
    const res = await google('existing').expect(200);
    expect(res.body.data.user).toMatchObject({ email: 'pw@test.com', emailVerified: true });
    expect(res.body.data.user.password).toBeUndefined();
    expect(await users.countDocuments({ email: 'pw@test.com' })).toBe(1);
    const stored = await users.findOne({ email: 'pw@test.com' }).select('+googleId +password');
    expect(stored?.googleId).toBe('g-2');
    expect(stored?.password).toBeUndefined();
    // Whoever set the old password can't use it any more, and is told to use Google
    const login = await http().post('/api/auth/login').send({ email: 'pw@test.com', password: 'password123' }).expect(401);
    expect(login.body.message).toMatch(/Google/);
    // Signing in with Google again still works
    await google('existing').expect(200);
  });

  it('does not let sign-up claim a verified email', async () => {
    await http()
      .post('/api/auth/register')
      .send({ firstName: 'A', lastName: 'B', email: 'sneaky@test.com', password: 'password123', role: 'student', emailVerified: true })
      .expect(400);
  });

  it('refuses a different Google account for an already linked email', async () => {
    await google('existingOtherGoogle').expect(409);
  });

  it('refuses unverified emails and bad tokens', async () => {
    await google('unverified').expect(401);
    expect(await users.exists({ email: 'unverified@test.com' })).toBeNull();
    await google('forged').expect(401);
    await http().post('/api/auth/google').send({}).expect(400);
  });

  it('uses the chosen role for new accounts only, never admin', async () => {
    await google('teacher', 'admin').expect(400);
    const res = await google('teacher', 'instructor').expect(200);
    expect(res.body.data.user).toMatchObject({ role: 'instructor', firstName: 'Single', lastName: '-' });
    // An existing account keeps its role whatever is sent
    const again = await google('existing', 'instructor').expect(200);
    expect(again.body.data.user.role).toBe('student');
  });
});
