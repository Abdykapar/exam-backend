import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Model, Types, type QueryFilter } from 'mongoose';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Attempt,
  AttemptDocument,
  AttemptStatus,
} from './schemas/attempt.schema.js';
import {
  Exam,
  perQuestionDuration,
  resultVisibility,
  windowError,
} from '../exams/schemas/exam.schema.js';
import type { Question } from '../exams/schemas/question.schema.js';
import { Role, User } from '../users/schemas/user.schema.js';
import {
  JoinExamDto,
  NextQuestionDto,
  SaveAnswersDto,
  SubmitAttemptDto,
} from './dto/answers.dto.js';
import {
  buildSnapshot,
  finishedFields,
  GRACE_MS,
  sanitizeAnswers,
} from './grading.js';
import {
  allQuestionsDone,
  catchUp,
  mergeCurrentAnswer,
  startQuestion,
} from './question-timer.js';
import {
  toResultView,
  toTakingView,
  withoutScore,
} from './attempt.mapper.js';
import { capAtClose } from './question-timer.js';
import {
  ProctoringService,
  type ClientInfo,
} from '../proctoring/proctoring.service.js';
import type { JwtUser } from '../common/types.js';
import { createExamCache } from '../exams/exam-cache.js';

/** A published exam as read for joining and starting. Shared between requests: don't modify. */
type PublishedExam = Omit<Exam, 'questions'> & { _id: Types.ObjectId; questions: Question[] };
const publishedExams = createExamCache<PublishedExam | null>();

/** Guest sessions only need to last through one exam. */
const GUEST_TOKEN_TTL_S = 24 * 60 * 60;

const sha = (s: string) => createHash('sha256').update(s).digest();
const passwordMatches = (given: string | undefined, expected: string) =>
  given != null && timingSafeEqual(sha(given.trim()), sha(expected));

const normName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
export const guestKey = (examId: string, firstName: string, lastName: string) =>
  `${examId}:${normName(firstName)}|${normName(lastName)}`;

@Injectable()
export class AttemptsService {
  constructor(
    @InjectModel(Attempt.name) private attempts: Model<Attempt>,
    @InjectModel(Exam.name) private exams: Model<Exam>,
    @InjectModel(User.name) private users: Model<User>,
    private jwt: JwtService,
    private proctoring: ProctoringService,
  ) {}

  /** Guests: check the exam password and get a session limited to this exam. */
  async join(examId: string, dto: JoinExamDto) {
    const exam = await this.getPublished(examId);
    if (!exam.accessPassword) {
      throw new BadRequestException('This exam does not use a password');
    }
    if (!passwordMatches(dto.password, exam.accessPassword)) {
      throw new ForbiddenException('Incorrect exam password');
    }
    const closed = windowError(exam);
    if (closed) throw new ForbiddenException(closed);
    const user = await this.findOrCreateGuest(exam, dto);
    const token = await this.jwt.signAsync(
      { sub: user.id, role: user.role, exam: String(exam._id) },
      { expiresIn: GUEST_TOKEN_TTL_S },
    );
    return { token, data: { user } };
  }

  /**
   * The same name on the same exam is the same guest, so a student can't get
   * around the attempt limit by joining again. They also get back to an
   * unfinished attempt after losing their session.
   */
  private async findOrCreateGuest(exam: PublishedExam, dto: JoinExamDto) {
    const key = guestKey(String(exam._id), dto.firstName, dto.lastName);
    let user = await this.users.findOne({ guestKey: key });
    if (!user) {
      try {
        user = await this.users.create({
          firstName: dto.firstName.trim(),
          lastName: dto.lastName.trim(),
          // Email is unique and required; guests get a placeholder that can't receive mail or log in
          email: `guest-${new Types.ObjectId().toString()}@guest.invalid`,
          role: Role.Student,
          isGuest: true,
          guestKey: key,
        });
      } catch (err) {
        // Two joins with the same name at once: use the one that won
        if ((err as { code?: number }).code !== 11000) throw err;
        user = await this.users.findOne({ guestKey: key });
        if (!user) throw err;
      }
    }
    if (exam.maxAttempts > 0) {
      const [used, open] = await Promise.all([
        this.attempts.countDocuments({ user: user._id, exam: exam._id }),
        this.attempts.exists({
          user: user._id,
          exam: exam._id,
          status: AttemptStatus.InProgress,
        }),
      ]);
      if (!open && used >= exam.maxAttempts) {
        throw new ForbiddenException(
          'Someone with this name has already taken this exam',
        );
      }
    }
    return user;
  }

