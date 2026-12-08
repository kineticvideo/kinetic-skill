import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SoundLevel, StyleSettings } from "@/db/schema";
import { soundEffect } from "@/lib/elevenlabs";
import { ffmpeg, peakDb, probeDuration } from "./ffmpeg";
import libraryJson from "./sfx/library/library.json";
import { videoDir } from "./paths";

/**
 * Sound effects under the narration. The motion agent places cues in a chunk's code (it knows when
 * every visual beat lands); sounds come from a shared library of pre-made effects, or are generated
 * for the project with ElevenLabs when nothing in the library fits. Cues are mixed under the voice
 * when a chunk renders, and again across the whole film on export.
 */

export interface LibrarySound {
  id: string;
  /** movement, hits, ui, data, tech, business, objects, people, places, transitions, stings, electronic, music. */
  category: string;
  /** What it sounds like and what it suits, for the motion agent. */
  description: string;
  /** Seconds (exact for loops, so they repeat without a seam). */
  duration: number;
  /** Repeats seamlessly: give its cue a duration to play it for as long as the visual needs. */
  loop?: boolean;
  /** Builds to its end (risers, swells, a drumroll): shortened from the start, so the peak still lands. */
  peak?: boolean;
  /** Music beds only: integrated loudness, so every bed sits at the same level under the voice. */
  lufs?: number;
  /** The ElevenLabs prompt that made it (scripts/build-sfx-library.mts); the newer sounds have none. */
  prompt?: string;
}

/**
 * The shared library: src/video/sfx/library/{id}.mp3, described in library.json. Music beds
 * (category "music") aren't cues: one plays under the whole video when the style picks it.
 */
export const SFX_LIBRARY: LibrarySound[] = libraryJson as LibrarySound[];

/** The music beds a video can play under its narration. */
export const MUSIC_BEDS = SFX_LIBRARY.filter((s) => s.category === "music");
export const MUSIC_IDS = MUSIC_BEDS.map((s) => s.id) as [string, ...string[]];

/** Sound effects the motion agent can cue (everything but the music beds). */
export const CUE_SOUNDS = SFX_LIBRARY.filter((s) => s.category !== "music");

const LIBRARY_DIR = path.resolve(import.meta.dirname, "sfx/library");
export const libraryFile = (id: string) => path.join(LIBRARY_DIR, `${id}.mp3`);

/** Library sounds whose files have been built. */
export function availableLibrary(): LibrarySound[] {
  return CUE_SOUNDS.filter((s) => existsSync(libraryFile(s.id)));
}

// ---------------------------------------------------------------- the project's own sounds

export interface ProjectSound {
  id: string;
  description: string;
  duration: number;
}

/** Generated sounds are capped per project; they're reusable across sections. */
export const MAX_PROJECT_SOUNDS = 30;

const projectSoundDir = (projectId: string) => path.join(videoDir(projectId), "audio", "sfx");
const projectSoundFile = (projectId: string, id: string) => path.join(projectSoundDir(projectId), `${id}.mp3`);
const manifestFile = (projectId: string) => path.join(projectSoundDir(projectId), "sounds.json");

export function listProjectSounds(projectId: string): ProjectSound[] {
  try {
    return JSON.parse(readFileSync(manifestFile(projectId), "utf8"));
  } catch {
    return [];
  }
}

/** Generate a new sound for this project from a description. */
export async function createProjectSound(
  projectId: string,
  input: { name: string; description: string; duration: number },
): Promise<ProjectSound> {
  const existing = listProjectSounds(projectId);
  if (existing.length >= MAX_PROJECT_SOUNDS) {
    throw new Error(`This project already has ${existing.length} custom sounds, the maximum. Reuse one of them or a library sound.`);
  }
  const base = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "sound";
  const taken = new Set([...SFX_LIBRARY.map((s) => s.id), ...existing.map((s) => s.id)]);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;

  mkdirSync(projectSoundDir(projectId), { recursive: true });
  const file = projectSoundFile(projectId, id);
  await finishSound(await soundEffect(input.description, input.duration), file);
  const sound = { id, description: input.description, duration: Math.round((await probeDuration(file)) * 100) / 100 };
  writeFileSync(manifestFile(projectId), JSON.stringify([...existing, sound], null, 2));
  return sound;
}

