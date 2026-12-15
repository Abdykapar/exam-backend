import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  Question,
  QuestionSchema,
} from '../../exams/schemas/question.schema.js';
import {
  ExamProctoring,
  ExamProctoringSchema,
} from '../../exams/schemas/exam.schema.js';

@Schema({ _id: false })
export class AttemptAnswer {
  @Prop({ required: true }) questionIndex: number; // index in attempt.questions
  @Prop({ type: Number, default: null }) selectedIndex: number | null;
  @Prop({ type: [Number], default: [] }) selectedIndexes: number[];
  @Prop({ default: false }) isFlagged: boolean;
}
export const AttemptAnswerSchema = SchemaFactory.createForClass(AttemptAnswer);

export enum AttemptStatus {
  InProgress = 'in_progress',
  Submitted = 'submitted',
  TimedOut = 'timed_out',
  AutoSubmitted = 'auto_submitted', // too many proctoring violations
}

@Schema({ timestamps: true })
export class Attempt {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  })
  user: Types.ObjectId;
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Exam',
    required: true,
    index: true,
  })
  exam: Types.ObjectId;

  // Snapshot, taken at start
  @Prop({ required: true }) examTitle: string;
  @Prop() examEmoji: string;
  @Prop({ required: true }) passingScore: number;
  @Prop({ required: true }) duration: number;
  @Prop({ type: [QuestionSchema], default: [] }) questions: Question[];
  @Prop({ type: ExamProctoringSchema, default: () => ({}) })
  proctoring: ExamProctoring;

  // Progress
  @Prop({ type: [AttemptAnswerSchema], default: [] }) answers: AttemptAnswer[];
  /** The client's number for the stored answers; an older save never replaces a newer one. */
  @Prop() answersRev?: number;
  @Prop({
    type: String,
    enum: AttemptStatus,
    default: AttemptStatus.InProgress,
    index: true,
  })
  status: AttemptStatus;
  @Prop({ required: true }) startedAt: Date;
  /** Per-question timing: students see one question at a time and can't go back. */
  @Prop({ default: false }) perQuestionTiming: boolean;
  @Prop({ default: 0 }) currentQuestion: number;
  @Prop() questionStartedAt?: Date;
  @Prop({ required: true }) expiresAt: Date;
  /** The exam's end date at start: the attempt can't run past it. */
  @Prop({ type: Date, default: null }) closesAt?: Date | null;
  @Prop() submittedAt?: Date;

  // Proctoring (counted on the server, never trusted from the client)
  @Prop({ default: 0 }) violationCount: number;
  @Prop() lastHeartbeatAt?: Date;

  // Result
  @Prop({ default: 0 }) score: number;
  @Prop({ default: 0 }) correctCount: number;
  @Prop({ default: 0 }) totalQuestions: number;
  @Prop({ default: false }) passed: boolean;
  @Prop({ default: 0 }) timeTakenSeconds: number;
}

export type AttemptDocument = HydratedDocument<Attempt>;
export const AttemptSchema = SchemaFactory.createForClass(Attempt);
