import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Chunk, SoundLevel } from "@/db/schema";
import { harnessErrors, newHarnessContext, openHarness, readSoundCues, renderFrames } from "./browser";
import { ffmpeg, ffmpegPipe, probeDuration } from "./ffmpeg";
import { VIDEO, videoDir } from "./paths";
import { checkCues, cuesPathFor, mixGraph, musicFor, soundLevel, type LibrarySound, type SoundCue } from "./sfx";
import type { HarnessConfig } from "./timeline";

export interface PreviewResult {
  /** Contact sheet (or a single large frame) as JPEG. */
  image: Buffer | null;
  /** The full-resolution frames, in the order of the requested times. */
  frames?: Buffer[];
  times?: number[];
  /** Sound cues that will play, in chunk-relative seconds. */
  sounds?: SoundCue[];
  errors: string[];
  warnings: string[];
}

/** A preview that takes longer than this is stuck (a hung page once held a section for 15 minutes). */
const PREVIEW_TIMEOUT_MS = 2 * 60_000;

/**
 * Render a few moments of a section for the motion agent to inspect. Several times come back as a
 * labelled contact sheet; a single time comes back as one large frame for close reading.
 */
export async function previewWithConfig(
  projectId: string,
  chunkId: string,
  config: HarnessConfig,
  times: number[],
): Promise<PreviewResult> {
  const duration = config.duration;
  const ts = [...new Set(times.map((t) => clamp(t, 0, Math.max(0, duration - 1 / VIDEO.fps))))].slice(0, 12);
  const context = await newHarnessContext(projectId, chunkId, config);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PreviewResult>((resolve) => {
    timer = setTimeout(() => {
      // Closing the context ends whatever the page was stuck on.
      void context.close().catch(() => {});
      resolve({
        image: null,
        errors: [
          `Rendering these frames took over ${PREVIEW_TIMEOUT_MS / 60_000} minutes and was stopped. Something in setup or render is too slow or never finishes (an unresolved promise, a huge loop): fix it, then preview again.`,
        ],
        warnings: [],
      });
    }, PREVIEW_TIMEOUT_MS);
  });
  try {
    return await Promise.race([renderPreview(context, config, ts, duration, projectId), timedOut]);
  } finally {
    clearTimeout(timer);
    await context.close().catch(() => {});
  }
}

async function renderPreview(
  context: Awaited<ReturnType<typeof newHarnessContext>>,
  config: { width: number; height: number },
  ts: number[],
  duration: number,
  projectId: string,
): Promise<PreviewResult> {
  const { page, errors } = await openHarness(context);
  if (errors.length && !(await page.evaluate(() => "__kinetic" in window))) return { image: null, errors, warnings: [] };
  const frames = await renderFrames(page, ts);
  const sound = checkCues(projectId, await readSoundCues(page), duration);
  const allErrors = await harnessErrors(page);

  const warnings: string[] = [...sound.warnings];
  for (const [i, f] of frames.entries()) {
    const { channels } = await sharp(f).stats();
    if (channels.every((c) => c.stdev < 2)) warnings.push(`Frame at t=${ts[i].toFixed(2)}s is a single flat color (blank?).`);
  }

  if (frames.length === 1) {
    // Long edge 1600px, whichever way the frame is oriented.
    const image = await sharp(frames[0]).resize(1600, 1600, { fit: "inside" }).jpeg({ quality: 85 }).toBuffer();
    return { image, frames, times: ts, sounds: sound.cues, errors: [...new Set([...errors, ...allErrors])], warnings };
  }
  const image = await contactSheet(frames, ts, config.width / config.height);
  return { image, frames, times: ts, sounds: sound.cues, errors: [...new Set([...errors, ...allErrors])], warnings };
}

