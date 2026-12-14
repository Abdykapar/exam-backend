import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Model, Types } from 'mongoose';
import { School, SchoolDocument } from './schemas/school.schema.js';
import { SchoolMember } from './schemas/school-member.schema.js';
import { Role, User, UserDocument } from '../users/schemas/user.schema.js';
import { Exam } from '../exams/schemas/exam.schema.js';
import { toPublicExam } from '../exams/exam.mapper.js';
import {
  AdminSchoolsQueryDto,
  CreateSchoolDto,
  UpdateSchoolDto,
} from './dto/school.dto.js';
import {
  normalizeSubdomain,
  SUBDOMAIN_MESSAGES,
  subdomainOfHost,
  subdomainProblem,
} from './subdomain.js';
import { MailService } from '../mail/mail.service.js';
import { schoolStatusEmail } from '../mail/school-templates.js';
import type { Locale } from '../mail/templates.js';
import { escapeRegex } from '../common/utils.js';
import { UploadsService } from '../uploads/uploads.service.js';

const ADMIN_PAGE_SIZE = 20;

/** Fields shown on the public page and to members. */
const PUBLIC_FIELDS =
  'name subdomain description city address phone email socials emoji logo cover primaryColor template createdAt';

export const isDuplicateKey = (e: unknown, field?: string) =>
  (e as { code?: number })?.code === 11000 &&
  (!field || field in ((e as { keyPattern?: object }).keyPattern ?? {}));

@Injectable()
export class SchoolsService {
  private readonly log = new Logger(SchoolsService.name);
  private readonly clientUrl: URL;
  /** e.g. bilim.biz: schools live at <subdomain>.<baseDomain>. */
  readonly baseDomain: string;

  constructor(
    @InjectModel(School.name) private schools: Model<School>,
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
    @InjectModel(User.name) private users: Model<User>,
    @InjectModel(Exam.name) private exams: Model<Exam>,
    private jwt: JwtService,
    private mail: MailService,
    private uploads: UploadsService,
    config: ConfigService,
  ) {
    this.clientUrl = new URL(config.get<string>('CLIENT_URL', 'http://localhost:3000'));
    this.baseDomain = (config.get<string>('APP_DOMAIN') || this.clientUrl.hostname)
      .toLowerCase()
      .replace(/^www\./, '');
  }

  // ---------- links & tokens ----------

  /** The main site, e.g. https://bilim.biz/dashboard/school */
  appUrl(path = '/') {
    return new URL(path, this.clientUrl).toString();
  }

  /** https://lyceum12.bilim.biz (http://lyceum12.localhost:3000 in development) */
  schoolUrl(subdomain: string) {
    const port = this.clientUrl.port ? `:${this.clientUrl.port}` : '';
    return `${this.clientUrl.protocol}//${subdomain}.${this.baseDomain}${port}`;
  }

  /** A fresh login token, after the user's role changed. Same payload as AuthService. */
  async token(user: UserDocument) {
    return this.jwt.signAsync({ sub: user.id, role: user.role });
  }

  // ---------- membership links on the user ----------

