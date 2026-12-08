import { CITATION_RE } from "@/lib/citations";

/**
 * The words actually spoken for a script segment: citation tokens removed, along with the space
 * before them ("somewhere [[s1]]." → "somewhere."). `map[i]` is the offset in the original text of
 * spoken character i, so narration timing can point back into the script.
 */
export function toSpoken(text: string): { spoken: string; map: number[] } {
  const remove = new Array<boolean>(text.length).fill(false);
  for (const m of text.matchAll(CITATION_RE)) {
    for (let i = m.index; i < m.index + m[0].length; i++) remove[i] = true;
    let j = m.index - 1;
    while (j >= 0 && text[j] === " ") remove[j--] = true;
    // Keep one space if the citation sits between two words.
    const after = text[m.index + m[0].length];
    if (j >= 0 && after && /\S/.test(after) && !/[.,;:!?)]/.test(after)) remove[j + 1] = false;
  }
  let spoken = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (remove[i]) continue;
    spoken += text[i];
    map.push(i);
  }
  // Trim, keeping the map aligned.
  const lead = spoken.length - spoken.trimStart().length;
  const trimmed = spoken.trim();
  return { spoken: trimmed, map: map.slice(lead, lead + trimmed.length) };
}
