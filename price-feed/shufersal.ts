/** Shufersal's own portal (prices.shufersal.co.il): files are linked from a page per category. */

/** Shufersal's chain id in the price files. */
export const SHUFERSAL = '7290027600007';
export const PORTAL = 'https://prices.shufersal.co.il';
/** The portal's file categories. */
export const CATEGORY = { priceFull: 2, promoFull: 4, stores: 5 } as const;

/** The newest file of a category for a store, from the portal's file table (HTML). */
export function newestFileUrl(html: string, kind: 'PriceFull' | 'PromoFull' | 'Stores'): string | null {
  const urls = [...html.matchAll(/href="(https:\/\/[^"]+)"/g)]
    .map((m) => (m[1] ?? '').replaceAll('&amp;', '&'))
    .filter((u) => new RegExp(`/${kind}\\d`, 'i').test(u));
  // File names end with a yyyymmdd-hhmmss (or -nnn) stamp, so a plain sort puts the newest last.
  const name = (u: string) => decodeURIComponent(u.split('?')[0]?.split('/').pop() ?? '');
  return urls.sort((a, b) => name(a).localeCompare(name(b))).pop() ?? null;
}
