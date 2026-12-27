import { lstat, readFile } from 'node:fs/promises';
import type { ChainConfig } from './chains.ts';
import { usualStores } from './collect.ts';
import type { StoreData } from './feed.ts';
import { BARCODE, type PriceRow, type PromoRow, storeKey } from './files.ts';

/**
 * Chains read on another computer (ADR-0010, "Two chains read on the owner's Mac"): their stores
 * packed into one JSON file, which the daily job takes instead of asking their portal.
 *
 * - `version`, `readAt`: when the chains were read;
 * - `products`: `{ "<barcode>": [name, size] }`, once however many stores sell it;
 * - `stores`: `{ chain, id, name, city, online, prices: [[barcode, price]], promos: [PackedPromo] }`.
 *
 * It comes from outside the job, so it is read as untrusted: its size is checked before reading,
 * every field is checked, anything odd is dropped, and nothing in it is quoted in the log.
 */
const VERSION = 1;
/** The real file is about 7.5 MB. */
export const MAX_GIVEN = 20 * 1024 * 1024;
const HOUR = 3_600_000;
const MAX_AGE_DAYS = 3;
const MAX_STORES = 100;

/** `[barcodes, description, start, end, rewardType, minQty, discountedPrice, discountRate, flags, groups]`. */
type PackedPromo = [string[], string, string, string, string, number, number | null, number | null, number, number];
const CLUB = 1;
const COUPON = 2;
const TIMED = 4;

const packPromo = (p: PromoRow): PackedPromo => [
  p.barcodes,
  p.description,
  p.start,
  p.end,
  p.rewardType,
  p.minQty,
  p.discountedPrice,
  p.discountRate,
  (p.clubOnly ? CLUB : 0) | (p.coupon ? COUPON : 0) | (p.timed ? TIMED : 0),
  p.groups,
];

export function packChains(data: readonly StoreData[], readAt: Date): string {
  const products: Record<string, [string, string]> = {};
  for (const { barcode, name = '', size = '' } of data.flatMap((s) => s.prices)) {
    // The name index keeps the longest name too (names.ts).
    const p = products[barcode] ?? ['', ''];
    products[barcode] = [name.length > p[0].length ? name : p[0], p[1] || size];
  }
  const stores = data.map((s) => ({
    chain: s.chain,
    id: s.key.slice(s.chain.length + 1),
    name: s.name,
    city: s.city,
    online: s.online,
    prices: s.prices.map((p) => [p.barcode, p.price]),
    promos: s.promos.map(packPromo),
  }));
  return JSON.stringify({ version: VERSION, readAt: readAt.toISOString(), products, stores });
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const number = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100_000 ? v : null;
const isBarcode = (v: unknown): v is string => typeof v === 'string' && BARCODE.test(v);

function readPromo(v: unknown): PromoRow | null {
  const [codes, description, start, end, rewardType, minQty, price, rate, flags, groups] = list(v);
  const barcodes = list(codes).filter(isBarcode);
  if (barcodes.length === 0 || !text(description)) return null;
  // Without these a promotion could look better than it is: a coupon as a deal for everyone.
  const [min, flag, groupCount] = [number(minQty), number(flags), number(groups)];
  if (min === null || flag === null || groupCount === null) return null;
  return {
    barcodes,
    description: text(description),
    start: text(start, 40),
    end: text(end, 40),
    rewardType: text(rewardType, 10),
    minQty: min,
    discountedPrice: number(price),
    discountRate: number(rate),
    clubOnly: (flag & CLUB) !== 0,
    coupon: (flag & COUPON) !== 0,
    timed: (flag & TIMED) !== 0,
    groups: groupCount,
  };
}

function readStore(v: unknown, products: Json, chains: ReadonlySet<string>, readAt: string): StoreData | null {
  if (!isObject(v)) return null;
  const { chain, id } = v;
  if (typeof chain !== 'string' || !chains.has(chain)) return null;
  if (typeof id !== 'string' || !/^\d{1,6}$/.test(id)) return null;
  const name = text(v.name, 120).trim();
  const prices = list(v.prices).flatMap((entry) => {
    const [barcode, value] = list(entry);
    const price = number(value);
    if (!isBarcode(barcode) || !price) return [];
    const [productName, size] = list(products[barcode]);
    const row: PriceRow = { barcode, price };
    if (text(productName)) row.name = text(productName);
    if (text(size)) row.size = text(size, 30);
    return [row];
  });
  if (!name || prices.length === 0) return null;
  return {
    key: storeKey(chain, id),
    chain,
    name,
    city: text(v.city, 60),
    online: v.online === true,
    prices,
    promos: list(v.promos).flatMap((p) => readPromo(p) ?? []),
    readAt,
  };
}

/** The stores of `chains` in a packed file. Throws when the file as a whole can't be used. */
export function unpackChains(json: string, chains: readonly ChainConfig[], now: Date): StoreData[] {
  let file: unknown;
  try {
    file = JSON.parse(json);
  } catch {
    // The parser's own message quotes the file.
    throw new Error('not JSON');
  }
  if (!isObject(file)) throw new Error('not the expected format');
  if (file.version !== VERSION) throw new Error('unknown version');
  const readAt = new Date(typeof file.readAt === 'string' ? file.readAt : Number.NaN);
  const age = now.getTime() - readAt.getTime();
  if (Number.isNaN(age)) throw new Error('no usable date');
  // Two computers' clocks may differ a little.
  if (age < -HOUR) throw new Error('its date is in the future');
  if (age >= MAX_AGE_DAYS * 24 * HOUR) throw new Error(`at least ${MAX_AGE_DAYS} days old`);
  if (!Array.isArray(file.stores)) throw new Error('not the expected format');
  const products = isObject(file.products) ? file.products : {};
  const ids = new Set(chains.map((c) => c.id));
  const byKey = new Map<string, StoreData>();
  for (const raw of file.stores.slice(0, MAX_STORES)) {
    const s = readStore(raw, products, ids, readAt.toISOString());
    if (s && !byKey.has(s.key)) byKey.set(s.key, s);
  }
  return [...byKey.values()];
}

/** Reads the packed file at `path`. Never throws: without a usable one, its chains are left out. */
export async function readGiven(
  path: string,
  chains: readonly ChainConfig[],
  now: Date,
): Promise<{ data: StoreData[]; failed: string[] }> {
  const leftOut = (why: string) => ({
    data: [],
    failed: [`${chains.map((c) => c.name).join(', ')}: left out (the file of chains read elsewhere is ${why})`],
  });
  const info = await lstat(path).catch(() => null);
  if (!info) return leftOut('missing');
  if (!info.isFile()) return leftOut('not a plain file');
  if (info.size > MAX_GIVEN) return leftOut(`over ${MAX_GIVEN} bytes`);
  let data: StoreData[];
  try {
    data = unpackChains(await readFile(path, 'utf8'), chains, now);
  } catch (e) {
    return leftOut((e as Error).message);
  }
  const failed = chains.flatMap((c) => {
    const have = data.filter((s) => s.chain === c.id).length;
    if (have === 0) return [`${c.name}: left out (not in the file of chains read elsewhere)`];
    const usual = usualStores(c);
    return have < usual ? [`${c.name}: ${have} of ${usual} stores in the file of chains read elsewhere`] : [];
  });
  return { data, failed };
}
