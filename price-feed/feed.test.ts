import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { chooseStores, displayName } from './chains.ts';
import { buildFeed, shardOf } from './feed.ts';
import { decodeFile, type PromoRow, parsePrices, parsePromos, parseStores, storeKey } from './files.ts';
import { activeOn, bestPromo, promoFor } from './promos.ts';
import { newestFileUrl } from './shufersal.ts';
import { decode, text } from './xml.ts';

// Trimmed from real Shufersal files (2026-12-21).
const STORES = `\uFEFF<asx:abap><asx:values><STORES>
<STORE><STOREID>1</STOREID><STORENAME>שלי ת"א- בן יהודה</STORENAME><ADDRESS>בן יהודה 79</ADDRESS><CITY>5000</CITY></STORE>
<STORE><STOREID>413</STOREID><STORETYPE>2</STORETYPE><STORENAME>שופרסל ONLINE</STORENAME><ADDRESS>WWW.SHUFERSAL.CO.IL</ADDRESS><CITY>7900</CITY></STORE>
<STORE><STOREID>12</STOREID><STORENAME>דיל חיפה</STORENAME><ADDRESS>x</ADDRESS><CITY>4000</CITY></STORE>
<STORE><STOREID>abc</STOREID><STORENAME>bad</STORENAME><CITY>5000</CITY></STORE>
</STORES></asx:values></asx:abap>`;

const PRICES = `<root><Items>
<Item><ItemCode>7290000066318</ItemCode><ItemName>במבה 80 ג</ItemName><ItemPrice>5.90</ItemPrice></Item>
<Item><ItemCode>7290004131074</ItemCode><ItemPrice>7.35</ItemPrice></Item>
<Item><ItemCode>123</ItemCode><ItemPrice>3.00</ItemPrice></Item>
<Item><ItemCode>7290000000001</ItemCode><ItemPrice>0</ItemPrice></Item>
</Items></root>`;

const promo = (
  over: string,
  items = '<PromotionItem><ItemCode>7290000066318</ItemCode><RewardType>10</RewardType><MinQty>6.00</MinQty><DiscountedPrice>25.00</DiscountedPrice></PromotionItem>',
) => `
<Promotion><PromotionDescription>6ב25 חטיפים &amp; עוד</PromotionDescription>
<PromotionStartDateTime>2026-12-01T00:00:00.000</PromotionStartDateTime><PromotionEndDateTime>2026-12-31T23:59:00.000</PromotionEndDateTime>
<PromotionDays /><ClubID>0 - כלל הלקוחות</ClubID><AdditionalIsCoupon>0</AdditionalIsCoupon>
<Groups><Group><PromotionItems>${items}</PromotionItems></Group></Groups>${over}</Promotion>`;

const row = (over: Partial<PromoRow>): PromoRow => ({
  barcodes: ['7290000066318'],
  description: '6ב25',
  start: '2026-12-01',
  end: '2026-12-31',
  rewardType: '10',
  minQty: 6,
  discountedPrice: 25,
  discountRate: null,
  clubOnly: false,
  coupon: false,
  timed: false,
  groups: 1,
  ...over,
});

