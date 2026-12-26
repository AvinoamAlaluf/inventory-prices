import { type FileKind, newestFiles } from './cerberus.ts';
import { readBytes } from './download.ts';
import { decodeFile } from './files.ts';

/**
 * The laibcatalog.co.il portal (Victory, Machsanei HaShuk, H. Cohen). Each chain has a public
 * page there (e.g. /victory/index.html) that reads this JSON API: no login, no postbacks.
 *
 * - list: GET /webapi/api/getfiles?edi=<chain> returns the day's files, `[{ fileName, … }]`;
 * - download: GET /webapi/<chain>/<fileName>, a gzipped UTF-8 XML with the usual tags.
 * - The list is emptied overnight and fills up again in the morning, so the job runs after that.
 * - The portal's older page (NBCompetitionRegulations.aspx) no longer lists these files.
 */
export const LAIB = 'https://laibcatalog.co.il/webapi';

/** The file names in the API's answer; anything else in it is ignored. */
export function laibFileNames(json: unknown): string[] {
  if (!Array.isArray(json)) return [];
  return json
    .map((f: unknown) => (f && typeof f === 'object' ? (f as { fileName?: unknown }).fileName : null))
    .filter((n) => typeof n === 'string');
}

export class LaibSource {
  private files: Promise<ReturnType<typeof newestFiles>> | null = null;
  private readonly chain: string;
  private readonly get: (url: string) => Promise<Response>;

  constructor(chain: string, get: (url: string) => Promise<Response>) {
    this.chain = chain;
    this.get = get;
  }

  /** The newest file of a kind, as text; null when the chain hasn't published one. */
  async file(kind: FileKind, storeId = '0'): Promise<string | null> {
    this.files ??= this.list();
    const f = (await this.files).get(kind === 'Stores' ? 'Stores' : `${kind}-${storeId}`);
    if (!f) return null;
    const res = await this.get(`${LAIB}/${this.chain}/${encodeURIComponent(f.name)}`);
    return decodeFile(await readBytes(res));
  }

  private async list(): Promise<ReturnType<typeof newestFiles>> {
    const res = await this.get(`${LAIB}/api/getfiles?edi=${this.chain}`);
    const names = laibFileNames(await res.json());
    if (names.length === 0) throw new Error('the portal lists no files (it is empty overnight)');
    return newestFiles(names, this.chain);
  }
}
