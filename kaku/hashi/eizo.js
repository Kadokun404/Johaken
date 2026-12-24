import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tone } from "#hyomen/hibiki.js";

const YT_ID_RE = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;
const SEARCH_URL = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false";
const PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PLAYER_CLIENTS = Object.freeze([
  {
    name: "ANDROID_VR",
    ctx: {
      clientName: "ANDROID_VR",
      clientVersion: "1.60.19",
      androidSdkVersion: 32,
      osName: "Android",
      osVersion: "12L",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      hl: "en",
      gl: "US"
    },
    ua: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"
  },
  {
    name: "IOS",
    ctx: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "en",
      gl: "US"
    },
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)"
  },
  {
    name: "ANDROID",
    ctx: {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 34,
      osName: "Android",
      osVersion: "14",
      hl: "en",
      gl: "US"
    },
    ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip"
  }
]);

const SEARCH_TTL_MS = 30 * 60 * 1000;
const MAX_SEARCH_CACHE = 80;
const MAX_DISK_FILES = 30;
const AUDIO_EXTS = [
  ["m4a", "audio/mp4"],
  ["mp3", "audio/mpeg"],
  ["webm", "audio/webm"]
];

function normKey(q) {
  return String(q || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function safeFileStem(id) {
  return String(id || "").replace(/[^A-Za-z0-9_-]/g, "_");
}

function parseDurationSec(str) {
  const parts = String(str || "")
    .trim()
    .split(":")
    .map((p) => Number.parseInt(p, 10));
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function parseYoutubeId(input) {
  const s = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  return s.match(YT_ID_RE)?.[1] || null;
}

export function parseYoutubeCookies(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return {};
  const map = new Map();

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.includes("\t")) {
      const cols = trimmed.split("\t");
      if (cols.length >= 7) {
        const domain = cols[0].toLowerCase();
        if (domain.includes("youtube.com") || domain.includes("google.com")) {
          const name = cols[5].trim();
          const val = cols[6].trim();
          if (name && val) map.set(name, val);
        }
      }
      continue;
    }
    for (const part of trimmed.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      if (name && val) map.set(name, val);
    }
  }

  if (!map.size) return {};
  const cookie = [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  const headers = {
    Cookie: cookie,
    Origin: "https://www.youtube.com",
    "X-Origin": "https://www.youtube.com"
  };

  const sapisid = map.get("SAPISID") || map.get("__Secure-3PAPISID") || "";
  if (sapisid) {
    const ts = Math.floor(Date.now() / 1000);
    const hash = crypto
      .createHash("sha1")
      .update(`${ts} ${sapisid} https://www.youtube.com`)
      .digest("hex");
    headers.Authorization = `SAPISIDHASH ${ts}_${hash}`;
  }
  return headers;
}

async function readYoutubeAuth(cookiesFile) {
  if (!cookiesFile) return {};
  try {
    const raw = await fs.readFile(cookiesFile, "utf8");
    return parseYoutubeCookies(raw);
  } catch {
    return {};
  }
}

function collectVideoRenderers(node, out = [], limit = 10) {
  if (!node || typeof node !== "object" || out.length >= limit) return out;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, out, limit);
      if (out.length >= limit) break;
    }
    return out;
  }
  if (node.videoRenderer?.videoId) {
    out.push(node.videoRenderer);
    if (out.length >= limit) return out;
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === "object") {
      collectVideoRenderers(val, out, limit);
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function searchYoutubeDirect(query, limit = 5, authHeaders = {}) {
  const res = await fetch(SEARCH_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": WEB_UA,
      ...authHeaders
    },
    body: JSON.stringify({
      context: {
        client: { clientName: "WEB", clientVersion: "2.20250501.00.00", hl: "en", gl: "US" }
      },
      query: String(query || "").trim(),
      params: "EgIQAQ%3D%3D"
    }),
    signal: AbortSignal.timeout(8_000)
  });
  if (!res.ok) throw new Error(`youtube.com search HTTP ${res.status}`);
  const json = await res.json();

  const sections =
    json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  let renderers = [];
  for (const sec of sections) {
    for (const row of sec?.itemSectionRenderer?.contents || []) {
      if (row?.videoRenderer?.videoId) {
        renderers.push(row.videoRenderer);
        if (renderers.length >= limit) break;
      }
    }
    if (renderers.length >= limit) break;
  }
  if (!renderers.length) {
    renderers = collectVideoRenderers(json, [], limit);
  }

  return renderers.slice(0, limit).map((v) => {
    const id = v.videoId;
    const duration = v.lengthText?.simpleText || "0:00";
    return {
      id,
      title: v.title?.runs?.map((r) => r.text).join("") || v.title?.simpleText || id,
      channel: v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || "youtube",
      duration,
      seconds: parseDurationSec(duration),
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: v.thumbnail?.thumbnails?.at(-1)?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    };
  });
}

