import {
  DEFAULT_HEADERS,
  API_BASE,
  isDeezerUrl,
  resolveDeezerUrl,
  getTrack,
  getAlbum,
  getPlaylist,
  getArtist,
  getWebTrackState,
  searchDeezer,
  scrapeDeezer
} from "../../scrape/deezer.js";

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

export async function downloadPreview(previewUrl, { maxBytes = 1024 * 1024 * 1024, timeoutMs = 120_000 } = {}) {
  const res = await fetch(previewUrl, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading Deezer preview`);
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Preview exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Downloaded Deezer preview is empty");
  if (buffer.length > maxBytes) {
    throw new Error(`Preview exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  return buffer;
}

export {
  DEFAULT_HEADERS,
  API_BASE,
  isDeezerUrl,
  resolveDeezerUrl,
  getTrack,
  getAlbum,
  getPlaylist,
  getArtist,
  getWebTrackState,
  searchDeezer,
  scrapeDeezer
};
