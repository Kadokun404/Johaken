import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import zlib from "node:zlib";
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

export const DEFAULT_WARP_PROXY = "socks5h://127.0.0.1:40000";
const WARP_DETECT_TTL_MS = 30_000;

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
    ver: "1.71.26",
    ua: "com.google.android.apps.youtube.vr.oculus/1.71.26 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    ctx: {
      clientName: "ANDROID_VR",
      clientVersion: "1.71.26",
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
    ver: "21.02.3",
    ua: "com.google.ios.youtube/21.02.3 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    ctx: {
      clientName: "IOS",
      clientVersion: "21.02.3",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iOS",
      osVersion: "18.3.2.22D82",
      hl: "en",
      gl: "US"
    }
  }
});

const AUDIO_CLIENT_ORDER = Object.freeze([PLAYER_CLIENTS.VISIONOS, PLAYER_CLIENTS.ANDROID_VR, PLAYER_CLIENTS.IOS]);
const VIDEO_CLIENT_ORDER = Object.freeze([PLAYER_CLIENTS.VISIONOS, PLAYER_CLIENTS.ANDROID_VR, PLAYER_CLIENTS.IOS]);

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
const warpDetectCache = new Map();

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

const SOCKS5_REPLY_ERRORS = Object.freeze({
  1: "general SOCKS server failure",
  2: "connection not allowed by ruleset",
  3: "network unreachable",
  4: "host unreachable",
  5: "connection refused",
  6: "TTL expired",
  7: "command not supported",
  8: "address type not supported"
});

