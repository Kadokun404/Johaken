let sharpMod = null;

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

function parseWebpChunks(webpBuf) {
  if (!Buffer.isBuffer(webpBuf) || webpBuf.length < 12) {
    throw new Error("Invalid WebP buffer.");
  }
  if (webpBuf.toString("ascii", 0, 4) !== "RIFF" || webpBuf.toString("ascii", 8, 12) !== "WEBP") {
    throw new Error("Buffer is not a RIFF WEBP container.");
  }
  const chunks = [];
  let offset = 12;
  while (offset + 8 <= webpBuf.length) {
    const tag = webpBuf.toString("ascii", offset, offset + 4);
    const size = webpBuf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > webpBuf.length) break;
    chunks.push({ tag, data: webpBuf.subarray(dataStart, dataEnd) });
    offset = dataEnd + (size & 1);
  }
  return chunks;
}

function buildVp8xChunk(chunks) {
  const existing = chunks.find((c) => c.tag === "VP8X");
  if (existing && existing.data.length >= 10) {
    const data = Buffer.from(existing.data.subarray(0, 10));
    data[0] |= 0x08;
    return { tag: "VP8X", data };
  }

  let width = 0;
  let height = 0;
  let hasAlpha = chunks.some((c) => c.tag === "ALPH");
  const hasIcc = chunks.some((c) => c.tag === "ICCP");
  const hasXmp = chunks.some((c) => c.tag === "XMP ");
  const hasAnim = chunks.some((c) => c.tag === "ANIM" || c.tag === "ANMF");

  const vp8 = chunks.find((c) => c.tag === "VP8 ");
  const vp8l = chunks.find((c) => c.tag === "VP8L");

  if (vp8 && vp8.data.length >= 10 && vp8.data[3] === 0x9d && vp8.data[4] === 0x01 && vp8.data[5] === 0x2a) {
    width = vp8.data.readUInt16LE(6) & 0x3fff;
    height = vp8.data.readUInt16LE(8) & 0x3fff;
  } else if (vp8l && vp8l.data.length >= 5 && vp8l.data[0] === 0x2f) {
    const bits = vp8l.data.readUInt32LE(1);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
    if ((bits >>> 28) & 1) hasAlpha = true;
  } else {
    throw new Error("Unsupported WebP bitstream (missing VP8/VP8L/VP8X dimensions).");
  }

  if (width < 1 || height < 1 || width > 0x1000000 || height > 0x1000000) {
    throw new Error("Invalid WebP canvas dimensions.");
  }

  const data = Buffer.alloc(10);
  let flags = 0x08; // EXIF metadata flag
  if (hasAlpha) flags |= 0x10;
  if (hasIcc) flags |= 0x20;
  if (hasXmp) flags |= 0x04;
  if (hasAnim) flags |= 0x02;
  data[0] = flags;
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  return { tag: "VP8X", data };
}

function serializeWebpChunk(chunk) {
  const header = Buffer.alloc(8);
  header.write(chunk.tag, 0, 4, "ascii");
  header.writeUInt32LE(chunk.data.length, 4);
  if (chunk.data.length & 1) {
    return Buffer.concat([header, chunk.data, Buffer.from([0x00])]);
  }
  return Buffer.concat([header, chunk.data]);
}

export function injectWebpExif(webpBuf, exif) {
  const buf = Buffer.isBuffer(webpBuf) ? webpBuf : Buffer.from(webpBuf);
  const exifData = Buffer.isBuffer(exif) ? exif : Buffer.from(exif);
  const chunks = parseWebpChunks(buf).filter((c) => c.tag !== "EXIF");
  const vp8x = buildVp8xChunk(chunks);
  const rest = chunks.filter((c) => c.tag !== "VP8X");
  const body = Buffer.concat([
    serializeWebpChunk(vp8x),
    ...rest.map(serializeWebpChunk),
    serializeWebpChunk({ tag: "EXIF", data: exifData })
  ]);
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, 4, "ascii");
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write("WEBP", 8, 4, "ascii");
  return Buffer.concat([riff, body]);
}

export function readWebpExif(webpBuf) {
  const buf = Buffer.isBuffer(webpBuf) ? webpBuf : Buffer.from(webpBuf);
  const chunks = parseWebpChunks(buf);
  const exifChunk = chunks.find((c) => c.tag === "EXIF");
  if (!exifChunk || exifChunk.data.length <= 22) return null;
  const jsonBytes = exifChunk.data.subarray(22);
  try {
    return JSON.parse(jsonBytes.toString("utf8"));
  } catch {
    return null;
  }
}

export async function toSticker(buffer, meta = {}) {
  const sharp = await loadSharp();
  const webpBuf = await sharp(buffer)
    .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();

  try {
    return injectWebpExif(webpBuf, exifBytes(meta));
  } catch {
    return webpBuf;
  }
}

export async function toPng(webpBuffer) {
  const sharp = await loadSharp();
  return sharp(webpBuffer).png().toBuffer();
}
