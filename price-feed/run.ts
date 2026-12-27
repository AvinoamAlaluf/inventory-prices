/**
 * The daily price job (ADR-0010).
 *
 * - `run.ts <outDir>`: every chain, as the feed the app reads.
 * - `run.ts --only <chains> <file>`: just these chains, packed into one file (given.ts).
 * - `run.ts <outDir> --given <chains>=<file>`: the feed, with these chains from such a file.
 *   Their portal isn't contacted.
 *
 * `<chains>` is a portal or chain ids from config.json, separated by commas.
 *
 * For each chain in config.json: its Stores file, then each chosen store's PriceFull and
 * PromoFull files, one request at a time with a pause between them. Writes the sharded feed.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CerberusSession, newestFiles } from './cerberus.ts';
import { type ChainConfig, type Config, pickChains } from './chains.ts';
import { collect, enough, type Source, warning } from './collect.ts';
import { fetchUntil, NetworkError, readBytes } from './download.ts';
import { buildFeed, type StoreData } from './feed.ts';
import { decodeFile } from './files.ts';
import { packChains, readGiven } from './given.ts';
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

/** `--only` ends with this code when it wrote the file, but without one of the chains. */
export const CHAIN_MISSING = 3;

/** What to do, from the command line (see the top of the file). */
export interface Run {
  out: string;
  only?: string;
  given?: { chains: string; file: string };
}

export function parseRun(args: string[]): Run {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { only: { type: 'string' }, given: { type: 'string' } },
  });
  const [out] = positionals;
  if (values.only !== undefined) {
    if (values.given !== undefined) throw new Error('--only and --given do not go together');
    if (!out) throw new Error('--only needs the file to write');
    return { out, only: values.only };
  }
  if (values.given === undefined) return { out: out ?? 'feed' };
  const [, chains, file] = /^([^=]+)=(.+)$/.exec(values.given) ?? [];
  if (!chains || !file) throw new Error('--given takes <chains>=<file>');
  return { out: out ?? 'feed', given: { chains, file } };
}

/**
 * The stores to publish: every chain's own files, except the `given` chains, which come from a
 * file. Only the chains read here decide whether there is enough to publish: a missing file must
 * not stop them, and a good one must not hide that they failed.
 */
export async function gather(
  config: Config,
  given: Run['given'],
  sourceOf: (chain: ChainConfig) => Source,
  signal: AbortSignal,
  now = () => new Date(),
): Promise<{ data: StoreData[]; failed: string[] }> {
  const fromFile = given ? pickChains(config.chains, given.chains) : [];
  const chains = config.chains.filter((c) => !fromFile.includes(c));
  const here = await collect({ ...config, chains }, sourceOf, signal);
  for (const line of here.failed) console.log(warning(line));
  if (!enough(here)) throw new Error(`Only ${here.data.length} of ${here.chosen} stores downloaded`);
  if (!given) return here;
  const there = await readGiven(given.file, fromFile, now());
  for (const line of there.failed) console.log(warning(line));
  console.log(`${there.data.length} stores from the file of chains read elsewhere`);
  return { data: [...here.data, ...there.data], failed: [...here.failed, ...there.failed] };
}

async function writeFeed(out: string, data: readonly StoreData[]) {
  const now = new Date();
  const feed = buildFeed(data, now);
  const names = buildNames(data, now);
  await mkdir(join(out, 'prices'), { recursive: true });
  await mkdir(join(out, 'names'), { recursive: true });
  await writeFile(join(out, 'stores.json'), JSON.stringify(feed.stores));
  for (const [name, shard] of feed.shards) await writeFile(join(out, 'prices', `${name}.json`), JSON.stringify(shard));
  for (const [name, shard] of names) await writeFile(join(out, 'names', `${name}.json`), JSON.stringify(shard));
  console.log(`Wrote ${feed.shards.size} shards for ${data.length} stores`);
}

async function main() {
  const { out, only, given } = parseRun(process.argv.slice(2));
  const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8')) as Config;
  if (only) config.chains = pickChains(config.chains, only);
  const timer = setTimeout(() => stop.abort(new Error('out of time')), TIME_LIMIT_MS);
  const { data } = await gather(config, given, (chain) => SOURCES[chain.portal](chain), stop.signal);
  clearTimeout(timer);
  if (!only) return writeFeed(out, data);
  await writeFile(out, packChains(data, new Date()));
  const products = new Set(data.flatMap((s) => s.prices.map((p) => p.barcode))).size;
  console.log(`Wrote ${data.length} stores with ${products} products to one file`);
  if (config.chains.some((c) => !data.some((s) => s.chain === c.id))) process.exitCode = CHAIN_MISSING;
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
