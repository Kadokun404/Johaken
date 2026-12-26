import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadSharp } from "#hashi/harigami.js";
import {
  DEFAULT_HEADERS,
  LENS_ORIGIN,
  BING_KNOWLEDGE_URL,
  parseLensRedirect,
  parseBingKnowledge,
  lensByBuffer,
  lensByUrl,
  visualSearchByBuffer,
  visualSearchByUrl,
  searchLens
} from "../../scrape/lens.js";

const MAX_DIMENSION = 1280;

async function extractVideoFrame(buffer, timeoutMs = 20_000) {
  const id = randomUUID();
  const inPath = path.join(os.tmpdir(), `yzk-lens-in-${id}.mp4`);
  const outPath = path.join(os.tmpdir(), `yzk-lens-out-${id}.jpg`);
  try {
    await fs.writeFile(inPath, buffer);
    await new Promise((resolve, reject) => {
      execFile(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-i", inPath, "-frames:v", "1", "-q:v", "2", outPath],
        { timeout: timeoutMs },
        (err) => (err ? reject(err) : resolve())
      );
    });
    const frameBuf = await fs.readFile(outPath);
    if (!frameBuf.length) throw new Error("Extracted video frame is empty");
    return frameBuf;
  } finally {
    await Promise.all([
      fs.rm(inPath, { force: true }).catch(() => {}),
      fs.rm(outPath, { force: true }).catch(() => {})
    ]);
  }
}

export async function prepareLensImage(buffer, kind = "imageMessage") {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error("Media buffer is empty");
  }

  let sourceBuf = buffer;
  let sourceKind = "image";

  if (kind === "videoMessage") {
    sourceKind = "video frame";
    sourceBuf = await extractVideoFrame(buffer);
  } else if (kind === "stickerMessage") {
    sourceKind = "sticker";
  }

  const sharp = await loadSharp();
  const { data, info } = await sharp(sourceBuf, { page: 0 })
    .rotate()
    .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  return {
    buffer: data,
    width: info.width || 0,
    height: info.height || 0,
    mimeType: "image/jpeg",
    fileName: "lens.jpg",
    sourceKind
  };
}

export {
  DEFAULT_HEADERS,
  LENS_ORIGIN,
  BING_KNOWLEDGE_URL,
  parseLensRedirect,
  parseBingKnowledge,
  lensByBuffer,
  lensByUrl,
  visualSearchByBuffer,
  visualSearchByUrl,
  searchLens
};
