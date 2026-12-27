import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChainConfig, type Config, pickChains } from './chains.ts';
import type { Source } from './collect.ts';
import { buildFeed, type StoreData } from './feed.ts';
import type { PromoRow } from './files.ts';
import { MAX_GIVEN, packChains, readGiven, unpackChains } from './given.ts';
import { gather, parseRun } from './run.ts';

const NOW = new Date('2026-12-27T08:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const victory: ChainConfig = {
  id: '7290696200003',
  name: 'ויקטורי',
  portal: 'laib',
  stores: { '009': { name: 'הארבעה 6' }, '016': { name: 'סלמה 53' } },
};
const machsanei: ChainConfig = {
  id: '7290661400001',
  name: 'מחסני השוק',
  portal: 'laib',
  stores: { '097': { name: 'אינטרנט' } },
};
const shufersal: ChainConfig = {
  id: '7290027600007',
  name: 'שופרסל',
  portal: 'shufersal',
  stores: { '1': { name: 'א' } },
};
const laib = [victory, machsanei];

const promo: PromoRow = {
  barcodes: ['7290000000114'],
  description: '2 ב-10',
  start: '2026-12-01',
  end: '2026-12-31',
  rewardType: '1',
  minQty: 2,
  discountedPrice: 10,
  discountRate: null,
  clubOnly: false,
  coupon: false,
  timed: false,
  groups: 1,
};
const store = (chain: ChainConfig, id: string, over: Partial<StoreData> = {}): StoreData => ({
  key: `${chain.id}-${id}`,
  chain: chain.id,
  name: `${chain.name} ${id}`,
  city: '5000',
  online: false,
  prices: [
    { barcode: '7290000000114', price: 7.9, name: 'לחם אחיד', size: '750 גרם' },
    { barcode: '7290000000121', price: 9 },
  ],
  promos: [promo],
  ...over,
});
const data = [store(victory, '9'), store(victory, '16', { promos: [] }), store(machsanei, '97', { online: true })];
/** A packed file with one thing changed. */
// biome-ignore lint/suspicious/noExplicitAny: the point is to break the shape
const packed = (change: (file: any) => void = () => {}, at = hoursAgo(1)) => {
  const file = JSON.parse(packChains(data, at));
  change(file);
  return JSON.stringify(file);
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'given-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const save = async (text: string) => {
  const path = join(dir, 'laib.json');
  await writeFile(path, text);
  return path;
};

describe('choosing chains', () => {
  it('picks by portal or by chain id, and refuses one that is not in the config', () => {
    const all = [shufersal, ...laib];
    expect(pickChains(all, 'laib')).toEqual(laib);
    expect(pickChains(all, '7290661400001,shufersal')).toEqual([shufersal, machsanei]);
    expect(() => pickChains(all, 'laib,nope')).toThrow('nope');
  });

  it('reads the command line', () => {
    expect(parseRun(['site'])).toEqual({ out: 'site' });
    expect(parseRun(['--only', 'laib', 'laib.json'])).toEqual({ out: 'laib.json', only: 'laib' });
    expect(parseRun(['site', '--given', 'laib=mac/a=b.json'])).toEqual({
      out: 'site',
      given: { chains: 'laib', file: 'mac/a=b.json' },
    });
    expect(() => parseRun(['site', '--given', 'laib'])).toThrow('--given');
    expect(() => parseRun(['--only', 'laib'])).toThrow('file');
    expect(() => parseRun(['site', '--only', 'laib', '--given', 'laib=x'])).toThrow('--only');
  });
});