  async start(examId: string, user: JwtUser, password?: string) {
    const userId = user.sub;
    if (user.exam && user.exam !== examId) {
      throw new ForbiddenException('Your guest access is for a different exam');
    }
    const exam = await this.getPublished(examId);

    // Resume an unfinished attempt instead of creating a new one
    let attempt = await this.attempts.findOne({
      user: userId,
      exam: examId,
      status: AttemptStatus.InProgress,
    });
    if (attempt && (await this.refresh(attempt))) attempt = null;

    if (!attempt) {
      this.assertCanEnter(exam, user, password);
      const closed = windowError(exam);
      if (closed) throw new ForbiddenException(closed);
      const previous = await this.attempts.countDocuments({
        user: userId,
        exam: examId,
      });
      if (exam.maxAttempts > 0 && previous >= exam.maxAttempts) {
        throw new ForbiddenException('You have used all attempts for this exam');
      }
      const questions = buildSnapshot(
        exam.questions,
        exam,
      );
      // With a question bank, per-question time depends on which questions were picked
      const duration = exam.perQuestionTiming
        ? perQuestionDuration(questions)
        : exam.duration;
      const now = new Date();
      attempt = new this.attempts({
        user: userId,
        exam: exam._id,
        examTitle: exam.title,
        examEmoji: exam.emoji,
        passingScore: exam.passingScore,
        duration,
        questions,
        totalQuestions: questions.length,
        startedAt: now,
        expiresAt: capAtClose(
          now.getTime() + duration * 60_000,
          exam.endsAt,
        ),
        closesAt: exam.endsAt,
        // Snapshot, so editing the exam mid-attempt can't change the rules
        proctoring: exam.proctoring,
        perQuestionTiming: exam.perQuestionTiming,
        lastHeartbeatAt: now,
      });
      if (attempt.perQuestionTiming) startQuestion(attempt, 0, now);
      await attempt.save();
      if (previous === 0) {
        await this.exams.updateOne(
          { _id: exam._id },
          { $inc: { enrolledCount: 1 } },
        );
      }
    }
    return { data: toTakingView(attempt) };
  }

  async saveAnswers(
    id: string,
    userId: string,
    dto: SaveAnswersDto,
    client: ClientInfo = {},
  ) {
    let attempt = await this.getOwn(id, userId);
    await this.assertOpen(attempt);
    const answers = this.acceptAnswers(attempt, dto);
    const where = attempt.perQuestionTiming ? { currentQuestion: attempt.currentQuestion } : {};
    if (!(await this.writeAnswers(attempt, answers, dto.rev, where))) {
      // Another request got there first: it finished the attempt, moved to the
      // next question, or saved newer answers (then this save is simply dropped)
      attempt = await this.getOwn(id, userId);
      if (attempt.status !== AttemptStatus.InProgress) {
        throw new ConflictException('This attempt is already submitted');
      }
    }
    // After saving, so an auto-submit triggered here grades these answers
    const proctoring = await this.proctoring.checkHeartbeatGap(attempt, client);
    return {
      data: {
        savedAt: new Date(),
        currentQuestion: attempt.currentQuestion,
        ...(proctoring && { proctoring }),
      },
    };
  }

  /**
   * Per-question timing: saves the answer to question `index` and moves on.
   * If the server already moved past it (time ran out), the answer is ignored
   * and the current state is returned so the client can catch up.
   */
  async next(
    id: string,
    userId: string,
    dto: NextQuestionDto,
    client: ClientInfo = {},
  ) {
    let attempt = await this.getOwn(id, userId);
    if (!attempt.perQuestionTiming) {
      throw new BadRequestException('This exam does not use per-question timing');
    }
    if (attempt.status !== AttemptStatus.InProgress) {
      return { data: await this.resultView(attempt) };
    }
    const ended = await this.refresh(attempt);
    if (ended) return { data: await this.resultView(ended) };
    if (dto.index === attempt.currentQuestion) {
      const answers = this.acceptAnswers(attempt, dto);
      const from = attempt.currentQuestion;
      startQuestion(attempt, from + 1, new Date());
      // Only from the question it was read at: a double click moves on once
      const timer = this.timerFields(attempt);
      if (!(await this.writeAnswers(attempt, answers, undefined, { currentQuestion: from }, timer))) {
        attempt = await this.getOwn(id, userId);
        if (attempt.status !== AttemptStatus.InProgress) {
          return { data: await this.resultView(attempt) };
        }
      }
    }
    const gap = await this.proctoring.checkHeartbeatGap(attempt, client);
    if (gap && gap.status !== AttemptStatus.InProgress) {
      return { data: await this.resultView(await this.getOwn(id, userId)) };
    }
    if (allQuestionsDone(attempt)) {
      return { data: await this.resultView(await this.finish(attempt, false)) };
    }
    return { data: toTakingView(attempt) };
  }

