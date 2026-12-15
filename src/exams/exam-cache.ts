/**
 * Short-lived in-memory copies of published exams, for the minute when a whole
 * class opens and starts the same exam: one database read serves every request
 * for that exam, including the ones that arrive while it is still loading.
 *
 * Exam saves and deletes clear the copies at once (hooks in exam.schema.ts), so
 * teachers' changes show immediately. Writes that skip those hooks (updateOne,
 * like the taker count) show within TTL_MS. With several API processes each has
 * its own copies, so changes made through another process also take up to TTL_MS.
 *
 * Cached values are shared between requests: read them, never modify them.
 */

const TTL_MS = 30_000;
const MAX_ENTRIES = 1000;

export class TtlCache<T> {
  private entries = new Map<string, { at: number; value: Promise<T> }>();

  constructor(
    private ttlMs = TTL_MS,
    private max = MAX_ENTRIES,
    private now: () => number = Date.now,
  ) {}

  /** The cached value, or `load()` once for everyone asking. Misses (null) and errors are not kept. */
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const value = load();
    this.entries.set(key, { at: this.now(), value });
    value.then(
      (v) => {
        if (v == null) this.drop(key, value);
      },
      () => this.drop(key, value),
    );
    if (this.entries.size > this.max) {
      // Oldest first (a Map keeps insertion order)
      this.entries.delete(this.entries.keys().next().value!);
    }
    return value;
  }

  delete(key: string) {
    this.entries.delete(key);
  }

  get size() {
    return this.entries.size;
  }

  /** Only if it is still the same load: a newer one may have replaced it. */
  private drop(key: string, value: Promise<T>) {
    if (this.entries.get(key)?.value === value) this.entries.delete(key);
  }
}

const examCaches = new Set<TtlCache<unknown>>();

/** A cache keyed by exam id that forgetExam() clears. */
export function createExamCache<T>() {
  const cache = new TtlCache<T>();
  examCaches.add(cache as TtlCache<unknown>);
  return cache;
}

/** Drops every cached copy of the exam. */
export function forgetExam(id: string) {
  for (const cache of examCaches) cache.delete(id);
}
