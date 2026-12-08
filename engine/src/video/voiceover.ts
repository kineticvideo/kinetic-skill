import { customAlphabet } from "nanoid";
import type { NarrationWord, SegmentKind, VideoFormat } from "@/db/schema";
import { CITATION_RE } from "@/lib/citations";
import type { TranscriptWord } from "@/lib/elevenlabs";
import { toSpoken } from "./spoken";

/**
 * A voiceover the creator uploaded instead of choosing a voice. The file goes straight from the
 * browser to storage at `uploads/{key}`, and the project's voice becomes `upload:{key}`. Narration
 * then transcribes it with word timing and lines the script up with it; where the creator said
 * something different, the script is rewritten to match the recording.
 */

export const UPLOAD_EXTENSIONS = ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "webm", "mp4", "mov"] as const;
export const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
/** Longest voiceover per format, in seconds (short form is 30–90 s; a little slack over the top). */
export const MAX_VOICEOVER_SECONDS: Record<VideoFormat, number> = { horizontal: 15 * 60, vertical: 92 };
export const MIN_VOICEOVER_SECONDS = 5;

const nano = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 12);
const VOICE_PREFIX = "upload:";
const KEY_RE = new RegExp(`^vo-[a-z0-9]{12}\\.(${UPLOAD_EXTENSIONS.join("|")})$`);

export function newVoiceoverKey(filename: string): string | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return (UPLOAD_EXTENSIONS as readonly string[]).includes(ext) ? `vo-${nano()}.${ext}` : null;
}

export const isVoiceoverKey = (key: string) => KEY_RE.test(key);
export const voiceoverVoiceId = (key: string) => `${VOICE_PREFIX}${key}`;
export const voiceoverPath = (key: string) => `uploads/${key}`;

/** The upload's key when the project's voice is an uploaded voiceover, else null. */
export function uploadedVoiceover(voiceId: string | null | undefined): string | null {
  if (!voiceId?.startsWith(VOICE_PREFIX)) return null;
  const key = voiceId.slice(VOICE_PREFIX.length);
  return isVoiceoverKey(key) ? key : null;
}

/**
 * A project started from a voiceover: its title (from the file name) and its topic, which is also
 * the creator's first message to the agent.
 */
export function voiceoverStart(filename: string, about?: string): { title: string; topic: string } {
  const title = filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "My voiceover";
  const note = about?.trim() ? `\n\nWhat it's about: ${about.trim()}` : "";
  return {
    title,
    topic: `I already have a voiceover for this video ("${filename.slice(0, 120)}"). Skip the research and the script writing: turn my recording into the script, then let me choose the style.${note}`,
  };
}

