import { mkdirSync } from "node:fs";
import path from "node:path";

/**
 * On-disk layout of a project's video workspace. Paths stored in the database are relative to
 * `videoDir(projectId)` so the data folder can move.
 *
 *   data/projects/{id}/video/
 *     audio/            narration mp3 per segment + narration.wav
 *     assets/           images, logos and article captures prepared for use in scenes
 *     shared/           motion code the agent shares across chunks (its own design system)
 *     chunks/{chunkId}/ main.js + any modules for one chunk
 *     renders/          chunk mp4s, posters and the export
 *     uploads/          voiceovers the creator uploaded, as they sent them (see voiceover.ts)
 */
const DATA_ROOT = path.resolve(/*turbopackIgnore: true*/ process.env.KINETIC_DATA_DIR ?? "data");

export function videoDir(projectId: string) {
  if (!/^[a-z0-9]+$/.test(projectId)) throw new Error(`Invalid project id ${projectId}`);
  return path.join(DATA_ROOT, "projects", projectId, "video");
}

export function ensureVideoDirs(projectId: string) {
  const root = videoDir(projectId);
  for (const d of ["audio", "assets", "shared", "chunks", "renders"]) mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

export function chunkDir(projectId: string, chunkId: string) {
  if (!/^[a-z0-9_]+$/.test(chunkId)) throw new Error(`Invalid chunk id ${chunkId}`);
  return path.join(videoDir(projectId), "chunks", chunkId);
}

/** Resolve `rel` inside `base`, refusing anything that escapes it. */
export function resolveInside(base: string, rel: string) {
  const full = path.resolve(base, rel.replace(/^\/+/, ""));
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`Path escapes workspace: ${rel}`);
  return full;
}

export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

/** Frame size depends on the project's format (see FORMAT_SIZE); the frame rate doesn't. */
export const VIDEO = { fps: 30 } as const;
