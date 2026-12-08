import { createHash } from "node:crypto";
import type { NarrationWord } from "@/db/schema";
import type { Alignment } from "@/lib/elevenlabs";
import { MODELS } from "@/mastra/models";
import { round } from "./plan";

/** Narration helpers shared with the Kinetic app: a cache key per spoken line, and word timing. */
export const hashOf = (voiceId: string, spoken: string) =>
  createHash("sha1").update(`${voiceId}|${MODELS.voice}|${spoken}`).digest("hex").slice(0, 12);

/** Split ElevenLabs character timing into words, with offsets into the original (cited) segment text. */
export function wordsFromAlignment(spoken: string, map: number[], alignment: Alignment): NarrationWord[] {
  const chars = alignment.characters;
  const aligned = chars.join("") === spoken;
  const words: NarrationWord[] = [];
  let i = 0;
  while (i < chars.length) {
    if (/\s/.test(chars[i])) {
      i++;
      continue;
    }
    const s = i;
    while (i < chars.length && !/\s/.test(chars[i])) i++;
    const e = i - 1;
    words.push({
      text: chars.slice(s, i).join(""),
      start: round(alignment.character_start_times_seconds[s]),
      end: round(alignment.character_end_times_seconds[e]),
      charStart: aligned ? (map[s] ?? 0) : s,
      charEnd: aligned ? (map[e] ?? 0) + 1 : i,
    });
  }
  return words;
}
