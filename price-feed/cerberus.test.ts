import { describe, expect, it } from 'vitest';
import { CerberusSession, newestFiles, parseFileName } from './cerberus.ts';

describe('Cerberus file names', () => {
  it('reads kind, chain, store and time, with or without a sub-chain', () => {
    expect(parseFileName('PriceFull7290058140886-001-733-20261221-180006.gz')).toMatchObject({
      kind: 'PriceFull',
      chain: '7290058140886',
      storeId: '733',
      stamp: '20261221180006',
    });
    expect(parseFileName('Stores7290803800003-000-20261221-093153.xml')).toMatchObject({
      kind: 'Stores',
      storeId: '0',
    });
    expect(parseFileName('Price7290058140886-001-733-20261221-180006.gz')).toBeNull();
    expect(parseFileName('NULLPromoFull7290058140886-001-733-20261221.gz')).toBeNull();
  });

  it('keeps the newest file per kind and store, for this chain only', () => {
    const files = newestFiles(
      [
        'PriceFull7290058140886-001-733-20261221-060005.gz',
        'PriceFull7290058140886-001-733-20261221-180006.gz',
        'PriceFull7290058140886-001-733-20261220-230000.gz',
        'PromoFull7290058140886-001-055-20261221-060005.gz',
        'PriceFull7290000000000-001-733-20261222-000000.gz',
        'Stores7290058140886-000-20261219-050500.xml',
      ],
      '7290058140886',
    );
    expect([...files].map(([k, f]) => [k, f.name])).toEqual([
      ['PriceFull-733', 'PriceFull7290058140886-001-733-20261221-180006.gz'],
      ['PromoFull-55', 'PromoFull7290058140886-001-055-20261221-060005.gz'],
      ['Stores', 'Stores7290058140886-000-20261219-050500.xml'],
    ]);
  });
});

/** A fake portal: one user, sessions by cookie, and a switch to expire them. */
function portal(user: string) {
  const sessions = new Set<string>();
  let n = 0;
  const calls: string[] = [];
  const page = (token: string, cookie?: string) =>
    new Response(`<html><meta name="csrftoken" content="${token}"/></html>`, {
      headers: { 'content-type': 'text/html', ...(cookie ? { 'set-cookie': `cftpSID=${cookie}; path=/` } : {}) },
    });
  const fetchFn = async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url).replace('https://url.publishedprices.co.il', '');
    const cookie = new Headers(init?.headers).get('cookie')?.match(/cftpSID=(\w+)/)?.[1] ?? '';
    calls.push(path);
    if (path === '/login') return page('t0', `anon${++n}`);
    if (path === '/login/user') {
      const form = new URLSearchParams(String(init?.body));
      if (form.get('username') !== user || form.get('password') !== '' || form.get('csrftoken') !== 't0') {
        return new Response('', { status: 302, headers: { location: '/login' } });
      }
      const sid = `s${++n}`;
      sessions.add(sid);
      return new Response('', { status: 302, headers: { location: '/file', 'set-cookie': `cftpSID=${sid}; path=/` } });
    }
    // Logged out: the real portal redirects to the login page.
    if (!sessions.has(cookie)) {
      return new Response('', { status: 302, headers: { location: `/login?rurl=${encodeURIComponent(path)}` } });
    }
    if (path === '/file') return page('t1');
    if (path === '/file/json/dir') {
      return Response.json({
        aaData: [
          { fname: 'PriceFull7290058140886-001-733-20261221-180006.gz', type: 'file' },
          { fname: 'sub', type: 'folder' },
        ],
      });
    }
    if (path.startsWith('/file/d/'))
      return new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'application/gzip' } });
    return new Response('', { status: 404 });
  };
  return { fetchFn: fetchFn as typeof fetch, calls, expire: () => sessions.clear() };
}

describe('CerberusSession', () => {
  it('logs in with the public username and an empty password, then lists and downloads', async () => {
    const p = portal('RamiLevi');
    const s = new CerberusSession('RamiLevi', p.fetchFn);
    expect(await s.list()).toEqual(['PriceFull7290058140886-001-733-20261221-180006.gz']);
    expect(await s.download('PriceFull7290058140886-001-733-20261221-180006.gz')).toEqual(new Uint8Array([1, 2]));
    expect(p.calls).toEqual([
      '/login',
      '/login/user',
      '/file',
      '/file/json/dir',
      '/file/d/PriceFull7290058140886-001-733-20261221-180006.gz',
    ]);
  });

  it('logs in again once when the session expired', async () => {
    const p = portal('RamiLevi');
    const s = new CerberusSession('RamiLevi', p.fetchFn);
    await s.list();
    p.expire();
    expect(await s.download('x.gz')).toEqual(new Uint8Array([1, 2]));
    expect(p.calls.slice(4)).toEqual(['/file/d/x.gz', '/login', '/login/user', '/file', '/file/d/x.gz']);
  });

  it('says so when the login is refused', async () => {
    const s = new CerberusSession('nobody', portal('RamiLevi').fetchFn);
    await expect(s.list()).rejects.toThrow('login refused for nobody');
  });
});