describe('reading the files', () => {
  it('reads tags in any case, with a BOM, empty tags and entities', () => {
    expect(text('<A>x &amp; &#1488;</A>', 'a')).toBe('x & א');
    expect(text('<Days />', 'Days')).toBe('');
    expect(decode('&lt;b&gt;')).toBe('<b>');
  });

  it('reads stores, marking the online one, and skips malformed ids', () => {
    expect(parseStores(STORES)).toEqual([
      { storeId: '1', name: 'שלי ת"א- בן יהודה', city: '5000', address: 'בן יהודה 79', online: false },
      { storeId: '413', name: 'שופרסל ONLINE', city: '7900', address: 'WWW.SHUFERSAL.CO.IL', online: true },
      { storeId: '12', name: 'דיל חיפה', city: '4000', address: 'x', online: false },
    ]);
  });

  it('reads prices with real barcodes only', () => {
    expect(parsePrices(PRICES)).toEqual([
      { barcode: '7290000066318', price: 5.9, name: 'במבה 80 ג' },
      { barcode: '7290004131074', price: 7.35 },
    ]);
  });

  it('reads a promotion: club, coupon, days, groups', () => {
    const [p] = parsePromos(`<Promotions>${promo('')}</Promotions>`);
    expect(p).toMatchObject({
      barcodes: ['7290000066318'],
      rewardType: '10',
      minQty: 6,
      discountedPrice: 25,
      clubOnly: false,
    });
    expect(p?.description).toBe('6ב25 חטיפים & עוד');
    const [club] = parsePromos(promo('').replace('0 - כלל הלקוחות', '2 - מועדון אשראי'));
    expect(club?.clubOnly).toBe(true);
  });

  it('picks the newest file link of the right kind', () => {
    const html = `<a href="https://x.blob.core.windows.net/p/PriceFull7290027600007-001-001-20261220-030000.gz?sv=1&amp;se=2">a</a>
      <a href="https://x.blob.core.windows.net/p/PriceFull7290027600007-001-001-20261221-030000.gz?sv=1&amp;se=2">b</a>
      <a href="https://x.blob.core.windows.net/p/Price7290027600007-001-001-20261221-200000.gz?sv=1">c</a>`;
    expect(newestFileUrl(html, 'PriceFull')).toBe(
      'https://x.blob.core.windows.net/p/PriceFull7290027600007-001-001-20261221-030000.gz?sv=1&se=2',
    );
    expect(newestFileUrl(html, 'PromoFull')).toBeNull();
  });

  it('decodes gzip, UTF-16 and UTF-8 files', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<Root>טיב</Root>', 'utf16le')]);
    expect(decodeFile(utf16)).toBe('<Root>טיב</Root>');
    expect(decodeFile(gzipSync(Buffer.from('\uFEFF<Root>a</Root>')))).toBe('<Root>a</Root>');
    expect(decodeFile(gzipSync(utf16))).toBe('<Root>טיב</Root>');
  });
});

describe('choosing stores', () => {
  const city = { codes: ['5000'], names: ['תל אביב', 'ת"א', 'יפו'] };
  const shufersal = { id: '7290027600007', name: 'שופרסל', portal: 'shufersal' as const, extraStores: ['413'] };

  it('takes the city by code, and the extra stores', () => {
    const chosen = chooseStores(parseStores(STORES), shufersal, city);
    expect(chosen.map((s) => s.storeId)).toEqual(['1', '413']);
    expect(storeKey('7290027600007', '001')).toBe('7290027600007-1');
  });

  it('matches the city by name only when the file gives no code', () => {
    const rows = parseStores(`<Stores>
      <Store><StoreID>032</StoreID><StoreName>בן צבי תל אביב</StoreName><Address>unknown</Address><City>0</City></Store>
      <Store><StoreID>054</StoreID><StoreName>ת"א - אחד העם</StoreName><City>0</City></Store>
      <Store><StoreID>001</StoreID><StoreName>יוחננוף מפוח</StoreName><City>0</City></Store>
      <Store><StoreID>070</StoreID><StoreName>יפו</StoreName><City>6600</City></Store>
    </Stores>`);
    const chain = { id: '7290803800003', name: 'יוחננוף', portal: 'cerberus' as const };
    expect(chooseStores(rows, chain, city).map((s) => s.storeId)).toEqual(['32', '54']);
  });

  it('adds pinned stores, with their names, whether or not the chain listed them today', () => {
    const chain = {
      id: '7290058140886',
      name: 'רמי לוי',
      portal: 'cerberus' as const,
      stores: { '039': { name: 'אינטרנט', online: true }, '733': { name: 'בן יהודה 23' } },
    };
    expect(chooseStores([], chain, city)).toEqual([
      { storeId: '39', name: 'אינטרנט', city: '', address: '', online: true },
      { storeId: '733', name: 'בן יהודה 23', city: '5000', address: '', online: false },
    ]);
    const listed = parseStores(
      '<Store><StoreID>733</StoreID><StoreName>בן יהודה תל אביב</StoreName><City>5000</City></Store>',
    );
    expect(chooseStores(listed, chain, city).map((s) => s.name)).toEqual(['בן יהודה 23', 'אינטרנט']);
  });

  it.each([
    ['', '5000'],
    ['0', '5000'],
    ['6600', '6600'],
    ['חולון', 'חולון'],
  ])('gives a pinned branch the configured city only when its file has none: "%s"', (written, published) => {
    const chain = {
      id: '7290873255550',
      name: 'טיב טעם',
      portal: 'cerberus' as const,
      stores: { '070': { name: 'יפו' }, '519': { name: 'ליקוט רמת החייל', online: true } },
    };
    const row = (id: string) =>
      `<Store><StoreID>${id}</StoreID><StoreName>סניף</StoreName><City>${written}</City></Store>`;
    const chosen = chooseStores(parseStores(`<Stores>${row('070')}${row('519')}</Stores>`), chain, city);
    expect(chosen.map((s) => [s.storeId, s.city])).toEqual([
      ['70', published],
      ['519', written], // an online store isn't in a city
    ]);
  });

  it("puts the chain's name first unless the store's name has it", () => {
    const row = { storeId: '1', name: 'שלי ת"א- בן יהודה', city: '5000', address: '', online: false };
    expect(displayName(shufersal, row)).toBe('שופרסל שלי ת"א- בן יהודה');
    expect(displayName(shufersal, { ...row, name: 'שופרסל ONLINE' })).toBe('שופרסל ONLINE');
  });
});

