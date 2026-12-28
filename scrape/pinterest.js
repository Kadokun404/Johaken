// Pure Node.js fetch scraper for pinterest.com (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch)

const ORIGIN = "https://www.pinterest.com";
const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const SESSION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_APP_VERSION = "9173c77";
const VALID_SEARCH_SCOPES = new Set(["pins", "videos", "boards", "users"]);
const RESERVED_PATHS = new Set([
  "pin",
  "search",
  "ideas",
  "today",
  "topics",
  "categories",
  "videos",
  "resource",
  "business",
  "login",
  "signup",
  "password",
  "settings",
  "notifications",
  "messages",
  "about",
  "explore",
  "_",
  "_created",
  "_saved",
  "_quick_saves",
  "pins",
  "boards",
  "followers",
  "following",
  "feed",
  "sent",
  "visual-search",
]);

let cachedSession = null;
let sessionPromise = null;

function clearSession() {
  cachedSession = null;
  sessionPromise = null;
}

function cookiesFrom(res) {
  const fromApi =
    typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const list = fromApi.length
    ? fromApi
    : [res.headers.get?.("set-cookie")].filter(Boolean);
  return list
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

function getCsrfToken(cookie) {
  const m = String(cookie || "").match(/(?:^|;\s*)csrftoken=([^;]+)/);
  return m ? m[1] : "";
}

async function fetchNewSession(timeoutMs = 20_000) {
  const res = await fetch(`${ORIGIN}/`, {
    headers: {
      ...DEFAULT_HEADERS,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Pinterest homepage responded HTTP ${res.status}`);
  }
  const html = await res.text();
  const cookie = cookiesFrom(res);
  const csrf = getCsrfToken(cookie);
  const appVer =
    (html.match(/"app_version"\s*:\s*"([^"]+)"/) ||
      html.match(/"appVersion"\s*:\s*"([^"]+)"/) ||
      [])[1] || DEFAULT_APP_VERSION;

  const session = { cookie, csrf, appVer, createdAt: Date.now() };
  cachedSession = session;
  return session;
}

async function getSession(forceRefresh = false, timeoutMs = 20_000) {
  if (
    !forceRefresh &&
    cachedSession &&
    Date.now() - cachedSession.createdAt < SESSION_TTL_MS
  ) {
    return cachedSession;
  }
  if (!forceRefresh && sessionPromise) {
    return sessionPromise;
  }
  sessionPromise = fetchNewSession(timeoutMs).finally(() => {
    sessionPromise = null;
  });
  return sessionPromise;
}

function toAsciiHeader(value) {
  return String(value || "").replace(/[^\x20-\x7E]/g, (ch) => encodeURIComponent(ch));
}

async function apiGet(
  resource,
  sourceUrl,
  options,
  handler,
  { timeoutMs = 20_000, _retried = false } = {}
) {
  const session = await getSession(_retried, timeoutMs);
  const safeSourceUrl = toAsciiHeader(sourceUrl || "/");
  const data = JSON.stringify({ options: options || {}, context: {} });
  const url = `${ORIGIN}/resource/${resource}/get/?source_url=${encodeURIComponent(
    safeSourceUrl
  )}&data=${encodeURIComponent(data)}`;

  const res = await fetch(url, {
    headers: {
      ...DEFAULT_HEADERS,
      Accept: "application/json, text/javascript, */*, q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      "X-APP-VERSION": session.appVer,
      "X-Pinterest-AppState": "active",
      "X-Pinterest-Source-Url": safeSourceUrl,
      ...(handler ? { "X-Pinterest-PWS-Handler": handler } : {}),
      ...(session.csrf ? { "X-CSRFToken": session.csrf } : {}),
      ...(session.cookie ? { Cookie: session.cookie } : {}),
      Referer: `${ORIGIN}/`,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if ((res.status === 401 || res.status === 403) && !_retried) {
    await res.body?.cancel?.().catch(() => {});
    return apiGet(resource, sourceUrl, options, handler, {
      timeoutMs,
      _retried: true,
    });
  }

  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    const err = new Error(`Invalid JSON from Pinterest ${resource} (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }

  const apiErr = json?.resource_response?.error;
  if (!res.ok || apiErr) {
    const message =
      apiErr?.message || `Pinterest ${resource} failed with HTTP ${res.status}`;
    const err = new Error(message);
    err.status = apiErr?.http_status || res.status;
    err.code = apiErr?.code ?? apiErr?.api_error_code ?? null;
    throw err;
  }

  return json.resource_response || {};
}

// --- URL Parsing & Short-Link Resolution ---

function isPinterestHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (host === "pin.it" || host.endsWith(".pin.it")) return true;
  return /(?:^|\.)pinterest\.[a-z]{2,3}(?:\.[a-z]{2})?$/i.test(host);
}

function isPinterestUrl(value) {
  const raw = String(value || "").trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    return isPinterestHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

function parsePinterestUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }
  if (!isPinterestHost(parsed.hostname)) return null;

  const host = parsed.hostname.toLowerCase();
  if (host === "pin.it" || host.endsWith(".pin.it")) {
    return { type: "short", url: clean };
  }

  const pathname = parsed.pathname.replace(/\/+$/, "").replace(/\/sent$/i, "") || "/";

  const pinMatch = pathname.match(/^\/pin\/(?:[^/]*--)?(\d{6,24}|e1_[A-Za-z0-9_-]+)(?:\/|$)/i);
  if (pinMatch) {
    const id = pinMatch[1];
    return { type: "pin", id, url: `${ORIGIN}/pin/${id}/` };
  }

  const searchMatch = pathname.match(/^\/search\/(pins|videos|boards|users)$/i);
  if (searchMatch) {
    const scope = searchMatch[1].toLowerCase();
    const query = (parsed.searchParams.get("q") || "").trim();
    return {
      type: "search",
      scope,
      query,
      url: `${ORIGIN}/search/${scope}/?q=${encodeURIComponent(query)}`,
    };
  }

  const parts = pathname
    .split("/")
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });

  if (parts.length === 3) {
    const [seg1, seg2, seg3] = parts;
    const s1 = seg1.toLowerCase();
    const s2 = seg2.toLowerCase();
    if (!RESERVED_PATHS.has(s1) && !RESERVED_PATHS.has(s2) && !seg2.startsWith("_")) {
      return {
        type: "board",
        username: seg1,
        slug: seg2,
        section: seg3,
        url: `${ORIGIN}/${encodeURIComponent(seg1)}/${encodeURIComponent(seg2)}/`,
      };
    }
  }

  if (parts.length === 2) {
    const [seg1, seg2] = parts;
    const s1 = seg1.toLowerCase();
    const s2 = seg2.toLowerCase();
    if (!RESERVED_PATHS.has(s1)) {
      if (s2 === "_created" || s2 === "_saved" || s2 === "pins" || s2 === "boards") {
        return {
          type: "user",
          username: seg1,
          tab: s2,
          url: `${ORIGIN}/${encodeURIComponent(seg1)}/${s2}/`,
        };
      }
      if (!RESERVED_PATHS.has(s2) && !seg2.startsWith("_")) {
        return {
          type: "board",
          username: seg1,
          slug: seg2,
          url: `${ORIGIN}/${encodeURIComponent(seg1)}/${encodeURIComponent(seg2)}/`,
        };
      }
    }
  }

  if (parts.length === 1) {
    const seg1 = parts[0];
    if (!RESERVED_PATHS.has(seg1.toLowerCase())) {
      return {
        type: "user",
        username: seg1,
        tab: "profile",
        url: `${ORIGIN}/${encodeURIComponent(seg1)}/`,
      };
    }
  }

  return null;
}

