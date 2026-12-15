import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { Question, QuestionSchema } from './question.schema.js';
import { newExamCode } from '../exam-code.js';
import { forgetExam } from '../exam-cache.js';

export const DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'] as const;

/** When students may see the correct answers to a finished attempt. */
export const SHOW_ANSWERS = ['never', 'after_submit', 'after_end'] as const;
export type ShowAnswers = (typeof SHOW_ANSWERS)[number];

/** Anti-cheating settings for online attempts. Off by default so existing exams are unaffected. */
@Schema({ _id: false })
export class ExamProctoring {
  @Prop({ default: false }) enabled: boolean;
  @Prop({ default: 3, min: 1, max: 20 }) maxViolations: number;
  @Prop({ default: true }) requireFullscreen: boolean;
}
export const ExamProctoringSchema = SchemaFactory.createForClass(ExamProctoring);

@Schema({ timestamps: true })
export class Exam {
  @Prop({ required: true, trim: true }) title: string;
  /** Short code students type to find the exam (see exam-code.ts). Set on first save. */
  @Prop({ type: String, unique: true, sparse: true }) code?: string;
  @Prop({ default: '' }) description: string;
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Category',
    required: true,
    index: true,
  })
  category: Types.ObjectId;
  @Prop({ type: String, enum: DIFFICULTIES, default: 'Beginner' })
  difficulty: string;
  @Prop({ required: true }) duration: number; // minutes; derived from question times when perQuestionTiming
  /** Each question gets its own countdown; students can't go back. */
  @Prop({ default: false }) perQuestionTiming: boolean;
  /** Non-empty = link-only exam: hidden from the catalog, joined with this password. */
  @Prop({ default: '' }) accessPassword: string;
  @Prop({ default: 70 }) passingScore: number; // percent
  @Prop({ type: [QuestionSchema], default: [] })
  questions: Types.DocumentArray<Question>;
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  })
  instructor: Types.ObjectId;
  /**
   * Set when the exam belongs to a school rather than to the instructor personally.
   * The exam stays with the school if the instructor leaves.
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', default: null, index: true })
  school: Types.ObjectId | null;
  /** List it on the school's public page (only when published and the school is active). */
  @Prop({ default: false }) showOnProfile: boolean;
  @Prop({ default: '📝' }) emoji: string;
  @Prop({ type: [String], default: [] }) tags: string[];
  @Prop({ default: false }) shuffleQuestions: boolean;
  @Prop({ default: false }) shuffleOptions: boolean;
  /** Question bank: each attempt gets this many questions picked at random. 0 = all. */
  @Prop({ default: 0, min: 0 }) questionsPerAttempt: number;
  @Prop({ default: 0 }) maxAttempts: number; // 0 = unlimited
  /** Optional availability window. Attempts can't start outside it and are cut off at endsAt. */
  @Prop({ type: Date, default: null }) startsAt: Date | null;
  @Prop({ type: Date, default: null }) endsAt: Date | null;
  /** Read live (not snapshotted), so teachers can release scores/answers later. */
  @Prop({ default: true }) showScore: boolean;
  @Prop({ type: String, enum: SHOW_ANSWERS, default: 'after_submit' })
  showAnswers: ShowAnswers;
  @Prop({ type: ExamProctoringSchema, default: () => ({}) })
  proctoring: ExamProctoring;
  @Prop({ default: false, index: true }) isPublished: boolean;
  @Prop({ default: 0 }) enrolledCount: number;
  @Prop({ default: 0 }) rating: number;
}

/** Exams listed in the public catalog. Password-protected exams are link-only. */
export const CATALOG_FILTER = {
  isPublished: true,
  accessPassword: { $in: ['', null] },
};

/** How many questions one attempt gets: the per-attempt limit, capped at the pool size. */
export function attemptQuestionCount(
  exam: { questionsPerAttempt?: number },
  poolSize: number,
) {
  const n = exam.questionsPerAttempt ?? 0;
  return n > 0 ? Math.min(n, poolSize) : poolSize;
}

/** Total of the question times, rounded up to whole minutes (at least 1). */
export function perQuestionDuration(questions: { timeLimit?: number }[]) {
  const seconds = questions.reduce((s, q) => s + (q.timeLimit ?? 60), 0);
  return Math.max(1, Math.ceil(seconds / 60));
}

/** Why the exam can't be started now, or null when it is open. */
export function windowError(
  exam: Pick<Exam, 'startsAt' | 'endsAt'>,
  now = Date.now(),
): string | null {
  if (exam.startsAt && now < exam.startsAt.getTime()) {
    return 'This exam has not opened yet';
  }
  if (exam.endsAt && now >= exam.endsAt.getTime()) {
    return 'This exam has closed';
  }
  return null;
}

/** What a student may see of their finished attempt. */
export function resultVisibility(
  exam: Pick<Exam, 'showScore' | 'showAnswers' | 'endsAt'> | null,
  now = Date.now(),
) {
  if (!exam) return { score: true, answers: true, answersFrom: null };
  const mode = exam.showAnswers ?? 'after_submit';
  const endsAt = exam.endsAt ?? null;
  return {
    score: exam.showScore ?? true,
    answers:
      mode === 'after_submit' ||
      (mode === 'after_end' && !!endsAt && now >= endsAt.getTime()),
    /** Set while answers are waiting for the end date. */
    answersFrom:
      mode === 'after_end' && endsAt && now < endsAt.getTime() ? endsAt : null,
  };
}
export type ResultVisibility = ReturnType<typeof resultVisibility>;

export type ExamDocument = HydratedDocument<Exam>;
export const ExamSchema = SchemaFactory.createForClass(Exam);

// Keep the stored duration (shown on the exam page) equal to the sum of question times
ExamSchema.pre('validate', function () {
  if (this.perQuestionTiming) {
    // With a question bank, show the longest an attempt can take: its N slowest questions
    const count = attemptQuestionCount(this, this.questions.length);
    const slowest = [...this.questions]
      .sort((a, b) => (b.timeLimit ?? 60) - (a.timeLimit ?? 60))
      .slice(0, count);
    this.duration = perQuestionDuration(slowest);
  }
  this.accessPassword = (this.accessPassword ?? '').trim();
  if (!this.code) this.code = newExamCode();
});

// Edits go through documents: drop cached copies so they show at once (see exam-cache.ts)
ExamSchema.post('save', function () {
  forgetExam(String(this._id));
});
ExamSchema.post('deleteOne', { document: true, query: false }, function () {
  forgetExam(String(this._id));
});
