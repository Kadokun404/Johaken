import {
  DEFAULT_HEADERS,
  isSfileUrl,
  searchSfile,
  getSfileDownload,
  scrapeSfile
} from "../../scrape/sfile.js";

export const MAX_BYTES = 1024 * 1024 * 1024;

export { DEFAULT_HEADERS, isSfileUrl, searchSfile, getSfileDownload, scrapeSfile };

const MIME = {
  zip: "application/zip", rar: "application/vnd.rar", "7z": "application/x-7z-compressed",
  apk: "application/vnd.android.package-archive", pdf: "application/pdf", txt: "text/plain",
  json: "application/json", mp3: "audio/mpeg", mp4: "video/mp4", mkv: "video/x-matroska",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  mcpack: "application/zip", mcaddon: "application/zip", mcworld: "application/zip"
};

export function mimeFor(filename) {
  const ext = String(filename || "").split(".").pop().toLowerCase();
  return MIME[ext] || "application/octet-stream";
}

export async function downloadFile(info, { maxBytes = MAX_BYTES, timeoutMs = 300_000 } = {}) {
  const res = await fetch(info.downloadUrl, { headers: info.headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const len = Number(res.headers.get("content-length") || 0);
  if (len > maxBytes) throw new Error("File is larger than the 1 GB limit");
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("File is larger than the 1 GB limit");
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (!buffer.length) throw new Error("Downloaded file is empty");
  return { buffer, filename: info.filename || info.title, mimetype: mimeFor(info.filename || info.title) };
}
