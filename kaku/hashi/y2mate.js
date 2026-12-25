import {
  DEFAULT_HEADERS,
  Y2MATE_ORIGIN,
  isYoutubeUrl,
  extractVideoId,
  getY2mateSession,
  getVideoInfo,
  pickFormat,
  getDownloadLink,
  scrapeY2mate
} from "../../scrape/y2mate.js";

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

export async function downloadStream(url, { maxBytes = 1024 * 1024 * 1024, timeoutMs = 180_000 } = {}) {
  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading stream`);
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Downloaded file is empty");
  if (buffer.length > maxBytes) {
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  return buffer;
}

export {
  DEFAULT_HEADERS,
  Y2MATE_ORIGIN,
  isYoutubeUrl,
  extractVideoId,
  getY2mateSession,
  getVideoInfo,
  pickFormat,
  getDownloadLink,
  scrapeY2mate
};
