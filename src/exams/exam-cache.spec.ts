import { TtlCache } from './exam-cache.js';

describe('TtlCache', () => {
  let now = 0;
  const cache = () => new TtlCache<string | null>(1000, 3, () => now);
  beforeEach(() => {
    now = 0;
  });

  it('loads once for requests that arrive together', async () => {
    const c = cache();
    let loads = 0;
    const load = () => new Promise<string>((ok) => setTimeout(() => ok(`v${++loads}`), 5));
    const got = await Promise.all(Array.from({ length: 50 }, () => c.get('a', load)));
    expect(loads).toBe(1);
    expect(new Set(got)).toEqual(new Set(['v1']));
  });

  it('loads again once the copy is too old, or after delete', async () => {
    const c = cache();
    let loads = 0;
    const load = async () => `v${++loads}`;
    expect(await c.get('a', load)).toBe('v1');
    now = 999;
    expect(await c.get('a', load)).toBe('v1');
    now = 1000;
    expect(await c.get('a', load)).toBe('v2');
    c.delete('a');
    expect(await c.get('a', load)).toBe('v3');
  });

  it('does not keep misses or errors', async () => {
    const c = cache();
    expect(await c.get('a', async () => null)).toBeNull();
    expect(await c.get('a', async () => 'found')).toBe('found');
    await expect(c.get('b', () => Promise.reject(new Error('db down')))).rejects.toThrow('db down');
    expect(await c.get('b', async () => 'back')).toBe('back');
  });

  it('keeps at most `max` entries, dropping the oldest', async () => {
    const c = cache();
    for (const k of ['a', 'b', 'c', 'd']) await c.get(k, async () => k);
    expect(c.size).toBe(3);
    let reloaded = false;
    await c.get('a', async () => ((reloaded = true), 'a'));
    expect(reloaded).toBe(true);
  });
});