/** Names and terms in the script, so the transcript spells them the way the script does. */
export function scriptKeyterms(segments: Array<{ kind: SegmentKind; text: string }>): string[] {
  const terms = new Set<string>();
  for (const s of segments) {
    if (s.kind !== "narration") continue;
    const tokens = toSpoken(s.text).spoken.split(/\s+/);
    tokens.forEach((t, i) => {
      const bare = t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      const sentenceStart = i === 0 || /[.!?…]["'”’)]*$/.test(tokens[i - 1]);
      const special = /\p{N}/u.test(bare) ? false : /\p{Lu}/u.test(bare.slice(1)) || (!sentenceStart && /^\p{Lu}/u.test(bare));
      if (special && bare.length > 1 && bare.length < 50 && !/[<>{}[\]\\]/.test(bare)) terms.add(bare);
    });
  }
  return [...terms].slice(0, 100);
}

// ---------------------------------------------------------------- lining the script up with the recording

export interface AlignInput {
  /** The current script, in order. Headings are kept or dropped; narration is kept, rewritten or dropped. */
  segments: Array<{ id: string; kind: SegmentKind; text: string }>;
  words: TranscriptWord[];
  format: VideoFormat;
}

export interface AlignedSegment {
  /** An existing segment id, or null for a segment of a rebuilt script. */
  id: string | null;
  kind: SegmentKind;
  /** The segment's text after alignment (unchanged, or rewritten to the recording's words). */
  text: string;
  changed: boolean;
  /** Absolute times in the recording; null for headings. */
  start: number | null;
  end: number | null;
  /** Word timing relative to `start`, with offsets into `text` (as narration words have). */
  words: NarrationWord[];
}

export interface AlignResult {
  segments: AlignedSegment[];
  /** True when the recording had little in common with the script and the script was rebuilt from it. */
  rebuilt: boolean;
  rewritten: number;
  removed: number;
}

const norm = (w: string) =>
  w
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

const endsSentence = (w: string) => /[.!?…]["'”’)\]]*$/.test(w);
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Below this share of matching words, the recording is treated as a different script. */
const MIN_MATCH = 0.35;
/** Words per beat when the script is rebuilt from the recording. */
const BEAT_WORDS: Record<VideoFormat, number> = { horizontal: 45, vertical: 22 };

interface ScriptToken {
  seg: number;
  n: string;
  /** Offsets into the segment's original (cited) text. */
  charStart: number;
  charEnd: number;
  spoken: string;
}

/**
 * Line the script up with the recording. Words are matched in order (longest common subsequence);
 * each spoken sentence then belongs to the script segment most of its matched words came from,
 * and sentences with no match are shared out over the segments around them. Segments whose words
 * differ from what was said take the recording's words, keeping their citations where the claim
 * they follow was still said; segments the recording skipped are dropped.
 */
export function alignVoiceover({ segments, words, format }: AlignInput): AlignResult {
  if (!words.length) throw new Error("No speech was found in the voiceover.");
  // With no script yet (a video started from a voiceover), the recording becomes the script.
  const narration = segments.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === "narration");

  const tokens: ScriptToken[] = [];
  narration.forEach(({ s }, k) => {
    const { spoken, map } = toSpoken(s.text);
    for (const m of spoken.matchAll(/\S+/g)) {
      const n = norm(m[0]);
      if (!n) continue;
      const end = m.index + m[0].length;
      tokens.push({ seg: k, n, charStart: map[m.index] ?? 0, charEnd: (map[end - 1] ?? 0) + 1, spoken: m[0] });
    }
  });

  // Transcript words that have letters or digits take part in matching.
  const said = words.map((w, j) => ({ j, n: norm(w.text) })).filter((w) => w.n);
  const matches = lcs(
    tokens.map((t) => t.n),
    said.map((w) => w.n),
  ).map(([a, b]) => [a, said[b].j] as const);

  const share = tokens.length ? matches.length / Math.max(tokens.length, said.length) : 0;
  if (!narration.length || share < MIN_MATCH) return rebuild(segments, words, format);

  const segOfWord = new Map<number, number>();
  const tokenOfWord = new Map<number, number>();
  for (const [t, j] of matches) {
    segOfWord.set(j, tokens[t].seg);
    tokenOfWord.set(j, t);
  }

  // Sentences of the recording, each decided by the segment most of its matched words belong to.
  const sentences = splitSentences(words);
  const owner: Array<number | null> = sentences.map((sent) => {
    const votes = new Map<number, number>();
    for (let j = sent.from; j < sent.to; j++) {
      const k = segOfWord.get(j);
      if (k !== undefined) votes.set(k, (votes.get(k) ?? 0) + 1);
    }
    let best: number | null = null;
    for (const [k, n] of votes) if (best === null || n > votes.get(best)! || (n === votes.get(best)! && k < best)) best = k;
    return best;
  });
  // Keep the script's order: a sentence can't go back to an earlier segment.
  let latest = -1;
  owner.forEach((k, i) => {
    if (k === null) return;
    if (k < latest) owner[i] = latest;
    latest = Math.max(latest, owner[i]!);
  });
  // Sentences with no matching words go to the skipped segments around them, in order, or else
  // stay with the segment before them (the first ones join the segment after).
  for (let i = 0; i < owner.length; ) {
    if (owner[i] !== null) {
      i++;
      continue;
    }
    let end = i;
    while (end < owner.length && owner[end] === null) end++;
    const prev = i > 0 ? owner[i - 1]! : -1;
    const next = end < owner.length ? owner[end]! : narration.length;
    const between = next - prev - 1;
    for (let r = i; r < end; r++) {
      owner[r] = between > 0 ? prev + 1 + Math.floor(((r - i) * between) / (end - i)) : prev >= 0 ? prev : next;
    }
    i = end;
  }

  const wordsOf = narration.map(() => [] as number[]);
  sentences.forEach((sent, i) => {
    for (let j = sent.from; j < sent.to; j++) wordsOf[owner[i]!].push(j);
  });

  const out: AlignedSegment[] = [];
  let rewritten = 0;
  let removed = 0;
  const narrationAt = new Map(narration.map(({ i }, k) => [i, k]));
  segments.forEach((s, i) => {
    const k = narrationAt.get(i);
    if (k === undefined) {
      out.push({ id: s.id, kind: s.kind, text: s.text, changed: false, start: null, end: null, words: [] });
      return;
    }
    const js = wordsOf[k];
    if (!js.length) {
      removed++;
      return;
    }
    const segTokens = tokens.map((t, ti) => ({ t, ti })).filter(({ t }) => t.seg === k);
    const saidHere = js.filter((j) => norm(words[j].text));
    const start = words[js[0]].start;
    const same = segTokens.length === saidHere.length && segTokens.every(({ t }, x) => t.n === norm(words[saidHere[x]].text));
    if (same) {
      out.push({
        id: s.id,
        kind: "narration",
        text: s.text,
        changed: false,
        start: round(start),
        end: round(words[js.at(-1)!].end),
        words: segTokens.map(({ t }, x) => timed(words[saidHere[x]], start, t.spoken, t.charStart, t.charEnd)),
      });
      return;
    }
    rewritten++;
    out.push({ ...rewrite(s.text, k, js, words, tokens, tokenOfWord), id: s.id, kind: "narration", changed: true });
  });

  // A heading with nothing left under it goes too.
  const kept = out.filter((s, i) => s.kind !== "heading" || out[i + 1]?.kind === "narration");
  return { segments: kept, rebuilt: false, rewritten, removed };
}

function timed(w: TranscriptWord, segStart: number, text: string, charStart: number, charEnd: number): NarrationWord {
  return { text, start: round(w.start - segStart), end: round(w.end - segStart), charStart, charEnd };
}

/**
 * A segment's text in the recording's words. Each citation follows the word its claim ended on,
 * when that word was still said in this segment.
 */
function rewrite(original: string, seg: number, js: number[], words: TranscriptWord[], tokens: ScriptToken[], tokenOfWord: Map<number, number>) {
  const citesAfter = new Map<number, string[]>();
  for (const m of original.matchAll(CITATION_RE)) {
    // The script word the citation follows (its token can include the punctuation after the citation).
    let t = -1;
    tokens.forEach((tok, ti) => {
      if (tok.seg === seg && tok.charStart < m.index) t = ti;
    });
    const j = js.find((j) => tokenOfWord.get(j) === t);
    if (t >= 0 && j !== undefined) citesAfter.set(j, [...(citesAfter.get(j) ?? []), m[0]]);
  }
  const start = words[js[0]].start;
  let text = "";
  const out: NarrationWord[] = [];
  for (const j of js) {
    if (text) text += " ";
    const w = words[j].text;
    const cites = citesAfter.get(j);
    const [, core, punct] = w.match(/^(.*?)([.,;:!?…"'”’)\]]*)$/)!;
    const at = text.length;
    text += cites ? `${core || w} ${cites.join(" ")}${core ? punct : ""}` : w;
    if (norm(w)) out.push(timed(words[j], start, w, at, at + (cites ? (core || w).length : w.length)));
  }
  return { text, start: round(start), end: round(words[js.at(-1)!].end), words: out };
}

/** The recording, as the script: beats of a few sentences, no headings. */
function rebuild(segments: AlignInput["segments"], words: TranscriptWord[], format: VideoFormat): AlignResult {
  const beats: number[][] = [];
  let beat: number[] = [];
  for (const sent of splitSentences(words)) {
    for (let j = sent.from; j < sent.to; j++) beat.push(j);
    if (beat.length >= BEAT_WORDS[format]) {
      beats.push(beat);
      beat = [];
    }
  }
  if (beat.length) {
    if (beats.length && beat.length < BEAT_WORDS[format] / 3) beats.at(-1)!.push(...beat);
    else beats.push(beat);
  }
  const out = beats.map((js): AlignedSegment => {
    const { text, start, end, words: timedWords } = rewrite("", -1, js, words, [], new Map());
    return { id: null, kind: "narration", text, changed: true, start, end, words: timedWords };
  });
  return { segments: out, rebuilt: true, rewritten: out.length, removed: segments.filter((s) => s.kind === "narration").length };
}

function splitSentences(words: TranscriptWord[]): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let from = 0;
  words.forEach((w, j) => {
    if (endsSentence(w.text) || j === words.length - 1) {
      out.push({ from, to: j + 1 });
      from = j + 1;
    }
  });
  return out;
}

/** Index pairs of a longest common subsequence of `a` and `b`, in order. */
export function lcs(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return [];
  // Rows of the DP table, one per element of `a`; Uint16 holds lengths up to 65k words.
  const w = m + 1;
  const table = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * w + j] = a[i] === b[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    }
  }
  const out: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push([i++, j++]);
    } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}