async function fetchOembed(videoId) {
  const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
  const res = await fetch(url, {
    headers: { "user-agent": WEB_UA },
    signal: AbortSignal.timeout(5_000)
  });
  if (!res.ok) throw new Error(`youtube.com oembed HTTP ${res.status}`);
  const data = await res.json();
  return {
    id: videoId,
    title: data?.title || videoId,
    channel: data?.author_name || "youtube",
    duration: "",
    seconds: 0,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnail: data?.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
  };
}

function pickAudioFormat(adaptive = []) {
  const direct = adaptive.filter((f) => typeof f?.url === "string" && f.mimeType?.startsWith("audio/"));
  if (!direct.length) return null;
  direct.sort((a, b) => {
    const mp4Diff = Number(b.mimeType.startsWith("audio/mp4")) - Number(a.mimeType.startsWith("audio/mp4"));
    return mp4Diff || (b.bitrate || 0) - (a.bitrate || 0);
  });
  const chosen = direct[0];
  const isMp4 = chosen.mimeType.startsWith("audio/mp4");
  return {
    url: chosen.url,
    mimetype: isMp4 ? "audio/mp4" : "audio/webm",
    ext: isMp4 ? "m4a" : "webm"
  };
}

function pickVideoFormat(formats = [], maxBytes = 64 * 1024 * 1024) {
  const direct = formats.filter(
    (f) =>
      typeof f?.url === "string" &&
      f.mimeType?.startsWith("video/mp4") &&
      (!f.contentLength || Number(f.contentLength) <= maxBytes)
  );
  if (!direct.length) return null;
  direct.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0));
  return { url: direct[0].url, mimetype: "video/mp4", ext: "mp4" };
}

async function fetchYoutubeStream(
  videoId,
  { wantVideo = false, maxBytes = 64 * 1024 * 1024, authHeaders = {} } = {}
) {
  let lastReason = "no playable stream returned";

  for (const client of PLAYER_CLIENTS) {
    let json = null;
    try {
      const res = await fetch(PLAYER_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": client.ua,
          ...authHeaders
        },
        body: JSON.stringify({
          context: { client: client.ctx },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true
        }),
        signal: AbortSignal.timeout(8_000)
      });
      if (!res.ok) {
        lastReason = `${client.name} HTTP ${res.status}`;
        continue;
      }
      json = await res.json();
    } catch (err) {
      lastReason = err?.message || String(err);
      continue;
    }

    const status = json?.playabilityStatus?.status;
    if (status !== "OK") {
      const reason = json?.playabilityStatus?.reason || status || "unavailable";
      lastReason = `${status || "ERROR"}: ${reason}`;
      continue;
    }

    const chosen = wantVideo
      ? pickVideoFormat(json?.streamingData?.formats, maxBytes)
      : pickAudioFormat(json?.streamingData?.adaptiveFormats);
    if (!chosen) {
      lastReason = `${client.name}: no direct ${wantVideo ? "video/mp4" : "audio"} URL`;
      continue;
    }

    const dl = await fetch(chosen.url, {
      headers: { "user-agent": client.ua },
      signal: AbortSignal.timeout(25_000)
    });
    if (!dl.ok) {
      lastReason = `stream HTTP ${dl.status}`;
      continue;
    }
    const buf = Buffer.from(await dl.arrayBuffer());
    if (!buf.length) {
      lastReason = "empty stream buffer";
      continue;
    }
    if (buf.length > maxBytes) {
      throw new Error(`stream too large (${tone.bytes(buf.length)} > ${tone.bytes(maxBytes)}).`);
    }

    return {
      buf,
      mimetype: chosen.mimetype,
      ext: chosen.ext,
      download_url: chosen.url,
      title: String(json?.videoDetails?.title || ""),
      seconds: Number(json?.videoDetails?.lengthSeconds) || 0,
      source: "youtube.com"
    };
  }

  throw new Error(
    `youtube.com blocked stream (${lastReason}). Set YT_COOKIES_FILE or run on a non-datacenter IP.`
  );
}

export async function scrapeYtAudio(videoId, title = "audio", opts = {}) {
  const authHeaders = await readYoutubeAuth(opts.cookiesFile || "");
  const res = await fetchYoutubeStream(videoId, { wantVideo: false, authHeaders });
  return {
    buf: res.buf,
    download_url: res.download_url,
    title: res.title || title,
    mimetype: res.mimetype,
    ext: res.ext,
    seconds: res.seconds,
    source: "youtube.com"
  };
}

export class YoutubeAdapter {
  #dir;
  #ttlMs;
  #maxVideoBytes;
  #cookiesFile;
  #searchCache = new Map();
  #inflight = new Map();

  constructor({ cacheDir, config, cookiesFile = "" }) {
    this.#dir = path.join(cacheDir, "eizo");
    this.#ttlMs = config.media.cacheTtlMs;
    this.#maxVideoBytes = config.media.maxVideoBytes;
    this.#cookiesFile = cookiesFile || config?.media?.ytCookiesFile || "";
  }