async function resolvePinterestUrl(input, timeoutMs = 15_000) {
  const clean = String(input || "").trim();
  const initial = parsePinterestUrl(clean);
  if (!initial) return null;
  if (initial.type !== "short") return initial;

  const res = await fetch(clean, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  await res.body?.cancel?.().catch(() => {});
  const finalUrl = res.url || clean;
  const resolved = parsePinterestUrl(finalUrl);
  if (!resolved || resolved.type === "short") {
    throw new Error(`Unsupported Pinterest redirect target: ${finalUrl}`);
  }
  return resolved;
}

function extractUsername(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Username or Pinterest profile URL is required");
  if (isPinterestUrl(raw)) {
    const parsed = parsePinterestUrl(raw);
    if (parsed?.username) return parsed.username;
    throw new Error(`Not a Pinterest user URL: ${raw}`);
  }
  const clean = raw.replace(/^@+/, "").split(/[/?#]/)[0].trim();
  if (!clean) throw new Error(`Invalid Pinterest username: ${input}`);
  return clean;
}

// --- Media, Video & MP4 Helpers ---

function deriveMp4Candidates(hlsUrl) {
  const url = String(hlsUrl || "").trim();
  if (!url || !/\.m3u8(?:[?#].*)?$/i.test(url)) return [];

  if (url.includes("/iht/hls/")) {
    return [
      {
        url: url
          .replace("/iht/hls/", "/iht/expMp4/")
          .replace(/\.m3u8(?:[?#].*)?$/i, "_720w.mp4"),
        quality: "720p",
        codec: "h264",
      },
      {
        url: url
          .replace("/iht/hls/", "/iht/hevcMp4V3/")
          .replace(/\.m3u8(?:[?#].*)?$/i, "_720w.mp4"),
        quality: "720p",
        codec: "hevc",
      },
      {
        url: url
          .replace("/iht/hls/", "/iht/hevcMp4V3/")
          .replace(/\.m3u8(?:[?#].*)?$/i, "_540w.mp4"),
        quality: "540p",
        codec: "hevc",
      },
    ];
  }

  if (url.includes("/mc/hls/")) {
    return [
      {
        url: url
          .replace("/mc/hls/", "/mc/720p/")
          .replace(/\.m3u8(?:[?#].*)?$/i, ".mp4"),
        quality: "720p",
        codec: "h264",
      },
      {
        url: url
          .replace("/mc/hls/", "/mc/expMp4/")
          .replace(/\.m3u8(?:[?#].*)?$/i, "_t4.mp4"),
        quality: "720p",
        codec: "h264",
      },
    ];
  }

  return [];
}

async function resolveVideoMp4(hlsUrl, { timeoutMs = 8_000 } = {}) {
  const candidates = deriveMp4Candidates(hlsUrl);
  for (const cand of candidates) {
    try {
      const res = await fetch(cand.url, {
        method: "HEAD",
        headers: DEFAULT_HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.body?.cancel?.().catch(() => {});
      const contentType = res.headers.get("content-type") || "";
      if (res.ok && contentType.toLowerCase().includes("video")) {
        const len = res.headers.get("content-length");
        return {
          url: cand.url,
          quality: cand.quality,
          codec: cand.codec,
          contentType,
          sizeBytes: len ? Number(len) : null,
        };
      }
    } catch {
      // Try next MP4 candidate
    }
  }
  return null;
}

function streamRank(stream) {
  let tier = 0;
  if (stream.format === "mp4" && stream.codec === "h264") tier = 3;
  else if (stream.format === "mp4" && stream.codec === "hevc") tier = 2;
  else if (stream.format === "hls") tier = 1;
  const area = (stream.width || 0) * (stream.height || 0);
  return tier * 1e12 + area;
}

function extractVideoFromVideoList(videoList) {
  if (!videoList || typeof videoList !== "object") return null;
  const streams = [];

  for (const [key, entry] of Object.entries(videoList)) {
    if (!entry || typeof entry.url !== "string" || !entry.url) continue;
    const url = entry.url;
    const isHls = /\.m3u8(?:[?#]|$)/i.test(url) || /hls/i.test(key);
    const isMp4 = /\.mp4(?:[?#]|$)/i.test(url) || (!isHls && /mp4|720p|540p|480p|360p/i.test(key));
    const format = isHls ? "hls" : isMp4 ? "mp4" : "unknown";
    const codec = isHls
      ? "hls"
      : /hevc|h265/i.test(url) || /hevc|h265/i.test(key)
      ? "hevc"
      : "h264";
    const width = Number(entry.width) || null;
    const height = Number(entry.height) || null;
    const durationMs = Number(entry.duration) || null;

    streams.push({
      key,
      url,
      format,
      codec,
      width,
      height,
      durationMs,
      thumbnail: entry.thumbnail || null,
    });
  }

  if (streams.length === 0) return null;
  streams.sort((a, b) => streamRank(b) - streamRank(a));

  const best = streams[0];
  const mp4Stream = streams.find((s) => s.format === "mp4") || null;
  const hlsStream = streams.find((s) => s.format === "hls") || null;
  const durationMs = best.durationMs ?? streams.find((s) => s.durationMs)?.durationMs ?? null;
  const thumbnail = best.thumbnail || streams.find((s) => s.thumbnail)?.thumbnail || null;

  return {
    url: mp4Stream?.url || best.url,
    mp4Url: mp4Stream?.url || null,
    hlsUrl: hlsStream?.url || null,
    width: best.width,
    height: best.height,
    durationMs,
    durationSec: durationMs != null ? Number((durationMs / 1000).toFixed(2)) : null,
    thumbnail,
    streams,
  };
}

function extractImagesMap(imagesObj) {
  const images = {};
  if (!imagesObj || typeof imagesObj !== "object") return images;
  for (const size of ["orig", "736x", "474x", "236x", "170x"]) {
    const url = imagesObj[size]?.url;
    if (typeof url === "string" && url) {
      images[size] = url;
    }
  }
  return images;
}

function pickBestImageFromMap(imgs) {
  if (!imgs || typeof imgs !== "object") return null;
  for (const key of ["orig", "originals", "736x", "750x", "474x", "236x", "170x"]) {
    const entry = imgs[key];
    if (entry && typeof entry.url === "string" && entry.url) {
      return {
        url: entry.url,
        width: Number(entry.width) || null,
        height: Number(entry.height) || null,
      };
    }
  }
  const candidates = Object.values(imgs).filter(
    (entry) => entry && typeof entry.url === "string" && entry.url
  );
  if (!candidates.length) return null;
  candidates.sort((a, b) => (Number(b.width) || 0) - (Number(a.width) || 0));
  return {
    url: candidates[0].url,
    width: Number(candidates[0].width) || null,
    height: Number(candidates[0].height) || null,
  };
}

function toVideoMedia(v) {
  return {
    type: "video",
    url: v.mp4Url || v.url,
    mp4Url: v.mp4Url || null,
    hlsUrl: v.hlsUrl || null,
    width: v.width || null,
    height: v.height || null,
    durationMs: v.durationMs ?? null,
    durationSec: v.durationSec ?? null,
    thumbnail: v.thumbnail || null,
    streams: Array.isArray(v.streams) ? v.streams.map((s) => ({ ...s })) : [],
  };
}

function toImageMedia(url, width = null, height = null) {
  return {
    type: "image",
    url,
    width: width || null,
    height: height || null,
    isGif: /\.gif(?:[?#]|$)/i.test(url || ""),
  };
}

function videoDedupeKey(v) {
  return `video:${v?.mp4Url || v?.hlsUrl || v?.url || ""}`;
}

function extractStoryPages(storyPinData) {
  const rawPages = storyPinData?.pages;
  if (!Array.isArray(rawPages) || rawPages.length === 0) return [];

  return rawPages.map((pg, index) => {
    const blocks = Array.isArray(pg?.blocks) ? pg.blocks : [];
    const texts = [];
    const pageCover = pickBestImageFromMap(pg?.image?.images || pg?.image_adjusted?.images);
    const pageVideos = [];
    const seenVideos = new Set();
    const explicitImages = [];
    const seenImages = new Set();

    const addVideo = (videoList) => {
      const v = extractVideoFromVideoList(videoList);
      if (!v) return;
      const key = videoDedupeKey(v);
      if (seenVideos.has(key)) return;
      seenVideos.add(key);
      pageVideos.push(v);
    };

    const addImage = (imgObj) => {
      if (!imgObj?.url || seenImages.has(imgObj.url)) return;
      seenImages.add(imgObj.url);
      explicitImages.push(imgObj);
    };

    if (pg?.video?.video_list) {
      addVideo(pg.video.video_list);
    }

    for (const block of blocks) {
      if (typeof block?.text === "string" && block.text.trim()) {
        texts.push(block.text.trim());
      }
      if (block?.video?.video_list) {
        addVideo(block.video.video_list);
      }
      if (block?.type !== "story_pin_video_block") {
        const blockImg = pickBestImageFromMap(
          block?.image?.images || block?.image_adjusted?.images
        );
        if (blockImg) addImage(blockImg);
      }
    }

    const pageMedia = [];
    if (pageVideos.length > 0) {
      const videoThumbs = new Set(pageVideos.map((v) => v.thumbnail).filter(Boolean));
      for (const v of pageVideos) {
        pageMedia.push(toVideoMedia(v));
      }
      for (const img of explicitImages) {
        if (!videoThumbs.has(img.url)) {
          pageMedia.push(toImageMedia(img.url, img.width, img.height));
        }
      }
    } else if (explicitImages.length > 0) {
      for (const img of explicitImages) {
        pageMedia.push(toImageMedia(img.url, img.width, img.height));
      }
    } else if (pageCover) {
      pageMedia.push(toImageMedia(pageCover.url, pageCover.width, pageCover.height));
    }

    return {
      index,
      text: texts.join(" ").trim() || null,
      image: explicitImages[0]?.url || pageCover?.url || null,
      video: pageVideos[0] || null,
      media: pageMedia,
    };
  });
}

function extractCarousel(carouselData) {
  const slots = carouselData?.carousel_slots;
  if (!Array.isArray(slots) || slots.length === 0) return [];

  return slots.map((slot) => {
    const bestImg = pickBestImageFromMap(slot?.images);
    const video = extractVideoFromVideoList(
      slot?.videos?.video_list || slot?.video?.video_list
    );
    return {
      title: slot?.title || null,
      description: slot?.details || slot?.description || null,
      link: slot?.link || null,
      image: bestImg?.url || null,
      width: bestImg?.width || null,
      height: bestImg?.height || null,
      video,
    };
  });
}

function extractPinMedia(pin) {
  const images = extractImagesMap(pin?.images);
  const image =
    images.orig ||
    images["736x"] ||
    images["474x"] ||
    images["236x"] ||
    images["170x"] ||
    null;
  const origDims = pin?.images?.orig || pin?.images?.["736x"] || {};
  const isGif = /\.gif(?:[?#]|$)/i.test(image || "");

  const storyPages = extractStoryPages(pin?.story_pin_data);
  const carousel = extractCarousel(pin?.carousel_data);

  const topLevelVideo = extractVideoFromVideoList(pin?.videos?.video_list);
  let video = topLevelVideo;
  if (!video && carousel.length > 0) {
    video = carousel.find((slot) => slot.video)?.video || null;
  }
  if (!video && storyPages.length > 0) {
    video = storyPages.find((pg) => pg.video)?.video || null;
  }

  const media = [];
  const seenMedia = new Set();
  const pushMedia = (item) => {
    if (!item || !item.url) return;
    const key = item.type === "video" ? videoDedupeKey(item) : `image:${item.url}`;
    if (seenMedia.has(key)) return;
    seenMedia.add(key);
    media.push(item);
  };

  if (carousel.length > 0) {
    for (const slot of carousel) {
      if (slot.video) {
        pushMedia(toVideoMedia(slot.video));
      } else if (slot.image) {
        pushMedia(toImageMedia(slot.image, slot.width, slot.height));
      }
    }
    if (topLevelVideo && !media.some((m) => m.type === "video")) {
      const topItem = toVideoMedia(topLevelVideo);
      const topKey = videoDedupeKey(topItem);
      if (!seenMedia.has(topKey)) {
        seenMedia.add(topKey);
        media.unshift(topItem);
      }
    }
  } else if (storyPages.length > 0) {
    for (const pg of storyPages) {
      for (const item of pg.media || []) {
        pushMedia(item);
      }
    }
  }

  if (media.length === 0) {
    if (video) {
      pushMedia(toVideoMedia(video));
    } else if (image) {
      pushMedia(toImageMedia(image, Number(origDims.width) || null, Number(origDims.height) || null));
    }
  }

  const imageCount = media.filter((m) => m.type === "image").length;
  const videoCount = media.filter((m) => m.type === "video").length;
  const isAlbum = media.length > 1;
  const isMixed = imageCount > 0 && videoCount > 0;

  let mediaType = "image";
  if (isMixed) mediaType = "mixed";
  else if (videoCount > 0 && media.length === 1) mediaType = "video";
  else if (carousel.length > 0) mediaType = "carousel";
  else if (storyPages.length > 0 && media.length > 1) mediaType = "story";
  else if (video) mediaType = "video";
  else if (isGif) mediaType = "gif";
  else if (storyPages.length > 0) mediaType = "story";

  return {
    mediaType,
    isVideo: Boolean(video),
    isGif,
    isAlbum,
    isMixed,
    width: Number(origDims.width) || video?.width || null,
    height: Number(origDims.height) || video?.height || null,
    image,
    images,
    video,
    media,
    storyPages,
    carousel,
  };
}

async function enrichPinsWithMp4(pins, { concurrency = 5 } = {}) {
  const byHls = new Map();
  const register = (v) => {
    if (!v || typeof v !== "object" || v.mp4Url || !v.hlsUrl) return;
    if (!byHls.has(v.hlsUrl)) byHls.set(v.hlsUrl, new Set());
    byHls.get(v.hlsUrl).add(v);
  };

  for (const pin of pins) {
    if (!pin || typeof pin !== "object") continue;
    register(pin.video);
    for (const m of pin.media || []) {
      if (m?.type === "video") register(m);
    }
    for (const pg of pin.storyPages || []) {
      register(pg?.video);
      for (const m of pg?.media || []) {
        if (m?.type === "video") register(m);
      }
    }
    for (const slot of pin.carousel || []) {
      register(slot?.video);
    }
  }

  const hlsUrls = [...byHls.keys()];
  if (hlsUrls.length === 0) return pins;

  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, hlsUrls.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < hlsUrls.length) {
      const idx = cursor++;
      const hlsUrl = hlsUrls[idx];
      const resolved = await resolveVideoMp4(hlsUrl);
      if (!resolved) continue;

      for (const v of byHls.get(hlsUrl)) {
        v.mp4Url = resolved.url;
        v.url = resolved.url;
        v.sizeBytes = resolved.sizeBytes;
        const streamKey = `RESOLVED_${resolved.quality.toUpperCase()}_${resolved.codec.toUpperCase()}`;
        const existing = Array.isArray(v.streams) ? v.streams : [];
        if (!existing.some((s) => s?.url === resolved.url)) {
          v.streams = [
            {
              key: streamKey,
              url: resolved.url,
              format: "mp4",
              codec: resolved.codec,
              width: v.width || null,
              height: v.height || null,
              durationMs: v.durationMs ?? null,
              thumbnail: v.thumbnail || null,
              sizeBytes: resolved.sizeBytes,
            },
            ...existing,
          ];
        }
      }
    }
  });

  await Promise.all(workers);
  return pins;
}

// --- Normalizers ---

function normalizeUserSummary(u) {
  if (!u || typeof u !== "object") return null;
  const username = u.username || null;
  const recentRaw = u.recent_pin_images?.["192x"] || u.recent_pin_images?.["236x"] || [];
  const recentPinImages = Array.isArray(recentRaw)
    ? recentRaw.map((item) => (typeof item === "string" ? item : item?.url)).filter(Boolean)
    : [];

  return {
    id: u.id ? String(u.id) : null,
    username,
    fullName: u.full_name || u.first_name || username,
    url: username ? `${ORIGIN}/${username}/` : null,
    avatar: u.image_xlarge_url || u.image_large_url || u.image_medium_url || null,
    followerCount: u.follower_count ?? null,
    domainVerified: Boolean(u.domain_verified),
    isVerifiedMerchant: Boolean(u.is_verified_merchant),
    lastPinSaveTime: u.last_pin_save_time || null,
    recentPinImages,
  };
}

function normalizeUserProfile(d) {
  if (!d || typeof d !== "object") return null;
  const username = d.username || null;
  const coverImages = d.profile_cover?.images || {};
  const cover =
    coverImages.originals?.url ||
    coverImages.orig?.url ||
    Object.values(coverImages).find((v) => v?.url)?.url ||
    null;

  return {
    type: "user",
    id: d.id ? String(d.id) : null,
    username,
    fullName: d.full_name || [d.first_name, d.last_name].filter(Boolean).join(" ") || username,
    firstName: d.first_name || null,
    lastName: d.last_name || null,
    url: username ? `${ORIGIN}/${username}/` : null,
    about: d.about || null,
    pronouns: Array.isArray(d.pronouns) ? d.pronouns : [],
    avatar: d.image_xlarge_url || d.image_large_url || d.image_medium_url || null,
    avatars: {
      small: d.image_small_url || null,
      medium: d.image_medium_url || null,
      large: d.image_large_url || null,
      xlarge: d.image_xlarge_url || null,
    },
    cover,
    websiteUrl: d.website_url || null,
    domainUrl: d.domain_url || null,
    domainVerified: Boolean(d.domain_verified),
    isPrimaryWebsiteVerified: Boolean(d.is_primary_website_verified),
    isVerified: Boolean(d.verified_identity?.verified),
    verifiedIdentity: d.verified_identity && Object.keys(d.verified_identity).length > 0 ? d.verified_identity : null,
    isVerifiedMerchant: Boolean(d.is_verified_merchant),
    isPartner: Boolean(d.is_partner),
    isTastemaker: Boolean(d.is_tastemaker),
    isPrivate: Boolean(d.is_private_profile),
    isDefaultImage: Boolean(d.is_default_image),
    stats: {
      followers: d.follower_count ?? null,
      following: d.following_count ?? null,
      pins: d.pin_count ?? null,
      boards: d.board_count ?? null,
      groupBoards: d.group_board_count ?? null,
      videoPins: d.video_pin_count ?? null,
      storyPins: d.story_pin_count ?? null,
      nativePins: d.native_pin_count ?? null,
      pinsDone: d.pins_done_count ?? null,
      interestFollowing: d.interest_following_count ?? null,
      monthlyViews: d.profile_reach ?? d.profile_views ?? null,
    },
    instagram: d.instagram_data || null,
    createdAt: d.created_at || null,
    lastPinSaveTime: d.last_pin_save_time || null,
  };
}

function normalizeBoard(b) {
  if (!b || typeof b !== "object") return null;
  const rawPath = typeof b.url === "string" ? b.url : "";
  const fullUrl = rawPath
    ? rawPath.startsWith("http")
      ? rawPath
      : `${ORIGIN}${rawPath.startsWith("/") ? "" : "/"}${rawPath}`
    : null;
  const slug =
    b.slug ||
    (rawPath ? rawPath.replace(/\/+$/, "").split("/").filter(Boolean)[1] : null) ||
    null;

  const cover =
    b.image_cover_hd_url ||
    b.image_cover_url ||
    b.cover_images?.["236x"]?.url ||
    b.image_thumbnail_url ||
    null;

  return {
    type: "board",
    id: b.id ? String(b.id) : null,
    name: b.name || null,
    slug,
    url: fullUrl,
    description: b.description || null,
    privacy: b.privacy || null,
    isCollaborative: Boolean(b.is_collaborative),
    pinCount: b.pin_count ?? null,
    followerCount: b.follower_count ?? null,
    sectionCount: b.section_count ?? null,
    collaboratorCount: b.collaborator_count ?? null,
    cover,
    thumbnails: Array.isArray(b.pin_thumbnail_urls) ? b.pin_thumbnail_urls : [],
    modifiedAt: b.board_order_modified_at || null,
    owner: b.owner
      ? {
          id: b.owner.id ? String(b.owner.id) : null,
          username: b.owner.username || null,
          fullName: b.owner.full_name || null,
          avatar: b.owner.image_medium_url || b.owner.image_large_url || null,
        }
      : null,
  };
}

function normalizePin(p) {
  if (!p || typeof p !== "object") return null;
  const id = p.id != null ? String(p.id) : null;
  const media = extractPinMedia(p);
  const aggStats = p.aggregated_pin_data?.aggregated_stats || {};

  const reactions =
    p.reaction_counts && typeof p.reaction_counts === "object"
      ? Object.values(p.reaction_counts).reduce((sum, n) => sum + (Number(n) || 0), 0)
      : null;

  return {
    type: "pin",
    id,
    isEncodedId: Boolean(id && id.startsWith("e1_")),
    url: id ? `${ORIGIN}/pin/${id}/` : null,
    mediaType: media.mediaType,
    title: p.title || p.grid_title || null,
    description: p.description || p.closeup_description || null,
    altText: p.seo_alt_text || p.auto_alt_text || null,
    createdAt: p.created_at || null,
    dominantColor: p.dominant_color || null,
    link: p.link || null,
    domain: p.domain || null,
    isPromoted: Boolean(p.is_promoted),
    isVideo: media.isVideo,
    isGif: media.isGif,
    isAlbum: media.isAlbum,
    isMixed: media.isMixed,
    width: media.width,
    height: media.height,
    image: media.image,
    images: media.images,
    video: media.video,
    media: media.media,
    storyPages: media.storyPages,
    carousel: media.carousel,
    stats: {
      saves: aggStats.saves ?? p.repin_count ?? null,
      reactions,
      comments: p.comment_count ?? null,
      views: p.videos?.seo_view_count ?? p.video_views ?? null,
    },
    pinner: p.pinner
      ? {
          id: p.pinner.id ? String(p.pinner.id) : null,
          username: p.pinner.username || null,
          fullName: p.pinner.full_name || null,
          avatar: p.pinner.image_medium_url || p.pinner.image_large_url || null,
          followerCount: p.pinner.follower_count ?? null,
        }
      : null,
    board: p.board
      ? {
          id: p.board.id ? String(p.board.id) : null,
          name: p.board.name || null,
          url: p.board.url
            ? p.board.url.startsWith("http")
              ? p.board.url
              : `${ORIGIN}${p.board.url.startsWith("/") ? "" : "/"}${p.board.url}`
            : null,
        }
      : null,
  };
}

// --- Pin HTML Fallback ---

function findPinObjectInState(obj, targetId, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return null;
  if (
    String(obj.id || "") === String(targetId) &&
    (obj.images || obj.videos || obj.image_signature)
  ) {
    return obj;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = findPinObjectInState(item, targetId, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") {
      const hit = findPinObjectInState(val, targetId, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

async function fetchPinFromHtml(id, timeoutMs = 20_000) {
  const res = await fetch(`${ORIGIN}/pin/${id}/`, {
    headers: {
      ...DEFAULT_HEADERS,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Pinterest pin page responded HTTP ${res.status}`);
  const html = await res.text();

  const matches = [
    ...html.matchAll(
      /<script[^>]*id="__PWS_INITIAL_PROPS__"[^>]*>([\s\S]*?)<\/script>/gi
    ),
  ];
  for (const match of matches) {
    const raw = match[1];
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const direct = parsed?.initialReduxState?.pins?.[id];
      if (direct && (direct.images || direct.videos || direct.image_signature)) {
        return direct;
      }
      if (raw.includes('"video_list"') || raw.includes('"image_signature"')) {
        const hit = findPinObjectInState(parsed, id);
        if (hit) return hit;
      }
    } catch {
      // Ignore malformed script tag
    }
  }

  throw new Error(`Could not extract pin ${id} from HTML fallback`);
}

// --- Public API Functions ---

async function getPin(input, { resolveMp4 = true } = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Pin URL or ID is required");

  let id = null;
  if (/^\d{6,24}$/.test(raw) || raw.startsWith("e1_")) {
    id = raw;
  } else if (isPinterestUrl(raw)) {
    const resolved = await resolvePinterestUrl(raw);
    if (!resolved || resolved.type !== "pin") {
      throw new Error(`Not a Pinterest pin URL: ${raw}`);
    }
    id = resolved.id;
  } else {
    throw new Error(`Invalid Pinterest pin URL or ID: ${raw}`);
  }

  if (id.startsWith("e1_")) {
    throw new Error(
      `Encoded pin ID (${id}) is an ephemeral unauthenticated search token and cannot be queried directly via PinResource. Use the media/video URLs directly from searchPins()/searchVideos(), or pass a numeric pin URL/ID.`
    );
  }

  let data = null;
  try {
    const rr = await apiGet(
      "PinResource",
      `/pin/${id}/`,
      { id, field_set_key: "unauth_react_main_pin" },
      "www/pin/[id].js"
    );
    data = rr?.data || null;
  } catch (apiErr) {
    try {
      data = await fetchPinFromHtml(id);
    } catch {
      throw apiErr;
    }
  }

  if (!data) throw new Error(`Pin not found: ${id}`);
  const pin = normalizePin(data);
  if (resolveMp4) {
    await enrichPinsWithMp4([pin]);
  }
  return pin;
}

async function downloadPin(input, { resolveMp4 = true } = {}) {
  const pin = await getPin(input, { resolveMp4 });
  const media = Array.isArray(pin.media) ? pin.media : [];
  const imagesList = media.filter((m) => m.type === "image");
  const videosList = media.filter((m) => m.type === "video");
  const delivery =
    media.length > 1
      ? "album"
      : media.length === 1 && media[0].type === "video"
      ? "video"
      : media.length === 1
      ? "image"
      : "none";

  return {
    ...pin,
    delivery,
    mediaCount: media.length,
    imageCount: imagesList.length,
    videoCount: videosList.length,
    isAlbum: media.length > 1,
    isMixed: imagesList.length > 0 && videosList.length > 0,
    media,
    imagesList,
    videosList,
    headers: {
      ...DEFAULT_HEADERS,
      Referer: `${ORIGIN}/`,
    },
  };
}

async function searchPage(
  query,
  {
    scope = "pins",
    bookmark = null,
    pageSize = 25,
    includePromoted = false,
    resolveMp4 = false,
  } = {}
) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Search query is required");

  const cleanScope = String(scope || "pins").toLowerCase();
  if (!VALID_SEARCH_SCOPES.has(cleanScope)) {
    throw new Error(
      `Invalid search scope "${scope}". Expected one of: pins, videos, boards, users`
    );
  }

  const sourceUrl = `/search/${cleanScope}/?q=${encodeURIComponent(q)}`;
  const options = {
    query: q,
    scope: cleanScope,
    page_size: Math.min(50, Math.max(10, Number(pageSize) || 25)),
    ...(bookmark ? { bookmarks: [bookmark] } : {}),
  };

  const rr = await apiGet(
    "BaseSearchResource",
    sourceUrl,
    options,
    "www/search/[scope].js"
  );

  const rawItems = Array.isArray(rr?.data?.results)
    ? rr.data.results
    : Array.isArray(rr?.data)
    ? rr.data
    : [];

  const results = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    if (cleanScope === "pins" || cleanScope === "videos") {
      if (item.type && item.type !== "pin") continue;
      if (item.is_promoted && !includePromoted) continue;
      if (!item.images && !item.videos && !item.story_pin_data && !item.carousel_data) continue;
    } else if (cleanScope === "boards") {
      if (item.type && item.type !== "board") continue;
    } else if (cleanScope === "users") {
      if (item.type && item.type !== "user") continue;
    }

    let normalized = null;
    if (cleanScope === "users") normalized = normalizeUserSummary(item);
    else if (cleanScope === "boards") normalized = normalizeBoard(item);
    else normalized = normalizePin(item);

    if (normalized) results.push(normalized);
  }

  if (resolveMp4 && (cleanScope === "videos" || cleanScope === "pins")) {
    await enrichPinsWithMp4(results);
  }

  const bm = rr?.bookmark || null;
  const nextBookmark = bm && bm !== "-end-" ? bm : null;

  return {
    query: q,
    scope: cleanScope,
    count: results.length,
    bookmark: nextBookmark,
    results,
  };
}

async function search(
  query,
  {
    scope = "pins",
    limit = 20,
    bookmark = null,
    includePromoted = false,
    resolveMp4 = undefined,
  } = {}
) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Search query is required");

  const cleanScope = String(scope || "pins").toLowerCase();
  if (!VALID_SEARCH_SCOPES.has(cleanScope)) {
    throw new Error(
      `Invalid search scope "${scope}". Expected one of: pins, videos, boards, users`
    );
  }

  const targetLimit = Math.max(1, Number(limit) || 20);
  const shouldResolveMp4 =
    resolveMp4 !== undefined ? Boolean(resolveMp4) : cleanScope === "videos";

  const collected = [];
  const seen = new Set();
  let currentBookmark = bookmark || null;
  let nextBookmark = null;
  const maxPages = 5;

  for (let page = 0; page < maxPages && collected.length < targetLimit; page++) {
    const res = await searchPage(q, {
      scope: cleanScope,
      bookmark: currentBookmark,
      pageSize: Math.min(50, Math.max(10, targetLimit)),
      includePromoted,
      resolveMp4: false,
    });

    for (const normalized of res.results) {
      const key = normalized?.id != null ? String(normalized.id) : null;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);

      collected.push(normalized);
      if (collected.length >= targetLimit) break;
    }

    nextBookmark = res.bookmark;
    if (!nextBookmark || res.results.length === 0) break;
    currentBookmark = nextBookmark;
  }

  const results = collected.slice(0, targetLimit);
  if (shouldResolveMp4 && (cleanScope === "videos" || cleanScope === "pins")) {
    await enrichPinsWithMp4(results);
  }

  return {
    query: q,
    scope: cleanScope,
    count: results.length,
    bookmark: nextBookmark,
    results,
  };
}

function searchPins(query, opts = {}) {
  return search(query, { ...opts, scope: "pins" });
}

function searchVideos(query, opts = {}) {
  return search(query, { resolveMp4: true, ...opts, scope: "videos" });
}

function searchBoards(query, opts = {}) {
  return search(query, { ...opts, scope: "boards" });
}

function searchUsers(query, opts = {}) {
  return search(query, { ...opts, scope: "users" });
}

async function searchSuggestions(term) {
  const t = String(term || "").trim();
  if (!t) throw new Error("Search term is required");

  const rr = await apiGet(
    "AdvancedTypeaheadResource",
    "/",
    { term: t, pin_scope: "pins" },
    "www/index.js"
  );
  const items = Array.isArray(rr?.data?.items)
    ? rr.data.items
    : Array.isArray(rr?.data)
    ? rr.data
    : [];

  return {
    term: t,
    suggestions: items
      .filter((i) => i && (i.query || i.label))
      .map((i) => ({
        query: i.query || i.label,
        label: i.label || i.query,
        url: i.url
          ? i.url.startsWith("http")
            ? i.url
            : `${ORIGIN}${i.url.startsWith("/") ? "" : "/"}${i.url}`
          : null,
      })),
  };
}

async function getUserProfile(usernameOrUrl) {
  const username = extractUsername(usernameOrUrl);
  const rr = await apiGet(
    "UserResource",
    `/${username}/`,
    { username, field_set_key: "profile" },
    "www/[username].js"
  );
  if (!rr?.data) throw new Error(`User not found: ${username}`);
  return normalizeUserProfile(rr.data);
}

async function getUserPins(
  usernameOrUrl,
  { type = "saved", limit = 20, bookmark = null, resolveMp4 = false } = {}
) {
  const username = extractUsername(usernameOrUrl);
  const mode = String(type || "saved").toLowerCase() === "created" ? "created" : "saved";
  const resource = mode === "created" ? "UserActivityPinsResource" : "UserPinsResource";
  const sourceUrl =
    mode === "created" ? `/${username}/_created/` : `/${username}/pins/`;
  const handler =
    mode === "created" ? "www/[username]/_created.js" : "www/[username]/pins.js";

  const targetLimit = Math.max(1, Number(limit) || 20);
  const collected = [];
  const seen = new Set();
  let currentBookmark = bookmark || null;
  let nextBookmark = null;

  for (let page = 0; page < 5 && collected.length < targetLimit; page++) {
    const rr = await apiGet(
      resource,
      sourceUrl,
      {
        username,
        page_size: Math.min(50, Math.max(10, targetLimit)),
        field_set_key: "grid_item",
        ...(currentBookmark ? { bookmarks: [currentBookmark] } : {}),
      },
      handler
    );

    const rawItems = Array.isArray(rr?.data) ? rr.data : [];
    for (const item of rawItems) {
      if (!item || typeof item !== "object" || item.id == null) continue;
      const key = String(item.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const pin = normalizePin(item);
      if (pin) {
        collected.push(pin);
        if (collected.length >= targetLimit) break;
      }
    }

    const bm = rr?.bookmark || null;
    nextBookmark = bm && bm !== "-end-" ? bm : null;
    if (!nextBookmark || rawItems.length === 0) break;
    currentBookmark = nextBookmark;
  }

  const results = collected.slice(0, targetLimit);
  if (resolveMp4) await enrichPinsWithMp4(results);

  return {
    username,
    type: mode,
    count: results.length,
    bookmark: nextBookmark,
    results,
  };
}

async function getUserBoards(usernameOrUrl, { limit = 20, bookmark = null } = {}) {
  const username = extractUsername(usernameOrUrl);
  const targetLimit = Math.max(1, Number(limit) || 20);
  const collected = [];
  const seen = new Set();
  let currentBookmark = bookmark || null;
  let nextBookmark = null;

  for (let page = 0; page < 5 && collected.length < targetLimit; page++) {
    const rr = await apiGet(
      "BoardsResource",
      `/${username}/_saved/`,
      {
        username,
        page_size: Math.min(50, Math.max(10, targetLimit)),
        field_set_key: "profile_grid_item",
        privacy_filter: "all",
        ...(currentBookmark ? { bookmarks: [currentBookmark] } : {}),
      },
      "www/[username]/_saved.js"
    );

    const rawItems = Array.isArray(rr?.data) ? rr.data : [];
    for (const item of rawItems) {
      if (!item || typeof item !== "object" || item.id == null) continue;
      const key = String(item.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const board = normalizeBoard(item);
      if (board) {
        collected.push(board);
        if (collected.length >= targetLimit) break;
      }
    }

    const bm = rr?.bookmark || null;
    nextBookmark = bm && bm !== "-end-" ? bm : null;
    if (!nextBookmark || rawItems.length === 0) break;
    currentBookmark = nextBookmark;
  }

  return {
    username,
    count: collected.length,
    bookmark: nextBookmark,
    results: collected.slice(0, targetLimit),
  };
}

async function stalkUser(
  usernameOrUrl,
  { pinsLimit = 10, boardsLimit = 10, includeCreated = false, resolveMp4 = false } = {}
) {
  const username = extractUsername(usernameOrUrl);
  const profile = await getUserProfile(username);

  const tasks = [
    boardsLimit > 0
      ? getUserBoards(username, { limit: boardsLimit }).catch(() => ({ results: [] }))
      : Promise.resolve({ results: [] }),
    pinsLimit > 0
      ? getUserPins(username, { type: "saved", limit: pinsLimit, resolveMp4 }).catch(() => ({
          results: [],
        }))
      : Promise.resolve({ results: [] }),
  ];

  if (includeCreated && pinsLimit > 0) {
    tasks.push(
      getUserPins(username, { type: "created", limit: pinsLimit, resolveMp4 }).catch(() => ({
        results: [],
      }))
    );
  }

  const [boardsRes, pinsRes, createdRes] = await Promise.all(tasks);

  return {
    ...profile,
    boards: boardsRes.results || [],
    pins: pinsRes.results || [],
    ...(includeCreated ? { createdPins: createdRes?.results || [] } : {}),
  };
}

async function getBoardPins(
  boardId,
  boardUrl,
  { limit = 20, bookmark = null, resolveMp4 = false } = {}
) {
  if (!boardId) throw new Error("boardId is required");
  let sourceUrl = String(boardUrl || "/");
  if (sourceUrl.startsWith("http")) {
    try {
      sourceUrl = new URL(sourceUrl).pathname;
    } catch {
      sourceUrl = "/";
    }
  }
  if (!sourceUrl.startsWith("/")) sourceUrl = `/${sourceUrl}`;

  const targetLimit = Math.max(1, Number(limit) || 20);
  const collected = [];
  const seen = new Set();
  let currentBookmark = bookmark || null;
  let nextBookmark = null;

  for (let page = 0; page < 5 && collected.length < targetLimit; page++) {
    const rr = await apiGet(
      "BoardFeedResource",
      sourceUrl,
      {
        board_id: String(boardId),
        board_url: sourceUrl,
        page_size: Math.min(50, Math.max(10, targetLimit)),
        ...(currentBookmark ? { bookmarks: [currentBookmark] } : {}),
      },
      "www/[username]/[slug].js"
    );

    const rawItems = Array.isArray(rr?.data) ? rr.data : [];
    for (const item of rawItems) {
      if (!item || typeof item !== "object" || item.id == null) continue;
      if (item.type && item.type !== "pin") continue;
      const key = String(item.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const pin = normalizePin(item);
      if (pin) {
        collected.push(pin);
        if (collected.length >= targetLimit) break;
      }
    }

    const bm = rr?.bookmark || null;
    nextBookmark = bm && bm !== "-end-" ? bm : null;
    if (!nextBookmark || rawItems.length === 0) break;
    currentBookmark = nextBookmark;
  }

  const results = collected.slice(0, targetLimit);
  if (resolveMp4) await enrichPinsWithMp4(results);

  return {
    boardId: String(boardId),
    count: results.length,
    bookmark: nextBookmark,
    results,
  };
}

async function getBoardSections(boardId, boardUrl) {
  if (!boardId) throw new Error("boardId is required");
  let sourceUrl = String(boardUrl || "/");
  if (sourceUrl.startsWith("http")) {
    try {
      sourceUrl = new URL(sourceUrl).pathname;
    } catch {
      sourceUrl = "/";
    }
  }
  if (!sourceUrl.startsWith("/")) sourceUrl = `/${sourceUrl}`;

  const rr = await apiGet(
    "BoardSectionsResource",
    sourceUrl,
    { board_id: String(boardId), page_size: 25 },
    "www/[username]/[slug].js"
  );
  const raw = Array.isArray(rr?.data) ? rr.data : [];
  return raw.map((sec) => ({
    id: sec?.id ? String(sec.id) : null,
    title: sec?.title || null,
    slug: sec?.slug || null,
    pinCount: sec?.pin_count ?? null,
    previewPins: Array.isArray(sec?.preview_pins)
      ? sec.preview_pins
          .map((p) => p?.images?.["236x"]?.url || p?.images?.orig?.url || null)
          .filter(Boolean)
      : [],
  }));
}

async function getBoard(input, slugOrOpts, maybeOpts) {
  let username;
  let slug;
  let opts = {};

  if (typeof slugOrOpts === "string") {
    username = String(input || "").trim().replace(/^@+/, "");
    slug = slugOrOpts.trim().replace(/^\/+|\/+$/g, "");
    opts = maybeOpts || {};
  } else {
    opts = slugOrOpts || {};
    const resolved = await resolvePinterestUrl(String(input || "").trim());
    if (resolved?.type === "pin") {
      const pin = await getPin(resolved.id, { resolveMp4: false });
      const boardParsed = pin?.board?.url ? parsePinterestUrl(pin.board.url) : null;
      if (!boardParsed || boardParsed.type !== "board" || !boardParsed.username || !boardParsed.slug) {
        throw new Error(`Link points to a pin without a public board: ${input}`);
      }
      username = boardParsed.username;
      slug = boardParsed.slug;
    } else if (!resolved || resolved.type !== "board") {
      throw new Error(`Invalid Pinterest board URL: ${input}`);
    } else {
      username = resolved.username;
      slug = resolved.slug;
    }
  }

  if (!username || !slug) {
    throw new Error("Board username and slug (or board URL) are required");
  }

  const limit = opts.limit ?? 20;
  const resolveMp4 = Boolean(opts.resolveMp4);
  const sourceUrl = `/${encodeURIComponent(username)}/${encodeURIComponent(slug)}/`;

  const rr = await apiGet(
    "BoardResource",
    sourceUrl,
    { username, slug, field_set_key: "detailed" },
    "www/[username]/[slug].js"
  );
  if (!rr?.data) throw new Error(`Board not found: ${username}/${slug}`);

  const board = normalizeBoard(rr.data);
  const [pinsRes, sections] = await Promise.all([
    limit > 0
      ? getBoardPins(board.id, board.url || sourceUrl, {
          limit,
          bookmark: opts.bookmark || null,
          resolveMp4,
        }).catch(() => ({ results: [], bookmark: null }))
      : Promise.resolve({ results: [], bookmark: null }),
    board.sectionCount > 0
      ? getBoardSections(board.id, board.url || sourceUrl).catch(() => [])
      : Promise.resolve([]),
  ]);

  return {
    ...board,
    sections,
    pinsCount: pinsRes.results.length,
    bookmark: pinsRes.bookmark,
    pins: pinsRes.results,
  };
}

async function scrapePinterest(input, opts = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Pinterest URL, @username, pin ID, or query is required");

  if (raw.startsWith("@")) {
    const limit = Number(opts.limit) || undefined;
    return stalkUser(raw, {
      pinsLimit: opts.pinsLimit ?? limit ?? 10,
      boardsLimit: opts.boardsLimit ?? limit ?? 10,
      includeCreated: Boolean(opts.includeCreated),
      resolveMp4: Boolean(opts.resolveMp4),
    });
  }

  if (isPinterestUrl(raw)) {
    const resolved = await resolvePinterestUrl(raw);
    if (!resolved) throw new Error(`Unsupported Pinterest URL: ${raw}`);
    if (resolved.type === "pin") {
      return getPin(resolved.id, { resolveMp4: opts.resolveMp4 ?? true });
    }
    if (resolved.type === "board") {
      return getBoard(resolved.username, resolved.slug, opts);
    }
    if (resolved.type === "user") {
      const limit = Number(opts.limit) || undefined;
      return stalkUser(resolved.username, {
        pinsLimit: opts.pinsLimit ?? limit ?? 10,
        boardsLimit: opts.boardsLimit ?? limit ?? 10,
        includeCreated:
          opts.includeCreated ?? resolved.tab === "_created",
        resolveMp4: Boolean(opts.resolveMp4),
      });
    }
    if (resolved.type === "search") {
      return search(resolved.query, { ...opts, scope: resolved.scope });
    }
  }

  if (/^\d{6,24}$/.test(raw)) {
    return getPin(raw, { resolveMp4: opts.resolveMp4 ?? true });
  }

  const type = String(opts.type || "pins").toLowerCase();
  if (type === "stalk" || type === "user") {
    const limit = Number(opts.limit) || undefined;
    return stalkUser(raw, {
      pinsLimit: opts.pinsLimit ?? limit ?? 10,
      boardsLimit: opts.boardsLimit ?? limit ?? 10,
      includeCreated: Boolean(opts.includeCreated),
      resolveMp4: Boolean(opts.resolveMp4),
    });
  }
  if (type === "suggest" || type === "suggestions") {
    return searchSuggestions(raw);
  }
  if (type === "videos" || type === "video") {
    return searchVideos(raw, opts);
  }
  if (type === "boards" || type === "board") {
    return searchBoards(raw, opts);
  }
  if (type === "users") {
    return searchUsers(raw, opts);
  }
  return searchPins(raw, opts);
}

export {
  ORIGIN,
  DEFAULT_HEADERS,
  clearSession,
  isPinterestUrl,
  parsePinterestUrl,
  resolvePinterestUrl,
  deriveMp4Candidates,
  resolveVideoMp4,
  getPin,
  downloadPin,
  search,
  searchPage,
  searchPins,
  searchVideos,
  searchBoards,
  searchUsers,
  searchSuggestions,
  getUserProfile,
  getUserPins,
  getUserBoards,
  stalkUser,
  getBoard,
  getBoardPins,
  getBoardSections,
  scrapePinterest,
};

export default {
  clearSession,
  isPinterestUrl,
  parsePinterestUrl,
  resolvePinterestUrl,
  getPin,
  downloadPin,
  search,
  searchPage,
  searchPins,
  searchVideos,
  searchBoards,
  searchUsers,
  searchSuggestions,
  getUserProfile,
  getUserPins,
  getUserBoards,
  stalkUser,
  getBoard,
  getBoardPins,
  getBoardSections,
  scrapePinterest,
};

const isMain = (() => {
  if (typeof process === "undefined" || typeof process.argv?.[1] !== "string") {
    return false;
  }
  const arg = process.argv[1].replace(/\\/g, "/");
  const cwd = process.cwd().replace(/\\/g, "/").replace(/\/?$/, "/");
  const entryPath = arg.startsWith("/")
    ? arg
    : decodeURIComponent(new URL(arg, `file://${cwd}`).pathname);
  const selfPath = decodeURIComponent(new URL(import.meta.url).pathname);
  return selfPath === entryPath;
})();

if (isMain) {
  const args = process.argv.slice(2);
  const first = args[0];

  if (!first) {
    console.error(
      [
        "Usage:",
        "  node scrape/pinterest.js <url | @username | pin-id | query> [pins|videos|boards|users|suggest|stalk] [limit]",
        "  node scrape/pinterest.js --dl <url|id>",
        "  node scrape/pinterest.js --pin <url|id>",
        "  node scrape/pinterest.js --video <query> [limit]",
        "  node scrape/pinterest.js --stalk <username|url> [limit]",
        "  node scrape/pinterest.js --board <url> [limit]",
        "  node scrape/pinterest.js --users <query> [limit]",
        "  node scrape/pinterest.js --boards <query> [limit]",
        "  node scrape/pinterest.js --suggest <term>",
      ].join("\n")
    );
    process.exit(1);
  }

  let run;
  if (first === "--dl") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --dl <url|id>");
      process.exit(1);
    }
    run = downloadPin(args[1]);
  } else if (first === "--pin") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --pin <url|id>");
      process.exit(1);
    }
    run = getPin(args[1]);
  } else if (first === "--video") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --video <query> [limit]");
      process.exit(1);
    }
    run = searchVideos(args[1], { limit: Number(args[2]) || 10 });
  } else if (first === "--stalk") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --stalk <username|url> [limit]");
      process.exit(1);
    }
    const lim = Number(args[2]) || 10;
    run = stalkUser(args[1], { pinsLimit: lim, boardsLimit: lim });
  } else if (first === "--board") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --board <url> [limit]");
      process.exit(1);
    }
    run = getBoard(args[1], { limit: Number(args[2]) || 20 });
  } else if (first === "--users") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --users <query> [limit]");
      process.exit(1);
    }
    run = searchUsers(args[1], { limit: Number(args[2]) || 10 });
  } else if (first === "--boards") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --boards <query> [limit]");
      process.exit(1);
    }
    run = searchBoards(args[1], { limit: Number(args[2]) || 10 });
  } else if (first === "--suggest") {
    if (!args[1]) {
      console.error("Usage: node scrape/pinterest.js --suggest <term>");
      process.exit(1);
    }
    run = searchSuggestions(args[1]);
  } else {
    const second = args[1];
    const third = args[2];
    const secondIsNum = second !== undefined && /^\d+$/.test(second);
    const type = secondIsNum ? "pins" : second || "pins";
    const limit = Number(secondIsNum ? second : third) || 10;
    run = scrapePinterest(first, { type, limit });
  }

  run
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
