// Pure Node.js fetch scraper for pornhub.com (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, URL, URLSearchParams, AbortSignal, Buffer)

const ORIGIN = "https://www.pornhub.com";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_HEADERS = {
  "User-Agent": DEFAULT_UA,
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Cookie: "accessAgeDisclaimerPH=1",
};

const DOWNLOAD_HEADERS = {
  "User-Agent": DEFAULT_UA,
  Referer: `${ORIGIN}/`,
};

const SORT_ALIASES = {
  relevance: "",
  views: "mv",
  mostviewed: "mv",
  mv: "mv",
  rating: "tr",
  toprated: "tr",
  tr: "tr",
  recent: "mr",
  newest: "mr",
  mr: "mr",
  longest: "lg",
  lg: "lg",
};

const TIME_ALIASES = {
  today: "t",
  t: "t",
  week: "w",
  w: "w",
  month: "m",
  m: "m",
  year: "y",
  y: "y",
  all: "a",
  a: "a",
};

const PRODUCTION_ALIASES = {
  homemade: "homemade",
  professional: "professional",
};

function decodeHtml(str) {
  return String(str || "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return _;
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return _;
      }
    })
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ");
}

function stripTags(str) {
  return decodeHtml(String(str || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function toAbsUrl(raw, base = ORIGIN) {
  const s = decodeHtml(String(raw || "")).trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s, base).toString();
  } catch {
    return null;
  }
}

function parseNumberText(str) {
  const s = String(str || "").replace(/,/g, "").trim();
  const m = s.match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  const suffix = (m[2] || "").toUpperCase();
  const mult = suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : suffix === "K" ? 1e3 : 1;
  return Math.round(n * mult);
}

function parseDurationText(str) {
  const s = String(str || "").trim();
  if (!s) return null;
  const parts = s.split(":").map((p) => Number(p.trim()));
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function formatDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total < 0) return null;
  const whole = Math.floor(total);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function parseQualityHeight(quality) {
  if (Array.isArray(quality)) return 0;
  const m = String(quality || "").match(/(\d{3,4})/);
  return m ? Number(m[1]) : 0;
}

function mergeCookies(baseCookie, setCookieHeaders = []) {
  const map = new Map();
  const addPair = (pair) => {
    const kv = String(pair || "").split(";")[0].trim();
    const eq = kv.indexOf("=");
    if (eq <= 0) return;
    const key = kv.slice(0, eq).trim();
    const val = kv.slice(eq + 1).trim();
    if (!key) return;
    if (val === "" || val.toLowerCase() === "deleted") {
      map.delete(key);
    } else {
      map.set(key, val);
    }
  };
  for (const part of String(baseCookie || "").split(";")) addPair(part);
  for (const raw of Array.isArray(setCookieHeaders) ? setCookieHeaders : []) addPair(raw);
  if (!map.has("accessAgeDisclaimerPH")) map.set("accessAgeDisclaimerPH", "1");
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function getSetCookies(res) {
  if (res?.headers && typeof res.headers.getSetCookie === "function") {
    return res.headers.getSetCookie();
  }
  const raw = res?.headers?.get?.("set-cookie");
  return raw ? [raw] : [];
}

function isCloudflareChallenge(res, text) {
  if (res?.headers?.get?.("cf-mitigated") === "challenge") return true;
  if (
    res?.status === 403 &&
    /Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare|cf-turnstile/i.test(
      String(text || "").slice(0, 4000)
    )
  ) {
    return true;
  }
  return false;
}

function extractBalancedJsonObject(str, startIdx) {
  if (typeof str !== "string" || startIdx < 0 || str[startIdx] !== "{") return null;
  let depth = 0;
  let inString = false;
  let quoteChar = '"';
  let escaped = false;

  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return str.slice(startIdx, i + 1);
    }
  }
  return null;
}

function isPornhubUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return /(?:^|\.)pornhub\.(?:com|org)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

function extractViewkey(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;

  if (/^https?:\/\//i.test(raw)) {
    if (!isPornhubUrl(raw)) return null;
    try {
      const u = new URL(raw);
      const qk = u.searchParams.get("viewkey");
      if (qk && /^[a-z0-9]{6,32}$/i.test(qk.trim())) return qk.trim();
      const embedMatch = u.pathname.match(/^\/embed\/([a-z0-9]{6,32})\/?$/i);
      if (embedMatch) return embedMatch[1];
      return null;
    } catch {
      return null;
    }
  }

  if (/^ph[0-9a-f]{10,20}$/i.test(raw)) return raw;
  if (/^(?=[0-9a-f]{11,20}$)(?=.*\d)[0-9a-f]+$/i.test(raw)) return raw;
  if (/^\d{8,15}$/.test(raw)) return raw;
  return null;
}

async function fetchText(url, { headers = {}, timeoutMs = 20_000, redirect = "follow" } = {}) {
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, ...headers },
    redirect,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (isCloudflareChallenge(res, text)) {
    throw new Error(`Cloudflare challenge blocked access to ${url}`);
  }
  return { res, url: res.url, status: res.status, text };
}

function parseAttr(tag, name) {
  const re = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const m = String(tag || "").match(re);
  return m ? decodeHtml(m[1]).trim() : null;
}

