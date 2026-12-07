import type { Worksheet } from 'exceljs';

export interface Student {
  lastName: string;
  firstName: string;
  className: string;
}

export interface ParseIssue {
  sheet: string;
  row?: number;
  message: string;
}

export interface ParsedStudents {
  students: Student[];
  issues: ParseIssue[];
}

export const MAX_STUDENTS = 5000;

type Column = 'last' | 'first' | 'full' | 'class';

// Header names schools use (Russian, Kyrgyz, English), compared after normaliseHeader()
const HEADERS: Record<Column, string[]> = {
  last: ['фамилия', 'фамилиясы', 'surname', 'lastname', 'last name'],
  first: ['имя', 'аты', 'firstname', 'first name', 'name'],
  full: ['фио', 'ф и о', 'аты-жөнү', 'аты жөнү', 'full name', 'fullname', 'student', 'ученик', 'окуучу'],
  class: ['класс', 'классы', 'class', 'группа', 'grade'],
};

const normaliseHeader = (s: string) =>
  s.toLowerCase().replace(/[.:*№#]/g, ' ').replace(/\s+/g, ' ').trim();

/** "7 а", "7-A", '7"А"' → "7А"; "10 b" → "10B" */
export function normaliseClass(s: string) {
  return s.replace(/[\s\-"'«»().]/g, '').toUpperCase();
}

/** Leading number of a class name ("10B" → "10"); the whole name when there is none. */
export function gradeOf(className: string) {
  return /^\d+/.exec(className)?.[0] ?? className;
}

const looksLikeClass = (s: string) => /^\d{1,2}[A-ZА-ЯЁӨҮҢ]?$/.test(normaliseClass(s));

function findHeader(rows: string[][]) {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const cols: Partial<Record<Column, number>> = {};
    rows[r].forEach((cell, c) => {
      const h = normaliseHeader(cell);
      for (const key of Object.keys(HEADERS) as Column[]) {
        if (cols[key] === undefined && HEADERS[key].includes(h)) cols[key] = c;
      }
    });
    if ((cols.last !== undefined && cols.first !== undefined) || cols.full !== undefined) {
      return { row: r, cols };
    }
  }
  return null;
}

function sheetRows(sheet: Worksheet): string[][] {
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, n) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      cells[c - 1] = (cell.text ?? '').trim();
    });
    rows[n - 1] = Array.from(cells, (c) => c ?? '');
  });
  return Array.from(rows, (r) => r ?? []);
}

/**
 * Reads students from rows of one sheet. Expects a header row with
 * last name + first name (or one full-name column) and a class column.
 * Without a class column, a sheet named like a class ("7А") supplies it.
 */
export function parseSheetRows(sheetName: string, rows: string[][]): ParsedStudents {
  const students: Student[] = [];
  const issues: ParseIssue[] = [];
  if (!rows.some((r) => r.some(Boolean))) return { students, issues };

  const header = findHeader(rows);
  if (!header) {
    issues.push({
      sheet: sheetName,
      message: 'No header row found. Expected columns: Last name, First name, Class',
    });
    return { students, issues };
  }
  const { cols } = header;
  const sheetClass = cols.class === undefined && looksLikeClass(sheetName) ? normaliseClass(sheetName) : '';
  if (cols.class === undefined && !sheetClass) {
    issues.push({
      sheet: sheetName,
      message: 'No "Class" column, and the sheet name is not a class name like 7А',
    });
    return { students, issues };
  }

  for (let r = header.row + 1; r < rows.length; r++) {
    const row = rows[r];
    const cell = (c?: number) => (c === undefined ? '' : (row[c] ?? '').replace(/\s+/g, ' ').trim());
    let lastName = cell(cols.last);
    let firstName = cell(cols.first);
    if (!lastName && !firstName && cols.full !== undefined) {
      const [last = '', ...rest] = cell(cols.full).split(' ');
      lastName = last;
      firstName = rest.join(' ');
    }
    const rawClass = cell(cols.class);
    if (!lastName && !firstName) {
      if (rawClass) issues.push({ sheet: sheetName, row: r + 1, message: 'Class without a name' });
      continue;
    }
    const className = rawClass ? normaliseClass(rawClass) : sheetClass;
    if (!className) {
      issues.push({ sheet: sheetName, row: r + 1, message: `${lastName} ${firstName}: no class` });
      continue;
    }
    if (className.length > 20) {
      issues.push({ sheet: sheetName, row: r + 1, message: `"${rawClass}" is not a class name` });
      continue;
    }
    students.push({ lastName, firstName, className });
  }
  return { students, issues };
}

export async function parseStudentsXlsx(buffer: Buffer): Promise<ParsedStudents> {
  // Loaded on demand: exceljs is large and only needed for imports/exports
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const result: ParsedStudents = { students: [], issues: [] };
  wb.eachSheet((sheet) => {
    if (sheet.state !== 'visible') return;
    const { students, issues } = parseSheetRows(sheet.name, sheetRows(sheet));
    result.students.push(...students);
    result.issues.push(...issues);
  });
  return result;
}
