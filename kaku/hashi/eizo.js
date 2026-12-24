import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { tone } from "#hyomen/hibiki.js";

const execFileAsync = promisify(execFile);

const YT_URL_RE = /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/[^\s<>()]+/i;
const YT_PATH_ID_RE = /\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/i;
const YT_SHORT_RE = /https?:\/\/(?:www\.|m\.)?youtube\.com\/shorts\/[A-Za-z0-9_-]{11}(?:[/?#]|$)/i;
const YT_FALLBACK_RE = /(?:(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;
const SEARCH_URL = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false";
const VISITOR_URL = "https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false";
const PLAYER_URL = "https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false";
const WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PLAYER_CLIENTS = Object.freeze({
  VISIONOS: {
    id: "101",
    name: "VISIONOS",
    ver: "1.02",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    ctx: {
      clientName: "VISIONOS",
      clientVersion: "1.02",
      deviceMake: "Apple",
      deviceModel: "RealityDevice17,1",
      osName: "visionOS",
      osVersion: "26.5.23O471",
      hl: "en",
      gl: "US"
    }
  },
  ANDROID_VR: {
    id: "28",
    name: "ANDROID_VR",
    ver: "1.65.10",
    ua: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    ctx: {
      clientName: "ANDROID_VR",
      clientVersion: "1.65.10",
      androidSdkVersion: 32,
      osName: "Android",
      osVersion: "12L",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      hl: "en",
      gl: "US"
    }
  },
  IOS: {
    id: "5",
    name: "IOS",
    ver: "20.11.6",
    ua: "com.google.ios.youtube/20.11.6 (iPhone10,4; U; CPU iOS 16_7_7 like Mac OS X)",
    ctx: {
      clientName: "IOS",
      clientVersion: "20.11.6",
      deviceMake: "Apple",
      deviceModel: "iPhone10,4",
      osName: "iOS",
      osVersion: "16.7.7.20H330",
      hl: "en",
      gl: "US"
    }
  }
});

const AUDIO_CLIENT_ORDER = Object.freeze([PLAYER_CLIENTS.VISIONOS, PLAYER_CLIENTS.ANDROID_VR, PLAYER_CLIENTS.IOS]);
const VIDEO_CLIENT_ORDER = Object.freeze([PLAYER_CLIENTS.VISIONOS, PLAYER_CLIENTS.ANDROID_VR, PLAYER_CLIENTS.IOS]);

const FLVTO_URL = "https://ht.flvto.online/converter";
const FLVTO_ORIGIN = "https://ht.flvto.online";
const FLVTO_POLL_MS = 1200;
const FLVTO_MAX_POLLS = 8;
const VISITOR_TTL_MS = 6 * 60 * 60 * 1000;
const CHUNK_BYTES = 512 * 1024;
const CHUNK_CONCURRENCY = 4;
const SEARCH_TTL_MS = 30 * 60 * 1000;
const MAX_SEARCH_CACHE = 80;
const MAX_DISK_FILES = 30;
const AUDIO_EXTS = [
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["webm", "audio/webm"]
];
const visitorCache = new Map();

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

export function isYoutubeShortUrl(input) {
  return YT_SHORT_RE.test(String(input || ""));
}

export function parseYoutubeId(input) {
  const s = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;

  const urlMatch = s.match(YT_URL_RE)?.[0];
  if (urlMatch) {
    try {
      const u = new URL(urlMatch);
      const host = u.hostname.toLowerCase().replace(/^(?:www\.|m\.|music\.)/, "");
      if (host === "youtu.be") {
        const seg = u.pathname.split("/").filter(Boolean)[0] || "";
        if (/^[A-Za-z0-9_-]{11}$/.test(seg)) return seg;
      } else if (host === "youtube.com") {
        const v = u.searchParams.get("v") || "";
        if (/^[A-Za-z0-9_-]{11}$/.test(v)) return v;
        const pm = u.pathname.match(YT_PATH_ID_RE)?.[1];
        if (pm) return pm;
      }
    } catch {
      // Fall through to regex extraction
    }
  }

  return s.match(YT_FALLBACK_RE)?.[1] || null;
}

function openProxyTunnel(proxyUrl, targetHost, targetPort, signal) {
  return new Promise((resolve, reject) => {
    const p = new URL(proxyUrl);
    const isTlsProxy = p.protocol === "https:";
    const mod = isTlsProxy ? https : http;
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (p.username || p.password) {
      const creds = `${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`;
      headers["Proxy-Authorization"] = `Basic ${Buffer.from(creds).toString("base64")}`;
    }

    const req = mod.request({
      host: p.hostname,
      port: p.port || (isTlsProxy ? 443 : 80),
      method: "CONNECT",
      path: `${targetHost}:${targetPort}`,
      headers
    });

    const onAbort = () => {
      req.destroy(signal?.reason || new Error("proxy tunnel aborted"));
    };
    if (signal) {
      if (signal.aborted) return reject(signal.reason || new Error("proxy tunnel aborted"));
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.once("connect", (res, socket) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`proxy CONNECT HTTP ${res.statusCode}`));
      }
      resolve(socket);
    });
    req.once("error", (err) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    req.end();
  });
}

async function tunnelFetch(url, init = {}, proxyUrl, redirects = 0) {
  const target = new URL(url);
  if (target.protocol !== "https:") {
    return fetch(url, init);
  }
  const port = Number(target.port) || 443;
  const rawSocket = await openProxyTunnel(proxyUrl, target.hostname, port, init.signal);
  const tlsSocket = tls.connect({ socket: rawSocket, servername: target.hostname });

  return new Promise((resolve, reject) => {
    const reqHeaders = {};
    if (init.headers) {
      for (const [k, v] of new Headers(init.headers).entries()) reqHeaders[k] = v;
    }
    const bodyBuf =
      init.body == null ? null : Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body));
    if (bodyBuf && !reqHeaders["content-length"]) {
      reqHeaders["content-length"] = String(bodyBuf.length);
    }

    const req = https.request(
      {
        hostname: target.hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method: init.method || "GET",
        headers: reqHeaders,
        createConnection: () => tlsSocket
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (location && [301, 302, 303, 307, 308].includes(status) && redirects < 5) {
          res.resume();
          const nextUrl = new URL(location, target).toString();
          const nextInit = status === 303 ? { ...init, method: "GET", body: undefined } : init;
          resolve(tunnelFetch(nextUrl, nextInit, proxyUrl, redirects + 1));
          return;
        }

        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
          } else if (v !== undefined) {
            headers.set(k, v);
          }
        }

        let bufPromise = null;
        const readBuffer = () => {
          if (!bufPromise) {
            bufPromise = new Promise((resBuf, rejBuf) => {
              const chunks = [];
              res.on("data", (c) => chunks.push(c));
              res.once("end", () => resBuf(Buffer.concat(chunks)));
              res.once("error", rejBuf);
            });
          }
          return bufPromise;
        };

        resolve({
          ok: status >= 200 && status < 300,
          status,
          headers,
          async arrayBuffer() {
            const b = await readBuffer();
            return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
          },
          async json() {
            const b = await readBuffer();
            return JSON.parse(b.toString("utf8"));
          }
        });
      }
    );

    const onAbort = () => {
      req.destroy(init.signal?.reason || new Error("proxy request aborted"));
    };
    if (init.signal) {
      if (init.signal.aborted) {
        tlsSocket.destroy();
        return reject(init.signal.reason || new Error("proxy request aborted"));
      }
      init.signal.addEventListener("abort", onAbort, { once: true });
      req.once("close", () => init.signal.removeEventListener("abort", onAbort));
    }

    req.once("error", (err) => {
      tlsSocket.destroy();
      reject(err);
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function ytFetch(url, init = {}, proxyUrl = "") {
  const proxy = String(proxyUrl || "").trim();
  if (!proxy) return fetch(url, init);
  if (proxy.includes("{url}") || proxy.endsWith("=")) {
    const rewritten = proxy.includes("{url}")
      ? proxy.replace("{url}", encodeURIComponent(url))
      : `${proxy}${encodeURIComponent(url)}`;
    return fetch(rewritten, init);
  }
  if (/^https?:\/\//i.test(proxy)) {
    return tunnelFetch(url, init, proxy);
  }
  return fetch(url, init);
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

function normalizeRendererItem(node) {
  if (node?.videoRenderer?.videoId) {
    const v = node.videoRenderer;
    const id = v.videoId;
    const duration = v.lengthText?.simpleText || "0:00";
    const navUrl = v.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || "";
    const isShort = navUrl.startsWith("/shorts/");
    return {
      id,
      title: v.title?.runs?.map((r) => r.text).join("") || v.title?.simpleText || id,
      channel: v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || "youtube",
      duration,
      seconds: parseDurationSec(duration),
      isShort,
      url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
      thumbnail: v.thumbnail?.thumbnails?.at(-1)?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    };
  }
  if (node?.reelItemRenderer?.videoId) {
    const r = node.reelItemRenderer;
    const id = r.videoId;
    return {
      id,
      title: r.headline?.simpleText || r.headline?.runs?.map((x) => x.text).join("") || id,
      channel: r.navigationEndpoint?.reelWatchEndpoint?.overlay?.reelPlayerOverlayRenderer?.reelPlayerHeaderSupportedRenderers?.reelPlayerHeaderRenderer?.channelTitleText?.simpleText || "youtube",
      duration: "",
      seconds: 0,
      isShort: true,
      url: `https://www.youtube.com/shorts/${id}`,
      thumbnail: r.thumbnail?.thumbnails?.at(-1)?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    };
  }
  const sl = node?.shortsLockupViewModel;
  const slId = sl?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
  if (slId) {
    return {
      id: slId,
      title: sl.overlayMetadata?.primaryText?.content || sl.accessibilityText || slId,
      channel: sl.overlayMetadata?.secondaryText?.content || "youtube",
      duration: "",
      seconds: 0,
      isShort: true,
      url: `https://www.youtube.com/shorts/${slId}`,
      thumbnail:
        sl.thumbnail?.sources?.at(-1)?.url ||
        sl.onTap?.innertubeCommand?.reelWatchEndpoint?.thumbnail?.thumbnails?.at(-1)?.url ||
        `https://i.ytimg.com/vi/${slId}/hqdefault.jpg`
    };
  }
  return null;
}

function collectVideoRenderers(node, out = [], seen = new Set(), limit = 15) {
  if (!node || typeof node !== "object" || out.length >= limit) return out;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, out, seen, limit);
      if (out.length >= limit) break;
    }
    return out;
  }
  const normalized = normalizeRendererItem(node);
  if (normalized && !seen.has(normalized.id)) {
    seen.add(normalized.id);
    out.push(normalized);
    if (out.length >= limit) return out;
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === "object") {
      collectVideoRenderers(val, out, seen, limit);
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function searchYoutubeDirect(query, limit = 5, authHeaders = {}, { shortsOnly = false, proxyUrl = "" } = {}) {
  const cleanQuery = String(query || "").trim();
  const effectiveQuery =
    shortsOnly && !/#shorts\b/i.test(cleanQuery) ? `${cleanQuery} #shorts` : cleanQuery;
  const res = await ytFetch(
    SEARCH_URL,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": WEB_UA,
        ...authHeaders
      },
      body: JSON.stringify({
        context: {
          client: { clientName: "WEB", clientVersion: "2.20260623.01.00", hl: "en", gl: "US" }
        },
        query: effectiveQuery,
        ...(shortsOnly ? {} : { params: "EgIQAQ%3D%3D" })
      }),
      signal: AbortSignal.timeout(8_000)
    },
    proxyUrl
  );
  if (!res.ok) throw new Error(`youtube.com search HTTP ${res.status}`);
  const json = await res.json();

  const maxScan = shortsOnly ? Math.max(limit * 3, 15) : limit;
  const items = [];
  const seen = new Set();
  const sections =
    json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  if (!shortsOnly) {
    for (const sec of sections) {
      for (const row of sec?.itemSectionRenderer?.contents || []) {
        const item = normalizeRendererItem(row);
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
          if (items.length >= maxScan) break;
        }
      }
      if (items.length >= maxScan) break;
    }
  }
  if (!items.length) {
    collectVideoRenderers(json, items, seen, maxScan);
  }

  if (shortsOnly) {
    const preferred = items.filter((item) => item.isShort || (item.seconds > 0 && item.seconds <= 90));
    const rest = items.filter((item) => !item.isShort && !(item.seconds > 0 && item.seconds <= 90));
    return [...preferred, ...rest].slice(0, limit);
  }
  return items.slice(0, limit);
}