async function contactSheet(frames: Buffer[], times: number[], aspect: number): Promise<Buffer> {
  const portrait = aspect < 1;
  // Vertical frames sit side by side in wider rows, so the sheet stays a readable size.
  const cols = portrait ? (frames.length <= 4 ? frames.length : frames.length <= 8 ? 4 : 6) : frames.length <= 4 ? 2 : 3;
  const w = portrait ? (cols <= 4 ? 380 : 300) : cols === 2 ? 800 : 620;
  const h = Math.round(w / aspect);
  const label = 30;
  const gap = 8;
  const rows = Math.ceil(frames.length / cols);
  const width = cols * w + (cols + 1) * gap;
  const height = rows * (h + label) + (rows + 1) * gap;
  const tiles = await Promise.all(
    frames.map(async (f, i) => {
      const left = gap + (i % cols) * (w + gap);
      const top = gap + Math.floor(i / cols) * (h + label + gap);
      const img = await sharp(f).resize(w, h).toBuffer();
      const text = Buffer.from(
        `<svg width="${w}" height="${label}"><text x="4" y="21" font-family="Helvetica, Arial" font-size="18" fill="#e5e5e5">t = ${times[i].toFixed(2)}s</text></svg>`,
      );
      return [
        { input: text, left, top },
        { input: img, left, top: top + label },
      ];
    }),
  );
  return sharp({ create: { width, height, channels: 3, background: "#202024" } })
    .composite(tiles.flat())
    .jpeg({ quality: 82 })
    .toBuffer();
}

const WORKERS = Math.max(2, Math.min(6, Number(process.env.KINETIC_RENDER_WORKERS ?? 5)));
const BATCH = 6;
/** How many frames rendering may run ahead of the encoder before the workers wait for it. */
const AHEAD = WORKERS * BATCH * 4;

/**
 * x264 settings for chunk renders. The export joins chunks without re-encoding, so every render
 * must carry the same stream headers. These match the earlier `-preset medium` renders exactly
 * (same reference count and chroma offset) while encoding about twice as fast.
 */
const X264 = ["-c:v", "libx264", "-preset", "veryfast", "-refs", "3", "-x264-params", "chroma-qp-offset=-2", "-crf", "17", "-pix_fmt", "yuv420p"];

/**
 * Render a chunk to MP4. render(t) is pure in t, so frames are split across parallel browser
 * contexts, and they stream into the encoder in order while the rest are still rendering. The
 * audio is then cut from the continuous narration track at the chunk's bounds, with the chunk's
 * sound cues mixed under it. The cues are saved next to the render for the export mix.
 */
