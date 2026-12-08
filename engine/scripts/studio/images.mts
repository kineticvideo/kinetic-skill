/**
 * Research images for the studio kit. Kinetic's web search saves the pictures on every result page
 * as project assets, and its motion designer's listAssets ranks them against the section's narration
 * (src/mastra/tools/research.ts, src/mastra/tools/motion/assets.ts). Claude Code's search returns no
 * images, so here the source pages are fetched (free) and their lead and article pictures collected.
 */
import { readAssetManifest } from "@/video/assets";
import {
  getCollectedImages,
  getScript,
  getSection,
  getSources,
  saveCollectedImages,
  withLock,
  type CollectedImage,
  type Source,
} from "./store.mjs";

const CLI = "kinetic";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/**
 * Kinetic's research filter, plus a few page-furniture words. Adverts are matched only as an "/ad/"
 * or "/ads/" folder: Kinetic's "ads?[/_.-]" also matches "/uploads/", where most news sites keep
 * their pictures, and "-ad-" in article titles.
 */
const JUNK_IMAGE = /(pixel|spacer|sprite|avatar|icon|badge|tracking|1x1|gravatar|\/ads?\/|doubleclick|placeholder|blank\.|byline|newsletter|promo|wordmark)/i;
/** Lead image plus up to 4 from the article, like Kinetic's search (image + 4 imageLinks). */
const PER_PAGE = 5;

const decode = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x2F;/gi, "/")
    .trim();

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? "");
  return out;
}

/** The largest candidate in a srcset. */
function fromSrcset(srcset: string): string | undefined {
  let best: { url: string; w: number } | undefined;
  for (const part of srcset.split(/,\s+/)) {
    const [url, size] = part.trim().split(/\s+/);
    const w = Number.parseFloat(size ?? "1") || 1;
    if (url && (!best || w > best.w)) best = { url, w };
  }
  return best?.url;
}

function pageImages(html: string, pageUrl: string): Array<{ url: string; alt?: string }> {
  const found: Array<{ url: string; alt?: string }> = [];
  const add = (raw: string | undefined, alt?: string) => {
    if (!raw || raw.startsWith("data:")) return;
    try {
      found.push({ url: new URL(raw, pageUrl).toString(), alt: alt?.slice(0, 160) || undefined });
    } catch {
      /* not a URL */
    }
  };
  // The lead image the page shares itself with.
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const a = attrs(tag);
    const key = a.property ?? a.name;
    if (key === "og:image" || key === "og:image:url" || key === "twitter:image" || key === "twitter:image:src") add(a.content, a["og:image:alt"]);
  }
  // Pictures in the main article (the first <article>; the whole page when it has none). Later
  // <article> elements are usually cards for other stories.
  const start = html.search(/<article\b/i);
  const end = start >= 0 ? html.indexOf("</article>", start) : -1;
  const body = start >= 0 && end > start ? html.slice(start, end) : html;
  for (const m of body.matchAll(/<img\b[^>]*>/gi)) {
    // A picture inside a link is usually a card for another article, not this one's.
    if (body.lastIndexOf("<a ", m.index) > body.lastIndexOf("</a>", m.index)) continue;
    const a = attrs(m[0]);
    const w = Number(a.width);
    if (Number.isFinite(w) && w > 0 && w < 300) continue; // icons, thumbnails
    if (/^thumbnail$/i.test(a.alt ?? "")) continue;
    const src = (a.srcset && fromSrcset(a.srcset)) || (a["data-srcset"] && fromSrcset(a["data-srcset"])) || a["data-src"] || a["data-lazy-src"] || a.src;
    if (src && /\.svg(\?|$)/i.test(src)) continue; // buttons and badges; logos come from the producer or the lead image
    add(src, a.alt);
  }
  return found;
}

