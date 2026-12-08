/** Inline citation tokens look like [[s3]] and sit right after the claim they support. */
export const CITATION_RE = /\[\[(s\d+)\]\]/g;

export function extractSourceIds(text: string): string[] {
  const ids = new Set<string>();
  for (const m of text.matchAll(CITATION_RE)) ids.add(m[1]);
  return [...ids];
}

/** Split text into plain strings and citation ids, for rendering chips. */
export function splitCitations(text: string): Array<string | { sourceId: string }> {
  const out: Array<string | { sourceId: string }> = [];
  let last = 0;
  for (const m of text.matchAll(CITATION_RE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ sourceId: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function publisherFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
