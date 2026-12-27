import { type ChainConfig, type Config, chooseStores, displayName } from './chains.ts';
import { NetworkError } from './download.ts';
import type { StoreData } from './feed.ts';
import { parsePrices, parsePromos, parseStores, storeKey } from './files.ts';

/** Where a chain's files come from. Null: the chain didn't publish that file. */
export interface Source {
  stores(): Promise<string | null>;
  file(kind: 'PriceFull' | 'PromoFull', storeId: string): Promise<string | null>;
}

/** After this many stores in a row that couldn't be reached, the chain's other stores are skipped. */
const GIVE_UP_AFTER = 2;

export interface Collected {
  data: StoreData[];
  /** How many stores there should be, counting those of a chain that failed entirely. */
  chosen: number;
  /** What was skipped, one line per chain, for the log and the run's warnings. */
  failed: string[];
}

/** How many stores a chain should have, for a day its Stores file can't be read. */
export const usualStores = (chain: ChainConfig) => chain.usualStores ?? Object.keys(chain.stores ?? {}).length;

/**
 * Every chain's stores with their prices, one request at a time. What fails is skipped and
 * counted, and the rest goes on. Once `stop` aborts (the time limit), all that is left counts
 * as failed, so the run still gets to decide whether it has enough to publish.
 */
export async function collect(
  config: Config,
  sourceOf: (chain: ChainConfig) => Source,
  stop: AbortSignal,
): Promise<Collected> {
  const all: Collected = { data: [], chosen: 0, failed: [] };
  for (const chain of config.chains) {
    try {
      if (stop.aborted) throw new Error('out of time');
      const r = await collectChain(chain, config, sourceOf(chain), stop);
      all.data.push(...r.data);
      all.chosen += r.chosen;
      if (r.failed.length > 0)
        all.failed.push(`${chain.name}: ${r.failed.length} of ${r.chosen} stores skipped (${r.failed.join(', ')})`);
    } catch (e) {
      // A chain whose portal is down is left out today; the others still publish.
      all.chosen += usualStores(chain);
      all.failed.push(`${chain.name}: the whole chain skipped (${(e as Error).message})`);
    }
  }
  return all;
}

async function collectChain(
  chain: ChainConfig,
  config: Config,
  source: Source,
  stop: AbortSignal,
): Promise<{ data: StoreData[]; chosen: number; failed: string[] }> {
  const storesXml = await source.stores();
  const stores = chooseStores(storesXml ? parseStores(storesXml) : [], chain, config.city);
  // No file, or a web page in its place, at a chain with no pinned stores.
  if (stores.length === 0) throw new Error('no stores in its Stores file');
  console.log(
    `${chain.name}: ${stores.length} stores${storesXml ? '' : ' (no Stores file today: pinned stores only)'}`,
  );
  const data: StoreData[] = [];
  const failed: string[] = [];
  let unreachable = 0;
  for (const s of stores) {
    if (stop.aborted || unreachable >= GIVE_UP_AFTER) {
      failed.push(s.storeId);
      continue;
    }
    try {
      const pricesXml = await source.file('PriceFull', s.storeId);
      if (!pricesXml) throw new Error('no PriceFull file');
      const prices = parsePrices(pricesXml);
      // A maintenance page, or an empty file.
      if (prices.length === 0) throw new Error('no prices in the PriceFull file');
      const promosXml = await source.file('PromoFull', s.storeId);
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
      unreachable = 0;
      console.log(`  ${s.storeId} ${name}: ${prices.length} prices, ${promos.length} promotions`);
    } catch (e) {
      // A bad or missing file says nothing about the next store; a portal that hangs does.
      unreachable = e instanceof NetworkError ? unreachable + 1 : 0;
      failed.push(s.storeId);
      console.log(`  ${s.storeId} ${s.name}: skipped (${(e as Error).message})`);
      if (unreachable >= GIVE_UP_AFTER) console.log(`  ${chain.name}: not answering, its other stores are skipped`);
    }
  }
  return { data, chosen: stores.length, failed };
}

/** A run that lost most stores shouldn't replace yesterday's feed. */
export const enough = ({ data, chosen }: Collected) => data.length > 0 && data.length >= Math.ceil(chosen / 2);

/** A line that GitHub Actions shows as a warning on the run's page, also when the run is green. */
export const warning = (text: string) =>
  `::warning::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;
