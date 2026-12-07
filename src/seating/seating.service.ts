import { BadRequestException, Injectable } from '@nestjs/common';
import { MAX_STUDENTS, parseStudentsXlsx } from './students-xlsx.js';
import { distribute, SeatingError } from './seating.js';
import type { RoomDto } from './dto/seating.dto.js';

/** Stateless: nothing is saved; the client re-sends the file for each plan. */
@Injectable()
export class SeatingService {
  async students(file: Buffer) {
    const { students, issues } = await this.read(file);
    const counts = new Map<string, number>();
    for (const s of students) counts.set(s.className, (counts.get(s.className) ?? 0) + 1);
    const classes = [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
    return { data: { total: students.length, classes, issues } };
  }

  async plan(file: Buffer, rooms: RoomDto[]) {
    const names = rooms.map((r) => r.name.trim().toLowerCase());
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw new BadRequestException(`Room "${dup}" is listed twice`);

    const { students } = await this.read(file);
    try {
      const lists = distribute(
        students,
        rooms.map((r) => ({ name: r.name.trim(), capacity: r.capacity })),
      );
      return { data: { total: students.length, rooms: lists } };
    } catch (err) {
      if (err instanceof SeatingError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  private async read(file: Buffer) {
    // .xlsx files are zip archives; old .xls files are not
    if (file.subarray(0, 2).toString('latin1') !== 'PK') {
      throw new BadRequestException(
        'This is not an .xlsx file. In Excel, use File → Save As → Excel Workbook (.xlsx).',
      );
    }
    let result;
    try {
      result = await parseStudentsXlsx(file);
    } catch {
      throw new BadRequestException('Could not read this Excel file');
    }
    if (!result.students.length) {
      throw new BadRequestException(
        result.issues[0]?.message ?? 'No students found in this file',
      );
    }
    if (result.students.length > MAX_STUDENTS) {
      throw new BadRequestException(`Up to ${MAX_STUDENTS} students per file`);
    }
    return result;
  }
}