  #putSearchCache(key, items) {
    if (!key || !items?.length) return;
    if (this.#searchCache.has(key)) this.#searchCache.delete(key);
    while (this.#searchCache.size >= MAX_SEARCH_CACHE) {
      this.#searchCache.delete(this.#searchCache.keys().next().value);
    }
    this.#searchCache.set(key, { items, at: Date.now() });
  }

  peekSearch(query) {
    const key = normKey(query);
    if (!key) return null;
    const entry = this.#searchCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > SEARCH_TTL_MS) {
      this.#searchCache.delete(key);
      return null;
    }
    return entry.items;
  }

  async search(query, limit = 5) {
    const cached = this.peekSearch(query);
    if (cached) return cached.slice(0, limit);

    const key = normKey(query);
    const id = parseYoutubeId(query);
    if (id) {
      let item;
      try {
        item = await fetchOembed(id);
      } catch {
        const auth = await readYoutubeAuth(this.#cookiesFile);
        item = (await searchYoutubeDirect(id, 1, auth))[0];
      }
      if (!item) return [];
      const list = [item];
      this.#putSearchCache(key, list);
      this.#putSearchCache(normKey(id), list);
      return list;
    }

    const auth = await readYoutubeAuth(this.#cookiesFile);
    const items = await searchYoutubeDirect(query, Math.max(limit, 5), auth);
    this.#putSearchCache(key, items);
    return items.slice(0, limit);
  }

  async #readDisk(filePath) {
    try {
      const stat = await fs.stat(filePath);
      if (Date.now() - stat.mtimeMs > this.#ttlMs) {
        await fs.rm(filePath, { force: true }).catch(() => {});
        return null;
      }
      return await fs.readFile(filePath);
    } catch {
      return null;
    }
  }

  async #saveDisk(filePath, buffer) {
    try {
      await fs.mkdir(this.#dir, { recursive: true });
      await fs.writeFile(filePath, buffer);
      const names = await fs.readdir(this.#dir);
      if (names.length > MAX_DISK_FILES) {
        const stats = await Promise.all(
          names.map(async (name) => {
            const full = path.join(this.#dir, name);
            const st = await fs.stat(full).catch(() => null);
            return st ? { full, mtime: st.mtimeMs } : null;
          })
        );
        const old = stats
          .filter(Boolean)
          .sort((a, b) => a.mtime - b.mtime)
          .slice(0, Math.max(0, stats.filter(Boolean).length - MAX_DISK_FILES));
        await Promise.all(old.map((f) => fs.rm(f.full, { force: true }).catch(() => {})));
      }
    } catch {
      // Non-fatal cache write failure
    }
  }

  async audio(target, title = "audio") {
    const videoId = parseYoutubeId(target);
    if (!videoId) throw new Error("Invalid YouTube video URL or ID.");
    const stem = safeFileStem(videoId);

    for (const [ext, mimetype] of AUDIO_EXTS) {
      const hit = await this.#readDisk(path.join(this.#dir, `${stem}.${ext}`));
      if (hit) return { buffer: hit, mimetype, ext, cached: true, source: "disk" };
    }

    const jobKey = `audio:${videoId}`;
    let pending = this.#inflight.get(jobKey);
    if (!pending) {
      pending = scrapeYtAudio(videoId, title, { cookiesFile: this.#cookiesFile })
        .then((res) => {
          void this.#saveDisk(path.join(this.#dir, `${stem}.${res.ext}`), res.buf);
          return {
            buffer: res.buf,
            mimetype: res.mimetype,
            ext: res.ext,
            seconds: res.seconds,
            cached: false,
            source: "youtube.com"
          };
        })
        .finally(() => {
          this.#inflight.delete(jobKey);
        });
      this.#inflight.set(jobKey, pending);
    }
    return await pending;
  }

  async video(target) {
    const videoId = parseYoutubeId(target);
    if (!videoId) throw new Error("Invalid YouTube video URL or ID.");
    const stem = safeFileStem(videoId);
    const file = path.join(this.#dir, `${stem}.mp4`);

    const cached = await this.#readDisk(file);
    if (cached) return { buffer: cached, mimetype: "video/mp4", cached: true, source: "disk" };

    const jobKey = `video:${videoId}`;
    let pending = this.#inflight.get(jobKey);
    if (!pending) {
      pending = readYoutubeAuth(this.#cookiesFile)
        .then((authHeaders) =>
          fetchYoutubeStream(videoId, {
            wantVideo: true,
            maxBytes: this.#maxVideoBytes,
            authHeaders
          })
        )
        .then((res) => {
          void this.#saveDisk(file, res.buf);
          return {
            buffer: res.buf,
            mimetype: "video/mp4",
            seconds: res.seconds,
            cached: false,
            source: "youtube.com"
          };
        })
        .finally(() => {
          this.#inflight.delete(jobKey);
        });
      this.#inflight.set(jobKey, pending);
    }
    return await pending;
  }
}
