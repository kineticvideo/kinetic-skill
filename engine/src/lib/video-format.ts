import type { VideoFormat } from "@/db/schema";

export type { VideoFormat };

/** Canvas size per format. Both are the same pixel count, so renders cost the same. */
export const FORMAT_SIZE: Record<VideoFormat, { width: number; height: number }> = {
  horizontal: { width: 1920, height: 1080 },
  vertical: { width: 1080, height: 1920 },
};

/** How the format is described to the creator and to the agents. */
export const FORMAT_LABEL: Record<VideoFormat, string> = {
  horizontal: "Horizontal long form (16:9, for YouTube)",
  vertical: "Vertical short form (9:16, for Reels, TikTok and Shorts)",
};

export function parseFormat(value: unknown): VideoFormat {
  return value === "vertical" ? "vertical" : "horizontal";
}
