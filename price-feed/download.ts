/** Downloads can't be trusted to be small, or to end: every file is read through here. */

/** The largest download accepted. The biggest real file is under 14 MB, even unpacked. */
export const MAX_DOWNLOAD = 50 * 1024 * 1024;

/** The portal couldn't be reached, or stopped answering (as opposed to a bad or missing file). */
export class NetworkError extends Error {}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `fetch` that also gives up when `stop` aborts, and fails with a NetworkError. */
export function fetchUntil(stop: AbortSignal, fetchFn: typeof fetch = (...a) => globalThis.fetch(...a)): typeof fetch {
  return async (url, init) => {
    const signal = init?.signal ? AbortSignal.any([init.signal, stop]) : stop;
    try {
      return await fetchFn(url, { ...init, signal });
    } catch (e) {
      throw new NetworkError(message(e));
    }
  };
}

/** A response's bytes, counted while reading: Content-Length may be missing or wrong. */
export async function readBytes(res: Response, max = MAX_DOWNLOAD): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read().catch((e: unknown) => {
      throw new NetworkError(message(e));
    });
    if (done) return new Uint8Array(Buffer.concat(chunks));
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`the download is over ${max} bytes`);
    }
    chunks.push(value);
  }
}
