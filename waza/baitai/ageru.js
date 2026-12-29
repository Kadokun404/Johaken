import crypto from "node:crypto";
import { tone } from "#hyomen/hibiki.js";
import { detectFileType } from "#hashi/shurui.js";
import { LruCache } from "#kura/kioku.js";

const UPLOAD_ENDPOINT = "https://cloud.kadokun.tech/api/upload";
const UA = "Yuzuken/1.0 (+https://cloud.kadokun.tech)";
const MEDIA_KINDS = new Set([
  "imageMessage",
  "videoMessage",
  "audioMessage",
  "stickerMessage",
  "documentMessage"
]);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

const uploadCache = new LruCache(100, 60 * 60 * 1000);

export function clearUploadCache() {
  uploadCache.clear();
}

const DEFAULT_META = {
  imageMessage: { fileName: "image.jpg", mimetype: "image/jpeg" },
  videoMessage: { fileName: "video.mp4", mimetype: "video/mp4" },
  audioMessage: { fileName: "audio.mp3", mimetype: "audio/mpeg" },
  stickerMessage: { fileName: "sticker.webp", mimetype: "image/webp" },
  documentMessage: { fileName: "file.bin", mimetype: "application/octet-stream" }
};

const EXPIRE_PRESETS = Object.freeze({
  "1h": { sec: "3600", label: "1h" },
  "1d": { sec: "86400", label: "1d" },
  "7d": { sec: "604800", label: "7d" },
  "30d": { sec: "2592000", label: "30d" }
});

function declaredLength(node) {
  const raw = node?.fileLength;
  if (typeof raw === "number") return raw;
  if (typeof raw === "bigint") return Number(raw);
  if (raw && typeof raw === "object" && typeof raw.low === "number") {
    return raw.high ? raw.high * 4294967296 + (raw.low >>> 0) : raw.low >>> 0;
  }
  return Number(raw) || 0;
}

function resolveMeta(buf, kind, node) {
  const fallback = DEFAULT_META[kind] || DEFAULT_META.documentMessage;
  const declaredMime = String(node?.mimetype || "").split(";")[0].trim().toLowerCase();
  const declaredName = String(node?.fileName || "").trim();

  let detected = null;
  try {
    detected = detectFileType(buf) || null;
  } catch {
    detected = null;
  }

  const mimetype =
    (declaredMime && declaredMime !== "application/octet-stream" ? declaredMime : "") ||
    detected?.mime ||
    fallback.mimetype;

  let fileName = declaredName || fallback.fileName;
  if (!declaredName && detected?.ext) {
    const stem = fallback.fileName.replace(/\.[^.]+$/, "");
    fileName = `${stem}.${detected.ext}`;
  }
  return { fileName, mimetype };
}

function parseExpire(args) {
  for (const raw of args) {
    const tok = String(raw || "").toLowerCase();
    if (EXPIRE_PRESETS[tok]) return EXPIRE_PRESETS[tok];
  }
  return { sec: "0", label: "Permanent" };
}

async function uploadBuffer(buf, fileName, mimetype, expire = { sec: "0", label: "Permanent" }) {
  const hash = crypto.createHash("sha256").update(buf).digest("hex");
  const cacheKey = `${hash}:${expire.sec}`;
  const cached = uploadCache.get(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const res = await fetch(UPLOAD_ENDPOINT, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": mimetype || "application/octet-stream",
      "x-filename": encodeURIComponent(fileName || "file").slice(-900),
      "x-expire": expire.sec
    },
    body: buf,
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  const json = await res.json().catch(() => null);
  const url = json?.url;
  if (!res.ok || !url || !/^https?:\/\//.test(url)) {
    throw new Error(json?.error || json?.message || `HTTP ${res.status}`);
  }

  const result = {
    url,
    host: "cloud.kadokun.tech",
    storage: json.storage || "cloud",
    expiry: expire.label,
    cached: false
  };
  uploadCache.set(cacheKey, result);
  return result;
}

const yuzuken = async (frame) => {
  const argsLow = frame.args.map((a) => String(a || "").toLowerCase());
  const plain = argsLow.includes("-t");
  const expire = parseExpire(argsLow);

  let buf = null;
  let fileName = "";
  let mimetype = "";

  const picked = frame.pickMedia(MEDIA_KINDS);
  if (!picked) {
    const quotedText = String(frame.quoted?.text || "");
    if (!quotedText.trim()) {
      return frame.note("Reply to or caption an image, video, audio, sticker, document, or text message.");
    }
    buf = Buffer.from(quotedText, "utf8");
    fileName = "paste.txt";
    mimetype = "text/plain";
  } else {
    const node = picked.node || {};
    if (declaredLength(node) > MAX_UPLOAD_BYTES) {
      return frame.note(`File exceeds ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`);
    }
    await frame.react("⏳").catch(() => {});
    try {
      buf = await frame.download(picked.target);
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(err?.message || "Failed to download media.");
    }
    if (!buf?.length) {
      await frame.react("❌").catch(() => {});
      return frame.err("Downloaded media is empty.");
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      await frame.react("❌").catch(() => {});
      return frame.err(`File exceeds ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`);
    }
    ({ fileName, mimetype } = resolveMeta(buf, picked.kind, node));
  }

  if (!picked) await frame.react("⏳").catch(() => {});

  try {
    const res = await uploadBuffer(buf, fileName, mimetype, expire);
    if (plain) {
      await frame.plain(res.url);
    } else {
      const hostNote = res.cached ? `${res.host} (${res.expiry} · cached)` : `${res.host} (${res.expiry})`;
      const footer = tone.pairs(
        [
          ["File", fileName],
          ["Type", mimetype],
          ["Size", tone.bytes(buf.length)],
          ["Host", hostNote]
        ],
        6
      );
      await frame
        .sheet()
        .title("ToURL")
        .body(res.url)
        .footer(footer)
        .copyButton("Copy URL", res.url)
        .urlButton("Open", res.url)
        .send(`${res.url}\n\n${footer}`);
    }
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Upload failed.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.tourl",
  name: "ToURL",
  cmd: ["tourl", "upload"],
  desc: "Upload media or files to cloud.kadokun.tech with SHA-256 buffer cache",
  category: "tools",
  usage: "{p}tourl [1h | 1d | 7d | 30d | -t]",
  guide: [
    ["{p}tourl", "Reply to or caption any image, video, audio, sticker, document, or text"],
    ["{p}tourl 1h / 1d / 7d / 30d", "Set file expiration (default: Permanent)"],
    ["{p}tourl -t", "Send plain URL text without buttons"]
  ],
  examples: ["{p}tourl", "{p}tourl 1d", "{p}tourl -t"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
