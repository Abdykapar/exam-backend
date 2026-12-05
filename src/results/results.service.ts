import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Attempt, AttemptStatus } from '../attempts/schemas/attempt.schema.js';
import { grade } from '../attempts/grading.js';
import { ExamsService } from '../exams/exams.service.js';
import type { QuestionType } from '../exams/schemas/question.schema.js';
import type { JwtUser } from '../common/types.js';
import { buildResultsXlsx } from './results-xlsx.js';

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

type PopulatedUser = {
  firstName?: string;
  lastName?: string;
  email?: string;
  isGuest?: boolean;
} | null;

@Injectable()
export class ResultsService {
  constructor(
    @InjectModel(Attempt.name) private attempts: Model<Attempt>,
    private exams: ExamsService,
  ) {}

  /**
   * Every attempt at an exam, with a mark per question. Questions are matched by id,
   * so shuffled attempts line up with the exam's order.
   */
  async results(examId: string, user: JwtUser): Promise<ExamResults> {
    const exam = await this.exams.getEditable(examId, user);
    const attempts = await this.attempts
      .find({ exam: exam._id })
      .populate('user', 'firstName lastName email isGuest')
      .sort({ startedAt: 1 })
      .lean();

    const questions: ResultQuestion[] = exam.questions.map((q) => ({
      _id: String(q._id),
      text: q.text,
      type: q.type,
      options: q.options,
      correctIndex: q.correctIndex,
      correctIndexes: q.correctIndexes,
      points: q.points,
    }));

    const attemptsSoFar = new Map<string, number>();
    const rows = attempts.map((a): ResultRow => {
      const u = a.user as unknown as PopulatedUser;
      const userKey = String((a.user as unknown as { _id?: Types.ObjectId })?._id ?? a.user);
      const attemptNumber = (attemptsSoFar.get(userKey) ?? 0) + 1;
      attemptsSoFar.set(userKey, attemptNumber);

      let marks: Mark[] = [];
      if (a.status !== AttemptStatus.InProgress) {
        const { review } = grade(a.questions, a.answers, a.passingScore);
        const byId = new Map<string, Mark>(
          a.questions.map((q, i) => {
            const r = review[i];
            const blank = r.selectedIndex == null && !r.selectedIndexes.length;
            return [String(q._id), r.isCorrect ? 'correct' : blank ? 'blank' : 'wrong'];
          }),
        );
        marks = questions.map((q) => byId.get(q._id) ?? null);
      }

      return {
        attemptId: String(a._id),
        attemptNumber,
        student: {
          name: u ? `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() : 'Deleted user',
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
    });

    return {
      exam: { _id: exam.id, title: exam.title, passingScore: exam.passingScore },
      questions,
      rows,
    };
  }

  /** tzOffset: the browser's Date#getTimezoneOffset(), so times match the teacher's clock. */
  async xlsx(examId: string, user: JwtUser, tzOffset = 0) {
    const results = await this.results(examId, user);
    const buffer = await buildResultsXlsx(results, tzOffset);
    const base = results.exam.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'exam';
    return { buffer, filename: `${base}-results.xlsx` };
  }
}
