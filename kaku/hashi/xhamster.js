import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_HEADERS,
  scrapeVideo,
  searchVideos,
  decryptToken,
  decryptSources,
  decryptRevMap,
  applyCdnRev,
  extractInitials
} from "../../scrape/xhamster.js";

const XHAMSTER_VIDEO_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?xhamster\d*\.[a-z]+\/videos\/[^?\s#]+/i;

export function isXhamsterUrl(value) {
  return XHAMSTER_VIDEO_RE.test(String(value || "").trim());
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

export function parseQualityRank(quality) {
  const raw = String(quality || "").trim().toLowerCase();
  if (raw === "4k" || raw === "uhd") return 2160;
  const m = raw.match(/^(\d{3,4})p$/);
  return m ? Number(m[1]) : 0;
}

function isMp4Url(url) {
  return String(url || "").split(/[?#]/)[0].toLowerCase().endsWith(".mp4");
}

function isM3u8Url(url) {
  return String(url || "").split(/[?#]/)[0].toLowerCase().endsWith(".m3u8");
}

function collectStandardEntries(sources = {}) {
  const out = [];
  for (const [codec, items] of Object.entries(sources)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      out.push({ codec, ...item });
    }
  }
  return out;
}

function preferCodec(entries) {
  return [...entries].sort((a, b) => {
    const codecDiff = Number(b.codec === "h264") - Number(a.codec === "h264");
    return codecDiff || parseQualityRank(b.quality) - parseQualityRank(a.quality);
  });
}

export function pickStreams(data, preferredQuality = "1080p") {
  const pref = String(preferredQuality || "1080p").trim().toLowerCase();
  const standard = collectStandardEntries(data?.sources || {});
  const nonAuto = standard.filter((e) => String(e.quality || "").toLowerCase() !== "auto");

  const qualitySet = new Map();
  for (const entry of nonAuto) {
    const q = String(entry.quality || "").trim();
    if (q) qualitySet.set(q.toLowerCase(), q);
  }
  const availableQualities = [...qualitySet.values()].sort(
    (a, b) => parseQualityRank(b) - parseQualityRank(a)
  );

  const exactSelected = nonAuto.filter((e) => String(e.quality || "").toLowerCase() === pref);
  const selected =
    preferCodec(exactSelected)[0] ||
    preferCodec(nonAuto)[0] ||
    preferCodec(standard)[0] ||
    null;

  const mp4List = Array.isArray(data?.mp4) ? data.mp4 : [];
  const exactMp4 = mp4List.filter((e) => String(e.quality || "").toLowerCase() === pref);
  const directMp4 =
    preferCodec(exactMp4)[0] ||
    preferCodec(mp4List)[0] ||
    null;

  const m3u8List = Array.isArray(data?.m3u8) ? data.m3u8 : [];
  const exactHls = m3u8List.filter((e) => String(e.quality || "").toLowerCase() === pref);
  const hlsNonAuto = m3u8List.filter((e) => String(e.quality || "").toLowerCase() !== "auto");
  const hls =
    preferCodec(exactHls)[0] ||
    preferCodec(hlsNonAuto)[0] ||
    preferCodec(m3u8List)[0] ||
    null;

  return {
    selected,
    directMp4,
    hls,
    availableQualities
  };
}

export async function downloadMp4(url, { maxBytes = 1024 * 1024 * 1024, timeoutMs = 180_000 } = {}) {
  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading MP4`);

  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Downloaded MP4 is empty");
  if (buffer.length > maxBytes) {
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  return buffer;
}

export async function remuxHlsToMp4(url, { maxSizeMb = 1024, timeoutMs = 180_000 } = {}) {
  const tmp = path.join(os.tmpdir(), `yzk-xh-${randomUUID()}.mp4`);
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
  scrapeVideo,
  searchVideos,
  decryptToken,
  decryptSources,
  decryptRevMap,
  applyCdnRev,
  extractInitials,
  isMp4Url,
  isM3u8Url
};
