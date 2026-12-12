import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { School, SchoolDocument } from './schemas/school.schema.js';
import { MemberStatus, SchoolMember } from './schemas/school-member.schema.js';
import { User, UserDocument } from '../users/schemas/user.schema.js';
import { JoinCodeSettingsDto } from './dto/school.dto.js';
import { generateJoinCode, joinCodeProblem, normalizeJoinCode } from './join-code.js';
import { isDuplicateKey, SchoolsService } from './schools.service.js';
import { MailService } from '../mail/mail.service.js';
import { joinApprovedEmail, joinRequestEmail } from '../mail/school-templates.js';
import type { Locale } from '../mail/templates.js';

const CODE_MESSAGES = {
  unknown: 'This join code is wrong. Check it with your school.',
  off: 'This join code is no longer active. Ask your school for a new one.',
  expired: 'This join code has expired. Ask your school for a new one.',
  used_up: 'This join code has been used the maximum number of times. Ask your school for a new one.',
} as const;

@Injectable()
export class MembersService {
  private readonly log = new Logger(MembersService.name);

  constructor(
    @InjectModel(School.name) private schools: Model<School>,
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
    @InjectModel(User.name) private users: Model<User>,
    private schoolsService: SchoolsService,
    private mail: MailService,
  ) {}

  // ---------- join code (owner) ----------

  /** The code settings; creates the code the first time. */
  async joinCode(ownerId: string) {
    const school = await this.schoolsService.requireOwned(ownerId);
    if (!school.joinCode?.code) await this.setNewCode(school);
    return { data: { joinCode: school.joinCode } };
  }

  /** A new code; the old one stops working. Members who already joined stay. */
  async regenerateJoinCode(ownerId: string) {
    const school = await this.schoolsService.requireOwned(ownerId);
    await this.setNewCode(school);
    return { data: { joinCode: school.joinCode } };
  }

  async updateJoinCode(ownerId: string, dto: JoinCodeSettingsDto) {
    const school = await this.schoolsService.requireOwned(ownerId);
    if (!school.joinCode?.code) await this.setNewCode(school);
    if (dto.enabled !== undefined) school.joinCode.enabled = dto.enabled;
    if (dto.expiresAt !== undefined) school.joinCode.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (dto.maxUses !== undefined) school.joinCode.maxUses = dto.maxUses;
    school.markModified('joinCode');
    await school.save();
    return { data: { joinCode: school.joinCode } };
  }

  private async setNewCode(school: SchoolDocument) {
    for (let tries = 0; ; tries++) {
      school.joinCode.code = generateJoinCode();
      school.joinCode.uses = 0;
      school.markModified('joinCode');
      try {
        await school.save();
        return;
      } catch (e) {
        if (!isDuplicateKey(e, 'joinCode.code') || tries >= 4) throw e;
      }
    }
  }

  /** The school behind a code that can be used now; throws with the reason otherwise. */
  async schoolForCode(input: string) {
    const code = normalizeJoinCode(input);
    const school = await this.schools.findOne({ 'joinCode.code': code });
    if (!school || school.status === 'suspended') throw new BadRequestException(CODE_MESSAGES.unknown);
    const problem = joinCodeProblem(school.joinCode);
    if (problem) throw new BadRequestException(CODE_MESSAGES[problem]);
    return school;
  }

  // ---------- asking to join (teacher) ----------

  /** Checks this user may ask to join now: not a guest, in no school, no other open request. */
  async assertCanRequest(user: UserDocument) {
    if (user.isGuest) throw new ForbiddenException('Guest accounts cannot join a school');
    const open = await this.members
      .findOne({ user: user._id, status: { $in: ['active', 'pending'] } })
      .populate<{ school: SchoolDocument }>('school', 'name')
      .lean();
    if (open?.status === 'active') {
      throw new ConflictException('You already belong to a school. Leave it before joining another one.');
    }
    if (open?.status === 'pending') {
      throw new ConflictException(
        `You already asked to join ${open.school?.name ?? 'a school'}. Cancel that request first.`,
      );
    }
  }

  /** Creates a request the owner approves. Asking again after a rejection or leaving reuses the record. */
  async requestJoin(userId: string, code: string, locale: Locale) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    const school = await this.schoolForCode(code);
    await this.assertCanRequest(user);

