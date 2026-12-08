/**
 * Entry point for the Kinetic studio kit: Kinetic's video pipeline driven from Claude Code, with
 * plain files in ./kinetic/projects/ (in the folder you run it from).
 *
 *   kinetic help
 *
 * Keys are read from the environment, then from .env or .env.local in the current folder, then
 * from ~/.kinetic/.env. Only ELEVENLABS_API_KEY is used (narration and custom sound effects); without
 * it, videos can still be made with the silent "fake" voice for timing.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

for (const file of [".env.local", ".env", path.join(os.homedir(), ".kinetic", ".env")]) {
  const full = path.resolve(file);
  // loadEnvFile never overrides a variable that is already set, so the first file to set one wins.
  if (existsSync(full)) process.loadEnvFile(full);
}
process.env.KINETIC_DATA_DIR ??= path.resolve("kinetic");

const { main } = await import("./cli.mjs");
try {
  await main(process.argv.slice(2));
  process.exit(0);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
