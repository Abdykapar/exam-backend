import { QuestionType, questionError } from './schemas/question.schema.js';
import type { QuestionDto } from './dto/question.dto.js';

/**
 * Word import. Expected layout, one question after another:
 *
 *   1. What is 2 + 2?
 *   A) 3
 *   B) 4
 *   Answer: B            (or "Answer: A, C" for several correct options)
 *   Explanation: …       (optional)
 *
 * Question numbers and option letters may be typed or come from Word's automatic
 * lists. Cyrillic letters (А Б В Г Д Е) and Russian/Kyrgyz keywords work too.
 */

export interface ImportIssue {
  /** 1-based position of the question in the document. */
  question: number;
  message: string;
}

export interface ImportResult {
  questions: QuestionDto[];
  errors: ImportIssue[];
  warnings: ImportIssue[];
}

interface Block {
  text: string;
  /** Word list nesting: 0 for a plain paragraph, 1 for a top-level list item… */
  depth: number;
  images: number;
}

const ANSWER_RE =
  /^(?:correct\s+answers?|answers?|correct|key|правильн(?:ый|ые)\s+ответы?|ответы?|туура\s+жооп(?:тор)?|жооп(?:тор)?)\s*[:：\-–—]\s*(.+)$/i;
const EXPLANATION_RE =
  /^(?:explanation|пояснение|объяснение|түшүндүрмө)\s*[:：\-–—]\s*(.+)$/i;
const OPTION_RE = /^([A-Fa-fА-Еа-е])\s*[).:]\s*(.*)$/;
// "1. ", "12) ", "Question 3:", "Вопрос 3." — "1.5 is…" is left alone (no space after the dot)
const NUMBER_RE =
  /^(?:(?:question|q|вопрос|суроо)\s*\d{1,3}\s*[).:]?\s*|\d{1,3}\s*\)\s*|\d{1,3}\s*\.\s+)/i;

const LATIN = 'ABCDEF';
const CYRILLIC = 'АБВГДЕ';
// Same-looking letters, for answers typed on the other keyboard layout
const TO_LATIN: Record<string, string> = { А: 'A', В: 'B', С: 'C', Е: 'E' };
const TO_CYRILLIC: Record<string, string> = { A: 'А', B: 'В', C: 'С', E: 'Е' };

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decode(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const BLOCK_TAGS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th']);

/** Splits mammoth's HTML into lines: paragraphs, list items, and line breaks inside them. */
export function htmlToBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let cur: Block | null = null;
  let listDepth = 0;
  const flush = () => {
    if (cur) {
      const text = decode(cur.text).replace(/\s+/g, ' ').trim();
      if (text || cur.images) blocks.push({ ...cur, text });
    }
    cur = null;
  };
  const open = (depth: number): Block => (cur ??= { text: '', depth, images: 0 });
  const re = /<(\/?)([a-z0-9]+)\b[^>]*>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const [, closing, rawTag, text] = m;
    if (text != null) {
      open(0).text += text;
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (tag === 'img') {
      open(0).images++;
    } else if (tag === 'br') {
      // Shift+Enter: a new line at the same level
      const depth = (cur as Block | null)?.depth ?? 0;
      flush();
      open(depth);
    } else if (tag === 'ol' || tag === 'ul') {
      flush();
      listDepth = Math.max(0, listDepth + (closing ? -1 : 1));
    } else if (BLOCK_TAGS.has(tag)) {
      flush();
      if (!closing && tag === 'li') open(listDepth);
    }
  }
  flush();
  return blocks;
}

/** Index of an answer letter among the question's option labels. */
function letterIndex(letter: string, labels: (string | null)[]): number {
  const up = letter.toUpperCase();
  for (const candidate of [up, TO_LATIN[up], TO_CYRILLIC[up]]) {
    if (!candidate) continue;
    const i = labels.indexOf(candidate);
    if (i >= 0) return i;
  }
  // Auto-lettered options have no label: go by alphabet position
  const pos = Math.max(LATIN.indexOf(up), CYRILLIC.indexOf(up));
  return pos;
}

interface Segment {
  lines: Block[];
  answer?: string;
  explanation?: string;
}

const isOption = (b: Block) => OPTION_RE.test(b.text);
const isNumbered = (b: Block) => NUMBER_RE.test(b.text);

/**
 * Each "Answer:" line ends a question, so the document is first cut into segments
 * at those lines. In a segment, the options are the lettered lines at the end (or,
 * without letters, the trailing list items), and the question starts at its number:
 * typed, or the outermost list item. Text before that (a title, instructions) is skipped.
 */