async function fetchOembed(videoId, { isShort = false, proxyUrl = "" } = {}) {
  const pageUrl = isShort
    ? `https://www.youtube.com/shorts/${videoId}`
    : `https://www.youtube.com/watch?v=${videoId}`;
  const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(pageUrl)}&format=json`;
  const res = await ytFetch(
    url,
    {
      headers: { "user-agent": WEB_UA },
      signal: AbortSignal.timeout(5_000)
    },
    proxyUrl
  );
  if (!res.ok) throw new Error(`youtube.com oembed HTTP ${res.status}`);
  const data = await res.json();
  return {
    id: videoId,
    title: data?.title || videoId,
    channel: data?.author_name || "youtube",
    duration: "",
    seconds: 0,
    isShort,
    url: pageUrl,
    thumbnail: data?.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
  };
}

function makeCpn() {
  return crypto.randomBytes(12).toString("base64url").slice(0, 16);
}

async function getVisitorData(client, proxyUrl = "") {
  const cached = visitorCache.get(client.name);
  if (cached && Date.now() - cached.at < VISITOR_TTL_MS) {
    return cached.value;
  }
  try {
    const res = await ytFetch(
      VISITOR_URL,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": client.ua,
          "x-youtube-client-name": client.id,
          "x-youtube-client-version": client.ver
        },
        body: JSON.stringify({ context: { client: client.ctx } }),
        signal: AbortSignal.timeout(5_000)
      },
      proxyUrl
    );
    if (!res.ok) return "";
    const json = await res.json();
    const value = String(json?.responseContext?.visitorData || "").trim();
    if (value) visitorCache.set(client.name, { value, at: Date.now() });
    return value;
  } catch {
    return "";
  }
}

function appendParam(url, key, value) {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}${key}=${encodeURIComponent(value)}`;
}

