import { Test } from '@nestjs/testing';
import { INestApplication, ServiceUnavailableException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { Mail, MailService } from '../src/mail/mail.service.js';
import { EmailCode } from '../src/auth/schemas/email-code.schema.js';
import { User } from '../src/users/schemas/user.schema.js';

describe('Email confirmation and password reset (e2e)', () => {
  let app: INestApplication;
  let mongod: MongoMemoryServer;
  let users: Model<User>;
  let codes: Model<EmailCode>;
  const outbox: Mail[] = [];
  let mailDown = false;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** The 6-digit code in the last email sent to this address. */
  const lastCode = (to: string) => {
    const mail = [...outbox].reverse().find(m => m.to === to);
    return /\b(\d{6})\b/.exec(mail?.text ?? '')?.[1];
  };
  /** Lets a new code be requested without waiting a minute. */
  // createdAt is immutable in Mongoose, so change it on the raw collection
  const skipCooldown = () => codes.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 120_000) } });

  async function register(email: string) {
    const res = await http()
      .post('/api/auth/register')
      .set('Cookie', 'locale=ru')
      .send({ firstName: 'Aida', lastName: 'K', email, password: 'password123', role: 'student' })
      .expect(201);
    return res.body.token as string;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({
        send: async (m: Mail) => {
          if (mailDown) throw new ServiceUnavailableException("We couldn't send the email.");
          outbox.push(m);
        },
      })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    users = app.get<Model<User>>(getModelToken(User.name));
    codes = app.get<Model<EmailCode>>(getModelToken(EmailCode.name));
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  it('sends a confirmation code on sign-up and confirms the email with it', async () => {
    const token = await register('aida@test.com');
    const code = lastCode('aida@test.com');
    expect(code).toMatch(/^\d{6}$/);
    expect(outbox.at(-1)?.subject).toContain(code);
    expect(outbox.at(-1)?.html).toContain('Aida');

    // Stored hashed, never the code itself
    const stored = await codes.findOne({ purpose: 'verify' }).lean();
    expect(stored?.codeHash).not.toContain(code);

    const me = await http().get('/api/auth/me').set(auth(token)).expect(200);
    expect(me.body.data.user.emailVerified).toBe(false);

    await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: code === '000000' ? '111111' : '000000' }).expect(400);
    const ok = await http().post('/api/auth/email/confirm').set(auth(token)).send({ code }).expect(200);
    expect(ok.body.data.user.emailVerified).toBe(true);

    // Already confirmed: no new email is sent
    const before = outbox.length;
    const again = await http().post('/api/auth/email/send').set(auth(token)).expect(200);
    expect(again.body.data.emailVerified).toBe(true);
    expect(outbox.length).toBe(before);
  });

  it('rejects badly formed codes', async () => {
    const token = await register('format@test.com');
    await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: '12345' }).expect(400);
    await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: 'abcdef' }).expect(400);
  });

  it('makes users wait a minute between codes, and a new code replaces the old', async () => {
    const token = await register('wait@test.com');
    const first = lastCode('wait@test.com');
    const res = await http().post('/api/auth/email/send').set(auth(token)).expect(429);
    expect(res.body.message).toMatch(/wait \d+ seconds/);

    await skipCooldown();
    await http().post('/api/auth/email/send').set(auth(token)).expect(200);
    const second = lastCode('wait@test.com');
    if (first !== second) {
      await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: first }).expect(400);
    }
    await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: second }).expect(200);
  });

  it('voids a code after 5 wrong tries, and rejects expired codes', async () => {
    const token = await register('guess@test.com');
    const code = lastCode('guess@test.com')!;
    const wrong = code === '999999' ? '999998' : '999999';
    for (let i = 0; i < 5; i++) {
      await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: wrong }).expect(400);
    }
    await http().post('/api/auth/email/confirm').set(auth(token)).send({ code }).expect(400);

    await skipCooldown();
    await http().post('/api/auth/email/send').set(auth(token)).expect(200);
    const fresh = lastCode('guess@test.com')!;
    await codes.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
    await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: fresh }).expect(400);
  });

  it('resets a password with an emailed code', async () => {
    await register('reset@test.com');
    await skipCooldown();

    // Unknown emails get the same answer and no email
    const before = outbox.length;
    const unknown = await http().post('/api/auth/password/forgot').send({ email: 'nobody@test.com' }).expect(200);
    expect(unknown.body.data).toEqual({ sent: true });
    expect(outbox.length).toBe(before);

    await http().post('/api/auth/password/forgot').send({ email: 'Reset@Test.com' }).expect(200);
    const code = lastCode('reset@test.com')!;
    expect(outbox.at(-1)?.subject).toMatch(/password reset/);

    await http()
      .post('/api/auth/password/reset')
      .send({ email: 'reset@test.com', code: code === '000000' ? '111111' : '000000', password: 'newpassword1' })
      .expect(400);
    await http().post('/api/auth/password/reset').send({ email: 'reset@test.com', code, password: 'short' }).expect(400);
    const ok = await http()
      .post('/api/auth/password/reset')
      .send({ email: 'reset@test.com', code, password: 'newpassword1' })
      .expect(200);
    expect(ok.body.token).toEqual(expect.any(String));
    expect(ok.body.data.user.emailVerified).toBe(true);

    // The code works once; the old password no longer does
    await http().post('/api/auth/password/reset').send({ email: 'reset@test.com', code, password: 'another123' }).expect(400);
    await http().post('/api/auth/login').send({ email: 'reset@test.com', password: 'password123' }).expect(401);
    await http().post('/api/auth/login').send({ email: 'reset@test.com', password: 'newpassword1' }).expect(200);
  });

  it('a reset code cannot confirm an email and vice versa', async () => {
    const token = await register('mix@test.com');
    const verifyCode = lastCode('mix@test.com')!;
    await http().post('/api/auth/password/reset').send({ email: 'mix@test.com', code: verifyCode, password: 'newpassword1' }).expect(400);
    await skipCooldown();
    await http().post('/api/auth/password/forgot').send({ email: 'mix@test.com' }).expect(200);
    const resetCode = lastCode('mix@test.com')!;
    if (resetCode !== verifyCode) {
      await http().post('/api/auth/email/confirm').set(auth(token)).send({ code: resetCode }).expect(400);
    }
  });

  it('still signs up when email is down, and lets the user retry right away', async () => {
    mailDown = true;
    const token = await register('down@test.com');
    expect(await codes.countDocuments({ user: (await users.findOne({ email: 'down@test.com' }))!._id })).toBe(0);
    await http().post('/api/auth/email/send').set(auth(token)).expect(503);
    // Forgot-password hides the failure, like it hides unknown emails
    await http().post('/api/auth/password/forgot').send({ email: 'down@test.com' }).expect(200);
    mailDown = false;
    await http().post('/api/auth/email/send').set(auth(token)).expect(200);
    expect(lastCode('down@test.com')).toMatch(/^\d{6}$/);
  });
});
