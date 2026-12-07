import { gradeOf, type Student } from './students-xlsx.js';

export interface RoomInput {
  name: string;
  capacity: number;
}

export interface RoomList extends RoomInput {
  students: Student[];
}

export class SeatingError extends Error {}

type Random = () => number;

function shuffle<T>(items: T[], random: Random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const g = groups.get(k);
    if (g) g.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
}

/**
 * Interleaves groups so each one is spread evenly through the result, keeping
 * the order inside each group: [a,a,a,a] + [b,b] → a b a a b a (roughly).
 * Item k of a group of n sits at position (k + offset) / n.
 */
export function spread<T>(groups: T[][], random: Random): T[] {
  const keyed = groups.flatMap((g) => {
    const offset = random();
    return g.map((item, k) => ({ item, key: (k + offset) / g.length, tie: random() }));
  });
  keyed.sort((a, b) => a.key - b.key || a.tie - b.tie);
  return keyed.map((k) => k.item);
}

/** Splits `total` across rooms in proportion to capacity (largest remainder), never above it. */
export function roomLoads(total: number, capacities: number[]): number[] {
  const sum = capacities.reduce((s, c) => s + c, 0);
  const exact = capacities.map((c) => (total * c) / sum);
  const loads = exact.map(Math.floor);
  let left = total - loads.reduce((s, l) => s + l, 0);
  const byRemainder = exact
    .map((e, i) => ({ i, rem: e - loads[i] }))
    .sort((a, b) => b.rem - a.rem);
  for (const { i } of byRemainder) {
    if (!left) break;
    if (loads[i] < capacities[i]) {
      loads[i]++;
      left--;
    }
  }
  return loads;
}

/**
 * Splits students into rooms. Every room gets a share of each class (and grade)
 * in proportion to its size, and within a room the list alternates grades, so
 * students listed next to each other are, where possible, from different grades
 * (each grade writes a different exam).
 */
export function distribute(
  students: Student[],
  rooms: RoomInput[],
  random: Random = Math.random,
): RoomList[] {
  if (!rooms.length) throw new SeatingError('Add at least one room');
  const capacity = rooms.reduce((s, r) => s + r.capacity, 0);
  if (capacity < students.length) {
    throw new SeatingError(
      `Rooms seat ${capacity} students, but there are ${students.length}. Add ${students.length - capacity} more seats.`,
    );
  }

  const byGrade = groupBy(
    groupBy(students, (s) => s.className).map((c) => shuffle(c, random)),
    (cls) => gradeOf(cls[0].className),
  );
  const order = spread(
    byGrade.map((classes) => spread(classes, random)),
    random,
  );

  const loads = roomLoads(students.length, rooms.map((r) => r.capacity));
  let at = 0;
  return rooms.map((room, i) => {
    const chunk = order.slice(at, (at += loads[i]));
    return {
      name: room.name,
      capacity: room.capacity,
      students: spread(groupBy(chunk, (s) => gradeOf(s.className)), random),
    };
  });
}