export function normalizeProxyUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { url: "", disabled: false };
  if (/^(?:off|none|direct|false|0)$/i.test(trimmed)) {
    return { url: "", disabled: true };
  }
  if (/^(?:socks5h?|https?):\/\//i.test(trimmed) || trimmed.includes("{url}") || trimmed.endsWith("=")) {
    return { url: trimmed, disabled: false };
  }
  if (/^(?:\[[0-9a-f:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/i.test(trimmed)) {
    return { url: `socks5h://${trimmed}`, disabled: false };
  }
  throw new Error(`Unsupported YouTube proxy URL: ${trimmed}`);
}

function createSocketReader(socket) {
  let buf = Buffer.alloc(0);
  let closed = false;
  let closeErr = null;
  let waiter = null;

  const settle = () => {
    if (!waiter) return;
    if (buf.length >= waiter.n) {
      const { n, resolve } = waiter;
      waiter = null;
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      resolve(out);
    } else if (closed) {
      const { reject } = waiter;
      waiter = null;
      reject(closeErr || new Error("SOCKS5 proxy closed connection unexpectedly"));
    }
  };

  const onData = (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    settle();
  };
  const onError = (err) => {
    closeErr = err;
    closed = true;
    settle();
  };
  const onClose = () => {
    closed = true;
    settle();
  };

  socket.on("data", onData);
  socket.once("error", onError);
  socket.once("close", onClose);

  return {
    readExact(n) {
      if (buf.length >= n) {
        const out = buf.subarray(0, n);
        buf = buf.subarray(n);
        return Promise.resolve(out);
      }
      if (closed) {
        return Promise.reject(closeErr || new Error("SOCKS5 proxy closed connection unexpectedly"));
      }
      return new Promise((resolve, reject) => {
        waiter = { n, resolve, reject };
      });
    },
    release() {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      if (buf.length > 0) {
        const leftover = buf;
        buf = Buffer.alloc(0);
        socket.unshift(leftover);
      }
    }
  };
}

function openSocks5Tunnel(proxyUrl, targetHost, targetPort, signal) {
  return new Promise((resolve, reject) => {
    const p = new URL(proxyUrl);
    const proxyHost = p.hostname.replace(/^\[|\]$/g, "");
    const proxyPort = Number(p.port) || 1080;
    const username = p.username ? decodeURIComponent(p.username) : "";
    const password = p.password ? decodeURIComponent(p.password) : "";
    const hasAuth = Boolean(username || password);
    const hostBuf = Buffer.from(targetHost, "utf8");
    if (hostBuf.length > 255) {
      return reject(new Error(`SOCKS5 target hostname too long: ${targetHost}`));
    }

    let settled = false;
    const socket = net.connect({ host: proxyHost, port: proxyPort });
    const reader = createSocketReader(socket);

    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      reader.release();
      socket.destroy();
      const msg = err?.message || String(err);
      reject(new Error(/^SOCKS5/i.test(msg) ? msg : `SOCKS5 proxy error: ${msg}`));
    };

    const onAbort = () => {
      fail(signal?.reason || new Error("SOCKS5 proxy tunnel aborted"));
    };

    if (signal) {
      if (signal.aborted) {
        socket.destroy();
        return reject(new Error("SOCKS5 proxy tunnel aborted"));
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    socket.once("error", fail);
    socket.once("connect", async () => {
      try {
        // RFC 1928 greeting
        socket.write(
          hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00])
        );
        const methodReply = await reader.readExact(2);
        if (methodReply[0] !== 0x05) {
          throw new Error(`SOCKS5 invalid version reply: ${methodReply[0]}`);
        }
        const chosenMethod = methodReply[1];
        if (chosenMethod === 0xff) {
          throw new Error("SOCKS5 proxy rejected authentication methods");
        }
        if (chosenMethod === 0x02) {
          // RFC 1929 username/password auth
          const uBuf = Buffer.from(username, "utf8");
          const pBuf = Buffer.from(password, "utf8");
          if (uBuf.length > 255 || pBuf.length > 255) {
            throw new Error("SOCKS5 credentials exceed 255 bytes");
          }
          socket.write(
            Buffer.concat([
              Buffer.from([0x01, uBuf.length]),
              uBuf,
              Buffer.from([pBuf.length]),
              pBuf
            ])
          );
          const authReply = await reader.readExact(2);
          if (authReply[1] !== 0x00) {
            throw new Error(`SOCKS5 authentication failed (code ${authReply[1]})`);
          }
        } else if (chosenMethod !== 0x00) {
          throw new Error(`SOCKS5 unsupported auth method: ${chosenMethod}`);
        }

        // CONNECT with ATYP=0x03 (remote DNS resolution via WARP)
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort, 0);
        socket.write(
          Buffer.concat([
            Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
            hostBuf,
            portBuf
          ])
        );

        const head = await reader.readExact(4);
        if (head[0] !== 0x05) {
          throw new Error(`SOCKS5 invalid CONNECT version: ${head[0]}`);
        }
        if (head[1] !== 0x00) {
          const reason = SOCKS5_REPLY_ERRORS[head[1]] || `reply code ${head[1]}`;
          throw new Error(`SOCKS5 CONNECT failed: ${reason}`);
        }
        const atyp = head[3];
        if (atyp === 0x01) {
          await reader.readExact(6);
        } else if (atyp === 0x03) {
          const lenBuf = await reader.readExact(1);
          await reader.readExact(lenBuf[0] + 2);
        } else if (atyp === 0x04) {
          await reader.readExact(18);
        } else {
          throw new Error(`SOCKS5 unexpected ATYP in reply: ${atyp}`);
        }

        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener("abort", onAbort);
        socket.removeListener("error", fail);
        reader.release();
        resolve(socket);
      } catch (err) {
        fail(err);
      }
    });
  });
}