  async submit(
    id: string,
    userId: string,
    dto: SubmitAttemptDto,
    client: ClientInfo = {},
  ) {
    const attempt = await this.getOwn(id, userId);
    if (attempt.status !== AttemptStatus.InProgress) {
      return { data: await this.resultView(attempt) }; // idempotent
    }
    const ended = await this.refresh(attempt);
    if (ended) return { data: await this.resultView(ended) };
    const late = this.isExpired(attempt);
    // Late submissions are graded from the last autosave. If this write loses to
    // another request, finish() below grades whatever is stored.
    if (!late) {
      const answers = this.acceptAnswers(attempt, dto);
      const where = attempt.perQuestionTiming ? { currentQuestion: attempt.currentQuestion } : {};
      await this.writeAnswers(attempt, answers, dto.rev, where);
    }
    // Log a final unexplained gap for the teacher; it may also hit the limit
    const gap = await this.proctoring.checkHeartbeatGap(attempt, client);
    if (gap && gap.status !== AttemptStatus.InProgress) {
      return { data: await this.resultView(await this.getOwn(id, userId)) };
    }
    return { data: await this.resultView(await this.finish(attempt, late || !!dto.timedOut)) };
  }

  async findOne(id: string, userId: string) {
    const attempt = await this.getOwn(id, userId);
    if (attempt.status !== AttemptStatus.InProgress) {
      return { data: await this.resultView(attempt) };
    }
    const ended = await this.refresh(attempt);
    return { data: ended ? await this.resultView(ended) : toTakingView(attempt) };
  }

  async listMine(userId: string) {
    const attempts = await this.attempts
      .find({ user: userId })
      .select('-questions -answers')
      .sort({ createdAt: -1 })
      .lean();
    const hidden = new Set(
      (
        await this.exams
          .find({ _id: { $in: [...new Set(attempts.map((a) => a.exam))] } })
          .select('showScore')
          .lean()
      )
        .filter((e) => e.showScore === false)
        .map((e) => String(e._id)),
    );
    return {
      data: {
        attempts: attempts.map((a) =>
          hidden.has(String(a.exam)) ? withoutScore(a) : a,
        ),
      },
    };
  }

  /** The result view, with what the exam's current settings let the student see. */
  private async resultView(attempt: AttemptDocument) {
    const exam = await this.exams
      .findById(attempt.exam)
      .select('showScore showAnswers startsAt endsAt maxAttempts isPublished')
      .lean();
    let retakeAllowed = !!exam?.isPublished && !windowError(exam);
    if (retakeAllowed && exam!.maxAttempts > 0) {
      const used = await this.attempts.countDocuments({
        user: attempt.user,
        exam: attempt.exam,
      });
      retakeAllowed = used < exam!.maxAttempts;
    }
    return toResultView(attempt, resultVisibility(exam), retakeAllowed);
  }

  /**
   * Applies the clock to an in-progress attempt: skips questions whose time ran
   * out and finishes the attempt once time is up. Returns the finished attempt,
   * or null while it is still open.
   */
  private async refresh(attempt: AttemptDocument): Promise<AttemptDocument | null> {
    const from = attempt.currentQuestion;
    const moved = catchUp(attempt);
    if (allQuestionsDone(attempt) || this.isExpired(attempt)) {
      return this.finish(attempt, true);
    }
    if (moved) {
      // The same clock gives the same result, so losing this race changes nothing
      await this.attempts.updateOne(
        { _id: attempt._id, status: AttemptStatus.InProgress, currentQuestion: from },
        { $set: this.timerFields(attempt) },
      );
    }
    return null;
  }

