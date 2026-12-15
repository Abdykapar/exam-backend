import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { MailService } from '../src/mail/mail.service.js';
import { Role, User } from '../src/users/schemas/user.schema.js';

describe('Changing the password (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let users: Model<User>;
  let jwt: JwtService;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = (email: string, password: string) => http().post('/api/auth/login').send({ email, password });
  /** A token for a user created straight in the database (Google-only and guest accounts). */
  const tokenFor = (u: { id: string; role: string }) => jwt.signAsync({ sub: u.id, role: u.role });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({ send: async () => undefined })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    users = app.get<Model<User>>(getModelToken(User.name));
    jwt = app.get(JwtService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  it('changes the password when the current one is right, and only then', async () => {
    const reg = await http()
      .post('/api/auth/register')
      .send({ firstName: 'Aida', lastName: 'K', email: 'aida@test.com', password: 'password123', role: 'student' })
      .expect(201);
    const token = reg.body.token as string;

    const me = await http().get('/api/auth/me').set(auth(token)).expect(200);
    expect(me.body.data.account).toEqual({ hasPassword: true, google: false });
    expect(me.body.data.user.password).toBeUndefined();

    // Wrong or missing current password: 400, so the client does not treat it as signed out
    const wrong = await http().post('/api/auth/password/change').set(auth(token))
      .send({ currentPassword: 'nope-nope', newPassword: 'newpassword1' }).expect(400);
    expect(wrong.body.message).toMatch(/current password/i);
    await http().post('/api/auth/password/change').set(auth(token)).send({ newPassword: 'newpassword1' }).expect(400);
    // Too short, and the same as now
    await http().post('/api/auth/password/change').set(auth(token))
      .send({ currentPassword: 'password123', newPassword: 'short' }).expect(400);
    await http().post('/api/auth/password/change').set(auth(token))
      .send({ currentPassword: 'password123', newPassword: 'password123' }).expect(400);

    const ok = await http().post('/api/auth/password/change').set(auth(token))
      .send({ currentPassword: 'password123', newPassword: 'newpassword1' }).expect(200);
    expect(ok.body.data.user.password).toBeUndefined();

    await login('aida@test.com', 'password123').expect(401);
    await login('aida@test.com', 'newpassword1').expect(200);
  });

  it('lets a Google-only account set its first password without a current one', async () => {
    const u = await users.create({ firstName: 'G', lastName: 'User', email: 'g@test.com', googleId: 'g-1', emailVerified: true, role: Role.Student });
    const token = await tokenFor(u);

    const me = await http().get('/api/auth/me').set(auth(token)).expect(200);
    expect(me.body.data.account).toEqual({ hasPassword: false, google: true });

    const res = await http().post('/api/auth/password/change').set(auth(token)).send({ newPassword: 'mypassword9' }).expect(200);
    expect(res.body.data.account).toEqual({ hasPassword: true, google: true });
    await login('g@test.com', 'mypassword9').expect(200);

    // From now on the current password is required
    await http().post('/api/auth/password/change').set(auth(token)).send({ newPassword: 'another-pass1' }).expect(400);
  });

  it('refuses guests', async () => {
    const g = await users.create({ firstName: 'Guest', lastName: 'One', email: 'guest-1@guest.local', isGuest: true, role: Role.Student });
    await http().post('/api/auth/password/change').set(auth(await tokenFor(g))).send({ newPassword: 'guestpass1' }).expect(403);
  });

  it('needs a signed-in user', async () => {
    await http().post('/api/auth/password/change').send({ newPassword: 'whatever12' }).expect(401);
  });
});
