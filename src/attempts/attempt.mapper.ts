import type { AttemptDocument } from './schemas/attempt.schema.js';
import { grade } from './grading.js';
import { questionDeadline } from './question-timer.js';
import type { ResultVisibility } from '../exams/schemas/exam.schema.js';

/**
 * What a student sees while taking the exam: no answers, no explanations.
 * With per-question timing, questions after the current one are blanked so
 * they can't be read ahead of time.
 */
export function toTakingView(a: AttemptDocument) {
  const hidden = (index: number) =>
    a.perQuestionTiming && index > a.currentQuestion;
  return {
    attempt: {
      _id: a._id,
      exam: a.exam,
      status: a.status,
      startedAt: a.startedAt,
      expiresAt: a.expiresAt,
      answers: a.answers,
      totalQuestions: a.totalQuestions,
      proctoring: a.proctoring,
      violationCount: a.violationCount,
      perQuestionTiming: a.perQuestionTiming,
      currentQuestion: a.currentQuestion,
      questionDeadline: questionDeadline(a),
    },
    exam: {
      _id: a.exam,
      title: a.examTitle,
      emoji: a.examEmoji,
      duration: a.duration,
      passingScore: a.passingScore,
      questions: a.questions.map((q, index) => ({
        _id: q._id,
        index,
        type: q.type,
        text: hidden(index) ? '' : q.text,
        options: hidden(index) ? [] : q.options,
        points: q.points,
        timeLimit: q.timeLimit ?? 60,
      })),
    },
    serverNow: new Date(), // lets the client correct for clock skew
  };
}

/** Everything visible: for callers that don't apply exam settings. */
const ALL_VISIBLE: ResultVisibility = { score: true, answers: true, answersFrom: null };

/**
 * A finished attempt as its student sees it. The exam's settings may hide the
 * score (and pass/fail), and the correct answers: then the review only lists
 * the student's own choices.
 */
export function toResultView(
  a: AttemptDocument,
  visibility: ResultVisibility = ALL_VISIBLE,
  retakeAllowed = true,
) {
  const { review } = grade(a.questions, a.answers, a.passingScore);
  const {
    questions: _q,
    answers: _a,
    score,
    correctCount,
    passed,
    certificateIssued,
    ...rest
  } = a.toObject();
  return {
    attempt: visibility.score
      ? { ...rest, score, correctCount, passed, certificateIssued }
      : rest,
    exam: {
      _id: a.exam,
      title: a.examTitle,
      emoji: a.examEmoji,
      passingScore: a.passingScore,
      retakeAllowed,
    },
    visibility,
    review: visibility.answers
      ? review
      : review.map(
          ({
            correctIndex: _ci,
            correctIndexes: _cis,
            explanation: _e,
            isCorrect: _ic,
            ...own
          }) => own,
        ),
  };
}

/** For attempt lists: drops the result when the exam hides scores. */
export function withoutScore<
  T extends {
    score?: number;
    correctCount?: number;
    passed?: boolean;
    certificateIssued?: boolean;
  },
>(a: T) {
  const {
    score: _s,
    correctCount: _c,
    passed: _p,
    certificateIssued: _ci,
    ...rest
  } = a;
  return { ...rest, scoreHidden: true as const };
}