async function downloadStream(
  rawUrl,
  { ua, contentLength = 0, maxBytes = 64 * 1024 * 1024, cpn = "", proxyUrl = "" } = {}
) {
  const streamUrl = cpn && !/[?&]cpn=/.test(rawUrl) ? appendParam(rawUrl, "cpn", cpn) : rawUrl;
  if (contentLength > 0 && contentLength > maxBytes) {
    throw new Error(`stream too large (${tone.bytes(contentLength)} > ${tone.bytes(maxBytes)}).`);
  }

  if (contentLength > CHUNK_BYTES) {
    const r0 = await ytFetch(
      appendParam(streamUrl, "range", `0-${CHUNK_BYTES - 1}`),
      {
        headers: { "user-agent": ua },
        signal: AbortSignal.timeout(15_000)
      },
      proxyUrl
    );
    if (!r0.ok) return { ok: false, status: r0.status };
    const first = Buffer.from(await r0.arrayBuffer());
    if (!first.length) return { ok: false, status: r0.status };
    if (first.length >= contentLength) {
      if (first.length > maxBytes) {
        throw new Error(`stream too large (${tone.bytes(first.length)} > ${tone.bytes(maxBytes)}).`);
      }
      return { ok: true, buf: first };
    }

    const ranges = [];
    for (let start = first.length; start < contentLength; start += CHUNK_BYTES) {
      ranges.push([start, Math.min(contentLength - 1, start + CHUNK_BYTES - 1)]);
    }

    const parts = new Array(ranges.length);
    let nextIdx = 0;
    let failed = null;
    const worker = async () => {
      while (!failed && nextIdx < ranges.length) {
        const idx = nextIdx++;
        const [s, e] = ranges[idx];
        const r = await ytFetch(
          appendParam(streamUrl, "range", `${s}-${e}`),
          {
            headers: { "user-agent": ua },
            signal: AbortSignal.timeout(20_000)
          },
          proxyUrl
        );
        if (!r.ok) {
          failed = { ok: false, status: r.status };
          return;
        }
        const chunkBuf = Buffer.from(await r.arrayBuffer());
        if (!chunkBuf.length) {
          failed = { ok: false, status: r.status };
          return;
        }
        parts[idx] = chunkBuf;
      }
    };

    const workers = Array.from({ length: Math.min(CHUNK_CONCURRENCY, ranges.length) }, worker);
    await Promise.all(workers);
    if (failed) return failed;

    const buf = Buffer.concat([first, ...parts]);
    if (buf.length > maxBytes) {
      throw new Error(`stream too large (${tone.bytes(buf.length)} > ${tone.bytes(maxBytes)}).`);
    }
    return { ok: true, buf };
  }

  const dl = await ytFetch(
    streamUrl,
    {
      headers: { "user-agent": ua },
      signal: AbortSignal.timeout(25_000)
    },
    proxyUrl
  );
  if (!dl.ok) return { ok: false, status: dl.status };
  const buf = Buffer.from(await dl.arrayBuffer());
  if (!buf.length) return { ok: false, status: dl.status };
  if (buf.length > maxBytes) {
    throw new Error(`stream too large (${tone.bytes(buf.length)} > ${tone.bytes(maxBytes)}).`);
  }
  return { ok: true, buf };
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
    ext: isMp4 ? "m4a" : "webm",
    contentLength: Number(chosen.contentLength) || 0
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
  const chosen = direct[0];
  return {
    url: chosen.url,
    mimetype: "video/mp4",
    ext: "mp4",
    height: Number(chosen.height) || 360,
    contentLength: Number(chosen.contentLength) || 0
  };
}