  /** Makes the user a member on their record; students become instructors so they can create exams. */
  async attachUser(userId: Types.ObjectId | string, schoolId: Types.ObjectId) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    user.school = schoolId;
    if (user.role === Role.Student) user.role = Role.Instructor;
    await user.save();
    return user;
  }

  async detachUser(userId: Types.ObjectId | string, schoolId: Types.ObjectId) {
    await this.users.updateOne({ _id: userId, school: schoolId }, { school: null });
  }

  // ---------- subdomains ----------

  async checkSubdomain(name: string) {
    const sub = normalizeSubdomain(name);
    const problem = subdomainProblem(sub) ?? ((await this.schools.exists({ subdomain: sub })) ? 'taken' : null);
    return {
      data: {
        subdomain: sub,
        available: !problem,
        reason: problem,
        message: problem ? SUBDOMAIN_MESSAGES[problem] : null,
      },
    };
  }

  /** Checks the subdomain can be used and returns it normalized. */
  async assertSubdomainFree(name: string) {
    const sub = normalizeSubdomain(name);
    const problem = subdomainProblem(sub);
    if (problem) throw new BadRequestException(SUBDOMAIN_MESSAGES[problem]);
    if (await this.schools.exists({ subdomain: sub })) throw new ConflictException(SUBDOMAIN_MESSAGES.taken);
    return sub;
  }

  // ---------- creating ----------

  /** POST /schools: an existing user creates a school and becomes its owner. */
  async create(userId: string, dto: CreateSchoolDto) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.isGuest) throw new ForbiddenException('Guest accounts cannot create a school');
    if (await this.members.exists({ user: user._id, status: 'active' })) {
      throw new ConflictException('You already belong to a school. Leave it before creating a new one.');
    }
    const { school, user: updated } = await this.createFor(user, dto);
    return { token: await this.token(updated), data: { school, user: updated } };
  }

  /**
   * Creates a pending school owned by this user, and the owner membership.
   * Pending join requests elsewhere are cancelled. Undone if any step fails.
   */
  async createFor(user: UserDocument, dto: CreateSchoolDto) {
    const subdomain = await this.assertSubdomainFree(dto.subdomain);
    let school: SchoolDocument;
    try {
      school = await this.schools.create({
        owner: user._id,
        name: dto.name.trim(),
        subdomain,
        city: dto.city?.trim() ?? '',
        email: user.email,
      });
    } catch (e) {
      if (isDuplicateKey(e, 'subdomain')) throw new ConflictException(SUBDOMAIN_MESSAGES.taken);
      if (isDuplicateKey(e, 'owner')) throw new ConflictException('You already own a school');
      throw e;
    }
    try {
      await this.members.deleteMany({ user: user._id, status: 'pending' });
      await this.members.create({
        school: school._id,
        user: user._id,
        role: 'owner',
        status: 'active',
        joinedVia: 'owner',
        decidedAt: new Date(),
        decidedBy: user._id,
      });
      const updated = await this.attachUser(user._id, school._id);
      return { school, user: updated };
    } catch (e) {
      await this.members.deleteOne({ school: school._id, user: user._id }).catch(() => undefined);
      await school.deleteOne().catch(() => undefined);
      if (isDuplicateKey(e)) throw new ConflictException('You already belong to a school');
      throw e;
    }
  }

  // ---------- the caller's school ----------

  /** The caller's school and role, or their pending request. Works for every signed-in user. */
  async mine(userId: string) {
    const memberships = await this.members
      .find({ user: userId, status: { $in: ['active', 'pending'] } })
      .populate<{ school: SchoolDocument }>('school', `${PUBLIC_FIELDS} status`)
      .lean();
    const active = memberships.find((m) => m.status === 'active');
    const pending = memberships.find((m) => m.status === 'pending');
    return {
      data: {
        school: active?.school
          ? { ...active.school, url: this.schoolUrl(active.school.subdomain) }
          : null,
        membership: active ? { _id: active._id, role: active.role, joinedVia: active.joinedVia } : null,
        pendingRequest: pending?.school
          ? {
              _id: pending._id,
              requestedAt: pending.requestedAt,
              school: {
                name: pending.school.name,
                subdomain: pending.school.subdomain,
                emoji: pending.school.emoji,
                logo: pending.school.logo,
              },
            }
          : null,
      },
    };
  }

  /** The school this user owns. */
  async requireOwned(userId: string) {
    const m = await this.members.findOne({ user: userId, status: 'active', role: 'owner' }).select('school').lean();
    const school = m && (await this.schools.findById(m.school));
    if (!school) throw new ForbiddenException('Only the school owner can do this');
    return school;
  }

  async update(userId: string, dto: UpdateSchoolDto) {
    const school = await this.requireOwned(userId);
    // Fields left out of the request arrive as undefined; they must not clear stored values
    const defined = <T extends object>(o: T) =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    const { socials, ...rest } = dto;
    school.set(defined(rest));
    if (socials) school.set('socials', { ...school.toObject().socials, ...defined(socials) });
    await school.save();
    return { data: { school } };
  }

  /** Replaces the school's logo or cover with an uploaded image. */
  async setImage(userId: string, field: 'logo' | 'cover', file: { buffer: Buffer } | undefined) {
    const school = await this.requireOwned(userId);
    const image = await this.uploads.saveImage(school._id, userId, field, file);
    const previous = school[field]?.upload;
    school.set(field, image);
    try {
      await school.save();
    } catch (e) {
      await this.uploads.remove(image.upload);
      throw e;
    }
    await this.uploads.remove(previous);
    return { data: { school } };
  }

  async removeImage(userId: string, field: 'logo' | 'cover') {
    const school = await this.requireOwned(userId);
    const previous = school[field]?.upload;
    school.set(field, null);
    await school.save();
    await this.uploads.remove(previous);
    return { data: { school } };
  }

  /** How much of its image storage the owner's school uses. */
  async storageUsage(userId: string) {
    const school = await this.requireOwned(userId);
    return { data: await this.uploads.usage(school._id) };
  }

  // ---------- public ----------

  /** The public page of an active school, with the exams it chose to show. */
  async publicProfile(subdomain: string) {
    const school = await this.schools
      .findOne({ subdomain: normalizeSubdomain(subdomain), status: 'active' })
      .select(PUBLIC_FIELDS)
      .lean();
    if (!school) throw new NotFoundException('School not found');
    const [teacherCount, exams] = await Promise.all([
      this.members.countDocuments({ school: school._id, status: 'active' }),
      this.exams
        .find({ school: school._id, isPublished: true, showOnProfile: true })
        .sort({ createdAt: -1 })
        .limit(60)
        .populate('category', 'name slug emoji')
        .populate('instructor', 'firstName lastName')
        .lean(),
    ]);
    return { data: { school, teacherCount, exams: exams.map(toPublicExam) } };
  }

  /**
   * For Caddy's on-demand TLS: may a certificate be issued for this host name?
   * Yes for the main site and active schools, so nobody can make the server request
   * certificates for made-up names.
   */
  async domainAllowed(domain: string) {
    const host = domain.trim().toLowerCase().replace(/\.$/, '');
    if (host === this.baseDomain || host === `www.${this.baseDomain}`) return true;
    const sub = subdomainOfHost(host, this.baseDomain);
    if (!sub || subdomainProblem(sub)) return false;
    return !!(await this.schools.exists({ subdomain: sub, status: 'active' }));
  }

  // ---------- admin ----------

  async adminList(q: AdminSchoolsQueryDto) {
    const page = q.page ?? 1;
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (q.search?.trim()) {
      const term = { $regex: escapeRegex(q.search.trim()), $options: 'i' };
      filter.$or = [{ name: term }, { subdomain: term }];
    }
    const [docs, total] = await Promise.all([
      this.schools
        .find(filter)
        .select('-joinCode')
        .sort({ createdAt: -1 })
        .skip((page - 1) * ADMIN_PAGE_SIZE)
        .limit(ADMIN_PAGE_SIZE)
        .populate('owner', 'firstName lastName email')
        .lean(),
      this.schools.countDocuments(filter),
    ]);
    const counts = await this.members.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { school: { $in: docs.map((d) => d._id) }, status: 'active' } },
      { $group: { _id: '$school', n: { $sum: 1 } } },
    ]);
    const byId = new Map(counts.map((c) => [String(c._id), c.n]));
    return {
      data: {
        schools: docs.map((s) => ({ ...s, memberCount: byId.get(String(s._id)) ?? 0, url: this.schoolUrl(s.subdomain) })),
        total,
        page,
        pages: Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE)),
      },
    };
  }

  async adminSetStatus(id: string, status: School['status'], locale: Locale) {
    const school = await this.schools.findById(id).populate<{ owner: UserDocument }>('owner', 'firstName email');
    if (!school) throw new NotFoundException('School not found');
    if (school.status === status) return { data: { school } };
    school.status = status;
    await school.save();
    if ((status === 'active' || status === 'suspended') && school.owner?.email) {
      const url = this.schoolUrl(school.subdomain);
      await this.mail
        .send(schoolStatusEmail({ to: school.owner.email, name: school.owner.firstName, school: school.name, status, url, locale }))
        .catch((err: Error) => this.log.warn(`Status email for school ${school.id} failed: ${err.message}`));
    }
    return { data: { school } };
  }
}
