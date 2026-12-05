import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Attempt, AttemptStatus } from '../attempts/schemas/attempt.schema.js';

type PopulatedExam = {
  _id: Types.ObjectId;
  category?: { name: string };
  showScore?: boolean;
} | null;

@Injectable()
export class DashboardService {
  constructor(@InjectModel(Attempt.name) private attempts: Model<Attempt>) {}

  async get(userId: string) {
    const done = await this.attempts
      .find({ user: userId, status: { $ne: AttemptStatus.InProgress } })
      .select('-questions -answers')
      .sort({ submittedAt: -1 })
      .populate({
        path: 'exam',
        select: 'category showScore',
        populate: { path: 'category', select: 'name' },
      })
      .lean();

    // Exams that hide scores don't count towards score stats
    const scoreShown = (a: (typeof done)[number]) =>
      (a.exam as unknown as PopulatedExam)?.showScore !== false;
    const graded = done.filter(scoreShown);
    const scores = graded.map((a) => a.score);
    const stats = {
      examsTaken: done.length,
      avgScore: scores.length
        ? Math.round(scores.reduce((s, x) => s + x, 0) / scores.length)
        : 0,
      certificates: graded.filter((a) => a.passed).length,
      studyHours:
        Math.round(
          (done.reduce((s, a) => s + a.timeTakenSeconds, 0) / 3600) * 10,
        ) / 10,
    };
    const recentAttempts = done.slice(0, 5).map((a) => {
      const exam = a.exam as unknown as PopulatedExam;
      return {
        _id: a._id,
        exam: exam?._id ?? null,
        examTitle: a.examTitle,
        emoji: a.examEmoji,
        category: exam?.category?.name ?? '',
        ...(scoreShown(a)
          ? { score: a.score, passed: a.passed }
          : { scoreHidden: true }),
        submittedAt: a.submittedAt,
        timeTakenSeconds: a.timeTakenSeconds,
      };
    });
    const scoreHistory = scores.slice(0, 10).reverse();
    return { data: { stats, recentAttempts, scoreHistory } };
  }
}
