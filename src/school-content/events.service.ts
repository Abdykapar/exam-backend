import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SchoolEvent, SchoolEventDocument } from './schemas/event.schema.js';
import { ContentAccess, Member } from './content-access.js';
import { EventDto } from './dto/content.dto.js';
import { UploadsService } from '../uploads/uploads.service.js';

const LIST_LIMIT = 300;

/** Events on the school's site. Only the owner manages them. */
@Injectable()
export class EventsService {
  constructor(
    @InjectModel(SchoolEvent.name) private events: Model<SchoolEvent>,
    private access: ContentAccess,
    private uploads: UploadsService,
  ) {}

  private async apply(ev: SchoolEventDocument, m: Member, dto: EventDto) {
    const startsAt = new Date(dto.startsAt);
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (endsAt && endsAt < startsAt) throw new BadRequestException('The event must end after it starts');
    ev.set({
      title: dto.title.trim(),
      startsAt,
      endsAt,
      allDay: dto.allDay ?? false,
      location: dto.location?.trim() ?? '',
      description: dto.description?.trim() ?? '',
    });
    if (dto.cover !== undefined) ev.cover = dto.cover ? await this.uploads.refFor(m.school, dto.cover) : null;
  }

  private async owned(userId: string, id: string) {
    const m = await this.access.owner(userId);
    const ev = await this.events.findOne({ _id: id, school: m.school });
    if (!ev) throw new NotFoundException('Event not found');
    return { m, ev };
  }

  /** Upcoming first (soonest first), then past ones (latest first). */
  async list(userId: string) {
    const m = await this.access.owner(userId);
    const now = new Date();
    const [upcoming, past] = await Promise.all([
      this.events.find({ school: m.school, endsOrStarts: { $gte: now } }).sort({ startsAt: 1 }).limit(LIST_LIMIT).lean(),
      this.events.find({ school: m.school, endsOrStarts: { $lt: now } }).sort({ startsAt: -1 }).limit(LIST_LIMIT).lean(),
    ]);
    return { data: { upcoming, past } };
  }

  async create(userId: string, dto: EventDto) {
    const m = await this.access.owner(userId);
    const ev = new this.events({ school: m.school });
    await this.apply(ev, m, dto);
    await ev.save();
    return { data: { event: ev } };
  }

  /** Replaces every field; a missing cover keeps the current one. */
  async update(userId: string, id: string, dto: EventDto) {
    const { m, ev } = await this.owned(userId, id);
    await this.apply(ev, m, dto);
    await ev.save();
    return { data: { event: ev } };
  }

  async remove(userId: string, id: string) {
    const { ev } = await this.owned(userId, id);
    await ev.deleteOne();
    await this.uploads.remove(ev.cover?.upload);
    return { data: {} };
  }
}