export async function detectLocalSocks5(
  proxyUrl = DEFAULT_WARP_PROXY,
  { timeoutMs = 150, force = false } = {}
) {
  let normalized;
  try {
    normalized = normalizeProxyUrl(proxyUrl);
  } catch {
    return false;
  }
  if (!normalized.url || !/^socks5h?:\/\//i.test(normalized.url)) return false;

  const cacheKey = normalized.url;
  if (!force) {
    const cached = warpDetectCache.get(cacheKey);
    if (cached && Date.now() - cached.at < WARP_DETECT_TTL_MS) {
      return cached.ok;
    }
  }

  const p = new URL(normalized.url);
  const host = p.hostname.replace(/^\[|\]$/g, "");
  const port = Number(p.port) || 40000;

  const ok = await new Promise((resolve) => {
    let done = false;
    const socket = net.connect({ host, port });
    const reader = createSocketReader(socket);

    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reader.release();
      socket.destroy();
      resolve(result);
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("error", () => finish(false));
    socket.once("connect", async () => {
      try {
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
        const reply = await reader.readExact(2);
        finish(reply[0] === 0x05 && (reply[1] === 0x00 || reply[1] === 0x02));
      } catch {
        finish(false);
      }
    });
  });

  warpDetectCache.set(cacheKey, { ok, at: Date.now() });
  return ok;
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

function decompressBody(buf, encoding) {
  const enc = String(encoding || "").trim().toLowerCase();
  if (!enc || enc === "identity" || !buf.length) return buf;
  try {
    if (enc === "gzip" || enc === "x-gzip") return zlib.gunzipSync(buf);
    if (enc === "br") return zlib.brotliDecompressSync(buf);
    if (enc === "deflate") {
      try {
        return zlib.inflateSync(buf);
      } catch {
        return zlib.inflateRawSync(buf);
      }
    }
  } catch {
    // Return raw buffer if server declared encoding incorrectly
  }
  return buf;
}

async function tunnelFetch(url, init = {}, proxyUrl, redirects = 0) {
  const target = new URL(url);
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    throw new Error(`Unsupported target protocol for YouTube proxy: ${target.protocol}`);
  }
  const isHttps = target.protocol === "https:";
  const port = Number(target.port) || (isHttps ? 443 : 80);
  const isSocks5 = /^socks5h?:\/\//i.test(proxyUrl);
  const rawSocket = isSocks5
    ? await openSocks5Tunnel(proxyUrl, target.hostname, port, init.signal)
    : await openProxyTunnel(proxyUrl, target.hostname, port, init.signal);
  const transportSocket = isHttps
    ? tls.connect({ socket: rawSocket, servername: target.hostname })
    : rawSocket;
  const mod = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const reqHeaders = {};
    if (init.headers) {
      for (const [k, v] of new Headers(init.headers).entries()) reqHeaders[k] = v;
    }
    const bodyBuf =
      init.body == null ? null : Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body));
    if (bodyBuf && !reqHeaders["content-length"]) {
      reqHeaders["content-length"] = String(bodyBuf.length);
    }

    const fail = (err) => {
      if (settled) return;
      settled = true;
      transportSocket.destroy();
      reject(err);
    };

    transportSocket.once("error", fail);

    const req = mod.request(
      {
        hostname: target.hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method: init.method || "GET",
        headers: reqHeaders,
        createConnection: () => transportSocket
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (location && [301, 302, 303, 307, 308].includes(status) && redirects < 5) {
          res.resume();
          transportSocket.removeListener("error", fail);
          settled = true;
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
              res.once("end", () => {
                const raw = Buffer.concat(chunks);
                resBuf(decompressBody(raw, res.headers["content-encoding"]));
              });
              res.once("error", rejBuf);
            });
          }
          return bufPromise;
        };

        settled = true;
        transportSocket.removeListener("error", fail);
        resolve({
          ok: status >= 200 && status < 300,
          status,
          url: target.toString(),
          headers,
          async arrayBuffer() {
            const b = await readBuffer();
            return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
          },
          async text() {
            const b = await readBuffer();
            return b.toString("utf8");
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
        return fail(init.signal.reason || new Error("proxy request aborted"));
      }
      init.signal.addEventListener("abort", onAbort, { once: true });
      req.once("close", () => init.signal.removeEventListener("abort", onAbort));
    }

    req.once("error", fail);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export async function ytFetch(url, init = {}, proxyUrl = "") {
  const { url: proxy } = normalizeProxyUrl(proxyUrl);
  if (!proxy) return fetch(url, init);
  if (proxy.includes("{url}") || proxy.endsWith("=")) {
    const rewritten = proxy.includes("{url}")
      ? proxy.replace("{url}", encodeURIComponent(url))
      : `${proxy}${encodeURIComponent(url)}`;
    return fetch(rewritten, init);
  }
  return tunnelFetch(url, init, proxy);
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
  const cacheKey = `${client.name}|${proxyUrl}`;
  const cached = visitorCache.get(cacheKey);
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
    if (value) visitorCache.set(cacheKey, { value, at: Date.now() });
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
  let proxyErrorCount = 0;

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
      if (/SOCKS5|proxy CONNECT|proxy tunnel|ECONNREFUSED|WARP/i.test(lastReason)) {
        proxyErrorCount++;
      }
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

  if (proxyUrl && proxyErrorCount === clients.length) {
    throw new Error(`YouTube proxy error (${proxyUrl}): ${lastReason}`);
  }
  if (sawPlayerOk && sawGvs403) {
    throw new Error(
      proxyUrl
        ? "youtube.com player OK, but googlevideo.com returned HTTP 403 via WARP/proxy (IP blocked for this video)."
        : "youtube.com player OK, but googlevideo.com returned HTTP 403 (datacenter IP blocked for this video — enable Cloudflare WARP proxy on 127.0.0.1:40000 or set YT_WARP_PROXY)."
    );
  }
  throw new Error(
    `youtube.com blocked stream${proxyUrl ? " via WARP/proxy" : ""} (${lastReason})${
      proxyUrl ? "" : " — enable Cloudflare WARP proxy (127.0.0.1:40000) or set YT_WARP_PROXY"
    }.`
  );
}

export async function scrapeYtAudio(videoId, title = "audio", opts = {}) {
  const authHeaders = await readYoutubeAuth(opts.cookiesFile || "");
  const normalized = normalizeProxyUrl(opts.proxyUrl || opts.warpProxy || "");
  let proxyUrl = normalized.url;
  if (!proxyUrl && !normalized.disabled && opts.warpAuto === true) {
    const probeUrl = opts.warpProbeUrl || DEFAULT_WARP_PROXY;
    if (await detectLocalSocks5(probeUrl)) proxyUrl = probeUrl;
  }
  const maxBytes = opts.maxBytes || 64 * 1024 * 1024;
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
}

export class YoutubeAdapter {
  #dir;
  #ttlMs;
  #maxVideoBytes;
  #cookiesFile;
  #proxyUrl;
  #warpAuto;
  #warpProbeUrl;
  #searchCache = new Map();
  #inflight = new Map();

  constructor({
    cacheDir,
    config,
    cookiesFile = "",
    proxyUrl = "",
    warpProxy = "",
    warpAuto,
    warpProbeUrl = DEFAULT_WARP_PROXY
  }) {
    this.#dir = path.join(cacheDir, "eizo");
    this.#ttlMs = config.media.cacheTtlMs;
    this.#maxVideoBytes = config.media.maxVideoBytes;
    this.#cookiesFile = cookiesFile || config?.media?.ytCookiesFile || "";
    const rawProxy =
      proxyUrl || warpProxy || config?.media?.ytWarpProxy || config?.media?.ytProxyUrl || "";
    const normalized = normalizeProxyUrl(rawProxy);
    if (normalized.disabled) {
      this.#proxyUrl = "";
      this.#warpAuto = false;
    } else if (normalized.url) {
      this.#proxyUrl = normalized.url;
      this.#warpAuto = false;
    } else {
      this.#proxyUrl = "";
      this.#warpAuto =
        warpAuto !== undefined ? Boolean(warpAuto) : (config?.media?.ytWarpAuto ?? true);
    }
    this.#warpProbeUrl = warpProbeUrl || DEFAULT_WARP_PROXY;
  }

  async #resolveProxy() {
    if (this.#proxyUrl) return this.#proxyUrl;
    if (this.#warpAuto && (await detectLocalSocks5(this.#warpProbeUrl))) {
      return this.#warpProbeUrl;
    }
    return "";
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

    const activeProxy = await this.#resolveProxy();
    const key = this.#cacheKey(query, shortsOnly);
    const id = parseYoutubeId(query);
    if (id) {
      const isShort = isYoutubeShortUrl(query);
      let item;
      try {
        item = await fetchOembed(id, { isShort, proxyUrl: activeProxy });
      } catch {
        const auth = await readYoutubeAuth(this.#cookiesFile);
        item = (await searchYoutubeDirect(id, 1, auth, { proxyUrl: activeProxy }))[0];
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
      proxyUrl: activeProxy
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
      pending = this.#resolveProxy()
        .then((activeProxy) =>
          scrapeYtAudio(videoId, title, {
            cookiesFile: this.#cookiesFile,
            proxyUrl: activeProxy,
            maxBytes: this.#maxVideoBytes
          })
        )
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
      pending = Promise.all([readYoutubeAuth(this.#cookiesFile), this.#resolveProxy()])
        .then(([authHeaders, activeProxy]) =>
          fetchYoutubeStream(videoId, {
            wantVideo: true,
            isShort: shortMode,
            maxBytes: this.#maxVideoBytes,
            authHeaders,
            proxyUrl: activeProxy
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
