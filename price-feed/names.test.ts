import { describe, expect, it } from 'vitest';
import * as app from '../src/domain/priceNames';
import type { StoreData } from './feed.ts';
import { type PriceRow, parsePrices, sizeOf } from './files.ts';
import { buildNames, MAX_PER_SHARD, nameShard, nameWords } from './names.ts';

const NOW = new Date('2026-12-26T07:30:00Z');
const store = (key: string, prices: PriceRow[]): StoreData => ({
  key,
  chain: '1',
  name: key,
  city: '5000',
  online: false,
  prices,
  promos: [],
});
const entries = (shards: ReturnType<typeof buildNames>, word: string) => shards.get(nameShard(word))?.items ?? [];

describe('the name index', () => {
  it('splits names as the app does, so the app looks in the right file', () => {
    const names = [
      'חלב מועשר3% D+סידן 1ליטר',
      'קוטג׳ 5% שומן 250 גר',
      "צ'יפס זיגזג",
      'שׁוֹקוֹלָד מריר',
      'אל־על Coca-Cola ZERO',
      'סוכריות קרם חלב150ג רושן',
      'יין',
      'של',
      '',
    ];
    for (const n of names) {
      expect(nameWords(n)).toEqual(app.nameWords(n));
      expect(nameWords(n).map(nameShard)).toEqual(app.nameWords(n).map(app.nameShard));
    }
    expect(nameWords('סוכריות קרם חלב150ג רושן')).toEqual(['סוכריות', 'קרמ', 'חלב', 'רושנ']);
  });

  it('puts singular and plural, and full and short spelling, in one file', () => {
    expect(nameShard('ביצימ')).toBe(nameShard('ביצה'));
    expect(nameShard('שוקולד')).toBe(nameShard('שקולד'));
    expect(nameShard('יינ')).toMatch(/^\d\d$/);
  });

  it('keeps one entry a product: the longest name, the usual size, and how many stores sell it', () => {
    const shards = buildNames(
      [
        store('a', [{ barcode: '7290000000114', price: 7, name: 'לחם אחיד  פרוס', size: '750 גרם' }]),
        store('b', [{ barcode: '7290000000114', price: 8, name: 'לחם אחיד', size: '750 גרם' }]),
        store('c', [
          { barcode: '7290000000114', price: 8, name: 'לחם', size: '1 גרם' },
          { barcode: '7290000000114', price: 9, name: 'לחם שוב, אותו ברקוד' },
          { barcode: '7290000000121', price: 9 },
        ]),
      ],
      NOW,
    );
    expect(entries(shards, 'לחמ')).toEqual([['7290000000114', 'לחם אחיד פרוס', '750 גרם', 3]]);
    // Found by any of its words.
    expect(entries(shards, 'פרוס')).toHaveLength(1);
  });

  it('writes every file, even an empty one, and bounds the largest by dropping the rarest', () => {
    const many = Array.from({ length: MAX_PER_SHARD + 5 }, (_, n) => ({
      barcode: String(7290001000000 + n),
      price: 5,
      name: 'חלב',
    }));
    const popular = { barcode: '7290009999999', price: 5, name: 'חלב תנובה' };
    const shards = buildNames([store('a', [...many, popular]), store('b', [popular])], NOW);
    expect(shards.size).toBe(100);
    expect(entries(shards, 'חלב')).toHaveLength(MAX_PER_SHARD);
    expect(entries(shards, 'חלב')[0]).toEqual(['7290009999999', 'חלב תנובה', '', 2]);
  });
});

describe('names and sizes in the price files', () => {
  it('writes real sizes in one style, and drops the rest', () => {
    expect(sizeOf('גרם', '150.00')).toBe('150 גרם');
    expect(sizeOf('מיליליטר', '1000.00')).toBe('1 ליטר');
    expect(sizeOf('גרם', '1500')).toBe('1.5 ק״ג');
    expect(sizeOf('ליטר', '2')).toBe('2 ליטר');
    expect(sizeOf('קילוגרם', '1.00')).toBe('1 ק״ג');
    // Some chains write 1 when they don't know.
    expect(sizeOf('מיליליטר', '1')).toBe('');
    expect(sizeOf('יחידות', '1.00')).toBe('');
    expect(sizeOf('', '')).toBe('');
  });

  it('gives no size to goods sold by weight', () => {
    const item = (weighted: string) =>
      `<Item><ItemCode>7290000000114</ItemCode><ItemName>גבינה</ItemName><ItemPrice>5</ItemPrice><UnitQty>קילוגרם</UnitQty><Quantity>1.00</Quantity><bIsWeighted>${weighted}</bIsWeighted></Item>`;
    expect(parsePrices(item('1'))).toEqual([{ barcode: '7290000000114', price: 5, name: 'גבינה' }]);
    expect(parsePrices(item('0'))[0]?.size).toBe('1 ק״ג');
  });
});
