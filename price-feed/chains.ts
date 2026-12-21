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
  portal: 'shufersal' | 'cerberus';
  /** The chain's public Cerberus username (no password). */
  user?: string;
  /** Stores outside the city to add, e.g. an online store. */
  extraStores?: string[];
  /**
   * Stores always added, with their names for days the chain publishes no Stores file (Rami
   * Levy and Osher Ad publish one only now and then).
   */
  stores?: Record<string, PinnedStore>;
}

const isCode = (city: string) => /^[1-9]\d*$/.test(city.trim());

/** The stores to publish for one chain: in the city, extra, or pinned. */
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
  // A pinned store keeps its pinned name (some chains give two branches the same one).
  const chosen = rows
    .filter((s) => inCity(s) || extra.has(s.storeId))
    .map((s) => {
      const p = pinned.get(s.storeId);
      return p ? { ...s, name: p.name, online: s.online || p.online === true } : s;
    });
  const have = new Set(chosen.map((s) => s.storeId));
  for (const [storeId, p] of pinned) {
    if (!have.has(storeId)) chosen.push({ storeId, name: p.name, city: '', address: '', online: p.online === true });
  }
  return chosen;
}

/** "שופרסל שלי ת"א- בן יהודה": the chain's name first, unless the store's name already has it. */
export const displayName = (chain: ChainConfig, store: StoreRow) =>
  store.name.includes(chain.name) ? store.name : `${chain.name} ${store.name}`.trim();