/**
 * Clean up a generated sound so cues land where they're placed and its length is what you hear:
 * trim leading and trailing silence, soften the end, and normalise the peak so library and custom sounds sit at comparable levels.
 */
export async function finishSound(mp3: Buffer, out: string): Promise<void> {
  const raw = `${out}.raw.mp3`;
  const wav = `${out}.tmp.wav`;
  writeFileSync(raw, mp3);
  try {
    await ffmpeg([
      "-i", raw,
      "-af", "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,afade=t=in:d=0.03,areverse",
      "-ar", "44100", "-ac", "2", wav,
    ]);
    const gain = Math.min(24, -1 - (await peakDb(wav)));
    await ffmpeg(["-i", wav, "-af", `volume=${gain.toFixed(2)}dB`, "-c:a", "libmp3lame", "-b:a", "160k", out]);
  } finally {
    rmSync(raw, { force: true });
    rmSync(wav, { force: true });
  }
}

/** A sound's file: the project's own sounds first, then the library. */
export function soundFile(projectId: string, id: string): string | null {
  if (!/^[a-z0-9-]+$/.test(id)) return null;
  const own = projectSoundFile(projectId, id);
  if (existsSync(own)) return own;
  const lib = libraryFile(id);
  return existsSync(lib) ? lib : null;
}

// ---------------------------------------------------------------- cues

/** One sound placed in a chunk, at chunk-relative seconds. */
export interface SoundCue {
  at: number;
  sound: string;
  volume: number;
  /** Play exactly this long (seconds): cut with a short fade if the sound is longer, looped if shorter. */
  duration?: number;
}

/** A sound's own length in seconds, from the project's manifest or the library. */
function soundLength(projectId: string, id: string): number | null {
  return listProjectSounds(projectId).find((s) => s.id === id)?.duration ?? SFX_LIBRARY.find((s) => s.id === id)?.duration ?? null;
}

/**
 * Sounds that go with a movement (whooshes, swipes, risers, transitions, loops) play exactly as
 * long as the animation they go with, so each of their cues needs a duration.
 */
const MOTION_KINDS = new Set(["movement", "transitions"]);
const isMotionSound = (id: string) => {
  const s = SFX_LIBRARY.find((x) => x.id === id);
  return !!s && (MOTION_KINDS.has(s.category) || !!s.loop || !!s.peak);
};

/** A one-shot sound may be slowed (pitch kept) to at most this much longer to fill its animation. */
export const MAX_STRETCH = 1.5;

/**
 * How a cue with a duration fits its sound to the animation's length:
 * longer sound → cut with a short fade (risers and swells lose their start instead, so the peak
 * still lands at the end); shorter → looped if it's a loop, slowed by up to MAX_STRETCH if not,
 * and otherwise played once (checkCues warns).
 */
function fitFilter(projectId: string, cue: { sound: string; duration?: number }): string {
  const d = cue.duration;
  const len = soundLength(projectId, cue.sound);
  if (!d || !len) return "";
  const lib = SFX_LIBRARY.find((s) => s.id === cue.sound);
  const fade = Math.min(0.12, d / 3);
  if (d < len - 0.02) {
    return lib?.peak
      ? `atrim=start=${(len - d).toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=${fade.toFixed(3)},`
      : `atrim=duration=${d.toFixed(3)},afade=t=out:st=${Math.max(0, d - fade).toFixed(3)}:d=${fade.toFixed(3)},`;
  }
  if (d <= len + 0.02) return "";
  if (lib?.loop) return `aloop=loop=-1:size=${Math.round(len * 48000)},atrim=duration=${d.toFixed(3)},afade=t=out:st=${Math.max(0, d - fade).toFixed(3)}:d=${fade.toFixed(3)},`;
  if (d <= len * MAX_STRETCH) return `atempo=${(len / d).toFixed(4)},`;
  return "";
}