function parseVideoCards(html, { limit = 25, excludeViewkey = null } = {}) {
  const src = String(html || "");
  const results = [];
  const seen = new Set();
  const excluded = excludeViewkey ? String(excludeViewkey).trim().toLowerCase() : null;

  const liRe = /<li\b([^>]*\bdata-video-vkey="([^"]+)"[^>]*)>([\s\S]*?)<\/li>/gi;
  const primary = [];
  const fallback = [];

  let m;
  while ((m = liRe.exec(src)) !== null) {
    const attrs = m[1];
    const entry = { attrs, viewkey: m[2].trim(), body: m[3] };
    if (/\bpcVideoListItem\b/i.test(attrs)) primary.push(entry);
    else fallback.push(entry);
  }

  const candidates = primary.length ? primary : fallback;
  for (const item of candidates) {
    const viewkey = item.viewkey;
    if (!viewkey) continue;
    const vkLower = viewkey.toLowerCase();
    if (seen.has(vkLower) || (excluded && vkLower === excluded)) continue;
    seen.add(vkLower);

    const card = item.body;
    const id = parseAttr(item.attrs, "data-video-id") || parseAttr(card, "data-video-id") || null;

    const titleAnchor = card.match(/<a\b[^>]*class="[^"]*\bthumbnailTitle\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    const titleFromAnchorText = titleAnchor ? stripTags(titleAnchor[1]) : "";
    const titleFromAnchorAttr = titleAnchor ? parseAttr(titleAnchor[0], "title") : null;
    const titleFromImg = parseAttr(card.match(/<img\b[^>]*>/i)?.[0] || "", "title") || null;
    const title = titleFromAnchorText || titleFromAnchorAttr || titleFromImg || null;

    const durationRaw = card.match(/<var\b[^>]*class="[^"]*\bduration\b[^"]*"[^>]*>([^<]+)<\/var>/i)?.[1];
    const duration = durationRaw ? stripTags(durationRaw) : null;
    const durationSeconds = parseDurationText(duration);

    const viewsRaw = card.match(/<span\b[^>]*class="[^"]*\bviews\b[^"]*"[^>]*>[\s\S]*?<var>([^<]+)<\/var>/i)?.[1];
    const views = viewsRaw ? stripTags(viewsRaw) : null;
    const viewsCount = parseNumberText(views);

    const addedRaw = card.match(/<var\b[^>]*class="[^"]*\badded\b[^"]*"[^>]*>([^<]+)<\/var>/i)?.[1];
    const added = addedRaw ? stripTags(addedRaw) : null;

    const uploaderBlock = card.match(/class="[^"]*\busernameWrap\b[^"]*"[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    const uploader = uploaderBlock
      ? {
          name: stripTags(uploaderBlock[2]) || null,
          url: toAbsUrl(parseAttr(uploaderBlock[1], "href")),
        }
      : null;

    const imgTag = card.match(/<img\b[^>]*>/i)?.[0] || "";
    const thumbnail =
      toAbsUrl(parseAttr(imgTag, "data-mediumthumb")) ||
      toAbsUrl(parseAttr(imgTag, "data-src")) ||
      toAbsUrl(parseAttr(imgTag, "src")) ||
      null;
    const preview = toAbsUrl(parseAttr(imgTag, "data-mediabook")) || null;
    const isHd = /\bhd-thumbnail\b/i.test(card);

    results.push({
      id,
      viewkey,
      title,
      url: `${ORIGIN}/view_video.php?viewkey=${viewkey}`,
      duration,
      durationSeconds,
      views,
      viewsCount,
      added,
      uploader,
      thumbnail,
      preview,
      isHd,
    });

    if (results.length >= limit) break;
  }

  return results;
}

function parseHlsAttrList(attrStr) {
  const out = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]+)/gi;
  let m;
  while ((m = re.exec(String(attrStr || ""))) !== null) {
    out[m[1].toUpperCase()] = m[3] !== undefined ? m[3] : m[2].trim();
  }
  return out;
}