  /**
   * Stores answers in one conditional update instead of read-modify-save, so
   * requests that overlap can't fail on each other. Writes only while the attempt
   * is open and matches `where`, and never over answers from a later client save.
   * Bumps the version so a finish() running at the same time regrades.
   * Returns false when nothing was written.
   */
  private async writeAnswers(
    attempt: AttemptDocument,
    answers: Attempt['answers'],
    rev: number | undefined,
    where: QueryFilter<Attempt> = {},
    set: Partial<Attempt> = {},
  ) {
    const res = await this.attempts.updateOne(
      {
        _id: attempt._id,
        status: AttemptStatus.InProgress,
        ...where,
        ...(rev != null && { $or: [{ answersRev: null }, { answersRev: { $lt: rev } }] }),
      },
      {
        $set: { ...set, answers, ...(rev != null && { answersRev: rev }) },
        $inc: { __v: 1 },
      },
    );
    if (!res.matchedCount) return false;
    attempt.answers = answers;
    attempt.set('__v', (attempt.__v ?? 0) + 1);
    return true;
  }

  private timerFields(a: AttemptDocument): Partial<Attempt> {
    return a.perQuestionTiming
      ? { currentQuestion: a.currentQuestion, questionStartedAt: a.questionStartedAt, expiresAt: a.expiresAt }
      : {};
  }

  private async assertOpen(attempt: AttemptDocument) {
    if (attempt.status !== AttemptStatus.InProgress || (await this.refresh(attempt))) {
      throw new ConflictException('This attempt is already submitted');
    }
  }

  private acceptAnswers(attempt: AttemptDocument, dto: SaveAnswersDto) {
    const incoming = sanitizeAnswers(dto.answers, attempt.questions);
    return attempt.perQuestionTiming
      ? mergeCurrentAnswer(attempt.answers, incoming, attempt.currentQuestion)
      : incoming;
  }

  /** Password-protected exams: guests got in via join; others need the password, except the exam's owner and admins. */
  private assertCanEnter(exam: PublishedExam, user: JwtUser, password?: string) {
    if (!exam.accessPassword) return;
    if (user.exam === String(exam._id)) return;
    if (user.role === Role.Admin || exam.instructor.equals(user.sub)) return;
    if (!passwordMatches(password, exam.accessPassword)) {
      throw new ForbiddenException(
        password ? 'Incorrect exam password' : 'This exam requires a password',
      );
    }
  }

  private async getPublished(examId: string) {
    const exam = await publishedExams.get(examId, () =>
      this.exams.findOne({ _id: examId, isPublished: true }).lean<PublishedExam>().exec(),
    );
    if (!exam) throw new NotFoundException('Exam not found');
    return exam;
  }

  /**
   * Grades and closes the attempt, only if its answers are still the ones graded
   * (same version). If a save landed meanwhile it regrades from the stored answers;
   * if another request already finished it, that result stands and is returned.
   */
  private async finish(attempt: AttemptDocument, timedOut: boolean): Promise<AttemptDocument> {
    const status = timedOut ? AttemptStatus.TimedOut : AttemptStatus.Submitted;
    for (let i = 0; i < 5; i++) {
      catchUp(attempt);
      const done = await this.attempts.findOneAndUpdate(
        { _id: attempt._id, status: AttemptStatus.InProgress, __v: attempt.__v ?? 0 },
        { $set: { ...finishedFields(attempt, status), ...this.timerFields(attempt) }, $inc: { __v: 1 } },
        { returnDocument: 'after' },
      );
      if (done) return done;
      const current = await this.attempts.findById(attempt._id);
      if (!current) throw new NotFoundException('Attempt not found');
      if (current.status !== AttemptStatus.InProgress) return current;
      attempt = current;
    }
    throw new ConflictException('The attempt is busy, please try again');
  }

  private isExpired(a: AttemptDocument) {
    return Date.now() > a.expiresAt.getTime() + GRACE_MS;
  }

  private async getOwn(id: string, userId: string) {
    const attempt = await this.attempts.findOne({ _id: id, user: userId });
    if (!attempt) throw new NotFoundException('Attempt not found');
    return attempt;
  }
}
