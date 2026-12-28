import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ORIGIN,
  DEFAULT_HEADERS,
  PROFILE_PREFIXES,
  isXnxxUrl,
  parseXnxxUrl,
  parseVideoCards,
  getVideo,
  searchVideos,
  getHot,
  getTrending,
  getCategories,
  searchByCategory,
  getPornstars,
  stalkProfile,
  scrapeXnxx
} from "../../scrape/xnxx.js";

export function findXnxxUrl(str) {
  if (!str) return null;
  const clean = String(str).replace(/^["'“”\s]+/, "");
  const matches = clean.match(/https?:\/\/[^\s"'<>]+/gi) || [];
  for (const candidate of matches) {
    const trimmed = candidate.replace(/[.,;:!?)\]"'”]+$/, "");
    if (trimmed && isXnxxUrl(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

export function formatCount(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return null;
  return Number(n).toLocaleString("en-US");
}

export function pickXnxxStream(video, quality = "high") {
  const streams = video?.streams || {};
  const mp4High = streams.mp4High || null;
  const mp4Low = streams.mp4Low || null;
  const hls = streams.hls || null;
  const variants = Array.isArray(streams.hlsVariants) ? streams.hlsVariants : [];
  const pref = String(quality || "high").trim().toLowerCase();

  const qualitySet = new Set();
  for (const v of variants) {
    if (v?.quality) qualitySet.add(String(v.quality));
  }
  const availableQualities = [...qualitySet];
  if (!availableQualities.length) {
    if (mp4High) availableQualities.push("high");
    if (mp4Low) availableQualities.push("low");
  }

  let selected = null;
  if (pref === "low") {
    const url = mp4Low || mp4High || hls;
    if (url) {
      selected = {
        kind: url === hls && !mp4Low && !mp4High ? "hls" : "mp4",
        quality: mp4Low ? "low" : mp4High ? "high" : "hls",
        url
      };
    }
  } else if (pref === "4k" || /^\d{3,4}p$/i.test(pref)) {
    const hit = variants.find((v) => String(v?.quality || "").toLowerCase() === pref);
    if (hit?.url) {
      selected = { kind: "hls", quality: hit.quality, url: hit.url };
    } else if (mp4High) {
      selected = { kind: "mp4", quality: "high", url: mp4High };
    } else if (mp4Low) {
      selected = { kind: "mp4", quality: "low", url: mp4Low };
    } else if (hls) {
      selected = { kind: "hls", quality: variants[0]?.quality || "hls", url: hls };
    }
  } else {
    if (mp4High) selected = { kind: "mp4", quality: "high", url: mp4High };
    else if (mp4Low) selected = { kind: "mp4", quality: "low", url: mp4Low };
    else if (hls) selected = { kind: "hls", quality: variants[0]?.quality || "hls", url: hls };
  }

  return {
    selected,
    mp4High,
    mp4Low,
    hls,
    topHls: variants[0] || null,
    availableQualities
  };
}

export async function downloadMedia(
  url,
  { headers = DEFAULT_HEADERS, maxBytes = 1024 * 1024 * 1024, timeoutMs = 180_000 } = {}
) {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading media`);

  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Downloaded media is empty");
  if (buffer.length > maxBytes) {
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  return buffer;
}

export async function remuxHlsToMp4(url, { maxSizeMb = 256, timeoutMs = 180_000 } = {}) {
  const tmp = path.join(os.tmpdir(), `yzk-xn-${randomUUID()}.mp4`);
  try {
    await new Promise((resolve, reject) => {
      execFile(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          url,
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          "-fs",
          `${maxSizeMb}M`,
          tmp
        ],
        { timeout: timeoutMs },
        (err) => (err ? reject(err) : resolve())
      );
    });
    const buffer = await fs.readFile(tmp);
    if (!buffer.length) throw new Error("Remuxed MP4 is empty");
    return buffer;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

export {
  ORIGIN,
  DEFAULT_HEADERS,
  PROFILE_PREFIXES,
  isXnxxUrl,
  parseXnxxUrl,
  parseVideoCards,
  getVideo,
  searchVideos,
  getHot,
  getTrending,
  getCategories,
  searchByCategory,
  getPornstars,
  stalkProfile,
  scrapeXnxx
};