export const MAX_CUES_PER_CHUNK = 60;

/** Keep cues that can play; describe the rest so the motion agent can fix them. */
export function checkCues(projectId: string, cues: SoundCue[], duration: number): { cues: SoundCue[]; warnings: string[] } {
  const warnings: string[] = [];
  const ok: SoundCue[] = [];
  for (const c of cues) {
    const len = soundLength(projectId, c.sound);
    if (len && soundFile(projectId, c.sound) && c.at >= 0 && c.at < duration) {
      if (!(c.duration && c.duration > 0)) {
        if (isMotionSound(c.sound)) warnings.push(`Sound "${c.sound}" at ${c.at.toFixed(2)}s has no duration: give it the length of the animation it plays over, so it neither runs past it nor stops early.`);
      } else {
        const lib = SFX_LIBRARY.find((s) => s.id === c.sound);
        if (!lib?.loop && c.duration > len * MAX_STRETCH + 0.02) {
          warnings.push(`Sound "${c.sound}" at ${c.at.toFixed(2)}s is ${len}s but its animation is ${c.duration.toFixed(2)}s: it can only stretch to ${(len * MAX_STRETCH).toFixed(2)}s, so it stops early. Pick a longer sound or one that loops.`);
        }
      }
    }
    if (!soundFile(projectId, c.sound)) warnings.push(`Unknown sound "${c.sound}" at ${c.at.toFixed(2)}s (skipped). Use an id from listSounds, or createSound.`);
    else if (c.at < 0 || c.at >= duration) warnings.push(`Sound "${c.sound}" at ${c.at.toFixed(2)}s is outside this chunk (0–${duration.toFixed(2)}s) and was skipped.`);
    else ok.push({
      at: Math.round(c.at * 1000) / 1000,
      sound: c.sound,
      volume: Math.min(1.5, Math.max(0, c.volume)),
      ...(c.duration && c.duration > 0 ? { duration: Math.round(Math.min(c.duration, duration - c.at) * 1000) / 1000 } : {}),
    });
  }
  if (ok.length > MAX_CUES_PER_CHUNK) warnings.push(`${ok.length} sound cues is too many; only the first ${MAX_CUES_PER_CHUNK} play.`);
  return { cues: ok.sort((a, b) => a.at - b.at).slice(0, MAX_CUES_PER_CHUNK), warnings };
}

export const soundLevel = (style: StyleSettings | null | undefined): SoundLevel => style?.sound ?? "subtle";

/** Overall effects level under the narration. Cue volumes scale this. */
const LEVEL_GAIN: Record<SoundLevel, number> = { off: 0, subtle: 0.45, punchy: 0.75 };

/** Where a chunk's cues are stored next to its render, so export can mix the whole film. */
export const cuesPathFor = (videoPath: string) => videoPath.replace(/\.mp4$/, ".sounds.json");

/** Where the video's music sits: integrated loudness before ducking (the narration is about −16). */
const MUSIC_LUFS = -31;

/** The video's music bed, if its style picks one that exists. */
export function musicFor(style: StyleSettings | null | undefined): LibrarySound | null {
  const bed = style?.music ? MUSIC_BEDS.find((m) => m.id === style.music) : undefined;
  return bed && existsSync(libraryFile(bed.id)) ? bed : null;
}

/**
 * The stretch of the video's music to lay under a render: `start` is film seconds (a section
 * starts where it sits in the film, so the bed continues seamlessly across sections), and the
 * film's own start and end fade in and out.
 */
export interface MusicSpan {
  bed: LibrarySound;
  start: number;
  duration: number;
  fadeIn: boolean;
  fadeOut: boolean;
}