async function resolveHlsPlaylist(
  masterUrl,
  { referer = `${ORIGIN}/`, includeSegments = false, timeoutMs = 20_000 } = {}
) {
  const cleanMaster = String(masterUrl || "").trim();
  if (!cleanMaster) throw new Error("HLS master playlist URL is required");

  const reqHeaders = { "User-Agent": DEFAULT_UA, Referer: referer };
  const masterRes = await fetch(cleanMaster, {
    headers: reqHeaders,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const masterText = await masterRes.text();
  if (isCloudflareChallenge(masterRes, masterText)) {
    throw new Error(`Cloudflare challenge blocked HLS playlist ${cleanMaster}`);
  }
  if (!masterRes.ok) {
    throw new Error(`HLS master playlist responded HTTP ${masterRes.status}`);
  }

  const masterLines = masterText.split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < masterLines.length; i++) {
    const line = masterLines[i].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const attrs = parseHlsAttrList(line.slice("#EXT-X-STREAM-INF:".length));
    let nextUri = null;
    for (let j = i + 1; j < masterLines.length; j++) {
      const candidate = masterLines[j].trim();
      if (!candidate) continue;
      if (!candidate.startsWith("#")) {
        nextUri = candidate;
        i = j;
        break;
      }
    }
    if (nextUri) {
      variants.push({
        uri: new URL(nextUri, masterRes.url || cleanMaster).toString(),
        bandwidth: attrs.BANDWIDTH ? Number(attrs.BANDWIDTH) : null,
        resolution: attrs.RESOLUTION || null,
        frameRate: attrs["FRAME-RATE"] ? Number(attrs["FRAME-RATE"]) : null,
        codecs: attrs.CODECS || null,
      });
    }
  }

  let playlistUrl = masterRes.url || cleanMaster;
  let mediaText = masterText;
  let selectedVariant = null;

  if (variants.length > 0) {
    variants.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    selectedVariant = variants[0];
    playlistUrl = selectedVariant.uri;

    const varRes = await fetch(playlistUrl, {
      headers: reqHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    mediaText = await varRes.text();
    if (isCloudflareChallenge(varRes, mediaText)) {
      throw new Error(`Cloudflare challenge blocked HLS variant ${playlistUrl}`);
    }
    if (!varRes.ok) {
      throw new Error(`HLS variant playlist responded HTTP ${varRes.status}`);
    }
    playlistUrl = varRes.url || playlistUrl;
  }

  let initUrl = null;
  let encrypted = false;
  let totalDurationSeconds = 0;
  const segments = [];

  for (const rawLine of mediaText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseHlsAttrList(line.slice("#EXT-X-MAP:".length));
      if (attrs.URI) initUrl = new URL(attrs.URI, playlistUrl).toString();
      continue;
    }

    if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseHlsAttrList(line.slice("#EXT-X-KEY:".length));
      if (attrs.METHOD && attrs.METHOD.toUpperCase() !== "NONE") encrypted = true;
      continue;
    }

    if (line.startsWith("#EXTINF:")) {
      const dur = parseFloat(line.slice("#EXTINF:".length).split(",")[0]);
      if (Number.isFinite(dur) && dur > 0) totalDurationSeconds += dur;
      continue;
    }

    if (!line.startsWith("#")) {
      segments.push(new URL(line, playlistUrl).toString());
    }
  }

  let segmentExt = "";
  if (segments.length > 0) {
    try {
      const pathname = new URL(segments[0]).pathname;
      const extMatch = pathname.match(/\.([a-z0-9]+)$/i);
      if (extMatch) segmentExt = extMatch[1].toLowerCase();
    } catch {
      segmentExt = "";
    }
  }

  const container = initUrl || segmentExt === "m4s" ? "mp4" : "ts";
  const mimeType = container === "mp4" ? "video/mp4" : "video/mp2t";

  return {
    masterUrl: cleanMaster,
    playlistUrl,
    bandwidth: selectedVariant?.bandwidth ?? null,
    resolution: selectedVariant?.resolution ?? null,
    frameRate: selectedVariant?.frameRate ?? null,
    codecs: selectedVariant?.codecs ?? null,
    initUrl,
    encrypted,
    segmentExt: segmentExt || null,
    container,
    mimeType,
    segmentCount: segments.length,
    totalDurationSeconds: Number(totalDurationSeconds.toFixed(3)),
    ...(includeSegments ? { segments } : {}),
  };
}

async function searchVideos(
  query,
  {
    page = 1,
    limit = 25,
    sort = "relevance",
    time = "",
    production = "",
    hdOnly = false,
    minDuration = null,
    maxDuration = null,
    filterCategory = null,
    timeoutMs = 20_000,
  } = {}
) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Query is required");

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Math.min(100, Number(limit) || 25));
  const sortRaw = String(sort || "relevance").trim().toLowerCase();
  const sortKey = Object.prototype.hasOwnProperty.call(SORT_ALIASES, sortRaw) ? sortRaw : "relevance";
  const sortParam = SORT_ALIASES[sortKey];

  const params = new URLSearchParams();
  params.set("search", q);
  if (sortParam) params.set("o", sortParam);

  const timeParam = TIME_ALIASES[String(time || "").trim().toLowerCase()];
  if (timeParam) params.set("t", timeParam);

  const prodParam = PRODUCTION_ALIASES[String(production || "").trim().toLowerCase()];
  if (prodParam) params.set("p", prodParam);

  if (hdOnly) params.set("hd", "1");
  if (minDuration !== null && minDuration !== undefined && minDuration !== "") {
    params.set("min_duration", String(minDuration));
  }
  if (maxDuration !== null && maxDuration !== undefined && maxDuration !== "") {
    params.set("max_duration", String(maxDuration));
  }
  if (filterCategory !== null && filterCategory !== undefined && filterCategory !== "") {
    params.set("filter_category", String(filterCategory));
  }
  if (pageNum > 1) params.set("page", String(pageNum));

  const targetUrl = `${ORIGIN}/video/search?${params.toString()}`;
  const { res, url: finalUrl, text: html } = await fetchText(targetUrl, { timeoutMs });
  if (!res.ok) {
    throw new Error(`Pornhub search responded HTTP ${res.status} for ${targetUrl}`);
  }

  const results = parseVideoCards(html, { limit: limitNum });
  const hasNext =
    /class="[^"]*\bpage_next\b(?![^"]*\bdisabled\b)[^"]*"/i.test(html) ||
    /<link\b[^>]*rel=["']next["']/i.test(html);

  return {
    query: q,
    page: pageNum,
    sort: sortKey,
    totalReturned: results.length,
    hasNext,
    nextPage: hasNext ? pageNum + 1 : null,
    url: finalUrl,
    results,
  };
}

async function searchByTag(tag, opts = {}) {
  const rawList = Array.isArray(tag) ? tag : [tag];
  const tags = [];
  const seen = new Set();

  for (const item of rawList) {
    const cleaned = String(item || "")
      .replace(/^#+/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(cleaned);
  }

  if (!tags.length) throw new Error("Tag is required");
  const res = await searchVideos(tags.join(" "), opts);

  return {
    ...res,
    tag: tags[0],
    tags,
    source: "search-fallback",
  };
}

const STANDARD_16_9 = {
  2160: [3840, 2160],
  1440: [2560, 1440],
  1080: [1920, 1080],
  720: [1280, 720],
  480: [852, 480],
  360: [640, 360],
  240: [426, 240],
  144: [256, 144],
};

function resolveDimensions(qualityNum, rawWidth, rawHeight, dimMap) {
  const w = Number(rawWidth);
  const h = Number(rawHeight);
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
    return { width: Math.round(w), height: Math.round(h) };
  }
  if (dimMap && dimMap.has(qualityNum)) {
    return dimMap.get(qualityNum);
  }
  if (STANDARD_16_9[qualityNum]) {
    const [sw, sh] = STANDARD_16_9[qualityNum];
    return { width: sw, height: sh };
  }
  return { width: null, height: qualityNum || null };
}

function parseIsoDuration(iso) {
  const s = String(iso || "").trim();
  const m = s.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return null;
  const total =
    (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0);
  return total > 0 ? total : null;
}

function parseLdJsonVideo(html) {
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    let parsed;
    try {
      parsed = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const vid = items.find(
      (it) => it && typeof it === "object" && /VideoObject/i.test(String(it["@type"] || ""))
    );
    if (!vid) continue;

    let views = null;
    let likes = null;
    const stats = Array.isArray(vid.interactionStatistic)
      ? vid.interactionStatistic
      : vid.interactionStatistic
        ? [vid.interactionStatistic]
        : [];
    for (const st of stats) {
      const iType = String(st?.interactionType || st?.interactionType?.["@type"] || "");
      const count = parseNumberText(String(st?.userInteractionCount ?? ""));
      if (count === null) continue;
      if (/WatchAction/i.test(iType)) views = count;
      else if (/LikeAction/i.test(iType)) likes = count;
    }

    const authorObj =
      vid.author && typeof vid.author === "object"
        ? {
            name: vid.author.name ? decodeHtml(vid.author.name) : null,
            url: vid.author.url ? toAbsUrl(vid.author.url) : null,
          }
        : typeof vid.author === "string"
          ? { name: decodeHtml(vid.author), url: null }
          : null;

    const thumbRaw = Array.isArray(vid.thumbnailUrl) ? vid.thumbnailUrl[0] : vid.thumbnailUrl;
    return {
      name: vid.name ? decodeHtml(vid.name) : null,
      description: vid.description ? decodeHtml(vid.description) : null,
      uploadDate: vid.uploadDate ? String(vid.uploadDate).trim() : null,
      duration: vid.duration ? parseIsoDuration(vid.duration) : null,
      thumbnailUrl: thumbRaw ? toAbsUrl(thumbRaw) : null,
      contentUrl: vid.contentUrl ? toAbsUrl(vid.contentUrl) : null,
      author: authorObj && (authorObj.name || authorObj.url) ? authorObj : null,
      views,
      likes,
    };
  }
  return null;
}

function parseLinkList(html, wrapperClass) {
  const re = new RegExp(`class="[^"]*\\b${wrapperClass}\\b[^"]*"([\\s\\S]{0,4000}?)<\\/div>`, "i");
  const block = String(html || "").match(re)?.[1] || "";
  if (!block) return [];
  const items = [];
  const seen = new Set();
  const aRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(block)) !== null) {
    const name = stripTags(m[1]);
    if (!name || /^\+$/.test(name) || /suggest/i.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(name);
  }
  return items;
}

