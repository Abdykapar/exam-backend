import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { School, SchoolDocument } from './schemas/school.schema.js';
import { SchoolMember } from './schemas/school-member.schema.js';
import { INVITE_TTL_DAYS, SchoolInvite } from './schemas/school-invite.schema.js';
import { User } from '../users/schemas/user.schema.js';
import { isDuplicateKey, SchoolsService } from './schools.service.js';
import { MailService } from '../mail/mail.service.js';
import { schoolInviteEmail } from '../mail/school-templates.js';
import type { Locale } from '../mail/templates.js';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** a***@mail.com: enough to recognise your own address, without showing it to whoever has the link. */
const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(2, name.length - 1))}@${domain}`;
};

@Injectable()
export class InvitesService {
  constructor(
    @InjectModel(School.name) private schools: Model<School>,
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
    @InjectModel(SchoolInvite.name) private invites: Model<SchoolInvite>,
    @InjectModel(User.name) private users: Model<User>,
    private schoolsService: SchoolsService,
    private mail: MailService,
  ) {}

  /** Emails a link that adds the teacher without approval. A new invite replaces an open one. */
  async create(ownerId: string, rawEmail: string, locale: Locale) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const email = rawEmail.trim().toLowerCase();
    const invitee = await this.users.findOne({ email }).select('_id');
    if (invitee && (await this.members.exists({ school: school._id, user: invitee._id, status: 'active' }))) {
      throw new ConflictException('This person is already a member of your school');
    }
    const inviter = await this.users.findById(ownerId).select('firstName lastName');

    const token = randomBytes(32).toString('base64url');
    await this.invites.updateMany(
      { school: school._id, email, acceptedAt: null, revokedAt: null },
      { revokedAt: new Date() },
    );
    const invite = await this.invites.create({
      school: school._id,
      email,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
      invitedBy: ownerId,
    });
    try {
      await this.mail.send(
        schoolInviteEmail({
          to: email,
          school: school.name,
          inviter: inviter ? `${inviter.firstName} ${inviter.lastName}` : school.name,
          url: this.schoolsService.appUrl(`/join/${token}`),
          days: INVITE_TTL_DAYS,
          locale,
        }),
      );
    } catch (err) {
      // An invite nobody received is useless: drop it so the owner can simply retry
      await invite.deleteOne();
      throw err;
    }
    return { data: { invite: this.view(invite) } };
  }

  /** Invites not yet accepted, revoked or expired. */
  async list(ownerId: string) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const invites = await this.invites
      .find({ school: school._id, acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 });
    return { data: { invites: invites.map((i) => this.view(i)) } };
  }

  async revoke(ownerId: string, inviteId: string) {
    const school = await this.schoolsService.requireOwned(ownerId);
    const res = await this.invites.updateOne(
      { _id: inviteId, school: school._id, acceptedAt: null, revokedAt: null },
      { revokedAt: new Date() },
    );
    if (!res.matchedCount) throw new NotFoundException('Invite not found');
    return { data: {} };
  }

  /** What the invite page shows before the user accepts. Public: the token is the secret. */
  async preview(token: string) {
    const { invite, school } = await this.findOpen(token);
    return {
      data: {
        school: { name: school.name, subdomain: school.subdomain, emoji: school.emoji, logo: school.logo },
        email: maskEmail(invite.email),
        expiresAt: invite.expiresAt,
      },
    };
  }

  /** Joins the school straight away. Only for the account with the invited email. */
  async accept(userId: string, token: string) {
    const { invite, school } = await this.findOpen(token);
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.isGuest) throw new ForbiddenException('Guest accounts cannot join a school');
    if (user.email !== invite.email) {
      throw new ForbiddenException(
        `This invitation is for ${maskEmail(invite.email)}. Sign in with that email to accept it.`,
      );
    }
    const active = await this.members.findOne({ user: user._id, status: 'active' });
    if (active && !active.school.equals(school._id)) {
      throw new ConflictException('You already belong to a school. Leave it before joining another one.');
    }
    if (!active) {
      await this.members.deleteMany({ user: user._id, status: 'pending', school: { $ne: school._id } });
      try {
        await this.members.findOneAndUpdate(
          { school: school._id, user: user._id },
          {
            $set: {
              status: 'active',
              role: 'teacher',
              joinedVia: 'invite',
              decidedAt: new Date(),
              decidedBy: invite.invitedBy,
            },
            $setOnInsert: { requestedAt: new Date() },
          },
          { upsert: true },
        );
      } catch (e) {
        if (isDuplicateKey(e)) throw new ConflictException('You already belong to a school');
        throw e;
      }
    }
    invite.acceptedAt = new Date();
    await invite.save();
    const updated = await this.schoolsService.attachUser(user._id, school._id);
    return {
      token: await this.schoolsService.token(updated),
      data: { user: updated, school: { name: school.name, subdomain: school.subdomain, emoji: school.emoji, logo: school.logo } },
    };
  }

  private async findOpen(token: string) {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new NotFoundException('This invitation link is not valid');
    const invite = await this.invites.findOne({ tokenHash: hashToken(token) });
    if (!invite || invite.revokedAt) throw new NotFoundException('This invitation link is not valid');
    if (invite.acceptedAt) throw new GoneException('This invitation was already accepted');
    if (invite.expiresAt.getTime() <= Date.now()) {
      throw new GoneException('This invitation has expired. Ask the school to send a new one.');
    }
    const school = await this.schools.findById(invite.school);
    if (!school || school.status === 'suspended') throw new BadRequestException('This school is not available');
    return { invite, school: school as SchoolDocument };
  }

  private view(i: { _id: unknown; email: string; expiresAt: Date; createdAt: Date }) {
    return { _id: i._id, email: i.email, expiresAt: i.expiresAt, createdAt: i.createdAt };
  }
}