/** Render a section to MP4. `audio.wavPath` is relative to the project's video folder. */
export async function renderWithConfig(
  projectId: string,
  chunk: Pick<Chunk, "id" | "revision" | "start">,
  config: HarnessConfig,
  audio: RenderAudio,
  onProgress: (done: number, total: number) => Promise<void> | void,
): Promise<{ videoPath: string; posterPath: string; errors: string[] }> {
  const root = videoDir(projectId);
  const total = Math.max(1, Math.round(config.duration * VIDEO.fps));
  const rev = chunk.revision;
  const videoPath = `renders/${chunk.id}-r${rev}.mp4`;
  const posterPath = `renders/${chunk.id}-r${rev}.jpg`;
  // The picture without sound; the tmp- prefix keeps it out of storage sync.
  const silent = path.join(root, "renders", `tmp-${chunk.id}-r${rev}.mp4`);
  const posterFrame = Math.min(total - 1, Math.round(Math.min(2.5, config.duration / 3) * VIDEO.fps));
  mkdirSync(path.join(root, "renders"), { recursive: true });

  const abort = new AbortController();
  const encoder = ffmpegPipe(
    ["-f", "image2pipe", "-framerate", String(VIDEO.fps), "-c:v", "mjpeg", "-i", "pipe:0", ...X264, "-an", silent],
    { signal: abort.signal },
  );

  // Batches are dealt out round-robin, so the workers move through the chunk together and the
  // encoder gets frames in order as soon as they exist.
  const batches = Math.ceil(total / BATCH);
  const rendered = new Map<number, Buffer>();
  const state = { written: 0, done: 0, lastReport: 0, poster: null as Buffer | null, failure: null as unknown };
  let waiting: Array<() => void> = [];
  const wake = () => {
    const w = waiting;
    waiting = [];
    w.forEach((f) => f());
  };
  const fail = (e: unknown) => {
    state.failure ??= e;
    wake();
  };
  let feeding = Promise.resolve();
  const feed = () => {
    feeding = feeding
      .then(async () => {
        while (!state.failure && rendered.has(state.written)) {
          const frame = rendered.get(state.written)!;
          rendered.delete(state.written);
          if (state.written === posterFrame) state.poster = frame;
          await encoder.write(frame);
          state.written++;
          wake();
        }
      })
      .catch(fail);
  };

  const errors = new Set<string>();
  let declaredCues: SoundCue[] = [];
  const worker = async (w: number) => {
    if (w >= batches) return;
    const context = await newHarnessContext(projectId, chunk.id, config);
    try {
      const { page, errors: setupErrors } = await openHarness(context);
      setupErrors.forEach((e) => errors.add(e));
      if (w === 0) declaredCues = await readSoundCues(page);
      for (let b = w; b < batches; b += WORKERS) {
        const from = b * BATCH;
        while (!state.failure && from - state.written > AHEAD) await new Promise<void>((r) => waiting.push(r));
        if (state.failure) return;
        const frameNos = Array.from({ length: Math.min(BATCH, total - from) }, (_, k) => from + k);
        const imgs = await renderFrames(page, frameNos.map((n) => n / VIDEO.fps));
        imgs.forEach((img, k) => rendered.set(frameNos[k], img));
        feed();
        state.done += imgs.length;
        if (state.done - state.lastReport >= 30 || state.done === total) {
          state.lastReport = state.done;
          await onProgress(state.done, total);
        }
      }
      (await harnessErrors(page)).forEach((e) => errors.add(e));
    } finally {
      await context.close();
    }
  };

  try {
    await Promise.all(Array.from({ length: WORKERS }, (_, w) => worker(w).catch(fail)));
    await feeding;
    if (state.failure) throw state.failure;
    await encoder.end();

    const { cues } = checkCues(projectId, declaredCues, config.duration);
    writeFileSync(path.join(root, cuesPathFor(videoPath)), JSON.stringify(cues));
    const music = audio.music ? { bed: audio.music, start: chunk.start, duration: config.duration, fadeIn: chunk.start < 0.05, fadeOut: false } : null;
    const mix = mixGraph(projectId, cues, audio.level, 1, 2, music);
    await ffmpeg([
      "-i", silent,
      "-ss", chunk.start.toFixed(3),
      "-t", config.duration.toFixed(3),
      "-i", path.join(root, audio.wavPath),
      ...(mix ? [...mix.inputs, "-filter_complex", mix.filter, "-map", "0:v", "-map", mix.output] : ["-map", "0:v", "-map", "1:a"]),
      "-c:v", "copy",
      "-c:a", "aac", "-b:a", "192k",
      "-t", config.duration.toFixed(3),
      "-movflags", "+faststart",
      path.join(root, videoPath),
    ]);
    await sharp(state.poster!).resize(960, 960, { fit: "inside" }).jpeg({ quality: 80 }).toFile(path.join(root, posterPath));
    return { videoPath, posterPath, errors: [...errors].slice(0, 10) };
  } catch (e) {
    abort.abort();
    throw e;
  } finally {
    rmSync(silent, { force: true });
  }
}

/**
 * Join chunk videos into one file. The video streams are copied; the audio is the continuous
 * narration track, so there are no encoder gaps at chunk boundaries, with every chunk's sound cues
 * mixed under it on the film's timeline (so a sound near a chunk's end plays out in full).
 */
/** The audio under a render: the narration track (relative to the project's video folder), the effects level and the music bed. */
export interface RenderAudio {
  wavPath: string;
  level: SoundLevel;
  music?: LibrarySound | null;
}

/**
 * Join section renders into the finished film, with their cues already on the film's timeline. Returns the export's path relative to the project's video folder.
 */
export async function concatFiles(projectId: string, files: string[], cues: SoundCue[], audio: RenderAudio): Promise<string> {
  const root = videoDir(projectId);
  const list = path.join(root, "renders", "export-list.txt");
  // The music runs under the whole film, fading in at the start and out at the end.
  const length = audio.music ? (await Promise.all(files.map((f) => probeDuration(f)))).reduce((a, b) => a + b, 0) : 0;
  const music = audio.music ? { bed: audio.music, start: 0, duration: length, fadeIn: true, fadeOut: true } : null;
  const mix = mixGraph(projectId, cues, audio.level, 1, 2, music);
  writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
  const out = `renders/export-${Date.now()}.mp4`;
  try {
    await ffmpeg([
      "-f", "concat", "-safe", "0", "-i", list,
      "-i", path.join(root, audio.wavPath),
      ...(mix ? [...mix.inputs, "-filter_complex", mix.filter, "-map", "0:v", "-map", mix.output] : ["-map", "0:v", "-map", "1:a"]),
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
      "-shortest", "-movflags", "+faststart",
      path.join(root, out),
    ]);
  } finally {
    rmSync(list, { force: true });
  }
  return out;
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}
