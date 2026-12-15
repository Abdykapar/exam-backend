import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CATALOG_FILTER, Exam, ExamDocument } from './schemas/exam.schema.js';
import { questionError } from './schemas/question.schema.js';
import { Category } from '../categories/schemas/category.schema.js';
import { Attempt } from '../attempts/schemas/attempt.schema.js';
import {
  CreateExamDto,
  ExamOwner,
  ListExamsQueryDto,
  UpdateExamDto,
} from './dto/exam.dto.js';
import { toPublicExam } from './exam.mapper.js';
import { createExamCache } from './exam-cache.js';
import { isCodeClash, newExamCode, normalizeExamCode } from './exam-code.js';
import { escapeRegex } from '../common/utils.js';
import { Role } from '../users/schemas/user.schema.js';
import type { JwtUser } from '../common/types.js';
import {
  canEditExam,
  canViewExam,
  Membership,
  SchoolAccessService,
} from '../schools/school-access.js';

const PAGE_SIZE = 12;

/** The public exam page: every student in a class opens it at once. */
const examPages = createExamCache<ReturnType<typeof toPublicExam> | null>();

/** The instructor's id, whether or not the field was populated (or the user deleted). */
const authorId = (v: unknown): Types.ObjectId =>
  v instanceof Types.ObjectId ? v : ((v as { _id?: Types.ObjectId } | null)?._id ?? new Types.ObjectId());

@Injectable()
export class ExamsService implements OnModuleInit {
  private readonly log = new Logger(ExamsService.name);

  constructor(
    @InjectModel(Exam.name) private exams: Model<Exam>,
    @InjectModel(Category.name) private categories: Model<Category>,
    @InjectModel(Attempt.name) private attempts: Model<Attempt>,
    private access: SchoolAccessService,
  ) {}

  /** Exams made before codes existed get one at startup (without holding it up). */
  onModuleInit() {
    this.backfillCodes().catch((err) => this.log.error(`Could not give exams codes: ${err}`));
  }

  async backfillCodes() {
    const missing = await this.exams.find({ code: null }, { _id: 1 }).lean();
    for (const { _id } of missing) {
      for (let i = 0; i < 5; i++) {
        try {
          await this.exams.updateOne({ _id, code: null }, { $set: { code: newExamCode() } });
          break;
        } catch (err) {
          if (!isCodeClash(err)) throw err;
        }
      }
    }
    return missing.length;
  }

  /**
   * A published exam by its short code, password (link-only) exams included: the
   * password is still asked for on the exam page.
   */
  async findByCode(input: string) {
    const code = normalizeExamCode(input);
    const exam = code
      ? await this.exams.findOne({ code, isPublished: true }, { title: 1, accessPassword: 1 }).lean()
      : null;
    if (!exam) throw new NotFoundException('No exam with this code');
    return {
      data: { exam: { _id: exam._id, title: exam.title, requiresPassword: !!exam.accessPassword } },
    };
  }

  /** Replaces the code, e.g. after it was shared too widely. The old one stops working. */
  async newCode(id: string, user: JwtUser) {
    const exam = await this.getEditable(id, user);
    exam.code = newExamCode();
    await this.saveWithCode(exam);
    return { data: { code: exam.code } };
  }

  /** Saves, picking another code if the random one is already taken. */
  private async saveWithCode(exam: ExamDocument) {
    for (let i = 0; ; i++) {
      try {
        return await exam.save();
      } catch (err) {
        if (!isCodeClash(err) || i >= 4) throw err;
        exam.code = newExamCode();
      }
    }
  }

  // ---------- public ----------

