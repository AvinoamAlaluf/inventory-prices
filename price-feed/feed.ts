import type { PriceRow, PromoRow } from './files.ts';
import { bestPromo, type FeedPromo } from './promos.ts';

/** One store's data for the feed. */
export interface StoreData {
  key: string;
  chain: string;
  name: string;
  city: string;
  online: boolean;
  prices: readonly PriceRow[];
  promos: readonly PromoRow[];
  /** When its prices were read, if not by this run (given.ts). */
  readAt?: string;
}

export interface FeedStore {
  key: string;
  chain: string;
  name: string;
  city: string;
  online: boolean;
  /** When this store's prices were read: some chains are read earlier than the rest. */
  updatedAt: string;
}

/** `[storeIndex, price]` or `[storeIndex, price, promo]`. */
export type FeedEntry = [number, number] | [number, number, FeedPromo];

/**
 * One shard file. `updatedAt` matches `stores.json`'s, so the app can tell when a shard and
 * the store list it reads the indexes against come from different days.
 */
export interface Shard {
  updatedAt: string;
  items: Record<string, FeedEntry[]>;
}

export interface Feed {
  stores: { updatedAt: string; stores: FeedStore[] };
  /** Shard name ("00"–"99", the barcode's last two digits) → its file. */
  shards: Map<string, Shard>;
}

export const shardOf = (barcode: string) => barcode.slice(-2).padStart(2, '0');

/** Build the feed (ADR-0010) from each store's prices and promotions, as of `now`. */
export function buildFeed(data: readonly StoreData[], now: Date): Feed {
  const updatedAt = now.toISOString();
  const day = updatedAt.slice(0, 10);
  const stores: FeedStore[] = [];
  const shards = new Map<string, Shard>();
  for (const s of data) {
    const index = stores.length;
    const { key, chain, name, city, online } = s;
    stores.push({ key, chain, name, city, online, updatedAt: s.readAt ?? updatedAt });
    const promosByItem = new Map<string, PromoRow[]>();
    for (const p of s.promos) {
      for (const b of p.barcodes) {
        const list = promosByItem.get(b);
        if (list) list.push(p);
        else promosByItem.set(b, [p]);
      }
    }
    const seen = new Set<string>();
    for (const { barcode, price } of s.prices) {
      if (seen.has(barcode)) continue;
      seen.add(barcode);
      const promo = bestPromo(promosByItem.get(barcode) ?? [], price, day);
      const shardName = shardOf(barcode);
      let shard = shards.get(shardName);
      if (!shard) {
        shard = { updatedAt, items: {} };
        shards.set(shardName, shard);
      }
      const entry: FeedEntry = promo ? [index, price, promo] : [index, price];
      shard.items[barcode] = shard.items[barcode] ?? [];
      shard.items[barcode].push(entry);
    }
  }
  return { stores: { updatedAt, stores }, shards };
}
