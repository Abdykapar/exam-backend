import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { SchoolMember, SchoolRole } from './schemas/school-member.schema.js';
import { Role } from '../users/schemas/user.schema.js';
import type { JwtUser } from '../common/types.js';

/** The caller's active membership, as the exam rules need it. */
export interface Membership {
  school: Types.ObjectId;
  role: SchoolRole;
}

interface ExamOwnership {
  instructor: Types.ObjectId;
  school?: Types.ObjectId | null;
}

const sameId = (a: Types.ObjectId | null | undefined, b: Types.ObjectId | string | null | undefined) =>
  !!a && !!b && a.equals(b);

/**
 * Who may change an exam (and see its results):
 * - admins: any exam
 * - personal exam: its instructor
 * - school exam: its instructor while still an active member of that school,
 *   and the school's owner
 */
export function canEditExam(user: Pick<JwtUser, 'sub' | 'role'>, exam: ExamOwnership, m: Membership | null) {
  if (user.role === Role.Admin) return true;
  if (!exam.school) return exam.instructor.equals(user.sub);
  if (!m || !sameId(exam.school, m.school)) return false;
  return m.role === 'owner' || exam.instructor.equals(user.sub);
}

/** Who may open an exam read-only, questions and answers included, e.g. to duplicate it. */
export function canViewExam(user: Pick<JwtUser, 'sub' | 'role'>, exam: ExamOwnership, m: Membership | null) {
  if (canEditExam(user, exam, m)) return true;
  // Colleagues share their school's exams
  return !!exam.school && !!m && sameId(exam.school, m.school);
}

@Injectable()
export class SchoolAccessService {
  constructor(@InjectModel(SchoolMember.name) private members: Model<SchoolMember>) {}

  /** The user's active membership, or null. */
  async membership(userId: string): Promise<Membership | null> {
    const m = await this.members
      .findOne({ user: userId, status: 'active' })
      .select('school role')
      .lean();
    return m ? { school: m.school, role: m.role } : null;
  }
}
