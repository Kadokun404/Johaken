function toBuffer(input) {
  if (!input) return Buffer.alloc(0);
  if (Buffer.isBuffer(input)) return input;
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  return Buffer.alloc(0);
}

function startsWith(buf, bytes, offset = 0) {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
}

function asciiAt(buf, offset, length) {
  if (buf.length < offset + length) return "";
  return buf.toString("ascii", offset, offset + length);
}

const FTYP_BRANDS = new Map([
  ["avif", { ext: "avif", mime: "image/avif" }],
  ["avis", { ext: "avif", mime: "image/avif" }],
  ["heic", { ext: "heic", mime: "image/heic" }],
  ["heix", { ext: "heic", mime: "image/heic" }],
  ["hevc", { ext: "heic", mime: "image/heic" }],
  ["hevx", { ext: "heic", mime: "image/heic" }],
  ["mif1", { ext: "heif", mime: "image/heif" }],
  ["msf1", { ext: "heif", mime: "image/heif" }],
  ["M4A ", { ext: "m4a", mime: "audio/mp4" }],
  ["M4B ", { ext: "m4a", mime: "audio/mp4" }],
  ["M4P ", { ext: "m4a", mime: "audio/mp4" }],
  ["qt  ", { ext: "mov", mime: "video/quicktime" }],
  ["3gp4", { ext: "3gp", mime: "video/3gpp" }],
  ["3gp5", { ext: "3gp", mime: "video/3gpp" }],
  ["3gp6", { ext: "3gp", mime: "video/3gpp" }],
  ["3g2a", { ext: "3g2", mime: "video/3gpp2" }],
  ["isom", { ext: "mp4", mime: "video/mp4" }],
  ["iso2", { ext: "mp4", mime: "video/mp4" }],
  ["iso4", { ext: "mp4", mime: "video/mp4" }],
  ["iso5", { ext: "mp4", mime: "video/mp4" }],
  ["iso6", { ext: "mp4", mime: "video/mp4" }],
  ["mp41", { ext: "mp4", mime: "video/mp4" }],
  ["mp42", { ext: "mp4", mime: "video/mp4" }],
  ["avc1", { ext: "mp4", mime: "video/mp4" }],
  ["M4V ", { ext: "mp4", mime: "video/mp4" }],
  ["dash", { ext: "mp4", mime: "video/mp4" }]
]);

export function detectFileType(input) {
  const buf = toBuffer(input);
  if (buf.length < 3) return null;

  // Images
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { ext: "jpg", mime: "image/jpeg" };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: "png", mime: "image/png" };
  }
  const head6 = asciiAt(buf, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return { ext: "gif", mime: "image/gif" };
  if (asciiAt(buf, 0, 4) === "RIFF" && buf.length >= 12) {
    const form = asciiAt(buf, 8, 4);
    if (form === "WEBP") return { ext: "webp", mime: "image/webp" };
    if (form === "AVI ") return { ext: "avi", mime: "video/x-msvideo" };
    if (form === "WAVE") return { ext: "wav", mime: "audio/wav" };
  }
  if (startsWith(buf, [0x42, 0x4d])) return { ext: "bmp", mime: "image/bmp" };
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { ext: "tif", mime: "image/tiff" };
  }
  if (startsWith(buf, [0x00, 0x00, 0x01, 0x00])) return { ext: "ico", mime: "image/x-icon" };

  // ISO BMFF (avif, heic, mp4, mov, 3gp, m4a)
  if (buf.length >= 12 && asciiAt(buf, 4, 4) === "ftyp") {
    const major = asciiAt(buf, 8, 4);
    if (FTYP_BRANDS.has(major)) return FTYP_BRANDS.get(major);
    const boxSize = Math.min(buf.length, Math.max(16, buf.readUInt32BE(0)));
    for (let off = 16; off + 4 <= boxSize && off < 64; off += 4) {
      const brand = asciiAt(buf, off, 4);
      if (FTYP_BRANDS.has(brand)) return FTYP_BRANDS.get(brand);
    }
    return { ext: "mp4", mime: "video/mp4" };
  }

  // EBML (WebM / Matroska)
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) {
    const probe = buf.subarray(0, Math.min(buf.length, 64)).toString("latin1").toLowerCase();
    if (probe.includes("webm")) return { ext: "webm", mime: "video/webm" };
    return { ext: "mkv", mime: "video/x-matroska" };
  }

  // Audio
  if (asciiAt(buf, 0, 4) === "OggS") return { ext: "ogg", mime: "audio/ogg" };
  if (asciiAt(buf, 0, 4) === "fLaC") return { ext: "flac", mime: "audio/flac" };
  if (asciiAt(buf, 0, 5) === "#!AMR") return { ext: "amr", mime: "audio/amr" };
  if (asciiAt(buf, 0, 4) === "MThd") return { ext: "mid", mime: "audio/midi" };
  if (
    asciiAt(buf, 0, 3) === "ID3" ||
    startsWith(buf, [0xff, 0xfb]) ||
    startsWith(buf, [0xff, 0xf3]) ||
    startsWith(buf, [0xff, 0xf2]) ||
    startsWith(buf, [0xff, 0xfa]) ||
    startsWith(buf, [0xff, 0xe3])
  ) {
    return { ext: "mp3", mime: "audio/mpeg" };
  }
  if (startsWith(buf, [0xff, 0xf1]) || startsWith(buf, [0xff, 0xf9])) {
    return { ext: "aac", mime: "audio/aac" };
  }

  // Documents / Archives / Fonts / Binaries
  if (asciiAt(buf, 0, 5) === "%PDF-") return { ext: "pdf", mime: "application/pdf" };
  if (
    startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWith(buf, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWith(buf, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return { ext: "zip", mime: "application/zip" };
  }
  if (startsWith(buf, [0x1f, 0x8b, 0x08])) return { ext: "gz", mime: "application/gzip" };
  if (startsWith(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return { ext: "7z", mime: "application/x-7z-compressed" };
  }
  if (startsWith(buf, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    return { ext: "rar", mime: "application/x-rar-compressed" };
  }
  if (asciiAt(buf, 0, 3) === "BZh") return { ext: "bz2", mime: "application/x-bzip2" };
  if (startsWith(buf, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) {
    return { ext: "xz", mime: "application/x-xz" };
  }
  if (startsWith(buf, [0x28, 0xb5, 0x2f, 0xfd])) return { ext: "zst", mime: "application/zstd" };
  if (startsWith(buf, [0x00, 0x61, 0x73, 0x6d])) return { ext: "wasm", mime: "application/wasm" };
  if (asciiAt(buf, 0, 16) === "SQLite format 3\0") {
    return { ext: "sqlite", mime: "application/x-sqlite3" };
  }
  if (asciiAt(buf, 0, 4) === "wOF2") return { ext: "woff2", mime: "font/woff2" };
  if (asciiAt(buf, 0, 4) === "wOFF") return { ext: "woff", mime: "font/woff" };
  if (startsWith(buf, [0x00, 0x01, 0x00, 0x00])) return { ext: "ttf", mime: "font/ttf" };
  if (asciiAt(buf, 0, 4) === "OTTO") return { ext: "otf", mime: "font/otf" };
  if (asciiAt(buf, 0, 4) === "%!PS") return { ext: "ps", mime: "application/postscript" };

  return null;
}

export const fileTypeFromBuffer = detectFileType;
