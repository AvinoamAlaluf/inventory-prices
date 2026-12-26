import { readBytes } from './download.ts';

/**
 * The Cerberus portal (url.publishedprices.co.il), shared by Rami Levy, Yochananof, Osher Ad,
 * Tiv Taam and others. Each chain has its own login; the usernames are public (published under
 * the price-transparency regulation) and the passwords are empty.
 *
 * - login: GET /login gives a session cookie and a CSRF token (`<meta name="csrftoken">`);
 *   POST /login/user redirects to /file on success, back to /login on failure.
 * - list: POST /file/json/dir returns every file of the chain as DataTables JSON (`aaData`).
 * - download: GET /file/d/<name>.
 * - A session lasts about 30 minutes; an expired one answers with the login page.
 */

export const CERBERUS = 'https://url.publishedprices.co.il';

export type FileKind = 'PriceFull' | 'PromoFull' | 'Stores';

export interface FileName {
  kind: FileKind;
  chain: string;
  /** "0" for a chain-wide file (Stores). */
  storeId: string;
  /** yyyymmddhhmmss, for ordering. */
  stamp: string;
  name: string;
}

/**
 * `PriceFull7290058140886-001-733-20261221-180006.gz`, `Stores7290803800003-000-20261221-093153.xml`:
 * kind, chain, sub-chain (not in every name), store, date, time (twice at the laibcatalog portal:
 * `Stores7290696200003-000-20261226060100-060100.gz`). Others (`Price`, `Promo`,
 * the `NULL…` placeholders of a day without changes) are null.
 */
export function parseFileName(name: string): FileName | null {
  const m =
    /^(PriceFull|PromoFull|Stores)(\d{13})-(\d{1,4})-(?:(\d{1,4})-)?(\d{8})-?(\d{0,6})(?:-\d+)?\.(gz|xml)$/i.exec(name);
  if (!m) return null;
  const [, kind, chain = '', first = '', second, date = '', time = ''] = m;
  const k = kind?.toLowerCase();
  return {
    kind: k === 'pricefull' ? 'PriceFull' : k === 'promofull' ? 'PromoFull' : 'Stores',
    chain,
    storeId: String(Number(second ?? first)),
    stamp: date + time.padEnd(6, '0'),
    name,
  };
}

/** The newest file of each kind and store, for one chain (other chains' stray files are dropped). */
export function newestFiles(names: readonly string[], chain: string): Map<string, FileName> {
  const out = new Map<string, FileName>();
  for (const n of names) {
    const f = parseFileName(n);
    if (!f || f.chain !== chain) continue;
    const key = f.kind === 'Stores' ? 'Stores' : `${f.kind}-${f.storeId}`;
    const had = out.get(key);
    if (!had || f.stamp > had.stamp) out.set(key, f);
  }
  return out;
}

const CSRF = /<meta name="csrftoken" content="([^"]+)"/;

/** The portal's answer to a logged-out request: a redirect to /login (checked live), or the login page. */
const expired = (res: Response) =>
  (res.status >= 300 && res.status < 400 && /\/login/.test(res.headers.get('location') ?? '')) ||
  !!res.headers.get('content-type')?.includes('html');

export class CerberusSession {
  private readonly cookies = new Map<string, string>();
  private csrf: string | null = null;

  private readonly username: string;
  private readonly fetchFn: typeof fetch;

  // No parameter properties: Node runs this file by stripping types, which doesn't allow them.
  constructor(username: string, fetchFn: typeof fetch = (...a) => globalThis.fetch(...a)) {
    this.username = username;
    this.fetchFn = fetchFn;
  }

  /** Every file name the chain has published (the portal keeps a few days). */
  async list(): Promise<string[]> {
    return this.withSession(async () => {
      const body = new URLSearchParams({ csrftoken: this.csrf ?? '', iDisplayLength: '100000', cd: '/', sSearch: '' });
      const res = await this.request('/file/json/dir', { method: 'POST', body });
      if (expired(res) || !res.headers.get('content-type')?.includes('json')) return null;
      const json = (await res.json()) as { aaData?: { fname?: unknown; type?: unknown }[] };
      return (json.aaData ?? [])
        .filter((r) => r.type === 'file' && typeof r.fname === 'string')
        .map((r) => r.fname as string);
    });
  }

  async download(name: string): Promise<Uint8Array> {
    return this.withSession(async () => {
      const res = await this.request(`/file/d/${encodeURIComponent(name)}`);
      // An expired session redirects to the login page (or answers with it) instead of the file.
      if (expired(res)) return null;
      if (!res.ok) throw new Error(`Cerberus ${this.username}: ${name}: HTTP ${res.status}`);
      return await readBytes(res);
    });
  }

  /** Runs `call` logged in; when it reports an expired session (null), logs in again once. */
  private async withSession<T>(call: () => Promise<T | null>): Promise<T> {
    if (!this.csrf) await this.login();
    const first = await call();
    if (first !== null) return first;
    await this.login();
    const second = await call();
    if (second === null) throw new Error(`Cerberus ${this.username}: still logged out after logging in again`);
    return second;
  }

  private async login(): Promise<void> {
    this.cookies.clear();
    const page = await (await this.request('/login')).text();
    const token = CSRF.exec(page)?.[1];
    if (!token) throw new Error('Cerberus: no CSRF token on the login page');
    const body = new URLSearchParams({
      csrftoken: token,
      username: this.username,
      password: '',
      r: '',
      Submit: 'Sign in',
    });
    const res = await this.request('/login/user', { method: 'POST', body });
    const to = res.headers.get('location') ?? '';
    if (res.status < 300 || res.status >= 400 || /\/login/.test(to)) {
      throw new Error(`Cerberus: login refused for ${this.username}`);
    }
    const files = await (await this.request('/file')).text();
    this.csrf = CSRF.exec(files)?.[1] ?? null;
    if (!this.csrf) throw new Error(`Cerberus ${this.username}: no CSRF token after logging in`);
  }

  /** A request with the session's cookies; redirects are not followed, so their cookies are kept. */
  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await this.fetchFn(`${CERBERUS}${path}`, {
      ...init,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(60_000),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    return res;
  }
}