function pickAdaptiveVideoPair(adaptive = [], maxBytes = 64 * 1024 * 1024, { maxHeight = 720 } = {}) {
  const mp4Audios = adaptive.filter(
    (f) => typeof f?.url === "string" && /^audio\/mp4/i.test(f.mimeType || "")
  );
  if (!mp4Audios.length) return null;
  mp4Audios.sort((a, b) => {
    const aOk = Number(/mp4a/i.test(a.mimeType || "")) * 2 + Number((a.bitrate || 0) <= 160_000);
    const bOk = Number(/mp4a/i.test(b.mimeType || "")) * 2 + Number((b.bitrate || 0) <= 160_000);
    return bOk - aOk || (b.bitrate || 0) - (a.bitrate || 0);
  });
  const audio = mp4Audios[0];
  const audioLen = Number(audio.contentLength) || 0;

  const videos = adaptive.filter(
    (f) =>
      typeof f?.url === "string" &&
      /^video\/mp4/i.test(f.mimeType || "") &&
      /avc1/i.test(f.mimeType || "") &&
      (Number(f.contentLength) || 0) + audioLen <= maxBytes
  );
  if (!videos.length) return null;

  const withinCap = videos.filter((v) => (Number(v.height) || 0) <= maxHeight);
  let video;
  if (withinCap.length) {
    withinCap.sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0) || (b.bitrate || 0) - (a.bitrate || 0));
    video = withinCap[0];
  } else {
    videos.sort(
      (a, b) =>
        (Number(a.contentLength) || 0) - (Number(b.contentLength) || 0) ||
        (Number(a.height) || 0) - (Number(b.height) || 0)
    );
    video = videos[0];
  }

  const height = Number(video.height) || 0;
  return {
    video: { url: video.url, contentLength: Number(video.contentLength) || 0, height },
    audio: { url: audio.url, contentLength: audioLen },
    quality: height ? `${height}p` : "hd"
  };
}