describe('promotions', () => {
  it('turns "N for ₪X" and sale prices into a unit price, and a percentage into one off the shelf price', () => {
    expect(promoFor(row({}), 5.9)).toEqual([4.17, 6, 0, '6ב25']);
    expect(promoFor(row({ rewardType: '3', minQty: 1, discountedPrice: 4.5 }), 5.9)).toEqual([4.5, 1, 0, '6ב25']);
    expect(promoFor(row({ rewardType: '2', minQty: 1, discountRate: 50, discountedPrice: 13.21 }), 5.9)).toEqual([
      2.95,
      1,
      0,
      '6ב25',
    ]);
    expect(promoFor(row({ clubOnly: true }), 5.9)?.[2]).toBe(1);
  });

  it('shows "1+1", timed and multi-group deals as text, and drops coupons and deals that cost more', () => {
    expect(promoFor(row({ rewardType: '0', description: '1+1 שמפו' }), 20)).toEqual(['1+1 שמפו']);
    expect(promoFor(row({ timed: true }), 5.9)).toEqual(['6ב25']);
    expect(promoFor(row({ groups: 2 }), 5.9)).toEqual(['6ב25']);
    expect(promoFor(row({ coupon: true }), 5.9)).toBeNull();
    expect(promoFor(row({ discountedPrice: 60 }), 5.9)).toBeNull();
  });

  it('prefers a counted deal for everyone, then a club deal, then one to show; only active ones', () => {
    const club = row({ clubOnly: true, discountedPrice: 18 });
    const everyone = row({ discountedPrice: 27 });
    const shown = row({ rewardType: '0', description: '1+1' });
    expect(bestPromo([shown, club, everyone], 5.9, '2026-12-21')).toEqual([4.5, 6, 0, '6ב25']);
    expect(bestPromo([shown, club], 5.9, '2026-12-21')).toEqual([3, 6, 1, '6ב25']);
    expect(bestPromo([shown], 5.9, '2026-12-21')).toEqual(['1+1']);
    expect(activeOn(row({ end: '2026-12-20T23:59' }), '2026-12-21')).toBe(false);
    expect(bestPromo([row({ start: '2026-12-22' })], 5.9, '2026-12-21')).toBeUndefined();
  });
});

describe('buildFeed', () => {
  it('lists the stores and shards prices by the barcode’s last two digits, once per store', () => {
    const feed = buildFeed(
      [
        {
          key: '7290027600007-1',
          chain: '7290027600007',
          name: 'בן יהודה',
          city: '5000',
          online: false,
          prices: [
            { barcode: '7290000066318', price: 5.9 },
            { barcode: '7290000066318', price: 9 },
          ],
          promos: [row({})],
        },
        {
          key: '7290027600007-413',
          chain: '7290027600007',
          name: 'ONLINE',
          city: '7900',
          online: true,
          prices: [{ barcode: '7290000066318', price: 6.9 }],
          promos: [],
        },
      ],
      new Date('2026-12-21T04:00:00Z'),
    );
    expect(feed.stores.stores.map((s) => [s.key, s.online])).toEqual([
      ['7290027600007-1', false],
      ['7290027600007-413', true],
    ]);
    expect(shardOf('7290000066318')).toBe('18');
    expect(feed.shards.get('18')).toEqual({
      updatedAt: '2026-12-21T04:00:00.000Z',
      items: {
        '7290000066318': [
          [0, 5.9, [4.17, 6, 0, '6ב25']],
          [1, 6.9],
        ],
      },
    });
    expect(feed.stores.updatedAt).toBe('2026-12-21T04:00:00.000Z');
  });
});