  async listPublished(q: ListExamsQueryDto) {
    const page = q.page ?? 1;
    const filter: Record<string, unknown> = { ...CATALOG_FILTER };
    if (q.category) {
      const cat = await this.categories.findOne({ slug: q.category }).select('_id');
      if (!cat) return { data: { exams: [], total: 0, pages: 1, page } };
      filter.category = cat._id;
    }
    if (q.difficulty) filter.difficulty = q.difficulty;
    if (q.search) {
      // Match the title, a tag, or the category's name, so "IT" finds exams in the IT category.
      const term = { $regex: escapeRegex(q.search.trim()), $options: 'i' };
      const cats = await this.categories.find({ name: term }).select('_id').lean();
      filter.$or = [{ title: term }, { tags: term }, { category: { $in: cats.map(c => c._id) } }];
    }

    const [docs, total] = await Promise.all([
      this.exams
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * PAGE_SIZE)
        .limit(PAGE_SIZE)
        .populate('category', 'name slug emoji')
        .populate('instructor', 'firstName lastName')
        .lean(),
      this.exams.countDocuments(filter),
    ]);
    return {
      data: {
        exams: docs.map(toPublicExam),
        total,
        pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
        page,
      },
    };
  }

  async getPublished(id: string) {
    const exam = await examPages.get(id, async () => {
      const found = await this.exams
        .findOne({ _id: id, isPublished: true })
        .populate('category', 'name slug emoji')
        .populate('instructor', 'firstName lastName bio avatar')
        .lean();
      return found ? toPublicExam(found) : null;
    });
    if (!exam) throw new NotFoundException('Exam not found');
    return { data: { exam } };
  }

  // ---------- instructor ----------

  /**
   * Exams the user made that they can still edit: personal ones, and school ones of
   * their current school. (Exams made for a school they left stay with that school.)
   */
  async listMine(user: JwtUser) {
    let filter: Record<string, unknown> = {};
    if (user.role !== Role.Admin) {
      const m = await this.access.membership(user.sub);
      filter = { instructor: user.sub, school: { $in: m ? [null, m.school] : [null] } };
    }
    const docs = await this.exams
      .find(filter)
      .sort({ updatedAt: -1 })
      .populate('category', 'name slug emoji')
      .lean();
    return { data: { exams: docs.map(toPublicExam) } };
  }

  /** Every exam of the caller's school, marking the ones they may edit. */
  async listSchool(user: JwtUser) {
    const m = await this.access.membership(user.sub);
    if (!m) throw new ForbiddenException('You are not a member of a school');
    const docs = await this.exams
      .find({ school: m.school })
      .sort({ updatedAt: -1 })
      .populate('category', 'name slug emoji')
      .populate('instructor', 'firstName lastName')
      .lean();
    return {
      data: {
        exams: docs.map((e) => ({
          ...toPublicExam(e),
          canEdit: canEditExam(user, { instructor: authorId(e.instructor), school: e.school }, m),
        })),
      },
    };
  }

  /** Read-only, answers included: for colleagues in the same school. */
  async getForView(id: string, user: JwtUser) {
    const { exam, membership } = await this.load(id, user);
    if (!canViewExam(user, exam, membership)) throw new ForbiddenException('You cannot open this exam');
    const canEdit = canEditExam(user, exam, membership);
    await exam.populate([
      { path: 'category', select: 'name slug emoji' },
      { path: 'instructor', select: 'firstName lastName' },
    ]);
    const { accessPassword: _p, ...rest } = exam.toObject();
    return { data: { exam: rest, canEdit } };
  }

  /** A new unpublished copy owned by the caller: theirs to edit. */
  async duplicate(id: string, user: JwtUser, owner?: ExamOwner) {
    const { exam, membership } = await this.load(id, user);
    if (!canViewExam(user, exam, membership)) throw new ForbiddenException('You cannot copy this exam');
    const {
      _id: _oldId,
      createdAt: _c,
      updatedAt: _u,
      __v: _v,
      code: _code,
      questions,
      title,
      ...fields
    } = exam.toObject() as Exam & { _id: unknown; createdAt?: Date; updatedAt?: Date; __v?: number };
    const copy = new this.exams({
      ...fields,
      title: `${title} (copy)`.slice(0, 120),
      questions: questions.map(({ _id: _q, ...q }: { _id?: unknown }) => q),
      instructor: user.sub,
      school: this.schoolFor(owner, membership, user),
      isPublished: false,
      showOnProfile: false,
      enrolledCount: 0,
      rating: 0,
    });
    await this.saveWithCode(copy);
    return { data: { exam: copy } };
  }

  async getForEdit(id: string, user: JwtUser) {
    const exam = await this.getEditable(id, user);
    await exam.populate('category', 'name slug emoji');
    return { data: { exam } }; // full exam including correct answers (owner only)
  }

  async create(dto: CreateExamDto, user: JwtUser) {
    await this.assertCategory(dto.category);
    const { owner, ...fields } = dto;
    const membership = await this.access.membership(user.sub);
    const exam = new this.exams({
      ...fields,
      instructor: user.sub,
      school: this.schoolFor(owner, membership, user),
      isPublished: false,
    });
    this.assertSettings(exam);
    await this.saveWithCode(exam);
    return { data: { exam } };
  }

  async update(id: string, dto: UpdateExamDto, user: JwtUser) {
    const { exam, membership } = await this.loadEditable(id, user);
    if (dto.category) await this.assertCategory(dto.category);
    const { owner, ...fields } = dto;
    if (owner === 'personal' && exam.school) {
      throw new BadRequestException('School exams stay with the school');
    }
    if (owner === 'school' && !exam.school) {
      if (!membership) throw new BadRequestException('You are not a member of a school');
      exam.school = membership.school;
    }
    exam.set(fields);
    this.assertSettings(exam);
    await exam.save();
    return { data: { exam } };
  }

  async remove(id: string, user: JwtUser) {
    const exam = await this.getEditable(id, user);
    if (await this.attempts.exists({ exam: exam._id })) {
      throw new ConflictException(
        'Students have already taken this exam. Unpublish it instead.',
      );
    }
    await exam.deleteOne();
    return { data: {} };
  }

  async setPublished(id: string, user: JwtUser, publish: boolean) {
    const exam = await this.getEditable(id, user);
    if (publish) {
      if (!exam.questions.length) {
        throw new BadRequestException('Add at least one question before publishing');
      }
      exam.questions.forEach((q, i) => {
        const err = questionError(q);
        if (err) throw new BadRequestException(`Question ${i + 1}: ${err}`);
      });
      if (exam.questionsPerAttempt > exam.questions.length) {
        throw new BadRequestException(
          `Each student should get ${exam.questionsPerAttempt} questions, but the exam only has ${exam.questions.length}`,
        );
      }
    }
    exam.isPublished = publish;
    await exam.save();
    return { data: { exam } };
  }

  /**
   * Loads an exam the user may edit (see canEditExam): its instructor, the owner of
   * its school, or an admin. Results, proctoring and offline sessions use it too.
   */
  async getEditable(id: string, user: JwtUser): Promise<ExamDocument> {
    return (await this.loadEditable(id, user)).exam;
  }

  private async loadEditable(id: string, user: JwtUser) {
    const loaded = await this.load(id, user);
    if (!canEditExam(user, loaded.exam, loaded.membership)) {
      throw new ForbiddenException('You can only edit your own exams');
    }
    return loaded;
  }

  private async load(id: string, user: JwtUser) {
    const [exam, membership] = await Promise.all([
      this.exams.findById(id),
      user.role === Role.Admin ? null : this.access.membership(user.sub),
    ]);
    if (!exam) throw new NotFoundException('Exam not found');
    return { exam, membership };
  }

  /** The school a new exam belongs to: the member's school unless they chose personal. */
  private schoolFor(owner: ExamOwner | undefined, m: Membership | null, user: JwtUser) {
    if (owner === 'personal') return null;
    if (!m) {
      if (owner === 'school' && user.role !== Role.Admin) {
        throw new BadRequestException('You are not a member of a school');
      }
      return null;
    }
    return m.school;
  }

  /** Rules spanning several fields, checked after the update is applied. */
  private assertSettings(exam: ExamDocument) {
    if (exam.showOnProfile && !exam.school) {
      throw new BadRequestException('Only school exams can be shown on the school page');
    }
    if (exam.startsAt && exam.endsAt && exam.endsAt <= exam.startsAt) {
      throw new BadRequestException('The end date must be after the start date');
    }
    if (exam.showAnswers === 'after_end' && !exam.endsAt) {
      throw new BadRequestException(
        'Set an end date to show answers after the exam ends',
      );
    }
  }

  private async assertCategory(id: string) {
    if (!(await this.categories.exists({ _id: id }))) {
      throw new BadRequestException('Category does not exist');
    }
  }
}
