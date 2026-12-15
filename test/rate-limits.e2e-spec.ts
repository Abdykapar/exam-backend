import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';

/** The real rate limiter (other suites switch it off), behind a proxy like Caddy. */
describe('Rate limits (e2e)', () => {
  let app: NestExpressApplication;
  let mongod: MongoMemoryServer;
  let jwt: JwtService;

  const http = () => request(app.getHttpServer());
  /** by-code allows 20 a minute; returns the statuses of n tries. */
  async function lookups(n: number, headers: Record<string, string>) {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await http().get('/api/exams/by-code/ZZZZZZ').set(headers)).status);
    return out;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-secret';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 'loopback'); // as in main.ts
    app.setGlobalPrefix('api');
    await app.init();
    jwt = app.get(JwtService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mongod?.stop();
  });

  it('counts each client address separately', async () => {
    const a = await lookups(21, { 'X-Forwarded-For': '203.0.113.1' });
    expect(a.slice(0, 20).every((s) => s === 404)).toBe(true);
    expect(a[20]).toBe(429);
    // Someone else is not affected
    expect(await lookups(1, { 'X-Forwarded-For': '203.0.113.2' })).toEqual([404]);
  });

  it('counts signed-in people (guests too) by account, even on one shared address', async () => {
    const ip = { 'X-Forwarded-For': '198.51.100.7' };
    const guest1 = await jwt.signAsync({ sub: '64b000000000000000000001', role: 'student', exam: 'x' });
    const guest2 = await jwt.signAsync({ sub: '64b000000000000000000002', role: 'student', exam: 'x' });
    expect((await lookups(21, { ...ip, Authorization: `Bearer ${guest1}` }))[20]).toBe(429);
    expect(await lookups(20, { ...ip, Authorization: `Bearer ${guest2}` })).toEqual(Array(20).fill(404));
    expect(await lookups(20, ip)).toEqual(Array(20).fill(404)); // the address itself has its own allowance
  });

  it('does not give a forged token its own allowance', async () => {
    const ip = { 'X-Forwarded-For': '192.0.2.9' };
    const forged = `Bearer ${await new JwtService({ secret: 'not-ours' }).signAsync({ sub: 'someone', role: 'student' })}`;
    await lookups(20, ip);
    expect(await lookups(1, { ...ip, Authorization: forged })).toEqual([429]);
  });
});