describe('the file of chains read elsewhere', () => {
  it('gives back the same stores, prices and promotions, with the time they were read', () => {
    const back = unpackChains(packed(), laib, NOW);
    expect(back).toEqual(data.map((s) => ({ ...s, readAt: hoursAgo(1).toISOString() })));
  });

  it('writes a name once, however many stores sell the product', () => {
    expect(packChains(data, NOW).split('לחם אחיד')).toHaveLength(2);
  });

  it('refuses a file 3 days old, from the future, of another version, or with no usable date', () => {
    expect(unpackChains(packed(undefined, hoursAgo(71)), laib, NOW)).toHaveLength(3);
    expect(() => unpackChains(packed(undefined, hoursAgo(72)), laib, NOW)).toThrow('3 days');
    expect(() => unpackChains(packed(undefined, hoursAgo(-2)), laib, NOW)).toThrow('future');
    expect(() =>
      unpackChains(
        packed((f) => (f.version = 2)),
        laib,
        NOW,
      ),
    ).toThrow('version');
    for (const at of [undefined, 5, 'yesterday'])
      expect(() =>
        unpackChains(
          packed((f) => (f.readAt = at)),
          laib,
          NOW,
        ),
      ).toThrow('date');
  });

  it('refuses what is not the expected JSON, without quoting it', () => {
    for (const bad of ['', '::set-env::x', '[]', 'null', '5', '{"version":1}'])
      expect(() => unpackChains(bad, laib, NOW)).toThrow(/^(not JSON|not the expected|unknown version|no usable date)/);
    expect(() =>
      unpackChains(
        packed((f) => (f.stores = {})),
        laib,
        NOW,
      ),
    ).toThrow('not the expected');
  });

  it('drops the stores of any other chain, so the file cannot replace what the job reads itself', () => {
    const text = packChains([store(shufersal, '1'), ...data], hoursAgo(1));
    expect(unpackChains(text, laib, NOW).map((s) => s.chain)).not.toContain(shufersal.id);
  });

  it('drops malformed stores and rows, and keeps the rest', () => {
    const back = unpackChains(
      packed((f) => {
        f.stores[0].prices.push(['7290000000138', '5'], ['7290000000138', -1], ['__proto__', 5], null, 'x', [
          '7290000000138',
          1e9,
        ]);
        f.stores[0].promos.push(null, [], { barcodes: 5 }, [['7290000000114'], 5]);
        f.stores[1].id = '../1';
        f.stores[2].name = { toString: 1 };
        f.stores.push(null, 'x', { ...f.stores[0] }, { ...f.stores[0], id: '3', prices: [] });
      }),
      laib,
      NOW,
    );
    expect(back).toEqual([{ ...data[0], readAt: hoursAgo(1).toISOString() }]);
  });

  it('drops a promotion with a bad number, rather than show a better deal than there is', () => {
    for (const [field, value] of [
      [5, '6'],
      [5, 1e6],
      [8, null],
      [9, 'x'],
    ] as const) {
      const [first] = unpackChains(
        packed((f) => {
          f.stores[0].promos[0][field] = value;
        }),
        laib,
        NOW,
      );
      expect(first?.promos).toEqual([]);
    }
  });

  it('leaves out names that are not text, and cuts long ones', () => {
    const [first] = unpackChains(
      packed((f) => {
        f.products['7290000000114'] = [{}, 5];
        f.products['7290000000121'] = ['א'.repeat(5000), ''];
      }),
      laib,
      NOW,
    );
    expect(first?.prices[0]).toEqual({ barcode: '7290000000114', price: 7.9 });
    expect(first?.prices[1]?.name).toHaveLength(200);
  });

  it('only warns when the file is missing, too big, a link, or bad', async () => {
    const good = await save(packed());
    expect(await readGiven(good, laib, NOW)).toMatchObject({ data: { length: 3 }, failed: [] });

    const link = join(dir, 'link.json');
    await symlink(good, link);
    const bad = await readGiven(link, laib, NOW);
    expect(bad).toEqual({
      data: [],
      failed: ['ויקטורי, מחסני השוק: left out (the file of chains read elsewhere is not a plain file)'],
    });
    expect((await readGiven(join(dir, 'none.json'), laib, NOW)).failed).toEqual([expect.stringContaining('missing')]);
    expect((await readGiven(dir, laib, NOW)).data).toEqual([]);
    expect((await readGiven(await save('x'.repeat(MAX_GIVEN + 1)), laib, NOW)).failed[0]).toContain('over');
    expect((await readGiven(await save('{'), laib, NOW)).failed[0]).toContain('not JSON');
  });

  it('says which chain is missing from the file, or has fewer stores than usual', async () => {
    const path = await save(packed((f) => (f.stores = f.stores.slice(0, 1))));
    const r = await readGiven(path, laib, NOW);
    expect(r.data).toHaveLength(1);
    expect(r.failed).toEqual([
      'ויקטורי: 1 of 2 stores in the file of chains read elsewhere',
      'מחסני השוק: left out (not in the file of chains read elsewhere)',
    ]);
  });
});

describe('putting the chains together', () => {
  const config: Config = { city: { codes: ['5000'], names: [] }, chains: [shufersal, ...laib] };
  const PRICES = '<Items><Item><ItemCode>7290000000114</ItemCode><ItemPrice>5</ItemPrice></Item></Items>';
  const source: Source = { stores: async () => null, file: async (k) => (k === 'PriceFull' ? PRICES : null) };
  const never = new AbortController().signal;
  const run = (file: string, src = source) => {
    const asked: string[] = [];
    const sourceOf = (c: ChainConfig) => {
      asked.push(c.name);
      return src;
    };
    return gather(config, { chains: 'laib', file }, sourceOf, never, () => NOW).then((r) => ({ ...r, asked }));
  };

  it('never contacts the portal of the given chains, and dates each store', async () => {
    const r = await run(await save(packed()));
    expect(r.asked).toEqual(['שופרסל']);
    const { stores } = buildFeed(r.data, NOW).stores;
    expect(stores.map((s) => [s.key, s.updatedAt])).toEqual([
      ['7290027600007-1', NOW.toISOString()],
      ['7290696200003-9', hoursAgo(1).toISOString()],
      ['7290696200003-16', hoursAgo(1).toISOString()],
      ['7290661400001-97', hoursAgo(1).toISOString()],
    ]);
  });

  it('publishes the other chains when the file is missing or bad', async () => {
    for (const file of [join(dir, 'none.json'), await save('{"version":1')]) {
      const r = await run(file);
      expect(r.data.map((s) => s.chain)).toEqual([shufersal.id]);
      expect(r.failed).toHaveLength(1);
    }
  });

  it('does not let a good file stand in for the chains this job failed to read', async () => {
    const down: Source = { stores: async () => null, file: async () => null };
    await expect(run(await save(packed()), down)).rejects.toThrow('Only 0 of 1 stores');
  });
});
