import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { newestFiles } from './cerberus.ts';
import { type Config, chooseStores, displayName } from './chains.ts';
import { parsePrices, parseStores } from './files.ts';
import { LAIB, LaibSource, laibFileNames } from './laib.ts';

// Made up, in the shape the portal answers with (checked 2026-12-26).
const CHAIN = '7290696200003';
const STORES = `<Root><ChainID>${CHAIN}</ChainID><SubChains><SubChain><SubChainId>001</SubChainId><Stores>
<Store><StoreID>065</StoreID><StoreType>1</StoreType><StoreName>דוגמה</StoreName><Address>רחוב לדוגמה 1</Address><City>תל-אביב</City></Store>
<Store><StoreID>090</StoreID><StoreType>1</StoreType><StoreName>רחוקה</StoreName><Address>רחוב אחר 2</Address><City>חיפה</City></Store>
<Store><StoreID>097</StoreID><StoreType>2</StoreType><StoreName>אינטרנט</StoreName><Address>example.co.</Address><City></City></Store>
</Stores></SubChain></SubChains></Root>`;
const PRICES = `<Root><StoreID>065</StoreID><Items><Item><ItemCode>7290000000114</ItemCode><ItemName>לחם לדוגמה</ItemName>
<UnitQty>גרם</UnitQty><Quantity>750</Quantity><bIsWeighted>0</bIsWeighted><ItemPrice>7.9</ItemPrice></Item></Items></Root>`;
const FILES: Record<string, string> = {
  [`Stores${CHAIN}-000-20261226060100-060100.gz`]: STORES,
  [`PriceFull${CHAIN}-001-065-20261226-051153.gz`]: PRICES,
  [`PriceFull${CHAIN}-001-065-20261225-051153.gz`]: '<Root>yesterday</Root>',
  [`Price${CHAIN}-001-065-20261226-140000.gz`]: '<Root>changes only</Root>',
};
const list = Object.keys(FILES).map((fileName) => ({ branchNumber: 65, fileName, fileType: 'x' }));

function portal(answer: unknown = list) {
  const get = vi.fn(async (url: string) =>
    url === `${LAIB}/api/getfiles?edi=${CHAIN}`
      ? new Response(JSON.stringify(answer))
      : new Response(gzipSync(FILES[url.slice(`${LAIB}/${CHAIN}/`.length)] ?? '')),
  );
  return { get, source: new LaibSource(CHAIN, get) };
}

describe('the laibcatalog portal', () => {
  it('lists once, and downloads the newest file of a kind and store', async () => {
    const { get, source } = portal();
    const stores = parseStores((await source.file('Stores')) ?? '');
    expect(stores.map((s) => [s.storeId, s.city, s.online])).toEqual([
      ['65', 'תל-אביב', false],
      ['90', 'חיפה', false],
      ['97', '', true],
    ]);
    expect(parsePrices((await source.file('PriceFull', '65')) ?? '')).toEqual([
      { barcode: '7290000000114', price: 7.9, name: 'לחם לדוגמה', size: '750 גרם' },
    ]);
    expect(await source.file('PromoFull', '65')).toBeNull();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('fails when the list is empty, as it is overnight, so the chain is left out that day', async () => {
    await expect(portal([]).source.file('Stores')).rejects.toThrow('no files');
    expect(laibFileNames({ error: 'x' })).toEqual([]);
    expect(laibFileNames([null, 'x', { fileName: 5 }, { fileName: 'a.gz' }])).toEqual(['a.gz']);
  });

  it('reads the Stores file name, with its time written twice', () => {
    expect(newestFiles(Object.keys(FILES), CHAIN).get('Stores')).toMatchObject({ stamp: '20261226060100' });
  });

  it("config.json takes the chain's Tel Aviv and online stores, under their pinned names", () => {
    const config = JSON.parse(readFileSync('price-feed/config.json', 'utf8')) as Config;
    const victory = config.chains.find((c) => c.id === CHAIN);
    if (!victory) throw new Error('no Victory in config.json');
    const names = chooseStores(parseStores(STORES), victory, config.city).map((s) => displayName(victory, s));
    expect(names).toContain('ויקטורי דיזנגוף 224');
    expect(names).toContain('ויקטורי אינטרנט');
    expect(names.join()).not.toContain('רחוקה');
  });
});
