import type { Fill, Worksheet } from 'exceljs';
import type { ExamResults, Mark } from './results.service.js';

const LETTERS = 'ABCDEF';

const STATUS_LABELS: Record<string, string> = {
  in_progress: 'In progress',
  submitted: 'Submitted',
  timed_out: 'Timed out',
  auto_submitted: 'Auto-submitted',
};

const fill = (argb: string): Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb },
});
const GREEN = fill('FFD1FAE5');
const RED = fill('FFFEE2E2');
const GREY = fill('FFF1F5F9');
const HEADER = fill('FFE0E7FF');

/** 1 = correct, 0 = wrong or blank (so rows and columns can be summed), empty = not in that attempt. */
const MARK_VALUE: Record<Exclude<Mark, null>, number> = {
  correct: 1,
  wrong: 0,
  blank: 0,
};
const MARK_FILL: Record<Exclude<Mark, null>, Fill> = {
  correct: GREEN,
  wrong: RED,
  blank: GREY,
};

function styleHeader(sheet: Worksheet) {
  const row = sheet.getRow(1);
  row.font = { bold: true };
  row.eachCell((c) => {
    c.fill = HEADER;
    c.alignment = { vertical: 'middle', wrapText: true };
  });
  sheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }];
}

/**
 * Two sheets: "Results" (one row per attempt, a 1/0 column per question, coloured)
 * and "Questions" (text, correct answer and % of finished attempts that got it right).
 */
export async function buildResultsXlsx(
  results: ExamResults,
  tzOffsetMinutes: number,
): Promise<Buffer> {
  // Loaded on demand: exceljs is large and only needed for exports
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ExamPro';
  wb.created = new Date();

  // Excel has no time zones: write the teacher's local wall-clock time
  const local = (d?: Date) =>
    d ? new Date(new Date(d).getTime() - tzOffsetMinutes * 60_000) : null;

  const { questions, rows } = results;
  const finished = rows.filter((r) => r.status !== 'in_progress');

  // ----- Results -----
  const sheet = wb.addWorksheet('Results');
  sheet.columns = [
    { header: '#', key: 'n', width: 5 },
    { header: 'Student', key: 'name', width: 26 },
    { header: 'Email', key: 'email', width: 26 },
    { header: 'Attempt', key: 'attempt', width: 8 },
    { header: 'Status', key: 'status', width: 14 },
    {
      header: 'Started',
      key: 'started',
      width: 17,
      style: { numFmt: 'yyyy-mm-dd hh:mm' },
    },
    {
      header: 'Submitted',
      key: 'submitted',
      width: 17,
      style: { numFmt: 'yyyy-mm-dd hh:mm' },
    },
    { header: 'Time (min)', key: 'time', width: 10, style: { numFmt: '0.0' } },
    { header: 'Score %', key: 'score', width: 9 },
    { header: 'Correct', key: 'correct', width: 8 },
    { header: 'Total', key: 'total', width: 7 },
    { header: 'Passed', key: 'passed', width: 8 },
    { header: 'Violations', key: 'violations', width: 10 },
    ...questions.map((_, i) => ({
      header: `Q${i + 1}`,
      key: `q${i}`,
      width: 5,
    })),
  ];

  rows.forEach((r, i) => {
    const done = r.status !== 'in_progress';
    const row = sheet.addRow({
      n: i + 1,
      name: r.student.name + (r.student.isGuest ? ' (guest)' : ''),
      email: r.student.email,
      attempt: r.attemptNumber,
      status: STATUS_LABELS[r.status] ?? r.status,
      started: local(r.startedAt),
      submitted: local(r.submittedAt),
      time: done ? Math.round((r.timeTakenSeconds / 60) * 10) / 10 : null,
      score: done ? r.score : null,
      correct: done ? r.correctCount : null,
      total: r.totalQuestions,
      passed: done ? (r.passed ? 'Yes' : 'No') : null,
      violations: r.violationCount,
      ...Object.fromEntries(
        r.marks.map((m, qi) => [`q${qi}`, m == null ? null : MARK_VALUE[m]]),
      ),
    });
    r.marks.forEach((m, qi) => {
      if (m == null) return;
      const cell = row.getCell(`q${qi}`);
      cell.fill = MARK_FILL[m];
      cell.alignment = { horizontal: 'center' };
    });
    if (done) {
      row.getCell('passed').font = {
        color: { argb: r.passed ? 'FF047857' : 'FFB91C1C' },
        bold: true,
      };
    }
  });

  const pct = (qi: number) => {
    const marked = finished.filter((r) => r.marks[qi] != null);
    if (!marked.length) return null;
    const right = marked.filter((r) => r.marks[qi] === 'correct').length;
    return Math.round((right / marked.length) * 100);
  };

  if (finished.length) {
    const avg = Math.round(
      finished.reduce((s, r) => s + r.score, 0) / finished.length,
    );
    const summary = sheet.addRow({
      name: '% correct / average',
      score: avg,
      ...Object.fromEntries(questions.map((_, qi) => [`q${qi}`, pct(qi)])),
    });
    summary.font = { bold: true, italic: true };
    summary.eachCell((c) => (c.border = { top: { style: 'thin' } }));
  }

  styleHeader(sheet);
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columnCount },
  };

  // ----- Questions -----
  const qs = wb.addWorksheet('Questions');
  qs.columns = [
    { header: '#', key: 'n', width: 5 },
    { header: 'Question', key: 'text', width: 60 },
    { header: 'Type', key: 'type', width: 10 },
    { header: 'Correct answer', key: 'answer', width: 40 },
    { header: 'Points', key: 'points', width: 8 },
    { header: '% correct', key: 'pct', width: 10 },
  ];
  questions.forEach((q, i) => {
    const idx =
      q.type === 'multiple'
        ? (q.correctIndexes ?? [])
        : q.correctIndex != null
          ? [q.correctIndex]
          : [];
    const row = qs.addRow({
      n: i + 1,
      text: q.text,
      type: q.type === 'multiple' ? 'Multiple' : 'Single',
      answer: idx.map((k) => `${LETTERS[k]}) ${q.options[k]}`).join('; '),
      points: q.points,
      pct: pct(i),
    });
    row.alignment = { vertical: 'top', wrapText: true };
  });
  styleHeader(qs);
  qs.views = [{ state: 'frozen', ySplit: 1 }];

  return Buffer.from(await wb.xlsx.writeBuffer());
}
