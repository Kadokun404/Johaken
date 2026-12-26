import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { prepareWAMessageMedia } from "baileys";
import { loadSharp } from "#hashi/harigami.js";

const HEADER_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_HEADER_CACHE = 16;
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
    if (perSock.has(key)) perSock.delete(key);
    while (perSock.size >= MAX_HEADER_CACHE) {
      perSock.delete(perSock.keys().next().value);
    }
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

export async function composeWelcomeCard({
  avatarBuffer = null,
  backgroundBuffer = null,
  fallbackBgBuffer = null,
  isLeave = false
} = {}) {
  const sharp = await loadSharp();
  const W = 960;
  const H = 540;
  const AVATAR_SIZE = 260;
  const AVATAR_LEFT = 350;
  const AVATAR_TOP = 140;
  const RING_SIZE = 280;
  const RING_LEFT = 340;
  const RING_TOP = 130;

  const gradientSvg = Buffer.from(
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
      `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
      (isLeave
        ? `<stop offset="0%" stop-color="#27272a"/><stop offset="55%" stop-color="#18181b"/><stop offset="100%" stop-color="#09090b"/>`
        : `<stop offset="0%" stop-color="#1e293b"/><stop offset="55%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e1b4b"/>`) +
      `</linearGradient></defs>` +
      `<rect width="${W}" height="${H}" fill="url(#bg)"/>` +
      `</svg>`
  );

  let bgLayer = null;
  for (const candidate of [backgroundBuffer, fallbackBgBuffer]) {
    if (!Buffer.isBuffer(candidate) || !candidate.length) continue;
    try {
      bgLayer = await sharp(candidate)
        .resize(W, H, { fit: "cover", position: "center" })
        .blur(14)
        .modulate({
          brightness: isLeave ? 0.45 : 0.62,
          saturation: isLeave ? 0.55 : 1.05
        })
        .toBuffer();
      break;
    } catch {
      bgLayer = null;
    }
  }
  if (!bgLayer) {
    bgLayer = await sharp(gradientSvg).png().toBuffer();
  }

  const scrimSvg = Buffer.from(
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
      `<defs>` +
      `<radialGradient id="vignette" cx="50%" cy="50%" r="68%">` +
      `<stop offset="0%" stop-color="#000000" stop-opacity="0.06"/>` +
      `<stop offset="100%" stop-color="#000000" stop-opacity="${isLeave ? "0.68" : "0.52"}"/>` +
      `</radialGradient>` +
      `<radialGradient id="shadow" cx="50%" cy="50%" r="50%">` +
      `<stop offset="68%" stop-color="#000000" stop-opacity="0.52"/>` +
      `<stop offset="100%" stop-color="#000000" stop-opacity="0"/>` +
      `</radialGradient>` +
      `</defs>` +
      `<rect width="${W}" height="${H}" fill="url(#vignette)"/>` +
      `<circle cx="${W / 2}" cy="${H / 2 + 8}" r="168" fill="url(#shadow)"/>` +
      `<circle cx="${W / 2}" cy="${H / 2}" r="146" fill="#ffffff" fill-opacity="${isLeave ? "0.08" : "0.14"}"/>` +
      `</svg>`
  );

  const circleMaskSvg = Buffer.from(
    `<svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg">` +
      `<circle cx="${AVATAR_SIZE / 2}" cy="${AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="#ffffff"/>` +
      `</svg>`
  );

  const silhouetteSvg = Buffer.from(
    `<svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" viewBox="0 0 260 260" xmlns="http://www.w3.org/2000/svg">` +
      `<defs><clipPath id="c"><circle cx="130" cy="130" r="130"/></clipPath></defs>` +
      `<g clip-path="url(#c)">` +
      `<rect width="260" height="260" fill="${isLeave ? "#3f3f46" : "#334155"}"/>` +
      `<circle cx="130" cy="100" r="46" fill="#f8fafc" fill-opacity="0.9"/>` +
      `<ellipse cx="130" cy="226" rx="82" ry="68" fill="#f8fafc" fill-opacity="0.9"/>` +
      `</g>` +
      `</svg>`
  );

  let avatarLayer = null;
  if (Buffer.isBuffer(avatarBuffer) && avatarBuffer.length) {
    try {
      avatarLayer = await sharp(avatarBuffer)
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "attention" })
        .ensureAlpha()
        .composite([{ input: circleMaskSvg, blend: "dest-in" }])
        .png()
        .toBuffer();
    } catch {
      avatarLayer = null;
    }
  }
  if (!avatarLayer) {
    avatarLayer = await sharp(silhouetteSvg).png().toBuffer();
  }

  const ringSvg = Buffer.from(
    `<svg width="${RING_SIZE}" height="${RING_SIZE}" xmlns="http://www.w3.org/2000/svg">` +
      `<circle cx="${RING_SIZE / 2}" cy="${RING_SIZE / 2}" r="${AVATAR_SIZE / 2 + 3}" ` +
      `fill="none" stroke="#ffffff" stroke-width="6" stroke-opacity="${isLeave ? "0.72" : "0.95"}"/>` +
      `</svg>`
  );

  return sharp(bgLayer)
    .composite([
      { input: scrimSvg, left: 0, top: 0 },
      { input: avatarLayer, left: AVATAR_LEFT, top: AVATAR_TOP },
      { input: ringSvg, left: RING_LEFT, top: RING_TOP }
    ])
    .jpeg({ quality: 82, mozjpeg: true, progressive: false })
    .toBuffer();
}

export function clearThumbCaches(sock = null) {
  let cleared = adThumbCache.size;
  adThumbCache.clear();
  if (sock) {
    const perSock = socketThumbCache.get(sock);
    if (perSock) {
      cleared += perSock.size;
      perSock.clear();
    }
  }
  return cleared;
}
