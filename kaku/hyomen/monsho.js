import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { prepareWAMessageMedia } from "baileys";
import { loadSharp } from "#hashi/harigami.js";

const HEADER_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_AD_THUMB_CACHE = 4;
const DEFAULT_SQUARE_THUMB = path.resolve(import.meta.dirname, "kamon.jpg");
const socketThumbCache = new WeakMap();
const adThumbCache = new Map();

async function readIfNonEmpty(filePath) {
  if (!filePath) return null;
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size <= 0) return null;
    const buffer = await fs.readFile(filePath);
    if (!buffer.length) return null;
    return buffer;
  } catch {
    return null;
  }
}

export function hashBuffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export async function resolveMenuThumb(dirs) {
  const custom = await readIfNonEmpty(dirs?.customThumbFile);
  if (custom) {
    return { buffer: custom, hash: hashBuffer(custom), source: "custom" };
  }
  const fallback = await readIfNonEmpty(dirs?.defaultThumbFile);
  if (fallback) {
    return { buffer: fallback, hash: hashBuffer(fallback), source: "default" };
  }
  return null;
}

export async function resolveSquareThumb(dirs) {
  const target = dirs?.squareThumbFile || DEFAULT_SQUARE_THUMB;
  const square =
    (await readIfNonEmpty(target)) ||
    (target !== DEFAULT_SQUARE_THUMB ? await readIfNonEmpty(DEFAULT_SQUARE_THUMB) : null);
  if (square) {
    return { buffer: square, hash: hashBuffer(square), source: "square" };
  }
  return resolveMenuThumb(dirs);
}

export async function prepareHeaderImage(sock, thumb) {
  if (typeof sock?.waUploadToServer !== "function" || !thumb?.buffer) return null;
  const key = thumb.hash || hashBuffer(thumb.buffer);

  let perSock = socketThumbCache.get(sock);
  if (!perSock) {
    perSock = new Map();
    socketThumbCache.set(sock, perSock);
  }

  const cached = perSock.get(key);
  if (cached && Date.now() - cached.at < HEADER_CACHE_TTL_MS && cached.imageMessage) {
    return cached.imageMessage;
  }

  const media = await prepareWAMessageMedia(
    { image: thumb.buffer },
    { upload: sock.waUploadToServer }
  );
  const imageMessage = media?.imageMessage || null;
  if (imageMessage) {
    perSock.set(key, { imageMessage, at: Date.now() });
  }
  return imageMessage;
}

export async function prepareCardThumb(thumb) {
  if (!thumb?.buffer) return null;
  const sharp = await loadSharp();
  return sharp(thumb.buffer)
    .resize(360, 202, { fit: "cover" })
    .jpeg({ quality: 72, progressive: false })
    .toBuffer();
}

export async function prepareAdThumb(thumb) {
  const raw = Buffer.isBuffer(thumb) ? thumb : thumb?.buffer;
  if (!Buffer.isBuffer(raw) || !raw.length) return null;
  const hash = (thumb && !Buffer.isBuffer(thumb) && thumb.hash) || hashBuffer(raw);
  const key = `${hash}:256`;
  const hit = adThumbCache.get(key);
  if (hit) return hit;

  const sharp = await loadSharp();
  const optimized = await sharp(raw)
    .resize(256, 256, { fit: "cover" })
    .jpeg({ quality: 80, mozjpeg: true, progressive: false })
    .toBuffer();

  if (adThumbCache.size >= MAX_AD_THUMB_CACHE) {
    adThumbCache.delete(adThumbCache.keys().next().value);
  }
  adThumbCache.set(key, optimized);
  return optimized;
}

export function buildOrderQuote({ title = "Yuzuken", message = "", thumbnail = null } = {}) {
  const cleanTitle = String(title || "Yuzuken").trim();
  const cleanMsg = String(message || cleanTitle).trim();
  return {
    key: {
      id: "YUZUKEN-ORDER",
      fromMe: false,
      participant: "0@s.whatsapp.net",
      remoteJid: "status@broadcast"
    },
    message: {
      orderMessage: {
        orderId: "YUZUKEN",
        ...(Buffer.isBuffer(thumbnail) && thumbnail.length ? { thumbnail } : {}),
        itemCount: 1,
        status: 1,
        surface: 1,
        message: cleanMsg,
        orderTitle: cleanTitle,
        sellerJid: "0@s.whatsapp.net",
        token: "YUZUKEN",
        totalAmount1000: 0,
        totalCurrencyCode: "IDR",
        messageVersion: 1
      }
    }
  };
}

export async function saveCustomThumb(dirs, rawBuffer) {
  if (!Buffer.isBuffer(rawBuffer) || !rawBuffer.length) {
    throw new Error("Image buffer is empty.");
  }
  const sharp = await loadSharp();
  await fs.mkdir(dirs.data, { recursive: true });
  const optimized = await sharp(rawBuffer)
    .resize(1280, 720, { fit: "cover" })
    .jpeg({ quality: 82, progressive: false })
    .toBuffer();
  await fs.writeFile(dirs.customThumbFile, optimized);
  return optimized;
}

export async function clearCustomThumb(dirs) {
  await fs.rm(dirs.customThumbFile, { force: true });
}

export async function hasCustomThumb(dirs) {
  if (!dirs?.customThumbFile) return false;
  try {
    const stat = await fs.stat(dirs.customThumbFile);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}