export async function muxMp4(videoBuf, audioBuf, maxBytes = 64 * 1024 * 1024) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "yzk-mux-"));
  const vPath = path.join(dir, "v.mp4");
  const aPath = path.join(dir, "a.m4a");
  const outPath = path.join(dir, "out.mp4");
  try {
    await Promise.all([fs.writeFile(vPath, videoBuf), fs.writeFile(aPath, audioBuf)]);
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-i",
        vPath,
        "-i",
        aPath,
        "-c",
        "copy",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-movflags",
        "+faststart",
        outPath
      ],
      { timeout: 25_000, maxBuffer: 1024 * 1024 }
    );
    const buf = await fs.readFile(outPath);
    if (!buf.length) throw new Error("ffmpeg produced empty mp4.");
    if (buf.length > maxBytes) {
      throw new Error(`stream too large (${tone.bytes(buf.length)} > ${tone.bytes(maxBytes)}).`);
    }
    return buf;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function fetchYoutubeStream(
  videoId,
  { wantVideo = false, isShort = false, maxBytes = 64 * 1024 * 1024, authHeaders = {}, proxyUrl = "" } = {}
) {
  const clients = wantVideo ? VIDEO_CLIENT_ORDER : AUDIO_CLIENT_ORDER;
  let lastReason = "no playable stream returned";
  let sawPlayerOk = false;
  let sawGvs403 = false;

  for (const client of clients) {
    const visitorData = await getVisitorData(client, proxyUrl);
    const cpn = makeCpn();
    let json = null;
    try {
      const res = await ytFetch(
        PLAYER_URL,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": client.ua,
            "x-youtube-client-name": client.id,
            "x-youtube-client-version": client.ver,
            ...(visitorData ? { "x-goog-visitor-id": visitorData } : {}),
            ...authHeaders
          },
          body: JSON.stringify({
            context: { client: { ...client.ctx, ...(visitorData ? { visitorData } : {}) } },
            videoId,
            cpn,
            contentCheckOk: true,
            racyCheckOk: true
          }),
          signal: AbortSignal.timeout(8_000)
        },
        proxyUrl
      );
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
    sawPlayerOk = true;

    const title = String(json?.videoDetails?.title || "");
    const seconds = Number(json?.videoDetails?.lengthSeconds) || 0;

    if (wantVideo) {
      const pair = pickAdaptiveVideoPair(json?.streamingData?.adaptiveFormats, maxBytes, {
        maxHeight: isShort ? 1080 : 720
      });
      if (pair) {
        const [vDl, aDl] = await Promise.all([
          downloadStream(pair.video.url, {
            ua: client.ua,
            contentLength: pair.video.contentLength,
            maxBytes,
            cpn,
            proxyUrl
          }),
          downloadStream(pair.audio.url, {
            ua: client.ua,
            contentLength: pair.audio.contentLength,
            maxBytes,
            cpn,
            proxyUrl
          })
        ]);
        if (vDl.ok && aDl.ok) {
          try {
            const muxed = await muxMp4(vDl.buf, aDl.buf, maxBytes);
            return {
              buf: muxed,
              mimetype: "video/mp4",
              ext: "mp4",
              quality: pair.quality,
              download_url: pair.video.url,
              title,
              seconds,
              source: "youtube.com"
            };
          } catch (err) {
            if (/too large/i.test(err?.message || "")) throw err;
            lastReason = `mux failed: ${err?.message || err}`;
          }
        } else {
          const badStatus = !vDl.ok ? vDl.status : aDl.status;
          if (vDl.status === 403 || aDl.status === 403) sawGvs403 = true;
          lastReason = `stream HTTP ${badStatus}`;
        }
      }

      const fallback = pickVideoFormat(json?.streamingData?.formats, maxBytes);
      if (!fallback) {
        if (!pair) lastReason = `${client.name}: no direct video/mp4 URL`;
        continue;
      }
      const dl = await downloadStream(fallback.url, {
        ua: client.ua,
        contentLength: fallback.contentLength,
        maxBytes,
        cpn,
        proxyUrl
      });
      if (!dl.ok) {
        if (dl.status === 403) sawGvs403 = true;
        lastReason = `stream HTTP ${dl.status}`;
        continue;
      }
      return {
        buf: dl.buf,
        mimetype: fallback.mimetype,
        ext: fallback.ext,
        quality: `${fallback.height || 360}p`,
        download_url: fallback.url,
        title,
        seconds,
        source: "youtube.com"
      };
    }

    const chosen = pickAudioFormat(json?.streamingData?.adaptiveFormats);
    if (!chosen) {
      lastReason = `${client.name}: no direct audio URL`;
      continue;
    }

    const dl = await downloadStream(chosen.url, {
      ua: client.ua,
      contentLength: chosen.contentLength,
      maxBytes,
      cpn,
      proxyUrl
    });
    if (!dl.ok) {
      if (dl.status === 403) sawGvs403 = true;
      lastReason = `stream HTTP ${dl.status}`;
      continue;
    }

    return {
      buf: dl.buf,
      mimetype: chosen.mimetype,
      ext: chosen.ext,
      download_url: chosen.url,
      title,
      seconds,
      source: "youtube.com"
    };
  }

  if (sawPlayerOk && sawGvs403) {
    throw new Error(
      "youtube.com player OK, but googlevideo.com returned HTTP 403 (datacenter IP blocked for this video)."
    );
  }
  throw new Error(`youtube.com blocked stream (${lastReason}).`);
}

