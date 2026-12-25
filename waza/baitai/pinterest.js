import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HEADERS = { "User-Agent": UA, Referer: "https://www.pinterest.com/" };
const TARGET_PHOTOS = 20;
const TARGET_VIDEOS = 3;
const MAX_CACHE_KEYS = 40;
const DL_CONCURRENCY = 5;
const SESSION_TTL_MS = 15 * 60 * 1000;
const history = new Map();
let session = null;

const pickVideo = (pin) => {
  const list = pin?.videos?.video_list || pin?.story_pin_data?.pages?.[0]?.blocks?.[0]?.video?.video_list;
  if (!list || typeof list !== "object") return "";
  const hit = Object.values(list)
    .filter((v) => typeof v?.url === "string" && /\.(?:mp4|m3u8)(?:$|\?)/i.test(v.url))
    .sort((a, b) => {
      const mp4Diff = Number(/\.mp4(?:$|\?)/i.test(b.url)) - Number(/\.mp4(?:$|\?)/i.test(a.url));
      return mp4Diff || (b.width || 0) - (a.width || 0);
    })[0];
  return hit?.url || "";
};

const pickImage = (pin) =>
  pin?.images?.orig?.url ||
  Object.values(pin?.images || {})
    .filter((i) => typeof i?.url === "string")
    .sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url ||
  pin?.image_large_url ||
  "";

function readCookies(res) {
  const raw = res.headers.getSetCookie?.() || [res.headers.get("set-cookie")].filter(Boolean);
  const cookie = raw.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  const csrf = raw.map((c) => c.match(/csrftoken=([^;]+)/)?.[1]).find(Boolean) || "";
  return { cookie, csrf };
}

async function getSession(force = false) {
  if (!force && session && Date.now() - session.at < SESSION_TTL_MS) return session;
  let res = await fetch("https://www.pinterest.com/", {
    method: "HEAD",
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(10_000)
  });
  let parsed = readCookies(res);
  if (!parsed.csrf) {
    res = await fetch("https://www.pinterest.com/", {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(10_000)
    });
    parsed = readCookies(res);
    await res.body?.cancel?.().catch(() => {});
  }
  session = { ...parsed, at: Date.now() };
  return session;
}

