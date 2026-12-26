let sharpMod = null;
let webpMod = null;

export async function loadSharp() {
  if (!sharpMod) {
    const mod = await import("sharp");
    sharpMod = mod.default;
    try {
      sharpMod.cache(false);
      sharpMod.concurrency(1);
    } catch {
      // Non-fatal
    }
  }
  return sharpMod;
}

export function flushSharpCache() {
  if (!sharpMod) return false;
  try {
    sharpMod.cache(false);
    return true;
  } catch {
    return false;
  }
}

async function loadWebp() {
  if (!webpMod) {
    const mod = await import("node-webpmux");
    webpMod = mod.default;
  }
  return webpMod;
}

function exifBytes({ pack = "Yuzuken", author = "Johaken", emojis = ["·"] } = {}) {
  const payload = {
    "sticker-pack-id": `yuzuken-${Date.now()}`,
    "sticker-pack-name": String(pack),
    "sticker-pack-publisher": String(author),
    emojis: Array.isArray(emojis) ? emojis : [String(emojis)]
  };
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const head = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const out = Buffer.concat([head, json]);
  out.writeUIntLE(json.length, 14, 4);
  return out;
}

export async function toSticker(buffer, meta = {}) {
  const sharp = await loadSharp();
  const webpBuf = await sharp(buffer)
    .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();

  try {
    const webp = await loadWebp();
    const img = new webp.Image();
    await img.load(webpBuf);
    img.exif = exifBytes(meta);
    return await img.save(null);
  } catch {
    return webpBuf;
  }
}

export async function toPng(webpBuffer) {
  const sharp = await loadSharp();
  return sharp(webpBuffer).png().toBuffer();
}