async function fetchFlvtoAudio(
  videoId,
  title = "audio",
  { maxBytes = 64 * 1024 * 1024, pollDelayMs = FLVTO_POLL_MS, maxPolls = FLVTO_MAX_POLLS } = {}
) {
  const targetUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const referer = `${FLVTO_ORIGIN}/button?url=${encodeURIComponent(targetUrl)}&fileType=mp3`;

  for (let attempt = 0; attempt < maxPolls; attempt++) {
    const conv = await fetch(FLVTO_URL, {
      method: "POST",
      headers: {
        "user-agent": WEB_UA,
        "content-type": "application/json",
        origin: FLVTO_ORIGIN,
        referer
      },
      body: JSON.stringify({ id: videoId, fileType: "mp3" }),
      signal: AbortSignal.timeout(12_000)
    });
    if (!conv.ok) throw new Error(`flvto HTTP ${conv.status}`);
    const data = await conv.json();
    const link = String(data?.link || data?.downloadUrl || "").trim();

    if (link) {
      const declaredSize = Number(data?.filesize) || 0;
      if (declaredSize > 0 && declaredSize > maxBytes) {
        throw new Error(`stream too large (${tone.bytes(declaredSize)} > ${tone.bytes(maxBytes)}).`);
      }
      const dl = await fetch(link, {
        headers: { "user-agent": WEB_UA },
        signal: AbortSignal.timeout(25_000)
      });
      if (!dl.ok) throw new Error(`flvto dl HTTP ${dl.status}`);
      const ct = String(dl.headers?.get?.("content-type") || "").toLowerCase();
      if (ct.includes("text/html") || ct.includes("application/json")) {
        throw new Error("flvto returned non-audio payload");
      }
      const buf = Buffer.from(await dl.arrayBuffer());
      if (!buf.length) throw new Error("flvto returned empty audio");
      if (buf.subarray(0, 16).toString("utf8").trimStart().startsWith("<")) {
        throw new Error("flvto returned HTML instead of audio");
      }
      if (buf.length > maxBytes) {
        throw new Error(`stream too large (${tone.bytes(buf.length)} > ${tone.bytes(maxBytes)}).`);
      }
      return {
        buf,
        download_url: link,
        title: String(data?.title || title),
        mimetype: "audio/mpeg",
        ext: "mp3",
        seconds: Math.round(Number(data?.duration) || 0),
        source: "flvto"
      };
    }

    const status = String(data?.status || "").toLowerCase();
    if (["processing", "queued", "pending"].includes(status) && attempt + 1 < maxPolls) {
      if (pollDelayMs > 0) await new Promise((r) => setTimeout(r, pollDelayMs));
      continue;
    }
    throw new Error(`flvto no link (${data?.msg || data?.status || "unknown"})`);
  }

  throw new Error("flvto conversion timed out");
}

