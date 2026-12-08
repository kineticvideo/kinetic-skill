// Kinetic Canvas runtime. Loaded inside headless Chromium at https://kinetic.local/harness.html.
// It hosts one chunk module (agent-written) and renders frames on demand as a pure function of time.
// This file is plain browser JavaScript and is served as-is; it is never bundled.

const config = window.__KINETIC_CONFIG__;
const errors = [];
const pushError = (msg) => {
  if (errors.length < 50) errors.push(String(msg));
};
window.addEventListener("error", (e) => pushError(e.error?.stack || e.message));
window.addEventListener("unhandledrejection", (e) => pushError(e.reason?.stack || e.reason));

const canvas = document.getElementById("c");
canvas.width = config.width;
canvas.height = config.height;
const ctx = canvas.getContext("2d", { alpha: false });

function mulberry32(seed) {
  let a = typeof seed === "number" ? seed : hashString(String(seed));
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const imageCache = new Map();
function loadImage(src) {
  if (/^https?:\/\//.test(src) && !src.startsWith(location.origin)) {
    return Promise.reject(
      new Error(`loadImage("${src}"): remote images would taint the canvas. Use the prepareAsset tool and load its local path.`),
    );
  }
  const url = new URL(src.replace(/^\.?\/?/, "/"), location.origin).href;
  if (!imageCache.has(url)) {
    imageCache.set(
      url,
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Could not load image ${src}`));
        img.src = url;
      }),
    );
  }
  return imageCache.get(url);
}

const loadedFonts = new Set();
async function loadFont(family, weights = [300, 400, 500, 600, 700, 800, 900]) {
  const key = `${family}:${weights.join(",")}`;
  if (loadedFonts.has(key)) return;
  loadedFonts.add(key);
  const fam = family.trim().replace(/ /g, "+");
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${fam}:wght@${weights.join(";")}&display=block`;
  await new Promise((resolve) => {
    link.onload = resolve;
    link.onerror = () => {
      pushError(`Font "${family}" could not be loaded from Google Fonts`);
      resolve();
    };
    document.head.appendChild(link);
  });
  await Promise.all(
    weights.flatMap((w) => [document.fonts.load(`${w} 64px "${family}"`), document.fonts.load(`italic ${w} 64px "${family}"`)]),
  ).catch(() => {});
}

// Timeline lookups so motion can key off narration instead of hard-coded seconds.
const timeline = config.timeline;
const segById = new Map(timeline.segments.map((s) => [s.id, s]));
const env = {
  width: config.width,
  height: config.height,
  fps: config.fps,
  duration: config.duration,
  style: config.style,
  timeline,
  assets: config.assets,
  random: mulberry32,
  loadImage,
  loadFont,
  segment(id) {
    const s = segById.get(id);
    if (!s) throw new Error(`Unknown segment ${id}. Segments in this chunk: ${[...segById.keys()].join(", ")}`);
    return s;
  },
  word(segmentId, index) {
    const s = env.segment(segmentId);
    const w = s.words[index < 0 ? s.words.length + index : index];
    if (!w) throw new Error(`Segment ${segmentId} has ${s.words.length} words; no word ${index}`);
    return w;
  },
  /** First word in the segment (at or after `from`) whose text contains `match`, case-insensitive. */
  findWord(segmentId, match, from = 0) {
    const s = env.segment(segmentId);
    const m = match.toLowerCase();
    const w = s.words.find((w) => w.index >= from && w.text.toLowerCase().includes(m));
    if (!w) throw new Error(`No word containing "${match}" in segment ${segmentId}: "${s.text}"`);
    return w;
  },
};

let mod = null;
const ready = (async () => {
  await loadFont(config.style.font);
  await document.fonts.ready;
  const imported = await import(config.entry);
  mod = imported.default ?? imported;
  if (typeof mod.render !== "function") throw new Error("main.js must export default { setup?, render(ctx, t, env) }");
  if (typeof mod.setup === "function") await mod.setup(env);
  await document.fonts.ready;
})().catch((e) => {
  pushError(e?.stack || e);
  throw e;
});

function resetContext() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.setLineDash([]);
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = config.style.colors.background;
  ctx.fillRect(0, 0, config.width, config.height);
}

function renderAt(t) {
  resetContext();
  try {
    ctx.save();
    mod.render(ctx, t, env);
    ctx.restore();
  } catch (e) {
    pushError(`render(t=${t.toFixed(3)}): ${e?.stack || e}`);
  }
}

window.__kinetic = {
  ready: () => ready.then(() => true),
  errors: () => errors.slice(),
  /**
   * Render frames for the given times; returns JPEG data URLs. A module may export
   * `prepare(t, env)` to load what frame t needs first (e.g. one frame of a screen recording);
   * render itself stays synchronous and pure in t.
   */
  async frames(times, quality = 0.93) {
    const out = [];
    for (const t of times) {
      if (typeof mod?.prepare === "function") {
        try {
          await mod.prepare(t, env);
        } catch (e) {
          pushError(`prepare(t=${t.toFixed(3)}): ${e?.stack || e}`);
        }
      }
      renderAt(t);
      out.push(canvas.toDataURL("image/jpeg", quality));
    }
    return out;
  },
  /** The chunk's sound cues: `sounds` on the module, an array or a function of env. */
  sounds() {
    const decl = mod?.sounds;
    if (!decl) return [];
    let list;
    try {
      list = typeof decl === "function" ? decl(env) : decl;
    } catch (e) {
      pushError(`sounds(env): ${e?.stack || e}`);
      return [];
    }
    if (!Array.isArray(list)) {
      pushError("sounds must be an array (or a function of env returning one) of { at, sound, volume? }");
      return [];
    }
    const cues = [];
    list.forEach((c, i) => {
      if (!c || typeof c.sound !== "string" || !Number.isFinite(c.at)) {
        pushError(`sounds[${i}] must look like { at: seconds, sound: "id", volume?: 0–1.5 }`);
        return;
      }
      const cue = { at: c.at, sound: c.sound, volume: Number.isFinite(c.volume) ? c.volume : 1 };
      if (Number.isFinite(c.duration) && c.duration > 0) cue.duration = c.duration;
      cues.push(cue);
    });
    return cues;
  },
};