async function collectFrom(source: Source): Promise<Array<Omit<CollectedImage, "id">>> {
  const fromProducer = (source.images ?? []).map((url) => ({ url }));
  let onPage: Array<{ url: string; alt?: string }> = [];
  try {
    const res = await fetch(source.url, {
      headers: { "user-agent": UA, accept: "text/html,*/*;q=0.8", "accept-language": "en-US,en;q=0.9" },
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok && (res.headers.get("content-type") ?? "").includes("html")) onPage = pageImages((await res.text()).slice(0, 3_000_000), res.url || source.url);
  } catch {
    /* blocked or slow: the producer's own images still count */
  }
  const seen = new Map<string, Omit<CollectedImage, "id">>();
  const out: Array<Omit<CollectedImage, "id">> = [];
  const push = (img: { url: string; alt?: string }) => {
    const file = img.url.split("?")[0];
    if (!/^https?:\/\//.test(img.url) || JUNK_IMAGE.test(file)) return false;
    const w = Number(img.url.match(/[?&]w(?:idth)?=(\d+)/)?.[1]);
    if (w && w < 300) return false; // a thumbnail (author photos and the like)
    // One copy of a picture served at several sizes ("?w=620", "/250px-…", CDN resize steps): the
    // file name identifies it. Image proxies name the picture in their query instead.
    const key = (/[?&]url=/.test(img.url) ? img.url : (file.split("/").pop() ?? file)).replace(/^\d+px-/, "");
    const twin = seen.get(key);
    if (twin) {
      if (!twin.alt && img.alt) twin.alt = img.alt; // keep the caption, whichever copy had it
      return false;
    }
    const entry: Omit<CollectedImage, "id"> = { sourceId: source.id, url: img.url, kind: /logo/i.test(`${file} ${img.alt ?? ""}`) ? "logo" : "image", ...(img.alt ? { alt: img.alt } : {}) };
    seen.set(key, entry);
    out.push(entry);
    return true;
  };
  fromProducer.forEach(push); // everything the producer saved by hand
  let fromPage = 0;
  for (const img of onPage) if (fromPage < PER_PAGE && push(img)) fromPage++;
  return out;
}

/**
 * Collect the pictures on the source pages not looked at yet (all of them, or only `sourceIds`).
 * Free: it only fetches the pages. Safe to run from section designers working in parallel.
 */
export async function collectImages(id: string, sourceIds?: string[]): Promise<{ checked: number; added: number }> {
  return withLock(id, "images", async () => {
    const store = getCollectedImages(id);
    const done = new Set(store.done);
    const todo = getSources(id).filter((s) => s.url && !done.has(s.id) && (!sourceIds || sourceIds.includes(s.id)));
    let added = 0;
    let next = Math.max(0, ...store.images.map((im) => Number(im.id.slice(1)) || 0)) + 1;
    for (let i = 0; i < todo.length; i += 6) {
      const batch = await Promise.all(todo.slice(i, i + 6).map(collectFrom));
      for (const [k, imgs] of batch.entries()) {
        for (const im of imgs) {
          if (store.images.some((x) => x.url === im.url)) continue;
          store.images.push({ id: `i${next++}`, ...im });
          added++;
        }
        store.done.push(todo[i + k].id);
      }
    }
    if (todo.length) saveCollectedImages(id, store);
    return { checked: todo.length, added };
  }, 120_000);
}

const STOP = new Set(
  "the a an and or of to in on for with by from at as is it its this that these those be are was were has have had will would can could not no but so than then into over about after before more most less very just also their they them his her our your you we he she".split(
    " ",
  ),
);
const words = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/\[\[s\d+\]\]/g, " ")
    .split(/[^a-z0-9$%]+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
const clip = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? "");

/**
 * What Kinetic's listAssets shows the motion designer: prepared images, the sources cited in the
 * section (articles to capture), and the collected pictures most relevant to its narration.
 * Without a section it lists everything; `query` searches the whole collection.
 */
export async function imagesReport(id: string, sectionId?: string, query?: string, limit = 15): Promise<string> {
  const sources = getSources(id);
  const segs = sectionId ? (getScript(id)?.segments ?? []).filter((s) => getSection(id, sectionId).segmentIds.includes(s.id)) : [];
  const cited = new Set(segs.flatMap((s) => s.sourceIds));
  await collectImages(id, sectionId ? [...cited] : undefined);

  const lines: string[] = [];
  const prepared = readAssetManifest(id).filter((a) => !/^\/assets\/(handoff|entry)-/.test(a.path));
  lines.push(prepared.length ? "Prepared (ready for env.loadImage):" : "Prepared: none yet.");
  for (const a of prepared) lines.push(`  ${a.path}  ${a.width}x${a.height} ${a.kind}${a.subject ? ` "${a.subject}"` : ""}${a.sourceId ? ` (${a.sourceId})` : ""}`);

  if (sectionId) {
    const here = sources.filter((s) => cited.has(s.id));
    lines.push(
      "",
      here.length
        ? `Sources cited in this section. Show the real article where the narration cites or quotes one: ${CLI} capture ${id} --url <url> --source <sN> --highlight "<exact sentence or number from the page>"`
        : "Sources cited in this section: none.",
    );
    for (const s of here) lines.push(`  ${s.id}  ${s.publisher ?? ""} | ${clip(s.title, 110)} | ${s.date ?? "undated"}\n      ${s.url}`);
  }

  const target = new Set(words(query ?? segs.map((s) => s.text).join(" ")));
  const titleOf = new Map(sources.map((s) => [s.id, s.title]));
  const all = getCollectedImages(id).images;
  const ranked = all
    .map((im) => {
      const overlap = new Set(words(`${im.alt ?? ""} ${titleOf.get(im.sourceId) ?? ""}`).filter((w) => target.has(w))).size;
      const score = overlap + (!query && cited.has(im.sourceId) ? 2 : 0) + (im.kind === "logo" ? 0.5 : 0);
      return { im, score, overlap };
    })
    .filter((x) => (query ? x.overlap > 0 : !sectionId || x.score >= 1))
    .sort((a, b) => b.score - a.score)
    .slice(0, sectionId || query ? limit : all.length);

  lines.push(
    "",
    query
      ? `${ranked.length} collected images match "${query}".`
      : sectionId
        ? `Collected images most relevant to this section (${ranked.length} of ${all.length}; search the rest with --query "…"):`
        : `Collected images (${all.length}):`,
  );
  if (ranked.length)
    lines.push(
      `  Pictures from the source pages: people, products, places, charts. The label is the page's caption or the article's title, so it's a guess; prepare one to see it: ${CLI} prepare-image ${id} --asset <iN> [--subject "…"] [--kind person|logo|image]`,
    );
  for (const { im } of ranked) lines.push(`  ${im.id} [${im.kind}] ${im.alt ? `"${clip(im.alt, 90)}" ` : ""}from ${im.sourceId} "${clip(titleOf.get(im.sourceId), 70)}"`);
  lines.push("", `Anything else (a person's photo, a product shot, a logo): find it with WebSearch, then ${CLI} prepare-image ${id} --url <image url> --subject "…".`);
  return lines.join("\n");
}

export function collectedImage(id: string, imageId: string): CollectedImage & { title?: string } {
  const im = getCollectedImages(id).images.find((x) => x.id === imageId);
  if (!im) throw new Error(`No collected image "${imageId}". List them with: ${CLI} assets ${id} [section]`);
  return { ...im, title: getSources(id).find((s) => s.id === im.sourceId)?.title };
}