export function parseQuestionBlocks(blocks: Block[]): ImportResult {
  const result: ImportResult = { questions: [], errors: [], warnings: [] };
  let count = 0;

  // ----- cut into segments -----
  const segments: Segment[] = [];
  let cur: Segment = { lines: [] };
  for (const b of blocks) {
    if (!b.text) {
      const last = cur.lines.at(-1);
      if (last) last.images += b.images;
      continue;
    }
    const answer = ANSWER_RE.exec(b.text);
    if (answer) {
      cur.answer = answer[1].trim();
      segments.push(cur);
      cur = { lines: [] };
      continue;
    }
    const explanation = EXPLANATION_RE.exec(b.text);
    const prev = segments.at(-1);
    if (explanation && !cur.lines.length && prev && !prev.explanation) {
      prev.explanation = explanation[1].trim();
      continue;
    }
    cur.lines.push({ ...b });
  }
  if (cur.lines.length) segments.push(cur);

  // ----- one question per segment -----
  for (const seg of segments) {
    const { lines } = seg;
    if (!lines.length) {
      result.errors.push({
        question: count + 1,
        message: `"Answer: ${seg.answer}" has no question before it`,
      });
      continue;
    }

    // Options: the trailing run of lettered lines, or of same-level list items
    let optStart = lines.length;
    const last = lines[lines.length - 1];
    if (isOption(last)) {
      while (optStart > 0 && isOption(lines[optStart - 1])) optStart--;
    } else if (last.depth > 0) {
      while (
        optStart > 0 &&
        lines[optStart - 1].depth === last.depth &&
        !isNumbered(lines[optStart - 1])
      ) {
        optStart--;
      }
    }
    if (optStart === 0) optStart = Math.min(1, lines.length); // the first line is the question

    // Question start: the last typed number, else the outermost list item, else the top
    const head = lines.slice(0, optStart);
    let qStart = head.findLastIndex(isNumbered);
    if (qStart < 0) {
      const listed = head.filter((l) => l.depth > 0);
      const top = Math.min(...listed.map((l) => l.depth));
      qStart = listed.length ? head.findLastIndex((l) => l.depth === top) : 0;
    }

    // Before the question: a title to skip, or a question that is missing its answer line
    const preamble = head.slice(0, qStart);
    const firstOption = preamble.findIndex(isOption);
    const missedAt =
      firstOption < 0 ? preamble.length : Math.max(0, preamble.slice(0, firstOption).findLastIndex(isNumbered));
    if (missedAt > 0) {
      result.warnings.push({ question: 0, message: `Skipped "${preamble[0].text.slice(0, 50)}": not a question` });
    }
    if (firstOption >= 0) {
      const text = preamble[missedAt].text.replace(NUMBER_RE, '').slice(0, 50);
      result.errors.push({ question: ++count, message: `No "Answer:" line ("${text}")` });
    }

    build(
      ++count,
      head.slice(qStart),
      lines.slice(optStart),
      seg,
    );
  }

  function build(n: number, questionLines: Block[], optionLines: Block[], seg: Segment) {
    const err = (message: string) => result.errors.push({ question: n, message });
    const text = questionLines
      .map((l, i) => (i === 0 ? l.text.replace(NUMBER_RE, '') : l.text).trim())
      .join('\n')
      .trim();
    const options = optionLines.map((l) => {
      const m = OPTION_RE.exec(l.text);
      return m ? { label: m[1].toUpperCase(), text: m[2].trim() } : { label: null, text: l.text };
    });
    if ([...questionLines, ...optionLines].some((l) => l.images)) {
      result.warnings.push({
        question: n,
        message: 'Contains an image, which is not imported. Add it by hand if needed.',
      });
    }
    if (!seg.answer) return err(`No "Answer:" line ("${text.slice(0, 50)}")`);

    const labels = options.map((o) => o.label);
    const tokens = seg.answer
      .split(/\s+(?:and|и|жана)\s+|[\s,;/]+/i)
      .map((t) => t.replace(/[).:]+$/, ''))
      .filter(Boolean);
    // "AC" without separators means A and C
    const letters = tokens.flatMap((t) => (/^[A-Fa-fА-Еа-е]{2,6}$/.test(t) ? [...t] : [t]));
    if (!letters.length || letters.some((l) => !/^[A-Fa-fА-Еа-е]$/.test(l))) {
      return err(`Can't read the answer "${seg.answer}". Use option letters, e.g. "Answer: B" or "Answer: A, C"`);
    }
    const missing = letters.filter((l) => {
      const i = letterIndex(l, labels);
      return i < 0 || i >= options.length;
    });
    if (missing.length) return err(`Answer "${missing.join(', ')}" is not one of the options`);
    const indexes = [...new Set(letters.map((l) => letterIndex(l, labels)))].sort((a, b) => a - b);

    const q: QuestionDto = {
      type: indexes.length > 1 ? QuestionType.Multiple : QuestionType.Single,
      text,
      options: options.map((o) => o.text),
      ...(indexes.length > 1 ? { correctIndexes: indexes } : { correctIndex: indexes[0] }),
      ...(seg.explanation && { explanation: seg.explanation.slice(0, 2000) }),
    };
    const invalid =
      questionError(q) ??
      (text.length > 2000
        ? 'Question text is longer than 2000 characters'
        : q.options.some((o) => o.length > 500)
          ? 'An option is longer than 500 characters'
          : null);
    if (invalid) return err(invalid);
    result.questions.push(q);
  }

  return result;
}

/** Parses a .docx file. Throws if it isn't one. */
export async function parseDocx(buffer: Buffer): Promise<ImportResult> {
  const { default: mammoth } = await import('mammoth');
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    // Keep a marker for images (to warn about them) without embedding their data
    { convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })) },
  );
  return parseQuestionBlocks(htmlToBlocks(html));
}