    const now = new Date();
    const member = await this.members.findOneAndUpdate(
      { school: school._id, user: user._id },
      {
        $set: { status: 'pending', role: 'teacher', joinedVia: 'code', requestedAt: now, decidedAt: null, decidedBy: null },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
    this.notifyOwner(school, user, locale);
    return {
      data: {
        request: {
          _id: member._id,
          requestedAt: member.requestedAt,
          school: { name: school.name, subdomain: school.subdomain, emoji: school.emoji, logo: school.logo },
        },
      },
    };
  }

  /** Emails the owner; a failure only means they see the request later. */
  private notifyOwner(school: SchoolDocument, teacher: UserDocument, locale: Locale) {
    void (async () => {
      const owner = await this.users.findById(school.owner).select('firstName email');
      if (!owner) return;
      await this.mail.send(
        joinRequestEmail({
          to: owner.email,
          owner: owner.firstName,
          teacher: `${teacher.firstName} ${teacher.lastName}`,
          teacherEmail: teacher.email,
          url: this.schoolsService.appUrl('/admin/school?tab=members'),
          locale,
        }),
      );
    })().catch((err: Error) => this.log.warn(`Join request email for school ${school.id} failed: ${err.message}`));
  }

  async cancelRequest(userId: string) {
    const res = await this.members.deleteOne({ user: userId, status: 'pending' });
    if (!res.deletedCount) throw new NotFoundException('You have no pending request');
    return { data: {} };
  }

  /** A teacher leaves. The exams they made for the school stay with the school. */
  async leave(userId: string) {
    const m = await this.members.findOne({ user: userId, status: 'active' });
    if (!m) throw new NotFoundException('You are not a member of a school');
    if (m.role === 'owner') throw new BadRequestException('The owner cannot leave the school');
    m.status = 'removed';
    m.decidedAt = new Date();
    m.decidedBy = m.user;
    await m.save();
    await this.schoolsService.detachUser(m.user, m.school);
    return { data: {} };
  }

  // ---------- members (owner) ----------

  async list(ownerId: string, status?: MemberStatus) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const members = await this.members
      .find({ school: school._id, ...(status ? { status } : { status: { $in: ['active', 'pending'] } }) })
      .populate('user', 'firstName lastName email avatar role')
      .sort({ status: 1, role: -1, requestedAt: -1 })
      .lean();
    return { data: { members } };
  }

  /** Approves a pending request; the teacher can then create exams for the school. */
  async approve(ownerId: string, memberId: string, locale: Locale) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const m = await this.ownMember(school, memberId);
    if (m.status !== 'pending') throw new BadRequestException('This request was already handled');
    m.status = 'active';
    m.decidedAt = new Date();
    m.decidedBy = school.owner;
    try {
      await m.save();
    } catch (e) {
      if (isDuplicateKey(e)) throw new ConflictException('This teacher already joined another school');
      throw e;
    }
    const user = await this.schoolsService.attachUser(m.user, school._id);
    if (m.joinedVia === 'code') {
      await this.schools.updateOne({ _id: school._id }, { $inc: { 'joinCode.uses': 1 } });
    }
    await this.mail
      .send(
        joinApprovedEmail({
          to: user.email,
          name: user.firstName,
          school: school.name,
          url: this.schoolsService.appUrl('/dashboard'),
          locale,
        }),
      )
      .catch((err: Error) => this.log.warn(`Approval email to user ${user.id} failed: ${err.message}`));
    return { data: { member: m } };
  }

  async reject(ownerId: string, memberId: string) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const m = await this.ownMember(school, memberId);
    if (m.status !== 'pending') throw new BadRequestException('This request was already handled');
    m.status = 'rejected';
    m.decidedAt = new Date();
    m.decidedBy = school.owner;
    await m.save();
    return { data: { member: m } };
  }

  /** Removes a teacher. Their school exams stay with the school. */
  async remove(ownerId: string, memberId: string) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const m = await this.ownMember(school, memberId);
    if (m.role === 'owner') throw new BadRequestException('The owner cannot be removed');
    if (m.status !== 'active') throw new BadRequestException('This person is not a member');
    m.status = 'removed';
    m.decidedAt = new Date();
    m.decidedBy = school.owner;
    await m.save();
    await this.schoolsService.detachUser(m.user, school._id);
    return { data: {} };
  }

  private async ownMember(school: SchoolDocument, memberId: string) {
    const m = await this.members.findOne({ _id: memberId, school: school._id });
    if (!m) throw new NotFoundException('Member not found');
    return m;
  }
}
