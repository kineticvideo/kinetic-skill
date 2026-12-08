/** Timeline geometry and chunk planning. Narration timing is the source of truth for video time. */

export interface TimedSegment {
  segmentId: string;
  start: number;
  end: number;
  /** True when a script heading sits right before this segment (a natural section boundary). */
  opensSection: boolean;
}

export const GAP_BETWEEN_BEATS = 0.35;
export const GAP_BEFORE_SECTION = 0.9;
export const LEAD_IN = 0.6;
export const TAIL = 1.2;

const MIN_CHUNK = 30;
const MAX_CHUNK = 60;
const MIN_LAST_CHUNK = 15;
/** The video's opening chunk is short, so the creator sees (and can react to) the look within minutes. */
const FIRST_CHUNK = 20;
const MIN_FIRST_CHUNK = 12;

/**
 * Group consecutive segments into review chunks of ~30–60s, preferring section boundaries.
 * With `opening` (the segments start at the beginning of the video), the first chunk instead
 * ends at the beat boundary closest to ~20s (at least ~12s).
 */
export function planChunks(timeline: TimedSegment[], opts: { opening?: boolean } = {}): string[][] {
  const groups: TimedSegment[][] = [];
  let current: TimedSegment[] = [];
  for (const seg of timeline) {
    if (current.length) {
      const dur = seg.start - current[0].start;
      const withNext = seg.end - current[0].start;
      const split =
        opts.opening && !groups.length
          ? dur >= MIN_FIRST_CHUNK && Math.abs(dur - FIRST_CHUNK) <= Math.abs(withNext - FIRST_CHUNK)
          : (seg.opensSection && dur >= MIN_CHUNK) || (withNext > MAX_CHUNK && dur >= MIN_CHUNK * 0.66);
      if (split) {
        groups.push(current);
        current = [];
      }
    }
    current.push(seg);
  }
  if (current.length) groups.push(current);

  const last = groups.at(-1);
  if (groups.length > 1 && last && last.at(-1)!.end - last[0].start < MIN_LAST_CHUNK) {
    groups[groups.length - 2].push(...last);
    groups.pop();
  }
  return groups.map((g) => g.map((s) => s.segmentId));
}

/** A chunk spans from the middle of the gap before its first segment to the middle of the gap after its last. */
export function chunkBounds(timeline: TimedSegment[], segmentIds: string[], total: number) {
  const first = timeline.findIndex((s) => s.segmentId === segmentIds[0]);
  const last = timeline.findIndex((s) => s.segmentId === segmentIds.at(-1));
  if (first < 0 || last < 0) return null;
  const start = first === 0 ? 0 : (timeline[first - 1].end + timeline[first].start) / 2;
  const end = last === timeline.length - 1 ? total : (timeline[last].end + timeline[last + 1].start) / 2;
  return { start: round(start), end: round(end) };
}

export const round = (n: number) => Math.round(n * 1000) / 1000;

export function formatTime(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
