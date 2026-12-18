import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import { Attempt, AttemptStatus } from '../attempts/schemas/attempt.schema.js';
import { User } from '../users/schemas/user.schema.js';
import { grade } from '../attempts/grading.js';
import { ExamsService } from '../exams/exams.service.js';
import type {
  Question,
  QuestionType,
} from '../exams/schemas/question.schema.js';
import type { JwtUser } from '../common/types.js';
import { escapeRegex } from '../common/utils.js';
import { buildResultsXlsx } from './results-xlsx.js';
import type { Locale } from '../common/i18n/locale.js';

/** How a student did on one question. null: the question wasn't in that attempt (added later). */
export type Mark = 'correct' | 'wrong' | 'blank' | null;

export interface ResultQuestion {
  _id: string;
  text: string;
  type: QuestionType;
  options: string[];
  correctIndex?: number;
  correctIndexes?: number[];
  points: number;
}

export interface ResultRow {
  attemptId: string;
  /** 1 for a student's first attempt, 2 for the second… */
  attemptNumber: number;
  student: { name: string; email: string; isGuest: boolean };
  status: AttemptStatus;
  startedAt: Date;
  submittedAt?: Date;
  timeTakenSeconds: number;
  score: number;
  correctCount: number;
  totalQuestions: number;
  passed: boolean;
  violationCount: number;
  /** One per exam question, in the exam's current order. Empty while in progress. */
  marks: Mark[];
}

export interface ExamResults {
  exam: { _id: string; title: string; passingScore: number };
  questions: ResultQuestion[];
  rows: ResultRow[];
}

export interface ResultsSummary {
  exam: { _id: string; title: string; passingScore: number };
  questions: ResultQuestion[];
  /** Distinct students (by name and email) with at least one attempt. */
  students: number;
  attempts: number;
  finished: number;
  passed: number;
  /** Average score of finished attempts; null if none. */
  averageScore: number | null;
  /** Per exam question: % of finished attempts that got it right; null if none had it. */
  pctCorrect: (number | null)[];
}

export const RESULT_SORTS = ['recent', 'name', 'score'] as const;
export type ResultSort = (typeof RESULT_SORTS)[number];

export interface ResultsPageQuery {
  page?: number;
  limit?: number;
  search?: string;
  sort?: ResultSort;
}

export interface ResultsPage {
  rows: ResultRow[];
  total: number;
  page: number;
  pages: number;
}

type PopulatedUser = {
  _id?: Types.ObjectId;
  firstName?: string;
  lastName?: string;
  email?: string;
  isGuest?: boolean;
} | null;

type AttemptDoc = Omit<Attempt, 'user'> & {
  _id: Types.ObjectId;
  user: unknown;
};

const DEFAULT_LIMIT = 50;

const SORT_STAGES: Record<ResultSort, Record<string, 1 | -1>> = {
  recent: { startedAt: -1, _id: -1 },
  name: { studentName: 1, startedAt: 1, _id: 1 },
  score: { score: -1, startedAt: -1, _id: -1 },
};

const toQuestions = (exam: {
  questions: (Question & { _id: Types.ObjectId })[];
}): ResultQuestion[] =>
  exam.questions.map((q) => ({
    _id: String(q._id),
    text: q.text,
    type: q.type,
    options: q.options,
    correctIndex: q.correctIndex,
    correctIndexes: q.correctIndexes,
    points: q.points,
  }));