function parseLinkObjects(html, wrapperClass) {
  const re = new RegExp(`class="[^"]*\\b${wrapperClass}\\b[^"]*"([\\s\\S]{0,6000}?)<\\/div>`, "i");
  const block = String(html || "").match(re)?.[1] || "";
  if (!block) return [];
  const items = [];
  const seen = new Set();
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(block)) !== null) {
    const name = stripTags(m[2]);
    if (!name || /^\+$/.test(name) || /suggest/i.test(name)) continue;
    const url = toAbsUrl(parseAttr(m[1], "href"));
    const key = `${name.toLowerCase()}|${url || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ name, url });
  }
  return items;
}

function parseMetaTag(html, attrName, attrVal) {
  const re1 = new RegExp(
    `<meta\\b[^>]*${attrName}=["']${attrVal}["'][^>]*content=["']([^"']*)["'][^>]*>`,
    "i"
  );
  const re2 = new RegExp(
    `<meta\\b[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${attrVal}["'][^>]*>`,
    "i"
  );
  const m = String(html || "").match(re1) || String(html || "").match(re2);
  return m ? decodeHtml(m[1]).trim() : null;
}

function parseVideoDetailMeta(html, fv, videoId, viewkey) {
  const ld = parseLdJsonVideo(html);
  const metaDescription =
    parseMetaTag(html, "name", "description") || parseMetaTag(html, "property", "og:description");
  const ogImage = parseMetaTag(html, "property", "og:image");

  const viewsText =
    html.match(/<div\b[^>]*class="[^"]*\bviews\b[^"]*"[^>]*>\s*<span\b[^>]*class="[^"]*\bcount\b[^"]*"[^>]*>([^<]+)<\/span>/i)?.[1] ||
    null;
  const views = viewsText ? stripTags(viewsText) : null;
  const viewsCount = ld?.views ?? parseNumberText(views) ?? null;

  const votesUpTag = html.match(/<(?:span|div)\b[^>]*class="[^"]*\bvotesUp\b[^"]*"[^>]*>([^<]*)<\/(?:span|div)>/i);
  const likesRaw = votesUpTag ? parseAttr(votesUpTag[0], "data-rating") || stripTags(votesUpTag[1]) : null;
  const parsedLikes = likesRaw ? parseNumberText(likesRaw) : null;
  const likes = ld?.likes ?? parsedLikes ?? null;

  const votesDownTag = html.match(/<(?:span|div)\b[^>]*class="[^"]*\bvotesDown\b[^"]*"[^>]*>([^<]*)<\/(?:span|div)>/i);
  const dislikesRaw = votesDownTag ? parseAttr(votesDownTag[0], "data-rating") || stripTags(votesDownTag[1]) : null;
  const dislikes = dislikesRaw ? parseNumberText(dislikesRaw) : null;

  const ratingRaw = html.match(/<span\b[^>]*class="[^"]*\bpercent\b[^"]*"[^>]*>([^<]+)<\/span>/i)?.[1] || null;
  const rating = ratingRaw ? stripTags(ratingRaw) : null;

  const addedRaw = html.match(/<div\b[^>]*class="[^"]*\bvideoInfo\b[^"]*"[^>]*>([^<]+)<\/div>/i)?.[1] || null;
  const added = addedRaw ? stripTags(addedRaw) : null;

  let uploader = null;
  const userRowMatch = html.match(/class="[^"]*\buserRow\b[^"]*"[\s\S]{0,2500}/i)?.[0] || "";
  if (userRowMatch) {
    const wrapMatch = userRowMatch.match(/<div\b[^>]*class="[^"]*\busernameWrap\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const wrapAnchor = wrapMatch ? wrapMatch[1].match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i) : null;
    const avatarSrc = userRowMatch.match(/class="[^"]*\buserAvatar\b[^"]*"[\s\S]{0,500}<img\b([^>]*)>/i);
    const videosSpan = userRowMatch.match(/<span>\s*([\d.,KMB]+\s+Videos?)\s*<\/span>/i)?.[1] || null;
    const subsSpan = userRowMatch.match(/<span>\s*([\d.,KMB]+\s+Subscribers?)\s*<\/span>/i)?.[1] || null;
    if (wrapAnchor) {
      uploader = {
        type: parseAttr(wrapMatch[0], "data-type") || null,
        name: stripTags(wrapAnchor[2]) || null,
        url: toAbsUrl(parseAttr(wrapAnchor[1], "href")),
        avatar: avatarSrc ? toAbsUrl(parseAttr(avatarSrc[1], "src")) : null,
        videos: videosSpan ? stripTags(videosSpan) : null,
        subscribers: subsSpan ? stripTags(subsSpan) : null,
      };
    }
  }

  const performers = [];
  const seenPerformers = new Set();
  const pRe = /<a\b([^>]*class="[^"]*\bpstar-list-btn\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  let pm;
  while ((pm = pRe.exec(html)) !== null) {
    const href = toAbsUrl(parseAttr(pm[1], "href"));
    const name = stripTags(pm[2]) || parseAttr(pm[1], "data-mxptext") || null;
    if (!name && !href) continue;
    const key = (href || name).toLowerCase();
    if (seenPerformers.has(key)) continue;
    seenPerformers.add(key);
    performers.push({ name, url: href });
  }

  const durationSeconds = Number.isFinite(Number(fv.video_duration))
    ? Number(fv.video_duration)
    : ld?.duration ?? null;
  const isHD = fv.isHD === true || fv.isHD === "true" || fv.isHD === 1 || fv.isHD === "1";
  const isVR = fv.isVR === true || fv.isVR === "true" || fv.isVR === 1 || fv.isVR === "1";
  const isVertical =
    fv.isVertical === true || fv.isVertical === "true" || fv.isVertical === 1 || fv.isVertical === "1";

  const cover = toAbsUrl(fv.image_url) || ld?.thumbnailUrl || ogImage || null;
  const channel = uploader
    ? { name: uploader.name, url: uploader.url }
    : ld?.author || null;

  return {
    id: videoId || null,
    viewkey,
    url: `${ORIGIN}/view_video.php?viewkey=${viewkey}`,
    title: fv.video_title ? decodeHtml(fv.video_title) : ld?.name || null,
    durationSeconds,
    durationText: formatDuration(durationSeconds),
    uploadDate: ld?.uploadDate || null,
    description: ld?.description || metaDescription || null,
    cover,
    thumbnail: cover,
    isHD,
    isVR,
    isVertical,
    viewsText: views,
    viewsCount,
    likes,
    dislikes,
    rating,
    added,
    channel,
    uploader,
    pornstars: performers,
    performers,
    tags: parseLinkList(html, "tagsWrapper"),
    categories: parseLinkObjects(html, "categoriesWrapper"),
    ldContentUrl: ld?.contentUrl || null,
  };
}

