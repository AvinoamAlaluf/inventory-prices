/**
 * The daily price job (ADR-0010): `node price-feed/run.ts <outDir>`.
 * For each chain in config.json: its Stores file, then each chosen store's PriceFull and
 * PromoFull files, one request at a time with a pause between them. Writes the sharded feed.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CerberusSession, newestFiles } from './cerberus.ts';
import { type ChainConfig, type Config, chooseStores, displayName } from './chains.ts';
import { buildFeed, type StoreData } from './feed.ts';
import { decodeFile, parsePrices, parsePromos, parseStores, storeKey } from './files.ts';
import { CATEGORY, newestFileUrl, PORTAL } from './shufersal.ts';

const PAUSE_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where a chain's files come from. Null: the chain didn't publish that file. */
interface Source {
  stores(): Promise<string | null>;
  file(kind: 'PriceFull' | 'PromoFull', storeId: string): Promise<string | null>;
}

async function get(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) }).catch((e: unknown) => e as Error);
    if (res instanceof Response && res.ok) return res;
    if (attempt >= 3)
      throw new Error(`GET ${url.split('?')[0]} failed: ${res instanceof Response ? res.status : res.message}`);
    await sleep(2000 * attempt);
  }
}

function shufersal(): Source {
  const file = async (category: number, storeId: string, kind: 'PriceFull' | 'PromoFull' | 'Stores') => {
    const html = await (await get(`${PORTAL}/FileObject/UpdateCategory?catID=${category}&storeId=${storeId}`)).text();
    const url = newestFileUrl(html, kind);
    if (!url) return null;
    await sleep(PAUSE_MS);
    const bytes = new Uint8Array(await (await get(url)).arrayBuffer());
    await sleep(PAUSE_MS);
    return decodeFile(bytes);
  };
  return {
    stores: () => file(CATEGORY.stores, '0', 'Stores'),
    file: (kind, storeId) => file(kind === 'PriceFull' ? CATEGORY.priceFull : CATEGORY.promoFull, storeId, kind),
  };
}

function cerberus(chain: ChainConfig): Source {
  if (!chain.user) throw new Error(`${chain.name}: no Cerberus user in config.json`);
  const session = new CerberusSession(chain.user);
  let files: Promise<ReturnType<typeof newestFiles>> | null = null;
  const download = async (key: string) => {
    files ??= session.list().then((names) => newestFiles(names, chain.id));
    const f = (await files).get(key);
    if (!f) return null;
    const bytes = await session.download(f.name);
    await sleep(PAUSE_MS);
    return decodeFile(bytes);
  };
  return {
    stores: () => download('Stores'),
    file: (kind, storeId) => download(`${kind}-${storeId}`),
  };
}

async function chainData(
  chain: ChainConfig,
  config: Config,
): Promise<{ data: StoreData[]; chosen: number; failed: string[] }> {
  const source = chain.portal === 'shufersal' ? shufersal() : cerberus(chain);
  const storesXml = await source.stores();
  const stores = chooseStores(storesXml ? parseStores(storesXml) : [], chain, config.city);
  console.log(
    `${chain.name}: ${stores.length} stores${storesXml ? '' : ' (no Stores file today: pinned stores only)'}`,
  );
  const data: StoreData[] = [];
  const failed: string[] = [];
  for (const s of stores) {
    try {
      const pricesXml = await source.file('PriceFull', s.storeId);
      if (!pricesXml) throw new Error('no PriceFull file');
      const promosXml = await source.file('PromoFull', s.storeId);
      const prices = parsePrices(pricesXml);
      const promos = promosXml ? parsePromos(promosXml) : [];
      const name = displayName(chain, s);
      data.push({
        key: storeKey(chain.id, s.storeId),
        chain: chain.id,
        name,
        city: s.city,
        online: s.online,
        prices,
        promos,
      });
      console.log(`  ${s.storeId} ${name}: ${prices.length} prices, ${promos.length} promotions`);
    } catch (e) {
      failed.push(`${chain.name} ${s.storeId}`);
      console.warn(`  ${s.storeId} ${s.name}: skipped (${(e as Error).message})`);
    }
  }
  return { data, chosen: stores.length, failed };
}

async function main() {
  const out = process.argv[2] ?? 'feed';
  const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8')) as Config;
  const data: StoreData[] = [];
  const failed: string[] = [];
  let chosen = 0;
  for (const chain of config.chains) {
    try {
      const r = await chainData(chain, config);
      data.push(...r.data);
      failed.push(...r.failed);
      chosen += r.chosen;
    } catch (e) {
      // A chain whose portal is down is left out today; the others still publish.
      failed.push(chain.name);
      console.warn(`${chain.name}: skipped (${(e as Error).message})`);
    }
  }
  // A run that lost most stores shouldn't replace yesterday's feed.
  if (data.length === 0 || data.length < Math.ceil(chosen / 2)) {
    throw new Error(`Only ${data.length} of ${chosen} stores downloaded`);
  }

  const feed = buildFeed(data, new Date());
  await mkdir(join(out, 'prices'), { recursive: true });
  await writeFile(join(out, 'stores.json'), JSON.stringify(feed.stores));
  for (const [name, shard] of feed.shards) await writeFile(join(out, 'prices', `${name}.json`), JSON.stringify(shard));
  console.log(
    `Wrote ${feed.shards.size} shards for ${data.length} stores${failed.length ? `; skipped ${failed.join(', ')}` : ''}`,
  );
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
