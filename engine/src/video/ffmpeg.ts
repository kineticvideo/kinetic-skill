import { spawn } from "node:child_process";
import { FFMPEG, FFPROBE } from "./paths";

export function run(bin: string, args: string[], opts: { signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], signal: opts.signal });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${bin} exited ${code}: ${err}`))));
  });
}

export const ffmpeg = (args: string[], opts?: { signal?: AbortSignal }) =>
  run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], opts);

export async function probeDuration(file: string): Promise<number> {
  const out = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
  const d = Number.parseFloat(out.trim());
  if (!Number.isFinite(d)) throw new Error(`Could not read duration of ${file}`);
  return d;
}

/** Peak level of an audio file in dBFS, from ffmpeg's volumedetect (which reports on stderr). */
export function peakDb(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err = (err + d).slice(-8000)));
    child.on("error", reject);
    child.on("close", (code) => {
      const m = err.match(/max_volume:\s*(-?[\d.]+) dB/);
      if (code === 0 && m) resolve(Number(m[1]));
      else reject(new Error(`Could not measure the level of ${file}: ${err.slice(-300)}`));
    });
  });
}

/**
 * ffmpeg reading its input from stdin. `write` waits while the pipe is full, so a fast producer
 * can't buffer a whole video in memory; it rejects if ffmpeg has stopped.
 */
export function ffmpegPipe(args: string[], opts: { signal?: AbortSignal } = {}) {
  const child = spawn(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    stdio: ["pipe", "ignore", "pipe"],
    signal: opts.signal,
  });
  let err = "";
  child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${FFMPEG} exited ${code}: ${err}`))));
  });
  done.catch(() => {}); // surfaced through write() and end()
  child.stdin.on("error", () => {}); // a closed pipe surfaces through `done`
  const stopped = done.then(() => {
    throw new Error("ffmpeg stopped reading its input");
  });
  stopped.catch(() => {});
  return {
    write: (data: Buffer) =>
      Promise.race([new Promise<void>((resolve) => (child.stdin.write(data) ? resolve() : child.stdin.once("drain", resolve))), stopped]),
    end: () => {
      child.stdin.end();
      return done;
    },
  };
}
