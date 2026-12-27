import type { StoreRow } from './files.ts';

/** Which chains and stores the job publishes (config.json, ADR-0010). */
export interface Config {
  city: {
    /** Settlement codes, as the Stores files write them (5000 = Tel Aviv). */
    codes: string[];
    /** Names to look for in a store's name or address when its file gives no code (some write "0"). */
    names: string[];
  };
  chains: ChainConfig[];
}

export interface PinnedStore {
  name: string;
  online?: boolean;
}

export interface ChainConfig {
  id: string;
  name: string;
  portal: 'shufersal' | 'cerberus' | 'laib';
  /** The chain's public Cerberus username (no password). */
  user?: string;
  /** Stores outside the city to add, e.g. an online store. */
  extraStores?: string[];
  /**
   * Stores always added, with their names for days the chain publishes no Stores file (Rami
   * Levy and Osher Ad publish one only now and then).
   */
  stores?: Record<string, PinnedStore>;
  /**
   * About how many stores a chain with no pinned ones has, to count them as lost on a day its
   * Stores file can't be read.
   */
  usualStores?: number;
}

/** The chains a comma-separated list names, each by its id or by its portal ("laib"), in the config's order. */
export function pickChains(chains: readonly ChainConfig[], names: string): ChainConfig[] {
  const wanted = names.split(',').map((n) => n.trim());
  const unknown = wanted.filter((n) => !chains.some((c) => c.id === n || c.portal === n));
  if (unknown.length > 0) throw new Error(`No such chain or portal in config.json: ${unknown.join(', ')}`);
  return chains.filter((c) => wanted.includes(c.id) || wanted.includes(c.portal));
}

const isCode = (city: string) => /^[1-9]\d*$/.test(city.trim());

/**
 * The stores to publish for one chain: in the city, extra, or pinned. A pinned branch is in the
 * configured city, so it gets that code when its file gives none: the app must not take it for a
 * branch that could be anywhere.
 */
export function chooseStores(rows: readonly StoreRow[], chain: ChainConfig, city: Config['city']): StoreRow[] {
  const extra = new Set(
    [...(chain.extraStores ?? []), ...Object.keys(chain.stores ?? {})].map((s) => String(Number(s))),
  );
  const inCity = (s: StoreRow) =>
    isCode(s.city)
      ? city.codes.includes(s.city.trim())
      : city.names.some((n) => `${s.name} ${s.address} ${s.city}`.includes(n));
  const pinned = new Map(
    Object.entries(chain.stores ?? {})
      .map(([id, p]) => [String(Number(id)), p] as const)
      .sort(([a], [b]) => Number(a) - Number(b)),
  );
  const pinnedCity = (fromFile: string, online: boolean) =>
    online || !/^0*$/.test(fromFile.trim()) ? fromFile : (city.codes[0] ?? fromFile);
  // A pinned store keeps its pinned name (some chains give two branches the same one).
  const chosen = rows
    .filter((s) => inCity(s) || extra.has(s.storeId))
    .map((s) => {
      const p = pinned.get(s.storeId);
      if (!p) return s;
      const online = s.online || p.online === true;
      return { ...s, name: p.name, city: pinnedCity(s.city, online), online };
    });
  const have = new Set(chosen.map((s) => s.storeId));
  for (const [storeId, p] of pinned) {
    if (have.has(storeId)) continue;
    const online = p.online === true;
    chosen.push({ storeId, name: p.name, city: pinnedCity('', online), address: '', online });
  }
  return chosen;
}

/** "שופרסל שלי ת"א- בן יהודה": the chain's name first, unless the store's name already has it. */
export const displayName = (chain: ChainConfig, store: StoreRow) =>
  store.name.includes(chain.name) ? store.name : `${chain.name} ${store.name}`.trim();