/** One attempt as a results row, with its marks lined up to the exam's questions. */
function toRow(
  a: AttemptDoc,
  u: PopulatedUser,
  attemptNumber: number,
  questions: ResultQuestion[],
): ResultRow {
  let marks: Mark[] = [];
  if (a.status !== AttemptStatus.InProgress) {
    const { review } = grade(a.questions, a.answers, a.passingScore);
    const byId = new Map<string, Mark>(
      a.questions.map((q, i) => {
        const r = review[i];
        const blank = r.selectedIndex == null && !r.selectedIndexes.length;
        return [
          String(q._id),
          r.isCorrect ? 'correct' : blank ? 'blank' : 'wrong',
        ];
      }),
    );
    marks = questions.map((q) => byId.get(q._id) ?? null);
  }

  return {
    attemptId: String(a._id),
    attemptNumber,
    student: {
      name: u
        ? `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim()
        : 'Deleted user',
      email: u?.isGuest ? '' : (u?.email ?? ''),
      isGuest: !!u?.isGuest,
    },
    status: a.status,
    startedAt: a.startedAt,
    submittedAt: a.submittedAt,
    timeTakenSeconds: a.timeTakenSeconds,
    score: a.score,
    correctCount: a.correctCount,
    totalQuestions: a.totalQuestions,
    passed: a.passed,
    violationCount: a.violationCount,
    marks,
  };
}

@Injectable()
export class ResultsService {
  constructor(
    @InjectModel(Attempt.name) private attempts: Model<Attempt>,
    @InjectModel(User.name) private users: Model<User>,
    private exams: ExamsService,
  ) {}

  /**
   * Every attempt at an exam, with a mark per question. Questions are matched by id,
   * so shuffled attempts line up with the exam's order. Used for the Excel export and the summary.
   */
  async results(examId: string, user: JwtUser): Promise<ExamResults> {
    const exam = await this.exams.getEditable(examId, user);
    const attempts = (await this.attempts
      .find({ exam: exam._id })
      .populate('user', 'firstName lastName email isGuest')
      .sort({ startedAt: 1, _id: 1 })
      .lean()) as unknown as AttemptDoc[];

    const questions = toQuestions(exam);
    const attemptsSoFar = new Map<string, number>();
    const rows = attempts.map((a) => {
      const u = a.user as PopulatedUser;
      const userKey = String(u?._id ?? a.user);
      const attemptNumber = (attemptsSoFar.get(userKey) ?? 0) + 1;
      attemptsSoFar.set(userKey, attemptNumber);
      return toRow(a, u, attemptNumber, questions);
    });

    return {
      exam: {
        _id: exam.id,
        title: exam.title,
        passingScore: exam.passingScore,
      },
      questions,
      rows,
    };
  }

  /** Exam-wide stats for the results header and the "% answered correctly" footer. */
  async summary(examId: string, user: JwtUser): Promise<ResultsSummary> {
    const { exam, questions, rows } = await this.results(examId, user);
    const finished = rows.filter((r) => r.status !== AttemptStatus.InProgress);
    return {
      exam,
      questions,
      students: new Set(rows.map((r) => `${r.student.name}|${r.student.email}`))
        .size,
      attempts: rows.length,
      finished: finished.length,
      passed: finished.filter((r) => r.passed).length,
      averageScore: finished.length
        ? Math.round(
            finished.reduce((s, r) => s + r.score, 0) / finished.length,
          )
        : null,
      pctCorrect: questions.map((_, qi) => {
        const marked = finished.filter((r) => r.marks[qi] != null);
        return marked.length
          ? Math.round(
              (marked.filter((r) => r.marks[qi] === 'correct').length /
                marked.length) *
                100,
            )
          : null;
      }),
    };
  }

  /** One page of attempts, searched (student name or email) and sorted in the database. */
  async page(
    examId: string,
    user: JwtUser,
    q: ResultsPageQuery,
  ): Promise<ResultsPage> {
    const exam = await this.exams.getEditable(examId, user);
    const limit = q.limit ?? DEFAULT_LIMIT;
    const search = q.search?.trim();

    const pipeline: PipelineStage[] = [
      { $match: { exam: exam._id } },
      {
        $lookup: {
          from: this.users.collection.collectionName,
          localField: 'user',
          foreignField: '_id',
          as: 'student',
        },
      },
      { $set: { student: { $arrayElemAt: ['$student', 0] } } },
      {
        $set: {
          student: {
            _id: '$student._id',
            firstName: '$student.firstName',
            lastName: '$student.lastName',
            email: '$student.email',
            isGuest: '$student.isGuest',
          },
          studentName: {
            $trim: {
              input: {
                $concat: [
                  { $ifNull: ['$student.firstName', ''] },
                  ' ',
                  { $ifNull: ['$student.lastName', ''] },
                ],
              },
            },
          },
        },
      },
    ];
    if (search) {
      const re = { $regex: escapeRegex(search), $options: 'i' };
      // Guests' emails are never shown, so they don't match either
      pipeline.push({
        $match: {
          $or: [
            { studentName: re },
            { 'student.isGuest': { $ne: true }, 'student.email': re },
          ],
        },
      });
    }

    // Count first so a page past the end can fall back to the last page
    const [{ total = 0 } = {}] = await this.attempts.aggregate<{
      total: number;
    }>([...pipeline, { $count: 'total' }]);
    const pages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(q.page ?? 1, pages);

    const docs = await this.attempts
      .aggregate<AttemptDoc & { student: PopulatedUser }>([
        ...pipeline,
        { $sort: SORT_STAGES[q.sort ?? 'recent'] },
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ])
      .collation({ locale: 'en', strength: 2 });

    // A student's attempt number counts all their attempts, not just the ones on this page
    const userIds = [...new Set(docs.map((d) => String(d.user)))].map(
      (id) => new Types.ObjectId(id),
    );
    const all = await this.attempts
      .find({ exam: exam._id, user: { $in: userIds } }, { user: 1 })
      .sort({ startedAt: 1, _id: 1 })
      .lean();
    const numberOf = new Map<string, number>();
    const perUser = new Map<string, number>();
    for (const a of all) {
      const n = (perUser.get(String(a.user)) ?? 0) + 1;
      perUser.set(String(a.user), n);
      numberOf.set(String(a._id), n);
    }

    const questions = toQuestions(exam);
    return {
      rows: docs.map((d) =>
        toRow(
          d,
          d.student?._id ? d.student : null,
          numberOf.get(String(d._id)) ?? 1,
          questions,
        ),
      ),
      total,
      page,
      pages,
    };
  }

  /** tzOffset: the browser's Date#getTimezoneOffset(), so times match the teacher's clock. */
  async xlsx(examId: string, user: JwtUser, tzOffset = 0, locale: Locale = 'en') {
    const results = await this.results(examId, user);
    const buffer = await buildResultsXlsx(results, tzOffset, locale);
    const base =
      results.exam.title
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-|-$/g, '') || 'exam';
    return { buffer, filename: `${base}-results.xlsx` };
  }
}
