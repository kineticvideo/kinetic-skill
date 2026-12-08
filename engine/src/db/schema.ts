/**
 * The shapes the engine works with. In the Kinetic app these come from its database tables; the
 * studio kit keeps them in plain files (scripts/studio/store.mts), so only the types are here.
 */
export type VideoFormat = "horizontal" | "vertical";
export type AssetKind = "image" | "logo" | "person" | "article" | "chart_data" | "upload";
export type SegmentKind = "heading" | "narration";
export type Vibe = "dramatic" | "energetic" | "neutral" | "chill";

/** How much sound design goes under the narration. Unset means "subtle". */
export type SoundLevel = "off" | "subtle" | "punchy";

export interface StyleSettings {
  colors: { background: string; text: string; accent: string; secondary?: string };
  font: string;
  vibe: Vibe;
  notes?: string;
  sound?: SoundLevel;
  /** A music bed from the sound library (e.g. "music-calm") played under the whole video; none when unset. */
  music?: string;
}

export interface Asset {
  id: string;
  projectId: string;
  sourceId: string | null;
  kind: AssetKind;
  url: string;
  caption: string | null;
  subject: string | null;
  addedAt: Date;
}

export interface NarrationWord {
  text: string;
  /** Seconds, relative to the start of this segment's audio. */
  start: number;
  end: number;
  /** Offsets into the segment's spoken text (citations stripped). */
  charStart: number;
  charEnd: number;
}

/** One narrated script segment. `start`/`end` place it on the video's timeline. */
export interface NarrationSegment {
  projectId: string;
  segmentId: string;
  textHash: string;
  spokenText: string;
  audioPath: string;
  audioDuration: number;
  start: number;
  end: number;
  words: NarrationWord[];
}

export interface SectionStoryboard {
  /** The section's main visual idea. */
  idea: string;
  /** What's on screen as it opens (flowing out of the previous section's ending). */
  opensWith: string;
  /** What's on screen as it ends (handing off to the next section). */
  endsOn: string;
}

export type ChunkStatus = "planned" | "generating" | "rendering" | "ready" | "approved" | "stale" | "failed";

/** A section of the video, labelled by time range. */
export interface Chunk {
  id: string;
  projectId: string;
  index: number;
  segmentIds: string[];
  start: number;
  end: number;
  status: ChunkStatus;
  videoPath: string | null;
  posterPath: string | null;
  revision: number;
  /** Revision of the previous section whose final frame this section's opening flows from. */
  handoffRevision: number | null;
  summary: string | null;
  storyboard: SectionStoryboard | null;
  basedOn: string[] | null;
  designedBy: string | null;
  codeChangedAt: Date | null;
  previewedAt: Date | null;
  error: string | null;
  updatedAt: Date;
}
