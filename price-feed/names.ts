import type { StoreData } from './feed.ts';

/**
 * The product-name index (ADR-0010, "Finding a product by name"): what the app searches to find
 * the barcode of a product that has none. `names/<NN>.json` holds every product with a word
 * that falls in shard NN, so the app reads one small file per word it looks for.
 *
 * `nameWords` and `nameShard` must give the same answers as `src/domain/priceNames.ts` in the
 * app; `names.test.ts` compares them.
 */

/** `[barcode, name, size, number of stores that sell it]`; size is "150 גרם" or "". */
export type NameEntry = [string, string, string, number];

export interface NameShard {
  updatedAt: string;
  items: NameEntry[];
}

export const NAME_SHARDS = 100;
/** Bounds one file's size. Past it, the products sold in the fewest stores are left out. */
export const MAX_PER_SHARD = 4000;
const MAX_NAME = 60;

const FINALS: Readonly<Record<string, string>> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
/** Units and joining words: in too many names to find anything by. Normalized spelling. */
const SKIP = new Set(
  'של עמ ללא בטעמ טעמ גרמ גר ליטר מל קג קילו קילוגרמ מיליליטר יח יחידות יחידה במשקל the and with ml gr kg'.split(' '),
);

/** The words of a name worth searching by: lowercase, final letters folded, no digits or quotes. */
export function nameWords(name: string): string[] {
  const words = name
    .normalize('NFKC')
    .replace(/[\u0591-\u05BD\u05BF-\u05C7'"`׳״‘’“”]/g, '')
    .replace(/[ךםןףץ]/g, (c) => FINALS[c] ?? c)
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 2 && !SKIP.has(w));
  return [...new Set(words)];
}

/**
 * A word's shard, from its first letter and the next one that isn't a vav or a yod. So singular
 * and plural, and full and short spelling (שוקולד, שקולד), fall in the same one.
 */
export function nameShard(word: string): string {
  const next = [...word.slice(1)].find((c) => c !== 'ו' && c !== 'י');
  const n = (word.charCodeAt(0) * 31 + (next?.charCodeAt(0) ?? 0)) % NAME_SHARDS;
  return String(n).padStart(2, '0');
}

/** The value given most often; the first one on a tie. */
function mostCommon(values: readonly string[]): string {
  const count = new Map<string, number>();
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/**
 * The index of every product in the feed. Chains write one product's name differently, and some
 * cut it at 20 letters, so the longest one is kept: it says the most.
 */
export function buildNames(data: readonly StoreData[], now: Date): Map<string, NameShard> {
  const updatedAt = now.toISOString();
  const products = new Map<string, { name: string; sizes: string[]; stores: number }>();
  for (const s of data) {
    const seen = new Set<string>();
    for (const { barcode, name = '', size = '' } of s.prices) {
      if (seen.has(barcode)) continue;
      seen.add(barcode);
      const clean = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
      if (!clean) continue;
      const p = products.get(barcode) ?? { name: '', sizes: [], stores: 0 };
      if (clean.length > p.name.length) p.name = clean;
      if (size) p.sizes.push(size);
      p.stores += 1;
      products.set(barcode, p);
    }
  }
  // Every shard is written, even an empty one: a missing file means a feed without an index.
  const shards = new Map<string, NameShard>();
  for (let n = 0; n < NAME_SHARDS; n++) shards.set(String(n).padStart(2, '0'), { updatedAt, items: [] });
  const byStores = [...products].sort(([a, p], [b, q]) => q.stores - p.stores || a.localeCompare(b));
  for (const [barcode, p] of byStores) {
    const entry: NameEntry = [barcode, p.name, mostCommon(p.sizes), p.stores];
    for (const shard of new Set(nameWords(p.name).map(nameShard))) {
      const items = shards.get(shard)?.items;
      if (items && items.length < MAX_PER_SHARD) items.push(entry);
    }
  }
  return shards;
}
