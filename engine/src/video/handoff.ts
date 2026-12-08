import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Chunk } from "@/db/schema";
import { ffmpeg } from "./ffmpeg";
import { ensureVideoDirs, videoDir } from "./paths";

/**
 * Chunks are review units, not separate clips: the viewer sees one continuous film. To make the
 * boundaries seamless, each chunk's opening starts from the exact last frame of the chunk before it
 * (the "handoff frame") and transforms out of it. Frames are pulled from the rendered video and
 * cached per revision.
 */
export interface Handoff {
  /** Path for env.loadImage(), e.g. /assets/handoff-ch_x-r2.jpg */
  path: string;
  file: string;
  revision: number;
}

export async function lastFrame(projectId: string, chunk: Chunk): Promise<Handoff | null> {
  if (!chunk.videoPath) return null;
  const root = ensureVideoDirs(projectId);
  const name = `handoff-${chunk.id}-r${chunk.revision}.jpg`;
  const file = path.join(root, "assets", name);
  if (!existsSync(file)) {
    // -update 1 keeps overwriting the output, so the file ends up holding the final frame.
    await ffmpeg(["-sseof", "-0.5", "-i", path.join(videoDir(projectId), chunk.videoPath), "-update", "1", "-q:v", "2", file]);
  }
  return { path: `/assets/${name}`, file, revision: chunk.revision };
}

export async function firstFrame(projectId: string, chunk: Chunk): Promise<string | null> {
  if (!chunk.videoPath) return null;
  const root = ensureVideoDirs(projectId);
  const file = path.join(root, "assets", `entry-${chunk.id}-r${chunk.revision}.jpg`);
  if (!existsSync(file)) await ffmpeg(["-i", path.join(videoDir(projectId), chunk.videoPath), "-frames:v", "1", "-q:v", "2", file]);
  return file;
}

/**
 * Below this mean pixel difference a chunk's first frame counts as matching the previous chunk's
 * last frame. Encoding alone accounts for ~0.2%; dark frames with different content can sit at a
 * few percent, so the bar is tight.
 */
export const SEAM_TOLERANCE = 0.015;

/** Mean absolute difference between two frames, 0 (identical) to 1, compared at low resolution. */
export async function frameDifference(a: Buffer | string, b: Buffer | string): Promise<number> {
  const norm = (x: Buffer | string) => sharp(x).resize(320, 180, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [pa, pb] = await Promise.all([norm(a), norm(b)]);
  let sum = 0;
  for (let i = 0; i < pa.length; i++) sum += Math.abs(pa[i] - pb[i]);
  return sum / pa.length / 255;
}

/** A downscaled copy for showing the model what the handoff looks like. */
export async function previewJpeg(file: string, size = 960): Promise<Buffer> {
  return sharp(file).resize(size, size, { fit: "inside" }).jpeg({ quality: 82 }).toBuffer();
}
