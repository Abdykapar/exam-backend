import { Types } from 'mongoose';
import { Question, QuestionType } from '../exams/schemas/question.schema.js';
import {
  buildSnapshot,
  grade,
  isAnswerCorrect,
  pickQuestions,
  sanitizeAnswers,
} from './grading.js';

const q = (over: Partial<Question>): Question => ({
  _id: new Types.ObjectId(),
  type: QuestionType.Single,
  text: 'Q',
  options: ['a', 'b', 'c', 'd'],
  points: 1,
  ...over,
});

const answer = (questionIndex: number, over = {}) => ({
  questionIndex,
  selectedIndex: null,
  selectedIndexes: [],
  isFlagged: false,
  ...over,
});

describe('isAnswerCorrect', () => {
  it('handles single-answer questions', () => {
    const single = q({ correctIndex: 2 });
    expect(isAnswerCorrect(single, answer(0, { selectedIndex: 2 }))).toBe(true);
    expect(isAnswerCorrect(single, answer(0, { selectedIndex: 1 }))).toBe(false);
    expect(isAnswerCorrect(single, answer(0))).toBe(false);
    expect(isAnswerCorrect(single, undefined)).toBe(false);
  });

  it('requires the exact set for multiple-answer questions', () => {
    const multi = q({ type: QuestionType.Multiple, correctIndexes: [0, 2] });
    expect(isAnswerCorrect(multi, answer(0, { selectedIndexes: [2, 0] }))).toBe(true);
    expect(isAnswerCorrect(multi, answer(0, { selectedIndexes: [0] }))).toBe(false);
    expect(isAnswerCorrect(multi, answer(0, { selectedIndexes: [0, 1, 2] }))).toBe(false);
  });
});

describe('grade', () => {
  it('weights by points and rounds the percentage', () => {
    const questions = [
      q({ correctIndex: 0, points: 1 }),
      q({ correctIndex: 1, points: 2 }),
    ];
    const result = grade(questions, [answer(1, { selectedIndex: 1 })], 60);
    expect(result.score).toBe(67);
    expect(result.correctCount).toBe(1);
    expect(result.passed).toBe(true);
    expect(result.review[0]).toMatchObject({ isCorrect: false, selectedIndex: null });
  });

  it('scores 0 for an exam with no questions', () => {
    expect(grade([], [], 50)).toMatchObject({ score: 0, passed: false });
  });
});

describe('buildSnapshot', () => {
  it('keeps correct answers pointing at the same option text after shuffling', () => {
    const original = [
      q({ options: ['a', 'b', 'c', 'd', 'e', 'f'], correctIndex: 4 }),
      q({ type: QuestionType.Multiple, options: ['a', 'b', 'c', 'd'], correctIndexes: [1, 3] }),
    ];
    for (let run = 0; run < 20; run++) {
      const snap = buildSnapshot(original, { shuffleQuestions: true, shuffleOptions: true });
      const single = snap.find((s) => s.type === QuestionType.Single)!;
      const multi = snap.find((s) => s.type === QuestionType.Multiple)!;
      expect(single.options[single.correctIndex!]).toBe('e');
      expect(multi.correctIndexes!.map((i) => multi.options[i]).sort()).toEqual(['b', 'd']);
    }
  });

  it('returns questions unchanged when shuffling is off', () => {
    const original = [q({ correctIndex: 1 }), q({ correctIndex: 2 })];
    expect(buildSnapshot(original, { shuffleQuestions: false, shuffleOptions: false })).toEqual(original);
  });
});

describe('sanitizeAnswers', () => {
  it('drops out-of-range indexes and duplicate questions', () => {
    const questions = [q({ options: ['a', 'b'] })];
    const result = sanitizeAnswers(
      [
        { questionIndex: 0, selectedIndex: 5 },
        { questionIndex: 0, selectedIndex: 1, selectedIndexes: [0, 0, 9] },
        { questionIndex: 3, selectedIndex: 0 },
      ],
      questions,
    );
    expect(result).toEqual([
      { questionIndex: 0, selectedIndex: 1, selectedIndexes: [0], isFlagged: false },
    ]);
  });
});

describe('question bank', () => {
  const pool = Array.from({ length: 50 }, (_, i) => q({ text: `Q${i}`, correctIndex: 0 }));

  it('picks the requested number of distinct questions, in exam order', () => {
    const picked = pickQuestions(pool, 20);
    expect(picked).toHaveLength(20);
    expect(new Set(picked.map((x) => x.text)).size).toBe(20);
    const idx = picked.map((x) => pool.indexOf(x));
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
  });

  it('gives different students different questions', () => {
    const sets = new Set(
      Array.from({ length: 10 }, () =>
        pickQuestions(pool, 20).map((x) => x.text).join(','),
      ),
    );
    expect(sets.size).toBeGreaterThan(1);
  });

  it('uses every question when the limit is 0 or at least the pool size', () => {
    expect(pickQuestions(pool, 0)).toBe(pool);
    expect(pickQuestions(pool, 80)).toBe(pool);
  });

  it('buildSnapshot applies the limit before shuffling', () => {
    const snap = buildSnapshot(pool, {
      shuffleQuestions: true,
      shuffleOptions: true,
      questionsPerAttempt: 5,
    });
    expect(snap).toHaveLength(5);
    snap.forEach((s) => expect(s.options[s.correctIndex!]).toBe('a'));
  });
});
