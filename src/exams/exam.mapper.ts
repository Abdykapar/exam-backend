import { attemptQuestionCount } from './schemas/exam.schema.js';

/**
 * Public view: no questions (students get them via /start) and no password,
 * only whether one is required. questionCount is what one attempt gets;
 * poolSize is how many questions the exam has.
 */
export function toPublicExam<
  T extends {
    questions: unknown[];
    accessPassword?: string;
    questionsPerAttempt?: number;
  },
>(exam: T) {
  const { questions, accessPassword, ...rest } = exam;
  return {
    ...rest,
    questionCount: attemptQuestionCount(exam, questions.length),
    poolSize: questions.length,
    requiresPassword: !!accessPassword,
  };
}
