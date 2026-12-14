import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateSchoolDto } from './dto/school.dto.js';
import { Types } from 'mongoose';
import { normalizeSubdomain, subdomainOfHost, subdomainProblem } from './subdomain.js';
import { generateJoinCode, joinCodeProblem, normalizeJoinCode } from './join-code.js';
import { canEditExam, canViewExam, Membership } from './school-access.js';
import { Role } from '../users/schemas/user.schema.js';

describe('subdomain rules', () => {
  it.each(['abc', 'lyceum12', 'school-42', 'a1b', 'x'.repeat(31)])('accepts %s', (s) => {
    expect(subdomainProblem(s)).toBeNull();
  });

  it.each(['ab', '-abc', 'abc-', 'a--b', 'ab_c', 'Abc', 'ab.c', 'x'.repeat(32), ''])(
    'rejects the format of %s',
    (s) => expect(subdomainProblem(s)).toBe('format'),
  );

  it.each(['www', 'api', 'admin', 'bilim', 'dashboard'])('reserves %s', (s) => {
    expect(subdomainProblem(s)).toBe('reserved');
  });

  it('normalizes case and spaces', () => {
    expect(normalizeSubdomain('  Lyceum12 ')).toBe('lyceum12');
  });

  it('finds the subdomain in a host', () => {
    expect(subdomainOfHost('lyceum12.bilim.biz', 'bilim.biz')).toBe('lyceum12');
    expect(subdomainOfHost('Lyceum12.Bilim.biz.', 'bilim.biz')).toBe('lyceum12');
    expect(subdomainOfHost('lyceum12.bilim.biz:443', 'bilim.biz')).toBe('lyceum12');
    expect(subdomainOfHost('bilim.biz', 'bilim.biz')).toBeNull();
    expect(subdomainOfHost('www.bilim.biz', 'bilim.biz')).toBeNull();
    expect(subdomainOfHost('a.b.bilim.biz', 'bilim.biz')).toBeNull();
    expect(subdomainOfHost('evilbilim.biz', 'bilim.biz')).toBeNull();
    expect(subdomainOfHost('lyceum12.other.com', 'bilim.biz')).toBeNull();
  });
});

describe('join codes', () => {
  it('generates readable codes', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateJoinCode()).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{4}$/);
    }
  });

  it('normalizes typed codes', () => {
    expect(normalizeJoinCode(' 7kq4m xw2p ')).toBe('7KQ4M-XW2P');
    expect(normalizeJoinCode('7KQ4MXW2P')).toBe('7KQ4M-XW2P');
    expect(normalizeJoinCode('7kq4m-xw2p')).toBe('7KQ4M-XW2P');
  });

  const base = { code: 'AAAAA-BBBB', enabled: true, expiresAt: null, maxUses: 0, uses: 0 };

  it('is usable when on, unexpired and under the limit', () => {
    expect(joinCodeProblem(base)).toBeNull();
    expect(joinCodeProblem({ ...base, maxUses: 3, uses: 2 })).toBeNull();
  });

  it('reports why it is unusable', () => {
    expect(joinCodeProblem({ ...base, enabled: false })).toBe('off');
    expect(joinCodeProblem({ ...base, code: undefined })).toBe('off');
    expect(joinCodeProblem({ ...base, expiresAt: new Date(Date.now() - 1000) })).toBe('expired');
    expect(joinCodeProblem({ ...base, maxUses: 3, uses: 3 })).toBe('used_up');
  });
});

describe('exam access', () => {
  const me = new Types.ObjectId();
  const other = new Types.ObjectId();
  const school = new Types.ObjectId();
  const otherSchool = new Types.ObjectId();
  const teacher = { sub: me.toString(), role: Role.Instructor };
  const asTeacher: Membership = { school, role: 'teacher' };
  const asOwner: Membership = { school, role: 'owner' };

  it('lets the instructor edit a personal exam, and nobody else but admins', () => {
    const exam = { instructor: me, school: null };
    expect(canEditExam(teacher, exam, null)).toBe(true);
    expect(canEditExam(teacher, exam, asTeacher)).toBe(true);
    expect(canEditExam({ sub: other.toString(), role: Role.Instructor }, exam, asOwner)).toBe(false);
    expect(canEditExam({ sub: other.toString(), role: Role.Admin }, exam, null)).toBe(true);
  });

  it('lets the author edit a school exam only while a member', () => {
    const exam = { instructor: me, school };
    expect(canEditExam(teacher, exam, asTeacher)).toBe(true);
    expect(canEditExam(teacher, exam, null)).toBe(false); // left the school
    expect(canEditExam(teacher, exam, { school: otherSchool, role: 'owner' })).toBe(false);
  });

  it("lets the school owner edit every school exam, and colleagues only view", () => {
    const exam = { instructor: other, school };
    expect(canEditExam(teacher, exam, asOwner)).toBe(true);
    expect(canEditExam(teacher, exam, asTeacher)).toBe(false);
    expect(canViewExam(teacher, exam, asTeacher)).toBe(true);
    expect(canViewExam(teacher, exam, { school: otherSchool, role: 'teacher' })).toBe(false);
    expect(canViewExam(teacher, exam, null)).toBe(false);
  });
});

describe('site template', () => {
  const check = (body: object) => validateSync(plainToInstance(UpdateSchoolDto, body));

  it.each(['classic', 'smart', 'prestige', 'playful'])('accepts %s', (template) => {
    expect(check({ template })).toHaveLength(0);
  });

  it('rejects unknown templates and leaves it optional', () => {
    expect(check({ template: 'neon' })).toHaveLength(1);
    expect(check({})).toHaveLength(0);
  });
});
