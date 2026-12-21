import type { PromoRow } from './files.ts';

/**
 * A promotion as the feed stores it (ADR-0010):
 * - counted: `[unitPrice, minQty, clubOnly, description]`, the price per unit once the list's
 *   quantity reaches `minQty` (club-only ones are shown, and the app doesn't count them);
 * - shown only: `[description]` ("1+1", time-limited, multi-group).
 */
export type FeedPromo = [number, number, 0 | 1, string] | [string];

const round = (n: number) => Math.round(n * 100) / 100;
const MAX_DESCRIPTION = 60;

/** Is the promotion running on `day` (yyyy-mm-dd)? Dates are ISO-like, so strings compare. */
export const activeOn = (p: PromoRow, day: string) =>
  (!p.start || p.start.slice(0, 10) <= day) && (!p.end || p.end.slice(0, 10) >= day);

/**
 * What a promotion means for one item at its regular price, or null when it can't be shown.
 * "N for ₪X" (reward types 1, 10): X is the price of N units. A sale price (3): the unit price.
 * A percentage (2): the rate off the regular price, since one group can hold hundreds of items
 * and its `DiscountedPrice` is only right for the first.
 */
export function promoFor(p: PromoRow, regular: number): FeedPromo | null {
  if (p.coupon) return null;
  const description = p.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
  if (!description) return null;
  if (p.timed || p.groups > 1) return [description];
  let unit: number | null = null;
  const minQty = p.minQty > 0 ? p.minQty : 1;
  if ((p.rewardType === '1' || p.rewardType === '10') && p.discountedPrice !== null && minQty >= 1) {
    unit = p.discountedPrice / minQty;
  } else if (p.rewardType === '3' && p.discountedPrice !== null) {
    unit = p.discountedPrice;
  } else if (p.rewardType === '2' && p.discountRate !== null && p.discountRate > 0 && p.discountRate < 100) {
    unit = regular * (1 - p.discountRate / 100);
  } else {
    return [description];
  }
  // A "deal" that isn't cheaper than the shelf price is noise (or a misread field).
  if (!(unit > 0 && unit < regular)) return null;
  return [round(unit), minQty, p.clubOnly ? 1 : 0, description];
}

/** The most useful promotion for an item: the cheapest counted one for everyone, else for club members, else one to show. */
export function bestPromo(promos: readonly PromoRow[], regular: number, day: string): FeedPromo | undefined {
  let best: FeedPromo | undefined;
  const rank = (f: FeedPromo) => (f.length === 1 ? 2 : f[2]);
  for (const p of promos) {
    if (!activeOn(p, day)) continue;
    const f = promoFor(p, regular);
    if (!f) continue;
    if (
      !best ||
      rank(f) < rank(best) ||
      (rank(f) === rank(best) && f.length === 4 && best.length === 4 && f[0] < best[0])
    ) {
      best = f;
    }
  }
  return best;
}
