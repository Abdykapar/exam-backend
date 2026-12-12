import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { School } from '../schools/schemas/school.schema.js';
import { SchoolMember, SchoolRole } from '../schools/schemas/school-member.schema.js';
import { normalizeSubdomain } from '../schools/subdomain.js';

export interface Member {
  /** The SchoolMember document. */
  _id: Types.ObjectId;
  user: Types.ObjectId;
  school: Types.ObjectId;
  role: SchoolRole;
}

/** Who may manage a school's site content, and which school a public page is about. */
@Injectable()
export class ContentAccess {
  constructor(
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
    @InjectModel(School.name) private schools: Model<School>,
  ) {}

  /** The caller's active membership. */
  async member(userId: string): Promise<Member> {
    const m = await this.members.findOne({ user: userId, status: 'active' }).select('user school role').lean();
    if (!m) throw new ForbiddenException('Join a school first');
    return { _id: m._id, user: m.user, school: m.school, role: m.role };
  }

  async owner(userId: string): Promise<Member> {
    const m = await this.member(userId);
    if (m.role !== 'owner') throw new ForbiddenException('Only the school owner can do this');
    return m;
  }

  /** An active school by its subdomain, for the public pages. */
  async publicSchool(subdomain: string) {
    const school = await this.schools
      .findOne({ subdomain: normalizeSubdomain(subdomain), status: 'active' })
      .select('_id name subdomain')
      .lean();
    if (!school) throw new NotFoundException('School not found');
    return school;
  }

  async schoolOwner(id: Types.ObjectId) {
    return this.schools.findById(id).select('owner').lean();
  }

  async schoolName(id: Types.ObjectId) {
    return (await this.schools.findById(id).select('name subdomain').lean()) ?? { name: '', subdomain: '' };
  }
}

/** Fields left out of a request arrive as undefined; they must not clear stored values. */
export const defined = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