async function probeMp4Media(mp4Defs, { pageUrl, cookie, dimMap, timeoutMs }) {
  const streams = [];
  const seen = new Set();
  let inlineMp4 = null;
  let pageOrigin = ORIGIN;
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {
    pageOrigin = ORIGIN;
  }

  for (const def of mp4Defs) {
    const rawUrl = toAbsUrl(def.videoUrl);
    if (!rawUrl) continue;

    if (def.remote || /\/video\/get_media\b/i.test(rawUrl)) {
      try {
        const res = await fetch(rawUrl, {
          headers: {
            "User-Agent": DEFAULT_UA,
            "Accept-Language": "en-US,en;q=0.9",
            Accept: "application/json, text/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
            Origin: pageOrigin,
            Referer: pageUrl,
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            ...(cookie ? { Cookie: cookie } : {}),
          },
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status !== 200) continue;
        const ct = String(res.headers.get("content-type") || "");
        const body = await res.text();
        if (!ct.includes("json") && !body.trim().startsWith("[") && !body.trim().startsWith("{")) continue;
        const parsed = JSON.parse(body);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.mediaDefinitions)
            ? parsed.mediaDefinitions
            : [];
        for (const item of list) {
          const itemUrl = toAbsUrl(item?.videoUrl);
          if (!itemUrl || seen.has(itemUrl)) continue;
          seen.add(itemUrl);
          const qNum = parseQualityHeight(item.quality);
          const { width, height } = resolveDimensions(qNum, item.width, item.height, dimMap);
          streams.push({
            format: "mp4",
            quality: qNum ? String(qNum) : String(item.quality || "auto"),
            width,
            height,
            url: itemUrl,
          });
        }
      } catch {
        // Non-fatal: remote get_media endpoint commonly redirects or returns HTML on datacenter IPs.
      }
      continue;
    }

    if (!inlineMp4) inlineMp4 = rawUrl;
    if (seen.has(rawUrl)) continue;
    seen.add(rawUrl);
    const qNum = parseQualityHeight(def.quality);
    const { width, height } = resolveDimensions(qNum, def.width, def.height, dimMap);
    streams.push({
      format: "mp4",
      quality: qNum ? String(qNum) : String(def.quality || "auto"),
      width,
      height,
      url: rawUrl,
    });
  }

  streams.sort((a, b) => parseQualityHeight(b.quality) - parseQualityHeight(a.quality));
  return { streams, inlineMp4 };
}

