/**
 * The daily price job (ADR-0010): `node price-feed/run.ts <outDir>`.
 * For each chain in config.json: its Stores file, then each chosen store's PriceFull and
 * PromoFull files, one request at a time with a pause between them. Writes the sharded feed.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CerberusSession, newestFiles } from './cerberus.ts';
import type { ChainConfig, Config } from './chains.ts';
import { collect, enough, type Source, warning } from './collect.ts';
import { fetchUntil, NetworkError, readBytes } from './download.ts';
import { buildFeed } from './feed.ts';
import { decodeFile } from './files.ts';
import { LaibSource } from './laib.ts';
import { buildNames } from './names.ts';
import { CATEGORY, newestFileUrl, PORTAL } from './shufersal.ts';

const PAUSE_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Downloading stops here, leaving the job's 30 minutes room to build and publish what it has. */
const TIME_LIMIT_MS = 20 * 60_000;
const stop = new AbortController();
const fetchFn = fetchUntil(stop.signal);

async function get(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(60_000) }).catch((e: unknown) => e as Error);
    if (res instanceof Response && res.ok) return res;
    if (attempt >= 3 || stop.signal.aborted) {
      const what = `GET ${url.split('?')[0]} failed`;
      throw res instanceof Response ? new Error(`${what}: ${res.status}`) : new NetworkError(`${what}: ${res.message}`);
    }
    await sleep(2000 * attempt);
  }
}

function shufersal(): Source {
  const file = async (category: number, storeId: string, kind: 'PriceFull' | 'PromoFull' | 'Stores') => {
    const html = await (await get(`${PORTAL}/FileObject/UpdateCategory?catID=${category}&storeId=${storeId}`)).text();
    const url = newestFileUrl(html, kind);
    if (!url) return null;
    await sleep(PAUSE_MS);
    const bytes = await readBytes(await get(url));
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
  const session = new CerberusSession(chain.user, fetchFn);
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

function laib(chain: ChainConfig): Source {
  const portal = new LaibSource(chain.id, async (url) => {
    const res = await get(url);
    await sleep(PAUSE_MS);
    return res;
  });
  return {
    stores: () => portal.file('Stores'),
    file: (kind, storeId) => portal.file(kind, storeId),
  };
}

const SOURCES: Record<ChainConfig['portal'], (chain: ChainConfig) => Source> = { shufersal, cerberus, laib };

async function main() {
  const out = process.argv[2] ?? 'feed';
  const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8')) as Config;
  const timer = setTimeout(() => stop.abort(new Error('out of time')), TIME_LIMIT_MS);
  const collected = await collect(config, (chain) => SOURCES[chain.portal](chain), stop.signal);
  clearTimeout(timer);
  const { data, chosen, failed } = collected;
  for (const line of failed) console.log(warning(line));
  if (!enough(collected)) throw new Error(`Only ${data.length} of ${chosen} stores downloaded`);

  const now = new Date();
  const feed = buildFeed(data, now);
  const names = buildNames(data, now);
  await mkdir(join(out, 'prices'), { recursive: true });
  await mkdir(join(out, 'names'), { recursive: true });
  await writeFile(join(out, 'stores.json'), JSON.stringify(feed.stores));
  for (const [name, shard] of feed.shards) await writeFile(join(out, 'prices', `${name}.json`), JSON.stringify(shard));
  for (const [name, shard] of names) await writeFile(join(out, 'names', `${name}.json`), JSON.stringify(shard));
  console.log(`Wrote ${feed.shards.size} shards for ${data.length} of ${chosen} stores`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
