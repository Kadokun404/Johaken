import {
  THREADS_HEADERS,
  findThreadsUrl,
  extractIdentifier,
  isThreadsUrl,
  extractRelayBlocks,
  scrapeThreads,
  tsdl
} from "../../scrape/threads.js";

export async function downloadThreadsMedia(
  url,
  { maxBytes = 1024 * 1024 * 1024, timeoutMs = 120_000 } = {}
) {
  const res = await fetch(url, {
    headers: {
      "user-agent": THREADS_HEADERS["user-agent"],
      referer: "https://www.threads.com/",
      accept: "*/*"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading Threads media`);
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Downloaded media is empty");
  if (buffer.length > maxBytes) {
    throw new Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
  return buffer;
}

export {
  THREADS_HEADERS,
  findThreadsUrl,
  extractIdentifier,
  isThreadsUrl,
  extractRelayBlocks,
  scrapeThreads,
  tsdl
};