async function getVideo(
  input,
  { resolveHls = false, includeSegments = false, tryMp4 = true, timeoutMs = 20_000 } = {}
) {
  const started = Date.now();
  const viewkey = extractViewkey(input);
  if (!viewkey) throw new Error(`Invalid Pornhub video URL or viewkey: ${input}`);

  const pageUrl = `${ORIGIN}/view_video.php?viewkey=${viewkey}`;
  const { res, url: finalUrl, text: html } = await fetchText(pageUrl, { timeoutMs });
  if (!res.ok) {
    throw new Error(`Pornhub video page responded HTTP ${res.status} for ${viewkey}`);
  }
  if (!/view_video\.php/i.test(finalUrl)) {
    throw new Error(`Pornhub video not found or unavailable: ${viewkey}`);
  }

  const fvDecl = html.match(/var\s+flashvars_(\d+)\s*=\s*/);
  if (!fvDecl) {
    throw new Error(`Pornhub video not found or unavailable: ${viewkey}`);
  }

  const braceStart = html.indexOf("{", fvDecl.index + fvDecl[0].length);
  const jsonText = extractBalancedJsonObject(html, braceStart);
  if (!jsonText) {
    throw new Error(`Failed to parse flashvars JSON for ${viewkey}`);
  }

  let fv;
  try {
    fv = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid flashvars JSON for ${viewkey}: ${err.message}`);
  }

  if (fv.video_unavailable === true || fv.video_unavailable === "true") {
    throw new Error(`Pornhub video not found or unavailable: ${viewkey}`);
  }

  const sessionCookie = mergeCookies(DEFAULT_HEADERS.Cookie, getSetCookies(res));
  const defs = Array.isArray(fv.mediaDefinitions) ? fv.mediaDefinitions : [];
  const mp4Defs = defs.filter((d) => String(d?.format || "").toLowerCase() === "mp4" && d?.videoUrl);
  const hlsDefs = defs.filter(
    (d) =>
      String(d?.format || "").toLowerCase() === "hls" &&
      d?.videoUrl &&
      !Array.isArray(d.quality)
  );

  // Build dimension map from HLS definitions first (swap only if invalid)
  const dimMap = new Map();
  const hlsSeen = new Set();
  const hlsBase = [];
  for (const def of hlsDefs) {
    const masterUrl = toAbsUrl(def.videoUrl);
    if (!masterUrl || hlsSeen.has(masterUrl)) continue;
    hlsSeen.add(masterUrl);
    const qNum = parseQualityHeight(def.quality);
    let w = Number(def.width) || 0;
    let h = Number(def.height) || 0;
    // Pornhub flashvars sometimes stores landscape width/height swapped relative to 16:9
    if (w > 0 && h > 0 && w < h && qNum > 0 && w === qNum && STANDARD_16_9[qNum]) {
      const tmp = w;
      w = h;
      h = tmp;
    }
    const dims = resolveDimensions(qNum, w, h, null);
    if (qNum > 0 && dims.width && dims.height) {
      dimMap.set(qNum, dims);
    }
    hlsBase.push({
      format: "hls",
      quality: qNum ? String(qNum) : String(def.quality || "auto"),
      width: dims.width,
      height: dims.height,
      url: masterUrl,
    });
  }
  hlsBase.sort((a, b) => parseQualityHeight(b.quality) - parseQualityHeight(a.quality));

  const { streams, inlineMp4: probedInlineMp4 } =
    tryMp4 && mp4Defs.length
      ? await probeMp4Media(mp4Defs, { pageUrl, cookie: sessionCookie, dimMap, timeoutMs })
      : { streams: [], inlineMp4: null };

  let hls = hlsBase;
  if (resolveHls && hlsBase.length > 0) {
    const settled = await Promise.allSettled(
      hlsBase.map((entry) =>
        resolveHlsPlaylist(entry.url, {
          referer: `${ORIGIN}/`,
          includeSegments,
          timeoutMs,
        })
      )
    );
    hls = hlsBase.map((entry, idx) => {
      const outcome = settled[idx];
      if (outcome.status === "fulfilled") {
        return { ...entry, masterUrl: entry.url, ...outcome.value, url: entry.url };
      }
      return {
        ...entry,
        masterUrl: entry.url,
        playlistUrl: null,
        error: outcome.reason?.message || String(outcome.reason),
      };
    });
  }

  const meta = parseVideoDetailMeta(html, fv, fvDecl[1], viewkey);
  let inlineMp4 = probedInlineMp4;
  if (meta.ldContentUrl && /\.mp4(?:[?#]|$)/i.test(meta.ldContentUrl)) {
    if (!inlineMp4) inlineMp4 = meta.ldContentUrl;
    if (!streams.length) {
      const qNum = parseQualityHeight(meta.ldContentUrl);
      const dims = resolveDimensions(qNum, 0, 0, dimMap);
      streams.push({
        format: "mp4",
        quality: qNum ? String(qNum) : "auto",
        width: dims.width,
        height: dims.height,
        url: meta.ldContentUrl,
      });
    }
  }

  const mp4 = inlineMp4 || streams[0]?.url || null;
  const bestStream =
    streams.length > 0 ? streams[0] : hls.find((h) => h.playlistUrl) || hls[0] || null;
  const related = parseVideoCards(html, { limit: 12, excludeViewkey: viewkey });

  return {
    type: "video",
    source: "pornhub",
    id: viewkey,
    videoId: fvDecl[1] || null,
    viewkey,
    url: `${ORIGIN}/view_video.php?viewkey=${viewkey}`,
    via: "direct",
    title: meta.title,
    duration: meta.durationSeconds,
    durationSeconds: meta.durationSeconds,
    durationText: meta.durationText,
    uploadDate: meta.uploadDate,
    views: meta.viewsCount,
    viewsText: meta.viewsText,
    likes: meta.likes,
    dislikes: meta.dislikes,
    rating: meta.rating,
    added: meta.added,
    description: meta.description,
    cover: meta.cover,
    thumbnail: meta.cover,
    isHD: meta.isHD,
    isVR: meta.isVR,
    isVertical: meta.isVertical,
    channel: meta.channel,
    uploader: meta.uploader,
    pornstars: meta.pornstars,
    performers: meta.pornstars,
    categories: meta.categories,
    tags: meta.tags,
    streams,
    hls,
    mp4,
    bestStream,
    related,
    downloadHeaders: { ...DOWNLOAD_HEADERS },
    elapsedMs: Date.now() - started,
  };
}

function toRelativePath(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s, ORIGIN);
    return `${u.pathname}${u.search}`;
  } catch {
    return s;
  }
}

async function phdl(input, opts = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Pornhub URL, viewkey, or search query is required");

  const viewkey = extractViewkey(raw);
  if (!viewkey) {
    let query = raw;
    if (isPornhubUrl(raw)) {
      try {
        const parsed = new URL(raw).searchParams.get("search");
        if (parsed && parsed.trim()) query = parsed.trim();
      } catch {
        // Fall back to raw input
      }
    }
    const res =
      opts.tag || query.startsWith("#")
        ? await searchByTag(query, { limit: 32, ...opts })
        : await searchVideos(query, { limit: 32, ...opts });
    const items = res.results.map((item) => ({
      viewkey: item.viewkey,
      url: item.url,
      title: item.title || "",
      thumb: item.thumbnail || "",
      duration: item.duration || "",
      durationSec: Number(item.durationSeconds) || 0,
      views: item.views || "",
      viewsCount: Number(item.viewsCount) || 0,
      channel: item.uploader?.name || "",
      channelUrl: toRelativePath(item.uploader?.url),
      hd: Boolean(item.isHd),
      preview: item.preview || "",
    }));
    return {
      type: "search",
      source: "pornhub",
      query: res.query,
      page: res.page,
      hasMore: Boolean(res.hasNext),
      total: items.length,
      items,
    };
  }

  const v = await getVideo(raw, { resolveHls: false, tryMp4: true, ...opts });
  return {
    type: "video",
    source: "pornhub",
    id: v.id,
    url: v.url,
    via: v.via,
    title: v.title,
    duration: v.duration,
    uploadDate: v.uploadDate,
    views: v.views,
    likes: v.likes,
    description: v.description,
    cover: v.cover,
    channel: v.channel,
    pornstars: v.pornstars,
    categories: v.categories,
    tags: v.tags,
    streams: v.streams,
    hls: v.hls,
    mp4: v.mp4,
    elapsedMs: v.elapsedMs,
  };
}

function getStreamRank(s) {
  return parseQualityHeight(s?.quality) || Number(s?.height) || 0;
}

function selectStream(streams, quality) {
  if (!Array.isArray(streams) || streams.length === 0) return null;
  const sorted = [...streams].sort((a, b) => getStreamRank(b) - getStreamRank(a));
  if (quality === null || quality === undefined || quality === "") return sorted[0];

  const target = parseQualityHeight(quality);
  if (!target) return sorted[0];

  const exact = sorted.find((s) => getStreamRank(s) === target);
  if (exact) return exact;
  const lowerOrEqual = sorted.find((s) => {
    const r = getStreamRank(s);
    return r > 0 && r <= target;
  });
  if (lowerOrEqual) return lowerOrEqual;
  return sorted[0];
}

async function readResponseBytesBounded(res, maxBytes, currentTotal = 0) {
  const clHeader = res.headers?.get?.("content-length");
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > 0 && currentTotal + cl > maxBytes) {
      throw new Error(`Download exceeds maxBytes limit (${currentTotal + cl} > ${maxBytes})`);
    }
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (currentTotal + buf.length > maxBytes) {
      throw new Error(`Download exceeds maxBytes limit (${currentTotal + buf.length} > ${maxBytes})`);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const parts = [];
  let readBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    readBytes += chunk.length;
    if (currentTotal + readBytes > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation failures.
      }
      throw new Error(`Download exceeds maxBytes limit (${currentTotal + readBytes} > ${maxBytes})`);
    }
    parts.push(chunk);
  }

  return Buffer.concat(parts, readBytes);
}

async function downloadVideoBuffer(
  input,
  {
    quality = null,
    concurrency = 4,
    maxBytes = 1024 * 1024 * 1024,
    timeoutMs = 25_000,
  } = {}
) {
  const video =
    typeof input === "string"
      ? await getVideo(input, { resolveHls: true, includeSegments: true, timeoutMs })
      : input;

  if (!video || typeof video !== "object") {
    throw new Error("Valid Pornhub viewkey, URL, or getVideo() object is required");
  }

  const dlHeaders = { ...DOWNLOAD_HEADERS, ...(video.downloadHeaders || {}) };
  const mp4Pool = Array.isArray(video.streams)
    ? video.streams
    : Array.isArray(video.mp4)
      ? video.mp4
      : typeof video.mp4 === "string"
        ? [{ format: "mp4", quality: "240", height: 240, url: video.mp4 }]
        : [];
  const chosenMp4 = selectStream(mp4Pool, quality);
  const chosenHls = chosenMp4 ? null : selectStream(video.hls, quality);
  const chosen = chosenMp4 || chosenHls;

  if (!chosen) {
    throw new Error(`No downloadable stream found for ${video.viewkey || video.id || "video"}`);
  }

  if (chosen.format === "mp4" && chosen.url) {
    const res = await fetch(chosen.url, {
      headers: dlHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`MP4 download responded HTTP ${res.status}`);
    const buffer = await readResponseBytesBounded(res, maxBytes, 0);
    return {
      viewkey: video.viewkey || video.id || null,
      title: video.title || null,
      quality: chosen.quality || null,
      height: chosen.height || 0,
      format: "mp4",
      container: "mp4",
      mimeType: "video/mp4",
      bytes: buffer.length,
      segmentCount: 1,
      buffer,
      headers: dlHeaders,
    };
  }

  if (chosen.encrypted) {
    throw new Error("HLS stream is encrypted and cannot be downloaded directly");
  }

  let hlsInfo = chosen;
  if (!Array.isArray(hlsInfo.segments) || hlsInfo.segments.length === 0) {
    const resolved = await resolveHlsPlaylist(chosen.masterUrl || chosen.url, {
      referer: dlHeaders.Referer || `${ORIGIN}/`,
      includeSegments: true,
      timeoutMs,
    });
    hlsInfo = { ...chosen, ...resolved };
  }

  if (hlsInfo.encrypted) {
    throw new Error("HLS stream is encrypted and cannot be downloaded directly");
  }
  if (!Array.isArray(hlsInfo.segments) || hlsInfo.segments.length === 0) {
    throw new Error(`No HLS segments found for ${video.viewkey || video.id || "video"}`);
  }

  const urls = [...(hlsInfo.initUrl ? [hlsInfo.initUrl] : []), ...hlsInfo.segments];
  const orderedChunks = new Array(urls.length);
  const batchSize = Math.max(1, Math.min(8, Number(concurrency) || 4));
  let totalBytes = 0;

  for (let start = 0; start < urls.length; start += batchSize) {
    const sliceEnd = Math.min(urls.length, start + batchSize);
    const batch = [];
    for (let i = start; i < sliceEnd; i++) {
      batch.push(
        (async () => {
          const res = await fetch(urls[i], {
            headers: dlHeaders,
            redirect: "follow",
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) {
            throw new Error(`HLS segment ${i} responded HTTP ${res.status}`);
          }
          const chunk = await readResponseBytesBounded(res, maxBytes, totalBytes);
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            throw new Error(`Download exceeds maxBytes limit (${totalBytes} > ${maxBytes})`);
          }
          orderedChunks[i] = chunk;
        })()
      );
    }
    await Promise.all(batch);
  }

  const buffer = Buffer.concat(orderedChunks, totalBytes);
  const container = hlsInfo.container || (hlsInfo.initUrl ? "mp4" : "ts");
  const mimeType = hlsInfo.mimeType || (container === "mp4" ? "video/mp4" : "video/mp2t");

  return {
    viewkey: video.viewkey || video.id || null,
    title: video.title || null,
    quality: hlsInfo.quality || null,
    height: hlsInfo.height || 0,
    format: "hls",
    container,
    mimeType,
    bytes: buffer.length,
    segmentCount: hlsInfo.segments.length,
    buffer,
    headers: dlHeaders,
  };
}

async function scrapePornhub(input, opts = {}) {
  const raw = String(input || "").trim();
  if (extractViewkey(raw)) {
    return getVideo(raw, opts);
  }
  if (opts.tag || raw.startsWith("#")) {
    return searchByTag(raw, opts);
  }
  return searchVideos(raw, opts);
}

export {
  ORIGIN,
  DEFAULT_HEADERS,
  DOWNLOAD_HEADERS,
  isPornhubUrl,
  extractViewkey,
  searchVideos,
  searchByTag,
  resolveHlsPlaylist,
  getVideo,
  phdl,
  downloadVideoBuffer,
  scrapePornhub,
};

export default {
  ORIGIN,
  DEFAULT_HEADERS,
  DOWNLOAD_HEADERS,
  isPornhubUrl,
  extractViewkey,
  searchVideos,
  searchByTag,
  resolveHlsPlaylist,
  getVideo,
  phdl,
  downloadVideoBuffer,
  scrapePornhub,
};

const isMain = (() => {
  if (typeof process === "undefined" || typeof process.argv?.[1] !== "string") return false;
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
        "  node scrape/pornhub.js <url | #tag | query> [page] [limit]",
        "  node scrape/pornhub.js --search <query> [page] [sort] [limit]",
        "  node scrape/pornhub.js --tag <tag> [page] [sort] [limit]",
        "  node scrape/pornhub.js --video <url|viewkey>",
        "  node scrape/pornhub.js --phdl <url|viewkey|query> [page] [limit]",
        "  node scrape/pornhub.js --hls <url|viewkey> [quality]",
      ].join("\n")
    );
    process.exit(1);
  }

  let run;
  if (first === "--search") {
    if (!args[1]) {
      console.error("Usage: node scrape/pornhub.js --search <query> [page] [sort] [limit]");
      process.exit(1);
    }
    run = searchVideos(args[1], {
      page: Number(args[2]) || 1,
      sort: args[3] || "relevance",
      limit: Number(args[4]) || 25,
    });
  } else if (first === "--tag") {
    if (!args[1]) {
      console.error("Usage: node scrape/pornhub.js --tag <tag> [page] [sort] [limit]");
      process.exit(1);
    }
    run = searchByTag(args[1], {
      page: Number(args[2]) || 1,
      sort: args[3] || "relevance",
      limit: Number(args[4]) || 25,
    });
  } else if (first === "--video") {
    if (!args[1]) {
      console.error("Usage: node scrape/pornhub.js --video <url|viewkey>");
      process.exit(1);
    }
    run = getVideo(args[1]);
  } else if (first === "--phdl") {
    if (!args[1]) {
      console.error("Usage: node scrape/pornhub.js --phdl <url|viewkey|query> [page] [limit]");
      process.exit(1);
    }
    run = phdl(args[1], {
      page: Number(args[2]) || 1,
      ...(args[3] ? { limit: Number(args[3]) } : {}),
    });
  } else if (first === "--hls") {
    if (!args[1]) {
      console.error("Usage: node scrape/pornhub.js --hls <url|viewkey> [quality]");
      process.exit(1);
    }
    run = getVideo(args[1], { resolveHls: true, includeSegments: true }).then((video) => {
      const target = selectStream(video.hls, args[2] || null);
      if (!target) throw new Error(`No HLS stream found for ${video.viewkey}`);
      return {
        viewkey: video.viewkey,
        title: video.title,
        stream: target,
        headers: video.downloadHeaders,
      };
    });
  } else {
    run = scrapePornhub(first, {
      page: Number(args[1]) || 1,
      limit: Number(args[2]) || 25,
    });
  }

  run
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
