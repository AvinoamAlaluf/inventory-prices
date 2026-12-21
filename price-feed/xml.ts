/**
 * A small reader for the price-transparency files: flat XML with a fixed schema (regulation 2),
 * some with a BOM, tag case varying between chains. Not a general XML parser.
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#')
      return String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e.toLowerCase()] ?? '';
  });
}

/** Each `<tag>…</tag>` block's inner XML, in order. Matches the tag name without case. */
export function* blocks(xml: string, tag: string): Generator<string> {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi');
  for (const m of xml.matchAll(re)) yield m[1] ?? '';
}

/** The trimmed text of the first `<tag>` in a block; '' when missing or empty (`<tag />`). */
export function text(block: string, tag: string): string {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return m ? decode(m[1] ?? '').trim() : '';
}

/** A number, or null for empty or malformed text. */
export function num(s: string): number | null {
  if (s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
