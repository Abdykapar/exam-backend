import { distribute, roomLoads, SeatingError, spread } from './seating.js';
import { gradeOf, normaliseClass, parseSheetRows, type Student } from './students-xlsx.js';

/** Deterministic PRNG (mulberry32) so failures reproduce. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const school = (sizes: Record<string, number>): Student[] =>
  Object.entries(sizes).flatMap(([className, n]) =>
    Array.from({ length: n }, (_, i) => ({ lastName: `${className}-${i}`, firstName: 'X', className })),
  );

describe('normaliseClass / gradeOf', () => {
  it('normalises spacing, dashes, quotes and case', () => {
    expect(normaliseClass('7 а')).toBe('7А');
    expect(normaliseClass('7-A')).toBe('7A');
    expect(normaliseClass('10 "б"')).toBe('10Б');
  });
  it('takes the leading number as the grade', () => {
    expect(gradeOf('10Б')).toBe('10');
    expect(gradeOf('7A')).toBe('7');
    expect(gradeOf('PREP')).toBe('PREP');
  });
});

describe('roomLoads', () => {
  it('splits in proportion to capacity and adds up', () => {
    expect(roomLoads(60, [30, 30, 30])).toEqual([20, 20, 20]);
    const loads = roomLoads(100, [30, 30, 24, 30]);
    expect(loads.reduce((s, l) => s + l, 0)).toBe(100);
    loads.forEach((l, i) => expect(l).toBeLessThanOrEqual([30, 30, 24, 30][i]));
  });
  it('fills rooms exactly when capacity equals the student count', () => {
    expect(roomLoads(114, [30, 30, 24, 30])).toEqual([30, 30, 24, 30]);
  });
});

describe('spread', () => {
  it('alternates two equal groups', () => {
    const out = spread([['a', 'a', 'a'], ['b', 'b', 'b']], seeded(1));
    for (let i = 1; i < out.length; i++) expect(out[i]).not.toBe(out[i - 1]);
  });
  it('keeps the order inside each group', () => {
    const out = spread([[1, 2, 3, 4], [10, 20]], seeded(2));
    expect(out.filter((x) => x < 10)).toEqual([1, 2, 3, 4]);
    expect(out.filter((x) => x >= 10)).toEqual([10, 20]);
  });
});

describe('distribute', () => {
  const rooms = [
    { name: '7a', capacity: 30 },
    { name: '7b', capacity: 30 },
    { name: '10a', capacity: 24 },
    { name: '8a', capacity: 30 },
  ];
  const students = school({ '7А': 28, '7Б': 30, '8А': 25, '8Б': 12, '10А': 10 });

  it('places every student exactly once, within capacity', () => {
    const lists = distribute(students, rooms, seeded(3));
    const placed = lists.flatMap((r) => r.students.map((s) => s.lastName));
    expect(placed.sort()).toEqual(students.map((s) => s.lastName).sort());
    lists.forEach((r) => expect(r.students.length).toBeLessThanOrEqual(r.capacity));
  });

  it('gives every room a proportional share of each class', () => {
    const lists = distribute(students, rooms, seeded(4));
    for (const room of lists) {
      const share = room.students.length / students.length;
      for (const cls of ['7А', '7Б', '8А', '8Б', '10А']) {
        const total = students.filter((s) => s.className === cls).length;
        const here = room.students.filter((s) => s.className === cls).length;
        expect(Math.abs(here - total * share)).toBeLessThanOrEqual(1.5);
      }
    }
  });

  it('alternates grades in a room when no grade is the majority', () => {
    const even = school({ '7А': 20, '8А': 20, '9А': 20 });
    const [room] = distribute(even, [{ name: 'R', capacity: 60 }], seeded(5));
    let same = 0;
    for (let i = 1; i < room.students.length; i++) {
      if (gradeOf(room.students[i].className) === gradeOf(room.students[i - 1].className)) same++;
    }
    expect(same).toBeLessThanOrEqual(2);
  });

  it('rejects too few seats', () => {
    expect(() => distribute(students, [{ name: 'R', capacity: 10 }])).toThrow(SeatingError);
  });
});

describe('parseSheetRows', () => {
  it('reads last name, first name and class columns after a title row', () => {
    const { students, issues } = parseSheetRows('Лист1', [
      ['Список учеников'],
      ['№', 'Фамилия', 'Имя', 'Класс'],
      ['1', 'Асанов', 'Бакыт', '7 а'],
      ['2', 'Иванова', 'Мария', '10-Б'],
      [],
    ]);
    expect(issues).toEqual([]);
    expect(students).toEqual([
      { lastName: 'Асанов', firstName: 'Бакыт', className: '7А' },
      { lastName: 'Иванова', firstName: 'Мария', className: '10Б' },
    ]);
  });

  it('splits a full-name column and takes the class from the sheet name', () => {
    const { students } = parseSheetRows('8б', [['ФИО'], ['Садыкова Айгерим Маратовна']]);
    expect(students).toEqual([{ lastName: 'Садыкова', firstName: 'Айгерим Маратовна', className: '8Б' }]);
  });

  it('reports rows without a class and sheets without a header', () => {
    const missing = parseSheetRows('Sheet1', [['Last name', 'First name', 'Class'], ['Lee', 'Ann', '']]);
    expect(missing.students).toEqual([]);
    expect(missing.issues[0]).toMatchObject({ row: 2 });
    expect(parseSheetRows('Sheet1', [['a', 'b'], ['c', 'd']]).issues).toHaveLength(1);
  });
});
