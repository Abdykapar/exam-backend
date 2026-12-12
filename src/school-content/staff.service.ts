import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SchoolMember, StaffProfile } from '../schools/schemas/school-member.schema.js';
import { ContentAccess } from './content-access.js';
import { StaffProfileDto, StaffSettingsDto } from './dto/content.dto.js';
import { UploadsService } from '../uploads/uploads.service.js';

const USER_FIELDS = 'firstName lastName';

/**
 * Members who joined before the staff page existed have no profile stored, and lean reads
 * skip schema defaults: fill in the blanks so clients always get a whole profile.
 */
const withProfile = <T extends { profile?: Partial<StaffProfile> | null }>(member: T) => ({
  ...member,
  profile: {
    showOnSite: false,
    hiddenByOwner: false,
    position: '',
    subject: '',
    bio: '',
    photo: null,
    order: 0,
    ...member.profile,
  },
});

/**
 * The staff page. Each member fills in their own profile and chooses to appear;
 * the owner can hide anyone and sets the order.
 */
@Injectable()
export class StaffService {
  constructor(
    @InjectModel(SchoolMember.name) private members: Model<SchoolMember>,
    private access: ContentAccess,
    private uploads: UploadsService,
  ) {}

  async myProfile(userId: string) {
    const m = await this.access.member(userId);
    const member = await this.members.findById(m._id).select('profile').lean();
    return { data: { profile: member?.profile ?? null } };
  }

  async updateMyProfile(userId: string, dto: StaffProfileDto) {
    const m = await this.access.member(userId);
    const member = await this.members.findById(m._id);
    if (!member) throw new NotFoundException('Membership not found');
    const p = member.profile;
    const previousPhoto = p.photo?.upload;
    if (dto.showOnSite !== undefined) p.showOnSite = dto.showOnSite;
    if (dto.position !== undefined) p.position = dto.position.trim();
    if (dto.subject !== undefined) p.subject = dto.subject.trim();
    if (dto.bio !== undefined) p.bio = dto.bio.trim();
    if (dto.photo !== undefined) p.photo = dto.photo ? await this.uploads.refFor(m.school, dto.photo) : null;
    member.markModified('profile');
    await member.save();
    if (dto.photo !== undefined && previousPhoto && !previousPhoto.equals(p.photo?.upload)) {
      await this.uploads.remove(previousPhoto);
    }
    return { data: { profile: member.profile } };
  }

  /** Every active member and their profile, for the owner. */
  async list(userId: string) {
    const m = await this.access.owner(userId);
    const members = await this.members
      .find({ school: m.school, status: 'active' })
      .select('user role profile')
      .populate('user', USER_FIELDS)
      .sort({ 'profile.order': 1, createdAt: 1 })
      .lean();
    return { data: { members: members.map(withProfile) } };
  }

  async updateSettings(userId: string, memberId: string, dto: StaffSettingsDto) {
    const m = await this.access.owner(userId);
    const set: Record<string, unknown> = {};
    if (dto.hidden !== undefined) set['profile.hiddenByOwner'] = dto.hidden;
    if (dto.order !== undefined) set['profile.order'] = dto.order;
    const member = await this.members
      .findOneAndUpdate({ _id: memberId, school: m.school, status: 'active' }, { $set: set }, { new: true })
      .select('user role profile')
      .populate('user', USER_FIELDS)
      .lean();
    if (!member) throw new NotFoundException('Teacher not found');
    return { data: { member: withProfile(member) } };
  }
}