async function fetchPage(query, { scope = "pins", bookmark = "" } = {}, retried = false) {
  const sess = await getSession(retried);
  const sourceUrl = `/search/${scope}/?q=${encodeURIComponent(query)}&rs=typed`;
  const data = JSON.stringify({
    options: { query, scope, page_size: 25, bookmarks: bookmark ? [bookmark] : [] },
    context: {}
  });
  const qs = new URLSearchParams({ source_url: sourceUrl, data });
  const res = await fetch(`https://www.pinterest.com/resource/BaseSearchResource/get/?${qs}`, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      "X-Pinterest-AppState": "active",
      "X-Pinterest-PWS-Handler": "www/search/[scope].js",
      "X-Pinterest-Source-Url": sourceUrl,
      ...(sess.csrf ? { "X-CSRFToken": sess.csrf } : {}),
      ...(sess.cookie ? { Cookie: sess.cookie } : {}),
      Referer: `https://www.pinterest.com${sourceUrl}`
    },
    signal: AbortSignal.timeout(12_000)
  });

  if (res.status === 403 && !retried) {
    session = null;
    return fetchPage(query, { scope, bookmark }, true);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from Pinterest`);

  const json = await res.json().catch(() => null);
  const results = json?.resource_response?.data?.results;
  const bm = json?.resource_response?.bookmark;
  return {
    results: Array.isArray(results) ? results : [],
    bookmark: bm && bm !== "-end-" ? String(bm) : ""
  };
}

async function remuxHlsToMp4(url) {
  const tmp = path.join(os.tmpdir(), `yzk-pin-${randomUUID()}.mp4`);
  try {
    await new Promise((resolve, reject) => {
      execFile(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-i", url, "-c", "copy", "-movflags", "+faststart", "-fs", "24M", tmp],
        { timeout: 25_000 },
        (err) => (err ? reject(err) : resolve())
      );
    });
    const buffer = await fs.readFile(tmp);
    return buffer.length ? buffer : null;
  } catch {
    return null;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

async function downloadOne(url) {
  if (/\.m3u8(?:$|\?)/i.test(url)) return remuxHlsToMp4(url);
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12_000) }).catch(() => null);
  if (!res?.ok) return null;
  const buffer = Buffer.from(await res.arrayBuffer());
  return buffer.length ? buffer : null;
}

function getState(key) {
  let state = history.get(key);
  if (!state) {
    if (history.size >= MAX_CACHE_KEYS) history.delete(history.keys().next().value);
    state = { seen: new Set(), queue: [], bookmark: "", exhausted: false };
    history.set(key, state);
  }
  return state;
}

async function collectMedia(state, query, isVideo, need) {
  const media = [];
  const scope = isVideo ? "videos" : "pins";
  const concurrency = isVideo ? 2 : DL_CONCURRENCY;
  let fetches = 0;

  while (media.length < need) {
    while (state.queue.length < need - media.length && !state.exhausted && fetches < 3) {
      fetches++;
      const page = await fetchPage(query, { scope, bookmark: state.bookmark });
      for (const pin of page.results) {
        const url = isVideo ? pickVideo(pin) : pickImage(pin);
        if (url && !state.seen.has(url) && !state.queue.includes(url)) {
          state.queue.push(url);
        }
      }
      state.bookmark = page.bookmark;
      if (!page.bookmark) state.exhausted = true;
    }

    if (!state.queue.length) break;
    const chunk = state.queue.splice(0, Math.min(concurrency, need - media.length));
    for (const url of chunk) state.seen.add(url);
    const bufs = await Promise.all(chunk.map(downloadOne));
    for (const buf of bufs) {
      if (buf && media.length < need) media.push(buf);
    }
  }
  return media;
}

const yuzuken = async (frame) => {
  const p = frame.prefix || ".";
  const first = String(frame.args[0] || "").toLowerCase();
  const isVideo = first === "video" || first === "vid" || first === "-v";
  const stripFirst = isVideo || first === "foto" || first === "img" || first === "image" || first === "-i" || first === "mix" || first === "all";
  const query = (stripFirst ? frame.args.slice(1) : frame.args).join(" ").trim();
  if (!query) return frame.note(`Usage: ${p}pin <query> · ${p}pin video <query>`);

  const mode = isVideo ? "video" : "photo";
  const key = `${frame.jid}:${mode}:${query.toLowerCase()}`;
  const state = getState(key);

  await frame.react("🔍").catch(() => {});
  try {
    const buffers = await collectMedia(state, query, isVideo, isVideo ? TARGET_VIDEOS : TARGET_PHOTOS);
    if (!buffers.length) {
      await frame.react("❌").catch(() => {});
      if (state.seen.size > 0) {
        history.delete(key);
        return frame.note(`No more new results for "${query}". Run again to start over.`);
      }
      return frame.note(`No results found for "${query}".`);
    }

    const caption = `Pinterest · ${query} (${buffers.length})`;
    const items = buffers.map((buf, i) => ({
      [isVideo ? "video" : "image"]: buf,
      mimetype: isVideo ? "video/mp4" : "image/jpeg",
      ...(i === 0 ? { caption } : {})
    }));
    await frame.sendAlbum(items);
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Pinterest search failed: ${err?.message || err}`);
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.pin",
  name: "Pinterest",
  cmd: ["pin"],
  desc: "Send 20 HD Pinterest photos as an album without repeating previous results",
  category: "downloader",
  usage: "{p}pin [video] <query>",
  guide: [
    ["{p}pin <query>", "Send 20 HD photos as one album (repeat same query for the next 20)"],
    ["{p}pin video <query>", "Send up to 3 Pinterest videos as an album"]
  ],
  examples: ["{p}pin minimal wallpaper", "{p}pin video anime edit"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;