import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChainConfig, Config } from './chains.ts';
import { collect, enough, type Source, warning } from './collect.ts';
import { fetchUntil, NetworkError, readBytes } from './download.ts';
import { decodeFile } from './files.ts';

const PRICES =
  '<Root><Items><Item><ItemCode>7290000000114</ItemCode><ItemPrice>7.90</ItemPrice><ItemName>לחם</ItemName></Item></Items></Root>';
const PAGE = '<html><body>Down for maintenance</body></html>';

const pinned = (id: string, n: number): ChainConfig => ({
  id,
  name: `chain ${id}`,
  portal: 'laib',
  stores: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), { name: `store ${i + 1}` }])),
});
const config = (...chains: ChainConfig[]): Config => ({ city: { codes: ['5000'], names: [] }, chains }) as Config;
/** A chain with no Stores file today, whose price files come from `price`. */
const source = (price: (id: string) => string | null | Error, stores: string | null | Error = null) => {
  const answer = async (a: string | null | Error) => {
    if (a instanceof Error) throw a;
    return a;
  };
  return {
    stores: () => answer(stores),
    file: vi.fn((kind: string, id: string) => answer(kind === 'PriceFull' ? price(id) : null)),
  } satisfies Source;
};
const never = new AbortController().signal;
const hang = () => new NetworkError('timed out');

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('collecting the stores', () => {
  it('gives up on a chain after two stores in a row that hang, and goes on to the next', async () => {
    const down = source(hang);
    const r = await collect(
      config(pinned('1', 10), pinned('2', 2)),
      (c) => (c.id === '1' ? down : source(() => PRICES)),
      never,
    );
    expect(down.file).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ chosen: 12, failed: [expect.stringContaining('10 of 10 stores')] });
    expect(r.data).toHaveLength(2);
    expect(enough(r)).toBe(false);
  });

  it('counts a store with no file or no prices as failed, without dropping its chain', async () => {
    const files: Record<string, string | null | Error> = { 1: null, 2: PAGE, 3: '', 4: hang(), 5: null, 6: hang() };
    const r = await collect(
      config(pinned('1', 8)),
      () => source((id) => files[id] ?? (id in files ? null : PRICES)),
      never,
    );
    expect(r.data.map((d) => d.key)).toEqual(['1-7', '1-8']);
    expect(r.failed).toEqual(['chain 1: 6 of 8 stores skipped (1, 2, 3, 4, 5, 6)']);
  });

  it('counts the stores of a chain that fails entirely', async () => {
    const shufersal: ChainConfig = { id: '9', name: 'big', portal: 'shufersal', usualStores: 33 };
    for (const stores of [null, PAGE, hang()]) {
      const r = await collect(
        config(shufersal, pinned('2', 3)),
        (c) => source(() => PRICES, c.id === '9' ? stores : null),
        never,
      );
      expect(r).toMatchObject({ chosen: 36, failed: [expect.stringContaining('the whole chain')] });
      expect(enough(r)).toBe(false);
    }
  });

  it('keeps what it has when the time is up', async () => {
    const stop = new AbortController();
    const slow = source((id) => {
      if (id === '3') stop.abort();
      return PRICES;
    });
    const r = await collect(config(pinned('1', 4), pinned('2', 1)), () => slow, stop.signal);
    expect(r.data).toHaveLength(3);
    expect(r).toMatchObject({ chosen: 5, failed: [expect.any(String), expect.stringContaining('out of time')] });
    expect(enough(r)).toBe(true);
  });

  it('writes a warning on one line', () => {
    expect(warning('50%\nleft')).toBe('::warning::50%25%0Aleft');
  });
});

describe('downloading safely', () => {
  it('stops reading over the limit, whatever Content-Length says', async () => {
    const res = () => new Response(new Uint8Array(100), { headers: { 'content-length': '5' } });
    expect(await readBytes(res(), 100)).toHaveLength(100);
    await expect(readBytes(res(), 99)).rejects.toThrow('over 99 bytes');
  });

  it('refuses a file that unpacks to too much', () => {
    const packed = gzipSync('a'.repeat(1000));
    expect(decodeFile(packed, 1000)).toHaveLength(1000);
    expect(() => decodeFile(packed, 999)).toThrow();
  });

  it('reports an unreachable portal as a network error, also when the time is up', async () => {
    const stop = new AbortController();
    const fetchFn = fetchUntil(stop.signal, (_url, init) =>
      init?.signal?.aborted ? Promise.reject(init.signal.reason) : Promise.reject(new TypeError('fetch failed')),
    );
    await expect(fetchFn('https://example.test')).rejects.toBeInstanceOf(NetworkError);
    stop.abort(new Error('out of time'));
    await expect(fetchFn('https://example.test')).rejects.toThrow('out of time');
  });
});
