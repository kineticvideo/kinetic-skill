import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Asset } from "@/db/schema";
import { EVALUATE_SHIM, getBrowser } from "./browser";
import { ensureVideoDirs, videoDir } from "./paths";

/** An asset prepared for scene code: a local file the harness can draw without tainting the canvas. */
export interface PreparedAsset {
  /** Path to pass to env.loadImage(), e.g. "/assets/nvidia-logo-1a2b3c.png". */
  path: string;
  width: number;
  height: number;
  kind: string;
  subject: string | null;
  caption: string | null;
  sourceId: string | null;
  sourceUrl: string | null;
  /** For article captures: boxes (image pixels) around the passage that was asked to be highlighted. */
  highlight?: Array<{ x: number; y: number; w: number; h: number }>;
  /** For article captures: the headline found on the page. */
  headline?: string | null;
}

const manifestPath = (projectId: string) => path.join(videoDir(projectId), "assets", "manifest.json");

export function readAssetManifest(projectId: string): PreparedAsset[] {
  const p = manifestPath(projectId);
  if (!existsSync(p)) return [];
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return [];
  }
}

function addToManifest(projectId: string, asset: PreparedAsset) {
  const list = readAssetManifest(projectId).filter((a) => a.path !== asset.path);
  list.push(asset);
  writeFileSync(manifestPath(projectId), JSON.stringify(list, null, 2));
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "asset";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

/** Download an image (photo, logo, chart) into the project so scenes can use it. SVGs are rasterised. */
export async function prepareImage(
  projectId: string,
  input: { url: string; kind: string; subject?: string | null; caption?: string | null; sourceId?: string | null },
): Promise<PreparedAsset> {
  const root = ensureVideoDirs(projectId);
  const existing = readAssetManifest(projectId).find((a) => a.sourceUrl === input.url);
  if (existing && existsSync(path.join(root, existing.path))) return existing;

  const res = await fetch(input.url, { headers: { "user-agent": UA, accept: "image/*,*/*;q=0.8" }, redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${input.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 25 * 1024 * 1024) throw new Error("Image is larger than 25 MB");

  let img = sharp(buf, { density: 300, animated: false });
  const meta = await img.metadata().catch(() => null);
  if (!meta?.format) throw new Error(`Not an image: ${input.url} (${res.headers.get("content-type")})`);
  // Keep transparency for logos and SVGs; cap very large images.
  if ((meta.width ?? 0) > 3200) img = img.resize({ width: 3200 });
  const hasAlpha = meta.hasAlpha || meta.format === "svg";
  const ext = hasAlpha ? "png" : "jpg";
  const name = `${slug(input.subject ?? path.basename(new URL(input.url).pathname))}-${createHash("sha1").update(input.url).digest("hex").slice(0, 6)}.${ext}`;
  const out = path.join(root, "assets", name);
  const info = hasAlpha ? await img.png().toFile(out) : await img.jpeg({ quality: 92 }).toFile(out);

  const asset: PreparedAsset = {
    path: `/assets/${name}`,
    width: info.width,
    height: info.height,
    kind: input.kind,
    subject: input.subject ?? null,
    caption: input.caption ?? null,
    sourceId: input.sourceId ?? null,
    sourceUrl: input.url,
  };
  addToManifest(projectId, asset);
  return asset;
}

/**
 * Screenshot a real article page for on-screen use (PRD §13.1). With `highlight`, the page is
 * scrolled so that passage sits in the upper third, and its boxes are returned so the scene can
 * zoom to it and emphasise it.
 */
export async function captureArticle(
  projectId: string,
  input: { url: string; highlight?: string; sourceId?: string | null; subject?: string | null },
): Promise<PreparedAsset> {
  const root = ensureVideoDirs(projectId);
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    userAgent: UA,
    locale: "en-US",
    colorScheme: "light",
  });
  await context.addInitScript(EVALUATE_SHIM);
  try {
    const page = await context.newPage();
    await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 35_000 });
    await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});

    // Dismiss consent banners, then hide anything still floating over the article.
    for (const label of [/^accept( all)?( cookies)?$/i, /^i agree$/i, /^agree$/i, /^got it$/i, /^ok$/i, /^allow all$/i]) {
      const btn = page.getByRole("button", { name: label }).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click({ timeout: 2000 }).catch(() => {});
        break;
      }
    }
    await page.evaluate(() => {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
        const cs = getComputedStyle(el);
        if ((cs.position === "fixed" || cs.position === "sticky") && el.getBoundingClientRect().height > 40) {
          el.style.setProperty("display", "none", "important");
        }
      }
      document.documentElement.style.overflow = "auto";
      document.body.style.overflow = "auto";
    });

    const found = await page.evaluate((phrase) => {
      const headline = document.querySelector("h1")?.textContent?.trim() ?? document.title;
      if (!phrase) {
        const h1 = document.querySelector("h1");
        if (h1) window.scrollTo(0, Math.max(0, h1.getBoundingClientRect().top + window.scrollY - 140));
        return { headline, rects: [] as Array<{ x: number; y: number; w: number; h: number }> };
      }
      const norm = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
      const target = norm(phrase).slice(0, 160);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      // Search within block elements so a phrase split across inline tags still matches.
      const blocks = new Set<HTMLElement>();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const p = n.parentElement?.closest<HTMLElement>("p, li, h1, h2, h3, blockquote, td, figcaption, div");
        if (p) blocks.add(p);
      }
      const probe = target.split(" ").slice(0, 8).join(" ");
      // Exact phrase first; otherwise the most specific block sharing most of the phrase's words.
      let block: HTMLElement | undefined = [...blocks]
        .filter((b) => norm(b.innerText).includes(probe))
        .sort((a, b) => a.innerText.length - b.innerText.length)[0];
      if (!block) {
        const words = new Set(target.split(" ").filter((w) => w.length > 3));
        let best = 0;
        for (const b of blocks) {
          const text = norm(b.innerText);
          if (text.length > 1500 || text.length < 20) continue;
          const bw = new Set(text.split(/[^a-z0-9$%.-]+/));
          let hit = 0;
          words.forEach((w) => bw.has(w.replace(/[^a-z0-9$%.-]/g, "")) && hit++);
          const score = hit / Math.max(1, words.size);
          if (score > best) {
            best = score;
            block = b;
          }
        }
        if (best < 0.5) block = undefined;
      }
      if (!block) return { headline, rects: [] };
      window.scrollTo(0, Math.max(0, block.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.33));
      // Remove paywalls/promos layered over the passage: hide the largest element covering it
      // that isn't part of the article block itself.
      for (let i = 0; i < 6; i++) {
        const r = block.getBoundingClientRect();
        let el = document.elementFromPoint(r.left + Math.min(r.width / 2, 200), r.top + Math.min(r.height / 2, 20)) as HTMLElement | null;
        if (!el || block.contains(el) || el.contains(block)) break;
        let cover = el;
        while (el && el !== document.body && !el.contains(block)) {
          cover = el;
          el = el.parentElement;
        }
        cover.style.setProperty("display", "none", "important");
      }
      // Map the phrase onto a DOM range for tight boxes.
      const texts: Text[] = [];
      const w2 = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let n = w2.nextNode(); n; n = w2.nextNode()) texts.push(n as Text);
      let flat = "";
      const index: Array<{ node: Text; offset: number }> = [];
      for (const t of texts) {
        for (let i = 0; i < t.data.length; i++) {
          const ch = /\s/.test(t.data[i]) ? " " : t.data[i].toLowerCase();
          if (ch === " " && flat.endsWith(" ")) continue;
          flat += ch;
          index.push({ node: t, offset: i });
        }
      }
      let at = flat.indexOf(target);
      let len = target.length;
      if (at < 0) {
        at = flat.indexOf(probe);
        len = probe.length;
      }
      const range = document.createRange();
      if (at >= 0) {
        range.setStart(index[at].node, index[at].offset);
        const endIx = index[Math.min(index.length - 1, at + len - 1)];
        range.setEnd(endIx.node, endIx.offset + 1);
      } else range.selectNodeContents(block);
      // Measured again right before the screenshot, after layout settles.
      (window as unknown as { __kineticRange?: Range }).__kineticRange = range;
      return { headline, rects: [] as Array<{ x: number; y: number; w: number; h: number }> };
    }, input.highlight ?? "");

    await page.waitForTimeout(600);
    found.rects = await page.evaluate(() => {
      const range = (window as unknown as { __kineticRange?: Range }).__kineticRange;
      if (!range) return [];
      return Array.from(range.getClientRects())
        .filter((r) => r.width > 2 && r.height > 2)
        .map((r) => ({ x: r.left, y: r.top, w: r.width, h: r.height }));
    });
    const name = `article-${slug(input.subject ?? new URL(input.url).hostname)}-${createHash("sha1").update(`${input.url}|${input.highlight ?? ""}`).digest("hex").slice(0, 6)}.png`;
    await page.screenshot({ path: path.join(root, "assets", name), type: "png" });
    const scale = 2;
    const asset: PreparedAsset = {
      path: `/assets/${name}`,
      width: 1280 * scale,
      height: 900 * scale,
      kind: "article",
      subject: input.subject ?? null,
      caption: input.highlight ?? null,
      sourceId: input.sourceId ?? null,
      sourceUrl: input.url,
      headline: found.headline,
      highlight: found.rects
        .filter((r) => r.y + r.h > 0 && r.y < 900)
        .map((r) => ({ x: Math.round(r.x * scale), y: Math.round(r.y * scale), w: Math.round(r.w * scale), h: Math.round(r.h * scale) })),
    };
    addToManifest(projectId, asset);
    return asset;
  } finally {
    await context.close();
  }
}
