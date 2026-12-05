import { htmlToBlocks, parseQuestionBlocks } from './docx-import.js';

const parse = (html: string) => parseQuestionBlocks(htmlToBlocks(html));
const paras = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join('');

describe('Word question import', () => {
  it('reads typed numbers, letters and answer lines', () => {
    const r = parse(
      paras(
        '1. What is 2 + 2?',
        'A) 3',
        'B) 4',
        'C) 5',
        'Answer: B',
        '2. Pick the even numbers',
        'A) 1',
        'B) 2',
        'C) 4',
        'Answer: B, C',
        'Explanation: divisible by 2',
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.questions).toEqual([
      { type: 'single', text: 'What is 2 + 2?', options: ['3', '4', '5'], correctIndex: 1 },
      {
        type: 'multiple',
        text: 'Pick the even numbers',
        options: ['1', '2', '4'],
        correctIndexes: [1, 2],
        explanation: 'divisible by 2',
      },
    ]);
  });

  it("reads Word's automatic lists and line breaks", () => {
    const r = parse(
      '<ol><li>Capital of France?<ol><li>Berlin</li><li>Paris</li></ol></li></ol>' +
        '<p>Answer: b</p>' +
        '<p>Second question<br />A. yes<br />B. no<br />Answer: A</p>',
    );
    expect(r.errors).toEqual([]);
    expect(r.questions.map((q) => [q.text, q.options, q.correctIndex])).toEqual([
      ['Capital of France?', ['Berlin', 'Paris'], 1],
      ['Second question', ['yes', 'no'], 0],
    ]);
  });

  it('accepts Cyrillic letters and keywords, including look-alike answers', () => {
    const r = parse(
      paras('1) Столица Кыргызстана?', 'А) Ош', 'Б) Бишкек', 'В) Нарын', 'Ответ: Б') +
        paras('2) Жооп кайсы?', 'A) бир', 'B) эки', 'Жооп: В'), // Cyrillic В typed for Latin B
    );
    expect(r.errors).toEqual([]);
    expect(r.questions.map((q) => q.correctIndex)).toEqual([1, 1]);
  });

  it('keeps multi-line question text and does not strip a leading decimal', () => {
    const r = parse(paras('1.5 is how much?', 'Choose one:', 'A) 1', 'B) 1.5', 'Answer: B'));
    expect(r.questions[0].text).toBe('1.5 is how much?\nChoose one:');
  });

  it('reports problems per question and keeps the valid ones', () => {
    const r = parse(
      paras(
        'Grade 5 maths test', // title: skipped with a warning
        '1. No answer here',
        'A) x',
        'B) y',
        '2. Bad letter',
        'A) x',
        'B) y',
        'Answer: D',
        '3. One option only',
        'A) x',
        'Answer: A',
        '4. Fine',
        'A) x',
        'B) y',
        'Answer: A',
      ),
    );
    expect(r.questions.map((q) => q.text)).toEqual(['Fine']);
    expect(r.errors.map((e) => e.question)).toEqual([1, 2, 3]);
    expect(r.errors[0].message).toMatch(/No "Answer:" line/);
    expect(r.errors[1].message).toMatch(/not one of the options/);
    expect(r.errors[2].message).toMatch(/2–6 options/);
    expect(r.warnings[0].message).toMatch(/Skipped "Grade 5 maths test"/);
  });

  it('warns about images and decodes entities', () => {
    const r = parse(paras('1. Tom &amp; Jerry <img src="" />', 'A) &lt;b&gt;', 'B) y', 'Answer: A'));
    expect(r.questions[0].text).toBe('Tom & Jerry');
    expect(r.questions[0].options[0]).toBe('<b>');
    expect(r.warnings).toHaveLength(1);
  });
});