export async function scrapeYtAudio(videoId, title = "audio", opts = {}) {
  const authHeaders = await readYoutubeAuth(opts.cookiesFile || "");
  const proxyUrl = opts.proxyUrl || "";
  const maxBytes = opts.maxBytes || 64 * 1024 * 1024;
  const preferDirect = Boolean(proxyUrl) || Object.keys(authHeaders).length > 0;

  const tryFlvto = () =>
    fetchFlvtoAudio(videoId, title, {
      maxBytes,
      pollDelayMs: opts.pollDelayMs,
      maxPolls: opts.maxPolls
    });
  const tryDirect = async () => {
    const res = await fetchYoutubeStream(videoId, {
      wantVideo: false,
      maxBytes,
      authHeaders,
      proxyUrl
    });
    return {
      buf: res.buf,
      download_url: res.download_url,
      title: res.title || title,
      mimetype: res.mimetype,
      ext: res.ext,
      seconds: res.seconds,
      source: "youtube.com"
    };
  };

  const [primary, fallback] = preferDirect ? [tryDirect, tryFlvto] : [tryFlvto, tryDirect];
  try {
    return await primary();
  } catch (err1) {
    if (/too large/i.test(err1?.message || "")) throw err1;
    try {
      return await fallback();
    } catch (err2) {
      if (/too large/i.test(err2?.message || "")) throw err2;
      throw new Error(`${err1.message} | ${err2.message}`);
    }
  }
}

export class YoutubeAdapter {
  #dir;
  #ttlMs;
  #maxVideoBytes;
  #cookiesFile;
  #proxyUrl;
  #pollDelayMs;
  #searchCache = new Map();
  #inflight = new Map();

  constructor({ cacheDir, config, cookiesFile = "", proxyUrl = "", pollDelayMs = FLVTO_POLL_MS }) {
    this.#dir = path.join(cacheDir, "eizo");
    this.#ttlMs = config.media.cacheTtlMs;
    this.#maxVideoBytes = config.media.maxVideoBytes;
    this.#cookiesFile = cookiesFile || config?.media?.ytCookiesFile || "";
    this.#proxyUrl = proxyUrl || config?.media?.ytProxyUrl || "";
    this.#pollDelayMs = pollDelayMs;
  }