/**
 * ffmpeg inputs and filter graph that lay sound cues and the music bed under the narration (input
 * `voiceInput`). Effects duck slightly while the voice speaks, music more so, and a limiter keeps
 * the sum from clipping. Returns null when there is nothing to mix.
 */
export function mixGraph(
  projectId: string,
  cues: Array<{ at: number; sound: string; volume: number; duration?: number }>,
  level: SoundLevel,
  voiceInput: number,
  firstInput: number,
  music?: MusicSpan | null,
): { inputs: string[]; filter: string; output: string } | null {
  const gain = LEVEL_GAIN[level];
  const playable = cues.flatMap((c) => {
    const file = soundFile(projectId, c.sound);
    return file && gain > 0 && c.volume > 0 ? [{ ...c, file }] : [];
  });
  if (!playable.length && !music) return null;
  const fmt = "aformat=sample_rates=48000:channel_layouts=stereo";
  const buses: string[] = [];
  const keys = (playable.length ? 1 : 0) + (music ? 1 : 0);
  const parts = [`[${voiceInput}:a]${fmt},asplit=${keys + 1}[voice]${Array.from({ length: keys }, (_, k) => `[key${k}]`).join("")}`];
  // Each distinct file is read once and split across its cues (an export can have hundreds).
  const files = [...new Set(playable.map((c) => c.file))];
  if (playable.length) {
    const uses = new Map(files.map((f) => [f, [] as number[]]));
    playable.forEach((c, i) => uses.get(c.file)!.push(i));
    files.forEach((f, k) => {
      const cues = uses.get(f)!;
      parts.push(`[${firstInput + k}:a]${fmt},asplit=${cues.length}${cues.map((i) => `[u${i}]`).join("")}`);
    });
    playable.forEach((c, i) => {
      const ms = Math.round(c.at * 1000);
      // A cue with a duration lasts exactly as long as its animation (fitFilter).
      parts.push(`[u${i}]${fitFilter(projectId, c)}volume=${(c.volume * gain).toFixed(3)},adelay=delays=${ms}:all=1[s${i}]`);
    });
    parts.push(
      playable.length === 1 ? "[s0]anull[sfx]" : `${playable.map((_, i) => `[s${i}]`).join("")}amix=inputs=${playable.length}:normalize=0:duration=longest[sfx]`,
      "[sfx][key0]sidechaincompress=threshold=0.03:ratio=3:attack=10:release=300[duck0]",
    );
    buses.push("[duck0]");
  }
  if (music) {
    const { bed, start, duration } = music;
    const key = `[key${keys - 1}]`;
    const vol = Math.pow(10, (MUSIC_LUFS - (bed.lufs ?? -24)) / 20);
    // Loop the bed from the film's start, so every section picks it up exactly where the last left off.
    const offset = start % bed.duration;
    const fades = [
      music.fadeIn ? "afade=t=in:d=1.5" : "",
      music.fadeOut ? `afade=t=out:st=${Math.max(0, duration - 2.5).toFixed(3)}:d=2.5` : "",
    ].filter(Boolean);
    parts.push(
      `[${firstInput + files.length}:a]${fmt},aloop=loop=-1:size=${Math.round(bed.duration * 48000)},atrim=start=${offset.toFixed(5)}:duration=${duration.toFixed(3)},asetpts=PTS-STARTPTS,volume=${vol.toFixed(3)}${fades.length ? `,${fades.join(",")}` : ""}[bed]`,
      `[bed]${key}sidechaincompress=threshold=0.02:ratio=4:attack=40:release=600[duck1]`,
    );
    buses.push("[duck1]");
  }
  parts.push(`[voice]${buses.join("")}amix=inputs=${buses.length + 1}:normalize=0:duration=first,alimiter=limit=0.97:level=disabled[mix]`);
  const inputs = [...files, ...(music ? [libraryFile(music.bed.id)] : [])];
  return { inputs: inputs.flatMap((f) => ["-i", f]), filter: parts.join(";"), output: "[mix]" };
}
