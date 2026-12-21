import { gunzipSync } from 'node:zlib';
import { blocks, num, text } from './xml.ts';

/**
 * The files every chain publishes under the price-transparency regulation (Stores, PriceFull,
 * PromoFull). Their tags are the same across chains; their case, encoding and packing are not.
 */

/** A downloaded file as text: gunzipped if packed, UTF-16 or UTF-8 by its byte-order mark. */
export function decodeFile(bytes: Uint8Array): string {
  let b = Buffer.from(bytes);
  if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2)).swap16().toString('utf16le');
  return b.toString('utf8').replace(/^\uFEFF/, '');
}

export interface StoreRow {
  storeId: string;
  name: string;
  /** As the file writes it: usually a settlement code (5000 = Tel Aviv), but "0" at some chains. */
  city: string;
  address: string;
  /** StoreType 2 (online) or 3 (both), or a name or address that says so. */
  online: boolean;
}

export interface PriceRow {
  barcode: string;
  price: number;
}

/** A promotion as written, before deciding whether it counts (see promos.ts). */
export interface PromoRow {
  barcodes: string[];
  description: string;
  start: string;
  end: string;
  rewardType: string;
  minQty: number;
  discountedPrice: number | null;
  discountRate: number | null;
  clubOnly: boolean;
  coupon: boolean;
  /** Limited to some days or hours. */
  timed: boolean;
  groups: number;
}

export const BARCODE = /^\d{8,14}$/;
/** Store ids appear as "1" in the stores file and "001" in file names. */
export const storeKey = (chainId: string, storeId: string) => `${chainId}-${Number(storeId)}`;

export function parseStores(xml: string): StoreRow[] {
  const out: StoreRow[] = [];
  for (const s of blocks(xml, 'STORE')) {
    const storeId = text(s, 'StoreID');
    if (!/^\d+$/.test(storeId)) continue;
    const name = text(s, 'StoreName');
    const address = text(s, 'Address');
    const type = text(s, 'StoreType');
    out.push({
      storeId: String(Number(storeId)),
      name,
      city: text(s, 'City'),
      address,
      online: type === '2' || type === '3' || /online|אונליין|www\./i.test(`${name} ${address}`),
    });
  }
  return out;
}

export function parsePrices(xml: string): PriceRow[] {
  const out: PriceRow[] = [];
  for (const item of blocks(xml, 'Item')) {
    const barcode = text(item, 'ItemCode');
    const price = num(text(item, 'ItemPrice'));
    if (BARCODE.test(barcode) && price !== null && price > 0) out.push({ barcode, price });
  }
  return out;
}

export function parsePromos(xml: string): PromoRow[] {
  const out: PromoRow[] = [];
  for (const p of blocks(xml, 'Promotion')) {
    const groups = [...blocks(p, 'Group')];
    const items = [...blocks(p, 'PromotionItem')];
    const first = items[0] ?? '';
    const barcodes = items.map((i) => text(i, 'ItemCode')).filter((c) => BARCODE.test(c));
    if (barcodes.length === 0) continue;
    out.push({
      barcodes,
      description: text(p, 'PromotionDescription'),
      start: text(p, 'PromotionStartDateTime'),
      end: text(p, 'PromotionEndDateTime'),
      rewardType: text(first, 'RewardType'),
      minQty: num(text(first, 'MinQty')) ?? 1,
      discountedPrice: num(text(first, 'DiscountedPrice')),
      discountRate: num(text(first, 'DiscountRate')),
      // "0 - כלל הלקוחות" is every customer; any other club is members only.
      clubOnly: !/^0(\s|$)/.test(text(p, 'ClubID') || '0'),
      coupon: text(p, 'AdditionalIsCoupon') === '1',
      timed: !!(text(p, 'PromotionDays') || text(p, 'PromotionStartHour') || text(p, 'PromotionEndHour')),
      groups: Math.max(groups.length, 1),
    });
  }
  return out;
}