  #cacheKey(query, shortsOnly = false) {
    const key = normKey(query);
    if (!key) return "";
    return shortsOnly && !parseYoutubeId(query) ? `shorts:${key}` : key;
  }

  #putSearchCache(key, items) {
    if (!key || !items?.length) return;
    if (this.#searchCache.has(key)) this.#searchCache.delete(key);
    while (this.#searchCache.size >= MAX_SEARCH_CACHE) {
      this.#searchCache.delete(this.#searchCache.keys().next().value);
    }
    this.#searchCache.set(key, { items, at: Date.now() });
  }

  #readSearchEntry(key) {
    if (!key) return null;
    const entry = this.#searchCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > SEARCH_TTL_MS) {
      this.#searchCache.delete(key);
      return null;
    }
    return entry.items;
  }

  peekSearch(query, { shortsOnly = false } = {}) {
    const key = this.#cacheKey(query, shortsOnly);
    const direct = this.#readSearchEntry(key);
    if (direct) return direct;
    const id = parseYoutubeId(query);
    if (id && !isYoutubeShortUrl(query)) {
      return this.#readSearchEntry(normKey(id));
    }
    return null;
  }

  async search(query, limit = 5, { shortsOnly = false } = {}) {
    const cached = this.peekSearch(query, { shortsOnly });
    if (cached) return cached.slice(0, limit);

    const key = this.#cacheKey(query, shortsOnly);
    const id = parseYoutubeId(query);
    if (id) {
      const isShort = isYoutubeShortUrl(query);
      let item;
      try {
        item = await fetchOembed(id, { isShort, proxyUrl: this.#proxyUrl });
      } catch {
        const auth = await readYoutubeAuth(this.#cookiesFile);
        item = (await searchYoutubeDirect(id, 1, auth, { proxyUrl: this.#proxyUrl }))[0];
        if (item && isShort) {
          item = { ...item, isShort: true, url: `https://www.youtube.com/shorts/${id}` };
        }
      }
      if (!item) return [];
      const list = [item];
      this.#putSearchCache(key, list);
      if (!isShort) this.#putSearchCache(normKey(id), list);
      return list;
    }

    const auth = await readYoutubeAuth(this.#cookiesFile);
    const items = await searchYoutubeDirect(query, Math.max(limit, 5), auth, {
      shortsOnly,
      proxyUrl: this.#proxyUrl
    });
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
      pending = scrapeYtAudio(videoId, title, {
        cookiesFile: this.#cookiesFile,
        proxyUrl: this.#proxyUrl,
        maxBytes: this.#maxVideoBytes,
        pollDelayMs: this.#pollDelayMs
      })
        .then((res) => {
          void this.#saveDisk(path.join(this.#dir, `${stem}.${res.ext}`), res.buf);
          return {
            buffer: res.buf,
            mimetype: res.mimetype,
            ext: res.ext,
            seconds: res.seconds,
            cached: false,
            source: res.source || "youtube.com"
          };
        })
        .finally(() => {
          this.#inflight.delete(jobKey);
        });
      this.#inflight.set(jobKey, pending);
    }
    return await pending;
  }

  async video(target, { isShort = false } = {}) {
    const videoId = parseYoutubeId(target);
    if (!videoId) throw new Error("Invalid YouTube video URL or ID.");
    const stem = safeFileStem(videoId);
    const file = path.join(this.#dir, `${stem}.mp4`);

    const cached = await this.#readDisk(file);
    if (cached) return { buffer: cached, mimetype: "video/mp4", cached: true, source: "disk" };

    const shortMode = Boolean(isShort || isYoutubeShortUrl(target));
    const jobKey = `video:${videoId}`;
    let pending = this.#inflight.get(jobKey);
    if (!pending) {
      pending = readYoutubeAuth(this.#cookiesFile)
        .then((authHeaders) =>
          fetchYoutubeStream(videoId, {
            wantVideo: true,
            isShort: shortMode,
            maxBytes: this.#maxVideoBytes,
            authHeaders,
            proxyUrl: this.#proxyUrl
          })
        )
        .then((res) => {
          void this.#saveDisk(file, res.buf);
          return {
            buffer: res.buf,
            mimetype: "video/mp4",
            quality: res.quality || "",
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
