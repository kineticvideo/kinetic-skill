/**
 * `kinetic setup`: checks and installs what the kit needs on this computer. Safe to run any time;
 * it only downloads what's missing.
 *   - Chromium (headless), which renders the Canvas frames. Downloaded once by Playwright (~100 MB).
 *   - FFmpeg and ffprobe, which encode and mix. Not downloaded: the command to install them is shown.
 *   - An ElevenLabs key, for narration and custom sounds. Optional: the fake voice works without it.
 */
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { FFMPEG, FFPROBE } from "@/video/paths";

const run = promisify(execFile);

async function has(cmd: string): Promise<boolean> {
  try {
    await run(cmd, ["-version"]);
    return true;
  } catch {
    return false;
  }
}

function ffmpegHint(): string {
  if (process.platform === "darwin") return "brew install ffmpeg   (needs Homebrew: https://brew.sh)";
  if (process.platform === "win32") return "winget install Gyan.FFmpeg";
  return "sudo apt install ffmpeg   (or your system's package manager)";
}

export async function setup(): Promise<string> {
  const lines: string[] = [];
  let ready = true;

  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) {
    ready = false;
    lines.push(`✗ Node ${process.versions.node}: the kit needs Node 22 or newer (https://nodejs.org).`);
  } else lines.push(`✓ Node ${process.versions.node}`);

  if ((await has(FFMPEG)) && (await has(FFPROBE))) lines.push("✓ FFmpeg");
  else {
    ready = false;
    lines.push(`✗ FFmpeg is not installed. Install it with:\n    ${ffmpegHint()}\n  then run kinetic setup again.`);
  }

  try {
    const b = await chromium.launch({ headless: true });
    await b.close();
    lines.push("✓ Chromium");
  } catch {
    // Not downloaded yet: Playwright's own installer fetches the headless shell it expects.
    console.error("Downloading Chromium for rendering (once, ~100 MB)...");
    const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "cli.js");
    try {
      await run(process.execPath, [cli, "install", "chromium-headless-shell"], { maxBuffer: 1 << 24 });
      const b = await chromium.launch({ headless: true });
      await b.close();
      lines.push("✓ Chromium (downloaded)");
    } catch (e) {
      ready = false;
      lines.push(`✗ Chromium could not be downloaded: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    }
  }

  if (process.env.ELEVENLABS_API_KEY) lines.push("✓ ElevenLabs key found (narration and custom sounds)");
  else
    lines.push(
      `• No ElevenLabs key: videos use the silent "fake" voice until you add one. For a real voiceover,\n` +
        `  put ELEVENLABS_API_KEY=... in ${path.join(os.homedir(), ".kinetic", ".env")} (or a .env file in this folder).\n` +
        `  No ElevenLabs account yet? https://try.elevenlabs.io/chdrhw58gq5h\n` +
        `  (affiliate link: costs you nothing extra and supports this kit; elevenlabs.io works too).`,
    );

  lines.push("", ready ? "Ready. Projects are saved in ./kinetic/projects/." : "Not ready yet: fix the ✗ items above.");
  return lines.join("\n");
}
