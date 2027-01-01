// Pure Node.js fetch scraper for xhamster.com (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, URL, URLSearchParams, AbortSignal, Buffer)

const ORIGIN = "https://xhamster.com";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_HEADERS = {
  "User-Agent": DEFAULT_UA,
  "Accept-Language": "en-US,en;q=0.9",
};

const DOWNLOAD_HEADERS = {
  "User-Agent": DEFAULT_UA,
  Referer: `${ORIGIN}/`,
};

const XPLAYER_CFG = {
  id: 1,
  key: 1237489019,
  table: "mK5kEwoGMevnTQcqLdYz-jt394J6xy_10hSIPAROBW8lCUrZiHVDp2gNufsbX7aF",
  order: [4, 5, 1, 0, 2, 3],
};

const XHAMSTER_HOST_RE = /^(?:[a-z0-9-]+\.)?xhamster\d*\.[a-z]+$/i;
const VALID_SEARCH_SORTS = new Set(["newest", "views", "best", "longest"]);
const VALID_QUALITIES = new Set(["720p", "1080p", "2160p"]);
const VALID_ORIENTATIONS = new Set(["straight", "gay", "shemale"]);

function rotl(x, n) {
  const s = n & 31;
  return ((x << s) | (x >>> (32 - s))) >>> 0;
}

function prngStep(mode, state) {
  switch (mode) {
    case 0: {
      const e = (state + 0x8164d35d) >>> 0;
      const n = Math.imul(e ^ (e >>> 15), 0x37c82373);
      const o = Math.imul(n ^ (n >>> 13), 0xa4955d1);
      return [e, (o ^ (o >>> 16)) & 255];
    }
    case 1: {
      const e = (Math.imul(state, 0xc2569a5d) + 0x299b133) >>> 0;
      return [e, ((e ^ (e >>> 17)) >>> ((e >>> 28) + 8)) & 255];
    }
    case 2: {
      const e = (state + 0x697d0bb7) >>> 0;
      const n = e ^ (e << 7);
      return [e, (Math.imul(n ^ (n >>> 11), 0xfb43a483) >>> 19) & 255];
    }
    case 3: {
      const e = (state + 0xe5939839) >>> 0;
      const n = ((rotl(e, 11) ^ e) + 0x2965c351) >>> 0;
      return [e, (Math.imul(n ^ (n >>> 12), 0x228ce65) >>> 21) & 255];
    }
    case 4: {
      const e = (Math.imul(state, 0xaadad1e9) + 0xec5e86a1) >>> 0;
      return [e, rotl((e ^ (e >>> 13)) >>> 0, 32 - (e >>> 27)) & 255];
    }
    default: {
      const e = (state + 0xa645b893) >>> 0;
      const n = Math.imul(e, 0x6a077c9d);
      const o = Math.imul(n ^ (n >>> 16), 0xd6ea4269);
      return [e, (((o ^ (o >>> 12)) + (e >>> 7)) >>> 0) >>> 8 & 255];
    }
  }
}

function decodeTableBase64(str, table) {
  if (!str || str.length % 4 === 1) return null;
  const bytes = [];
  for (let i = 0; i < str.length; i += 4) {
    const chunk = str.slice(i, i + 4);
    let acc = 0;
    for (let j = 0; j < 4; j++) {
      const idx = j < chunk.length ? table.indexOf(chunk[j]) : 0;
      if (idx < 0) return null;
      acc = (acc << 6) | idx;
    }
    for (let j = 0; j < chunk.length - 1; j++) {
      bytes.push((acc >>> (16 - 8 * j)) & 255);
    }
  }
  return bytes;
}

function decryptToken(str, cfg = XPLAYER_CFG) {
  const raw = decodeTableBase64(str, cfg.table);
  if (!raw || raw.length <= 5) return null;
  const len = raw.length - 4;
  const seed =
    ((raw[len] |
      (raw[len + 1] << 8) |
      (raw[len + 2] << 16) |
      (raw[len + 3] << 24)) ^
      cfg.key) >>>
    0;
  const mode = cfg.order[(Math.imul(seed, 0xe8980ba3) >>> 16) % 6];
  const out = [];
  let state = (seed + cfg.key) >>> 0;
  for (let i = 0; i < len; i++) {
    const [nextState, mask] = prngStep(mode, state);
    state = nextState;
    out.push(raw[i] ^ mask);
  }
  const chars = out.slice(0, -1);
  const check =
    chars.reduce((acc, ch) => Math.imul(acc ^ ch, 0x7b18fb91), cfg.key) >>> 24;
  if (
    !chars.every((ch) => ch >= 32 && ch <= 126) ||
    check !== out[out.length - 1]
  ) {
    return null;
  }
  return String.fromCharCode(...chars);
}

function decryptSources(node, cfg = XPLAYER_CFG) {
  if (!node || typeof node !== "object") return node;
  const walk = (key, val) => {
    if (val && typeof val === "object") return decryptSources(val, cfg);
    if ((key === "url" || key === "fallback") && typeof val === "string") {
      const dec = decryptToken(val, cfg);
      return dec !== null ? dec : val;
    }
    return val;
  };
  if (Array.isArray(node)) return node.map((v, i) => walk(String(i), v));
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = walk(k, v);
  return out;
}

function decryptRevMap(token, cfg = XPLAYER_CFG) {
  if (typeof token !== "string") return null;
  const dec = decryptToken(token, cfg);
  if (!dec) return null;
  try {
    const parsed = JSON.parse(dec);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

function replaceSubdomain(url, subdomain) {
  if (!url || typeof url !== "string" || !subdomain || typeof subdomain !== "string") {
    return url;
  }
  const protoRelative = url.startsWith("//");
  try {
    const u = new URL(protoRelative ? `https:${url}` : url);
    const parts = u.hostname.split(".");
    if (parts.length < 2) return url;
    parts[0] = subdomain;
    u.hostname = parts.join(".");
    const res = u.toString();
    return protoRelative ? res.replace(/^https:/, "") : res;
  } catch {
    return url;
  }
}

function applyCdnRev(sources, revMap, path = []) {
  if (!sources || typeof sources !== "object" || !revMap || typeof revMap !== "object") {
    return sources;
  }
  const out = Array.isArray(sources) ? [] : {};
  for (const key of Object.keys(sources)) {
    const val = sources[key];
    const nextPath = [...path, key];
    if (val && typeof val === "object") {
      out[key] = applyCdnRev(val, revMap, nextPath);
      continue;
    }
    if ((key === "url" || key === "fallback") && typeof val === "string") {
      let revKey = null;
      const [section, codec, idx] = nextPath;
      if (section === "hls" && typeof codec === "string") {
        revKey = key === "url" ? `hls.${codec}` : `hls.${codec}.fallback`;
      } else if (section === "standard" && typeof codec === "string") {
        const quality =
          typeof sources.quality === "string" && sources.quality
            ? sources.quality
            : String(idx ?? "");
        if (quality) {
          revKey = `standard.${codec}.${quality}.${key === "url" ? "prime" : "fallback"}`;
        }
      }
      out[key] = revKey && revMap[revKey] ? replaceSubdomain(val, revMap[revKey]) : val;
      continue;
    }
    out[key] = val;
  }
  return out;
}

function extractInitials(html) {
  const match = String(html || "").match(/window\.initials\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!match) throw new Error("Failed to locate window.initials in page HTML");
  return JSON.parse(match[1]);
}

function parseQualityRank(quality) {
  const raw = String(quality || "").trim().toLowerCase();
  if (!raw) return 0;
  if (raw === "4k" || raw === "uhd") return 2160;
  if (raw === "fhd") return 1080;
  if (raw === "hd") return 720;
  const m = raw.match(/(\d{3,4})p\b/i) || raw.match(/^(\d{3,4})$/);
  return m ? Number(m[1]) : 0;
}

function normalizeQualityLabel(quality) {
  const raw = String(quality || "").trim().toLowerCase();
  if (!raw) return "";
  if (raw === "4k" || raw === "uhd") return "2160p";
  if (raw === "fhd") return "1080p";
  if (raw === "hd") return "720p";
  const m = raw.match(/^(\d{3,4})p?$/i);
  return m ? `${m[1]}p` : raw;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`;
}

function slugify(str) {
  return String(str || "")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/['"`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toAbsUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s, ORIGIN).toString();
  } catch {
    return null;
  }
}

function isXhamsterUrl(value) {
  if (typeof value !== "string") return false;
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && XHAMSTER_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

function parseXhamsterUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    return { kind: "unknown", url: null, slug: null, id: null, username: null };
  }

  if (isXhamsterUrl(raw)) {
    try {
      const u = new URL(raw);
      const parts = u.pathname.split("/").filter(Boolean);
      const first = (parts[0] || "").toLowerCase();
      const second = parts[1] || "";
      const third = parts[2] || "";

      if (first === "videos" || first === "movies") {
        const videoSlug = second || null;
        const hashMatch = videoSlug ? videoSlug.match(/(xh[a-zA-Z0-9]{4,12})$/) : null;
        return {
          kind: "video",
          url: raw,
          slug: videoSlug,
          id: hashMatch ? hashMatch[1] : videoSlug,
          username: null,
        };
      }

      if (first === "categories" || first === "tags") {
        const slug = second ? decodeURIComponent(second) : null;
        return {
          kind: slug ? "category" : "categories",
          url: raw,
          slug,
          id: null,
          username: null,
          isTag: first === "tags",
        };
      }

      if (first === "photos") {
        if (second.toLowerCase() === "gallery" && third) {
          const decoded = decodeURIComponent(third);
          const idMatch = decoded.match(/(\d{4,})$/);
          return {
            kind: "gallery",
            url: raw,
            slug: decoded,
            id: idMatch ? idMatch[1] : decoded,
            username: null,
          };
        }
        if (second.toLowerCase() === "search" && third) {
          return {
            kind: "board_search",
            url: raw,
            slug: decodeURIComponent(third),
            id: null,
            username: null,
          };
        }
        return { kind: "board_search", url: raw, slug: null, id: null, username: null };
      }

      if ((first === "creators" || first === "pornstars" || first === "users") && second) {
        const isProfiles = first === "users" && second.toLowerCase() === "profiles" && third;
        const slug = decodeURIComponent(isProfiles ? third : second);
        const tail = (isProfiles ? parts[3] : parts[2] || "").toLowerCase();
        if (tail === "photos") {
          return {
            kind: "user_boards",
            url: raw,
            slug,
            id: null,
            username: slug,
            profileType: first === "pornstars" ? "pornstar" : first === "creators" ? "creator" : "user",
          };
        }
        const kind = first === "creators" ? "creator" : first === "pornstars" ? "pornstar" : "user";
        return { kind, url: raw, slug, id: null, username: slug };
      }

      if (first === "channels" && second) {
        const slug = decodeURIComponent(second);
        return { kind: "channel", url: raw, slug, id: null, username: slug };
      }

      if (first === "search" && second) {
        return {
          kind: "search",
          url: raw,
          slug: decodeURIComponent(second),
          id: null,
          username: null,
        };
      }

      return { kind: "unknown", url: raw, slug: null, id: null, username: null };
    } catch {
      return { kind: "unknown", url: null, slug: null, id: null, username: null };
    }
  }

  if (/^xh[a-zA-Z0-9]{4,12}$/.test(raw)) {
    return {
      kind: "video",
      url: `${ORIGIN}/videos/${raw}`,
      slug: raw,
      id: raw,
      username: null,
    };
  }

  if (/^\d{5,}$/.test(raw)) {
    return {
      kind: "gallery",
      url: `${ORIGIN}/photos/gallery/${raw}`,
      slug: raw,
      id: raw,
      username: null,
    };
  }

  if (raw.startsWith("@") && raw.length > 1) {
    const username = raw.slice(1).trim();
    return {
      kind: "user",
      url: `${ORIGIN}/creators/${encodeURIComponent(slugify(username))}`,
      slug: slugify(username),
      id: null,
      username,
    };
  }

  return { kind: "unknown", url: null, slug: null, id: null, username: null };
}

function normalizeVideoThumb(v) {
  if (!v || typeof v !== "object") return null;
  const landing = v.landing && typeof v.landing === "object" ? v.landing : null;
  return {
    id: v.id ?? null,
    idHashSlug: v.idHashSlug ?? null,
    title: v.titleLocalized || v.title || null,
    url: toAbsUrl(v.pageURL || v.url),
    duration: v.duration ?? null,
    views: v.views ?? null,
    created: v.created ?? null,
    thumbURL: toAbsUrl(v.thumbURL),
    trailerURL: toAbsUrl(v.trailerURL),
    isHD: Boolean(v.isHD),
    isUHD: Boolean(v.isUHD),
    author: landing
      ? {
          type: landing.type || null,
          id: landing.id ?? null,
          name: landing.name || null,
          url: toAbsUrl(landing.link || landing.pageURL),
        }
      : null,
  };
}

function normalizeBoardItem(g) {
  if (!g || typeof g !== "object") return null;
  const id = g.galleryID ?? g.id ?? null;
  return {
    id,
    title: g.titleLocalized || g.title || null,
    url: toAbsUrl(g.pageURL || (id ? `/photos/gallery/${id}` : null)),
    cover: toAbsUrl(g.imageURL || g.thumbURL),
    thumbURL: toAbsUrl(g.thumbURL || g.previewThumbURL || g.imageURL),
    quantity: g.quantity ?? g.imgCount ?? null,
    views: g.views ?? null,
    rating: g.rateFull ?? g.rating ?? null,
    author: g.author
      ? {
          id: g.author.id ?? null,
          name: g.author.name || null,
          url: toAbsUrl(g.author.link || g.author.url),
          avatar: toAbsUrl(g.author.img || g.author.avatar),
        }
      : null,
  };
}

function sortStreams(list, { preferMp4 = false } = {}) {
  return [...list].sort((a, b) => {
    const rankDiff = parseQualityRank(b.quality) - parseQualityRank(a.quality);
    if (rankDiff !== 0) return rankDiff;
    if (preferMp4) {
      const mp4Diff = Number(b.type === "mp4") - Number(a.type === "mp4");
      if (mp4Diff !== 0) return mp4Diff;
    }
    return Number(b.codec === "h264") - Number(a.codec === "h264");
  });
}

function isRangeQualityToken(q) {
  const raw = String(q || "").trim().toLowerCase();
  return !raw || raw === "all" || raw === "auto" || raw === "best" || raw === "hd" || raw === "720p-1080p" || raw === "720-1080";
}

function parseHlsAttrList(str) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/gi;
  let m;
  while ((m = re.exec(String(str || ""))) !== null) {
    attrs[m[1].toUpperCase()] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function extractHeightFromVariant(variant) {
  if (variant?.resolution) {
    const m = String(variant.resolution).match(/^\d+x(\d+)$/i);
    if (m) return Number(m[1]);
  }
  const uriMatch = String(variant?.uri || "").match(/(?:^|[/._-])(\d{3,4})p(?:[/._-]|$)/i);
  if (uriMatch) return Number(uriMatch[1]);
  return 0;
}

function selectHlsVariant(variants, { quality = "1080p", minQuality = "720p", maxQuality = "1080p" } = {}) {
  if (!Array.isArray(variants) || !variants.length) return null;
  const enriched = variants.map((v) => ({
    ...v,
    height: v.height || extractHeightFromVariant(v),
  }));
  const targetRank = isRangeQualityToken(quality) ? 0 : parseQualityRank(quality);
  const minRank = parseQualityRank(minQuality) || 720;
  const maxRank = parseQualityRank(maxQuality) || 1080;

  if (targetRank > 0) {
    const exact = enriched
      .filter((v) => v.height === targetRank)
      .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    if (exact.length) return exact[0];
  }

  const inRange = enriched
    .filter((v) => v.height >= minRank && v.height <= maxRank)
    .sort((a, b) => b.height - a.height || (b.bandwidth || 0) - (a.bandwidth || 0));
  if (inRange.length) return inRange[0];

  return [...enriched].sort(
    (a, b) => b.height - a.height || (b.bandwidth || 0) - (a.bandwidth || 0)
  )[0];
}

async function resolveHlsPlaylist(
  masterUrl,
  {
    quality = "1080p",
    minQuality = "720p",
    maxQuality = "1080p",
    referer = `${ORIGIN}/`,
    includeSegments = false,
    timeoutMs = 20_000,
  } = {}
) {
  const cleanMaster = toAbsUrl(masterUrl);
  if (!cleanMaster) throw new Error("HLS master playlist URL is required");

  const reqHeaders = { "User-Agent": DEFAULT_UA, Referer: referer };
  const masterRes = await fetch(cleanMaster, {
    headers: reqHeaders,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!masterRes.ok) {
    throw new Error(`HLS master playlist responded HTTP ${masterRes.status}`);
  }
  const masterText = await masterRes.text();
  const resolvedMasterUrl = masterRes.url || cleanMaster;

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
      const uri = new URL(nextUri, resolvedMasterUrl).toString();
      const resAttr = attrs.RESOLUTION || null;
      variants.push({
        uri,
        bandwidth: attrs.BANDWIDTH ? Number(attrs.BANDWIDTH) : null,
        resolution: resAttr,
        height: extractHeightFromVariant({ resolution: resAttr, uri }),
        frameRate: attrs["FRAME-RATE"] ? Number(attrs["FRAME-RATE"]) : null,
        codecs: attrs.CODECS || null,
      });
    }
  }

  let playlistUrl = resolvedMasterUrl;
  let mediaText = masterText;
  let selectedVariant = null;

  if (variants.length > 0) {
    selectedVariant = selectHlsVariant(variants, { quality, minQuality, maxQuality });
    playlistUrl = selectedVariant.uri;

    const varRes = await fetch(playlistUrl, {
      headers: reqHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!varRes.ok) {
      throw new Error(`HLS variant playlist responded HTTP ${varRes.status}`);
    }
    mediaText = await varRes.text();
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

  const isFmp4 = Boolean(initUrl) || segmentExt === "m4s" || segmentExt === "mp4";
  const container = isFmp4 ? "mp4" : "ts";
  const mimeType = isFmp4 ? "video/mp4" : "video/mp2t";
  const height =
    selectedVariant?.height || extractHeightFromVariant({ uri: playlistUrl }) || parseQualityRank(quality) || 0;

  return {
    masterUrl: cleanMaster,
    playlistUrl,
    quality: height ? `${height}p` : normalizeQualityLabel(quality) || "auto",
    height,
    resolution: selectedVariant?.resolution || null,
    bandwidth: selectedVariant?.bandwidth || null,
    container,
    mimeType,
    initUrl,
    encrypted,
    durationSeconds: Number(totalDurationSeconds.toFixed(2)),
    segmentCount: segments.length,
    ...(includeSegments ? { segments } : {}),
  };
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
        // Ignore cancellation errors.
      }
      throw new Error(`Download exceeds maxBytes limit (${currentTotal + readBytes} > ${maxBytes})`);
    }
    parts.push(chunk);
  }

  return Buffer.concat(parts, readBytes);
}

async function fetchInitials(url, { timeoutMs = 20_000, allow404 = false } = {}) {
  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (allow404 && res.status === 404) {
    return { status: 404, finalUrl: res.url || url, initials: null };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const html = await res.text();
  const initials = extractInitials(html);
  return { status: res.status, finalUrl: res.url || url, initials };
}

async function scrapeVideo(input, qualityOrOpts = "1080p") {
  const rawOpts =
    typeof qualityOrOpts === "object" && qualityOrOpts !== null
      ? qualityOrOpts
      : { quality: qualityOrOpts };
  const requestedQuality = rawOpts.quality === undefined ? "1080p" : rawOpts.quality;
  const minRank = parseQualityRank(rawOpts.minQuality || "720p") || 720;
  const maxRank = parseQualityRank(rawOpts.maxQuality || "1080p") || 1080;
  const timeoutMs = Number(rawOpts.timeoutMs) || 20_000;

  const parsed = parseXhamsterUrl(input);
  const videoUrl = parsed.kind === "video" && parsed.url ? parsed.url : String(input || "").trim();
  if (!/^https?:\/\//i.test(videoUrl)) {
    throw new Error(`Invalid xHamster video URL or slug: ${input}`);
  }

  const { initials } = await fetchInitials(videoUrl, { timeoutMs });

  const vm = initials.videoModel || {};
  const ve = initials.videoEntity || {};
  const rawSources = initials.xplayerSettings?.sources || {};
  const revMap = decryptRevMap(initials.xplayerRev);
  const allSources = applyCdnRev(decryptSources(rawSources), revMap);

  const mergedStandard = {};
  const mp4 = [];
  const m3u8 = [];
  const hls = [];
  const seenMp4 = new Set();
  const seenM3u8 = new Set();
  const seenHls = new Set();

  const pushMp4 = (entry) => {
    const abs = toAbsUrl(entry.url);
    if (!abs || seenMp4.has(abs)) return;
    seenMp4.add(abs);
    mp4.push({
      codec: entry.codec || "h264",
      quality: normalizeQualityLabel(entry.quality) || entry.quality || "auto",
      label: entry.label || entry.quality || null,
      type: "mp4",
      url: abs,
      ...(entry.fallback ? { fallback: toAbsUrl(entry.fallback) } : {}),
      ...(entry.sizeBytes ? { sizeBytes: entry.sizeBytes, size: formatBytes(entry.sizeBytes) } : {}),
    });
  };

  const pushM3u8 = (entry) => {
    const abs = toAbsUrl(entry.url);
    if (!abs || seenM3u8.has(abs)) return;
    seenM3u8.add(abs);
    m3u8.push({
      codec: entry.codec || "h264",
      quality: normalizeQualityLabel(entry.quality) || entry.quality || "auto",
      label: entry.label || entry.quality || null,
      type: "hls",
      url: abs,
      ...(entry.fallback ? { fallback: toAbsUrl(entry.fallback) } : {}),
    });
  };

  const pushStandardItem = (codec, item) => {
    if (!mergedStandard[codec]) mergedStandard[codec] = [];
    mergedStandard[codec].push(item);
  };

  for (const [codec, items] of Object.entries(allSources.standard || {})) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      pushStandardItem(codec, item);
      for (const candidate of [item.url, item.fallback]) {
        if (!candidate) continue;
        const clean = candidate.split(/[?#]/)[0].toLowerCase();
        const alt = candidate === item.url ? item.fallback || null : null;
        if (clean.endsWith(".mp4")) {
          pushMp4({ codec, quality: item.quality, label: item.label, url: candidate, fallback: alt });
        } else if (clean.endsWith(".m3u8")) {
          pushM3u8({ codec, quality: item.quality, label: item.label, url: candidate, fallback: alt });
        }
      }
    }
  }

  for (const [codec, entry] of Object.entries(allSources.hls || {})) {
    if (!entry || typeof entry !== "object") continue;
    const url = toAbsUrl(entry.url);
    const fallback = toAbsUrl(entry.fallback);
    if (url && !seenHls.has(url)) {
      seenHls.add(url);
      hls.push({ codec, quality: "auto", type: "hls", masterUrl: url, url, fallback });
    }
    if (url && url.split(/[?#]/)[0].toLowerCase().endsWith(".m3u8")) {
      pushM3u8({ codec, quality: "auto", label: "HLS", url, fallback });
    }
  }

  // Merge downloadDropdownComponent.sources.mp4 (works even when xplayerSettings is hidden behind AV wall)
  const ddSources = initials.downloadDropdownComponent?.sources || {};
  const ddMp4 = ddSources.mp4 && typeof ddSources.mp4 === "object" ? ddSources.mp4 : {};
  const ddMeta = ddSources.download && typeof ddSources.download === "object" ? ddSources.download : {};
  for (const [qKey, rawUrl] of Object.entries(ddMp4)) {
    const abs = toAbsUrl(rawUrl);
    if (!abs) continue;
    const qLabel = normalizeQualityLabel(qKey);
    const sizeRaw = Number(ddMeta[qKey]?.size || 0);
    const sizeBytes = Number.isFinite(sizeRaw) && sizeRaw > 0 ? Math.round(sizeRaw) : 0;
    const existsInStd = (mergedStandard.h264 || []).some(
      (s) => toAbsUrl(s.url) === abs || toAbsUrl(s.fallback) === abs
    );
    if (!existsInStd) {
      pushStandardItem("h264", {
        quality: qLabel,
        label: qLabel,
        url: abs,
        ...(sizeBytes ? { sizeBytes, size: formatBytes(sizeBytes) } : {}),
      });
    }
    pushMp4({ codec: "h264", quality: qLabel, label: qLabel, url: abs, sizeBytes });
  }

  const sortedMp4 = sortStreams(mp4);
  const sortedM3u8 = sortStreams(m3u8);
  const qualitySet = new Map();
  for (const item of [...sortedMp4, ...sortedM3u8]) {
    const q = String(item.quality || "").trim();
    if (!q || q.toLowerCase() === "auto") continue;
    qualitySet.set(q.toLowerCase(), q);
  }
  const availableQualities = [...qualitySet.values()].sort(
    (a, b) => parseQualityRank(b) - parseQualityRank(a)
  );

  const hdStreams = sortStreams(
    [...sortedMp4, ...sortedM3u8].filter((item) => {
      const rank = parseQualityRank(item.quality);
      return rank >= minRank && rank <= maxRank;
    }),
    { preferMp4: true }
  );

  const isRange = isRangeQualityToken(requestedQuality);
  const targetRank = isRange ? 0 : parseQualityRank(requestedQuality);

  const filteredSources = {};
  for (const [codec, items] of Object.entries(mergedStandard)) {
    const kept =
      !requestedQuality || isRange
        ? items
        : items.filter((it) => parseQualityRank(it.quality) === targetRank || it.quality === requestedQuality);
    if (kept.length) filteredSources[codec] = kept;
  }

  let bestStream = null;
  if (!isRange && targetRank > 0) {
    bestStream =
      sortedMp4.find((e) => parseQualityRank(e.quality) === targetRank) ||
      sortedM3u8.find((e) => parseQualityRank(e.quality) === targetRank) ||
      hdStreams[0] ||
      sortStreams([...sortedMp4, ...sortedM3u8].filter((e) => parseQualityRank(e.quality) > 0), { preferMp4: true })[0] ||
      hls[0] ||
      null;
  } else {
    bestStream =
      hdStreams[0] ||
      sortStreams([...sortedMp4, ...sortedM3u8].filter((e) => parseQualityRank(e.quality) > 0), { preferMp4: true })[0] ||
      hls[0] ||
      null;
  }

  const returnMp4 =
    !requestedQuality || isRange
      ? sortedMp4
      : sortedMp4.filter((e) => parseQualityRank(e.quality) === targetRank);
  const returnM3u8 =
    !requestedQuality || isRange
      ? sortedM3u8
      : sortedM3u8.filter((e) => parseQualityRank(e.quality) === targetRank);

  return {
    id: vm.id ?? ve.id ?? null,
    idHashSlug: vm.idHashSlug ?? null,
    url: vm.pageURL || videoUrl,
    title: vm.titleLocalized || vm.title || ve.title || null,
    description: vm.description || ve.description || null,
    duration: vm.duration ?? ve.duration ?? null,
    views: vm.views ?? ve.views ?? null,
    rating: vm.rating?.value ?? null,
    created: vm.created ?? null,
    dateAgo: ve.dateAgo ?? null,
    resolution: vm.resolution ?? null,
    thumbURL: vm.thumbURL ?? null,
    previewThumbURL: vm.previewThumbURL ?? null,
    spriteURL: vm.spriteURL ?? null,
    trailerURL: vm.trailerURL ?? null,
    author: vm.author
      ? {
          id: vm.author.id,
          name: vm.author.name,
          url: vm.author.pageURL,
        }
      : null,
    tags: (initials.videoTagsComponent?.tags || []).map((t) => ({
      name: t.name,
      slug: t.slug,
      url: t.url,
      type: t.isPornstar
        ? "pornstar"
        : t.isCreator
          ? "creator"
          : t.isCategory
            ? "category"
            : t.isChannel
              ? "channel"
              : "tag",
    })),
    quality: requestedQuality,
    availableQualities,
    hdStreams,
    hls,
    ageRestricted: Boolean(initials.avPlaceholderComponent),
    download: bestStream
      ? {
          quality: bestStream.quality,
          type: bestStream.type || (bestStream.url?.split(/[?#]/)[0].toLowerCase().endsWith(".mp4") ? "mp4" : "hls"),
          url: bestStream.url,
          fallback: bestStream.fallback || null,
          ...(bestStream.sizeBytes ? { sizeBytes: bestStream.sizeBytes, size: bestStream.size } : {}),
        }
      : null,
    sources: filteredSources,
    mp4: returnMp4,
    m3u8: returnM3u8,
    downloadHeaders: { ...DOWNLOAD_HEADERS },
  };
}

async function downloadVideoBuffer(
  input,
  {
    quality = "1080p",
    minQuality = "720p",
    maxQuality = "1080p",
    maxBytes = 1024 * 1024 * 1024,
    concurrency = 4,
    timeoutMs = 180_000,
  } = {}
) {
  const video =
    typeof input === "string"
      ? await scrapeVideo(input, { quality: null, minQuality, maxQuality, timeoutMs: Math.min(timeoutMs, 30_000) })
      : input;

  if (!video || typeof video !== "object") {
    throw new Error("Valid xHamster video URL, slug, or scrapeVideo() result is required");
  }

  const dlHeaders = { ...DOWNLOAD_HEADERS, ...(video.downloadHeaders || {}) };
  const allMp4 = Array.isArray(video.mp4) ? video.mp4 : [];
  const allM3u8 = Array.isArray(video.m3u8) ? video.m3u8 : [];
  const allMasterHls = Array.isArray(video.hls) ? video.hls : [];
  const targetRank = isRangeQualityToken(quality) ? 0 : parseQualityRank(quality);
  const minRank = parseQualityRank(minQuality) || 720;
  const maxRank = parseQualityRank(maxQuality) || 1080;

  const candidates = [];
  const seenKey = new Set();
  const addCandidate = (item) => {
    if (!item || !item.url) return;
    const key = `${item.type || "mp4"}:${item.url}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    candidates.push(item);
  };

  if (targetRank > 0) {
    for (const s of sortStreams(allMp4.filter((x) => parseQualityRank(x.quality) === targetRank))) {
      addCandidate({ ...s, type: "mp4" });
    }
    for (const s of sortStreams(allM3u8.filter((x) => parseQualityRank(x.quality) === targetRank))) {
      addCandidate({ ...s, type: "hls" });
    }
  }

  const inRange = sortStreams(
    [
      ...allMp4.map((x) => ({ ...x, type: "mp4" })),
      ...allM3u8.map((x) => ({ ...x, type: "hls" })),
    ].filter((x) => {
      const r = parseQualityRank(x.quality);
      return r >= minRank && r <= maxRank;
    }),
    { preferMp4: true }
  );
  for (const s of inRange) addCandidate(s);

  for (const h of allMasterHls) {
    addCandidate({ ...h, type: "hls", url: h.masterUrl || h.url });
  }

  const remaining = sortStreams(
    [
      ...allMp4.map((x) => ({ ...x, type: "mp4" })),
      ...allM3u8.map((x) => ({ ...x, type: "hls" })),
    ],
    { preferMp4: true }
  );
  for (const s of remaining) addCandidate(s);

  if (!candidates.length) {
    if (video.ageRestricted) {
      throw new Error(
        "No downloadable streams found (xHamster age-verification wall hid player streams for this IP)"
      );
    }
    throw new Error(`No downloadable stream found for ${video.url || video.id || "video"}`);
  }

  let lastErr = null;
  for (const cand of candidates) {
    const urlsToTry = [cand.url, cand.fallback].filter(Boolean);
    for (const attemptUrl of urlsToTry) {
      try {
        const isHls =
          cand.type === "hls" || attemptUrl.split(/[?#]/)[0].toLowerCase().endsWith(".m3u8");
        if (!isHls) {
          const res = await fetch(attemptUrl, {
            headers: dlHeaders,
            redirect: "follow",
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) throw new Error(`MP4 download responded HTTP ${res.status}`);
          const buffer = await readResponseBytesBounded(res, maxBytes, 0);
          if (!buffer.length) throw new Error("Downloaded MP4 is empty");
          return {
            id: video.id ?? null,
            idHashSlug: video.idHashSlug ?? null,
            title: video.title || null,
            url: video.url || null,
            duration: video.duration ?? null,
            quality: cand.quality || normalizeQualityLabel(quality) || null,
            type: "mp4",
            container: "mp4",
            mimetype: "video/mp4",
            downloadUrl: attemptUrl,
            bytes: buffer.length,
            size: formatBytes(buffer.length),
            segmentCount: 1,
            buffer,
          };
        }

        const hlsInfo = await resolveHlsPlaylist(attemptUrl, {
          quality,
          minQuality,
          maxQuality,
          referer: dlHeaders.Referer || `${ORIGIN}/`,
          includeSegments: true,
          timeoutMs,
        });
        if (hlsInfo.encrypted) {
          throw new Error("HLS stream is encrypted and cannot be downloaded directly");
        }
        if (!Array.isArray(hlsInfo.segments) || !hlsInfo.segments.length) {
          throw new Error("HLS playlist contains no downloadable segments");
        }

        const segUrls = [...(hlsInfo.initUrl ? [hlsInfo.initUrl] : []), ...hlsInfo.segments];
        const orderedChunks = new Array(segUrls.length);
        const batchSize = Math.max(1, Math.min(8, Number(concurrency) || 4));
        let totalBytes = 0;

        for (let start = 0; start < segUrls.length; start += batchSize) {
          const sliceEnd = Math.min(segUrls.length, start + batchSize);
          const batch = [];
          for (let i = start; i < sliceEnd; i++) {
            batch.push(
              (async () => {
                const res = await fetch(segUrls[i], {
                  headers: dlHeaders,
                  redirect: "follow",
                  signal: AbortSignal.timeout(timeoutMs),
                });
                if (!res.ok) throw new Error(`HLS segment ${i} responded HTTP ${res.status}`);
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
        return {
          id: video.id ?? null,
          idHashSlug: video.idHashSlug ?? null,
          title: video.title || null,
          url: video.url || null,
          duration: video.duration ?? null,
          quality: hlsInfo.quality || cand.quality || null,
          type: "hls",
          container: hlsInfo.container,
          mimetype: hlsInfo.mimeType,
          downloadUrl: hlsInfo.playlistUrl,
          bytes: buffer.length,
          size: formatBytes(buffer.length),
          segmentCount: hlsInfo.segments.length,
          buffer,
        };
      } catch (err) {
        lastErr = err;
        if (/maxBytes/i.test(err?.message || "")) throw err;
      }
    }
  }

  throw lastErr || new Error("Failed to download xHamster video");
}

async function searchVideos(query, pageOrOpts = 1) {
  const opts =
    typeof pageOrOpts === "object" && pageOrOpts !== null
      ? pageOrOpts
      : { page: Number(pageOrOpts) || 1 };
  const q = String(query || "").trim();
  if (!q) throw new Error("Search query is required");

  const page = Math.max(1, Number(opts.page) || 1);
  const sort = String(opts.sort || "relevance").trim().toLowerCase();
  const qualityRaw = opts.quality ? normalizeQualityLabel(opts.quality) : null;
  const quality = qualityRaw && VALID_QUALITIES.has(qualityRaw) ? qualityRaw : null;
  const orientationRaw = opts.orientation ? String(opts.orientation).trim().toLowerCase() : null;
  const orientation = orientationRaw && VALID_ORIENTATIONS.has(orientationRaw) ? orientationRaw : null;
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const timeoutMs = Number(opts.timeoutMs) || 20_000;

  const params = new URLSearchParams();
  if (page > 1) params.set("page", String(page));
  if (VALID_SEARCH_SORTS.has(sort)) params.set("sort", sort);
  if (quality) params.set("quality", quality);
  if (orientation) params.set("orientation", orientation);

  const qs = params.toString();
  const url = `${ORIGIN}/search/${encodeURIComponent(q)}${qs ? `?${qs}` : ""}`;
  const { initials } = await fetchInitials(url, { timeoutMs });

  const items =
    initials.searchResult?.videoThumbProps ||
    initials.layoutPage?.videoListProps?.videoThumbProps ||
    [];
  const results = items.map(normalizeVideoThumb).filter(Boolean).slice(0, limit);

  return {
    query: q,
    page: initials.page ?? page,
    totalPages: initials.pagination?.maxPages ?? initials.entity?.paging?.maxPages ?? null,
    total: initials.entity?.total ?? null,
    sort,
    quality,
    count: results.length,
    results,
  };
}

async function getCategories({ filter = "", limit = 100, timeoutMs = 20_000 } = {}) {
  const { initials } = await fetchInitials(`${ORIGIN}/categories`, { timeoutMs });
  const lp = initials.layoutPage || {};

  const normalizeCat = (item, isTrending = false) => {
    if (!item || typeof item !== "object") return null;
    const url = toAbsUrl(item.url);
    const parsed = url ? parseXhamsterUrl(url) : null;
    const slug = parsed?.slug || slugify(item.name);
    if (!slug) return null;
    return {
      id: item.id ?? null,
      name: item.name || slug,
      slug,
      url: url || `${ORIGIN}/categories/${encodeURIComponent(slug)}`,
      thumb: toAbsUrl(item.thumb || item.thumbURL),
      hint: item.hint || null,
      isTag: Boolean(item.isTag || parsed?.isTag),
      ...(isTrending ? { trending: true } : {}),
    };
  };

  const trending = (lp.popular?.trending?.items || [])
    .map((item) => normalizeCat(item, true))
    .filter(Boolean);

  const allMap = new Map();
  for (const t of trending) allMap.set(t.slug.toLowerCase(), t);

  const listObj = lp.body?.list && typeof lp.body.list === "object" ? lp.body.list : {};
  for (const group of Object.values(listObj)) {
    if (!Array.isArray(group)) continue;
    for (const raw of group) {
      const item = normalizeCat(raw, false);
      if (!item) continue;
      const key = item.slug.toLowerCase();
      if (!allMap.has(key)) allMap.set(key, item);
    }
  }

  const filterLower = String(filter || "").trim().toLowerCase();
  const filtered = [...allMap.values()].filter((c) => {
    if (!filterLower) return true;
    return c.name.toLowerCase().includes(filterLower) || c.slug.toLowerCase().includes(filterLower);
  });

  const limitNum = Math.max(1, Math.min(500, Number(limit) || 100));
  return {
    total: filtered.length,
    trending,
    categories: filtered.slice(0, limitNum),
  };
}

async function searchByCategory(category, pageOrOpts = {}) {
  const opts =
    typeof pageOrOpts === "object" && pageOrOpts !== null
      ? pageOrOpts
      : { page: Number(pageOrOpts) || 1 };
  const raw = String(category || "").trim();
  if (!raw) throw new Error("Category name, slug, or URL is required");

  const parsed = isXhamsterUrl(raw) ? parseXhamsterUrl(raw) : null;
  const baseSection = parsed?.isTag ? "tags" : "categories";
  const slug = parsed?.slug ? parsed.slug.toLowerCase() : slugify(raw);
  if (!slug) throw new Error(`Invalid category: ${category}`);

  const page = Math.max(1, Number(opts.page) || 1);
  const sort = String(opts.sort || "trending").trim().toLowerCase();
  const hd = Boolean(opts.hd);
  const qualityRaw = opts.quality ? normalizeQualityLabel(opts.quality) : null;
  const quality = qualityRaw && VALID_QUALITIES.has(qualityRaw) ? qualityRaw : null;
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const timeoutMs = Number(opts.timeoutMs) || 20_000;

  let path = `/${baseSection}/${encodeURIComponent(slug)}`;
  if (sort === "newest" || sort === "added") path += "/newest";
  else if (sort === "best" || sort === "rated" || sort === "top") path += "/best";
  else if (hd) path += "/hd";
  if (page > 1) path += `/${page}`;

  const url = `${ORIGIN}${path}${quality ? `?quality=${encodeURIComponent(quality)}` : ""}`;
  const { finalUrl, initials } = await fetchInitials(url, { timeoutMs });

  const pcc = initials.pagesCategoryComponent || {};
  const items =
    pcc.trendingVideoListProps?.videoThumbProps ||
    initials.layoutPage?.videoListProps?.videoThumbProps ||
    initials.trendingVideoSectionComponent?.videoListProps?.videoThumbProps ||
    [];
  const results = items.map(normalizeVideoThumb).filter(Boolean).slice(0, limit);

  return {
    category: slug,
    title: pcc.categoryInfoProps?.pageTitle || slug,
    url: finalUrl || url,
    sort,
    quality,
    page: pcc.paginationProps?.currentPageNumber ?? initials.page ?? page,
    totalPages: pcc.paginationProps?.lastPageNumber ?? null,
    count: results.length,
    results,
  };
}

function parseCreatorOrPornstarProfile(initials, finalUrl, slug, { limit = 20 } = {}) {
  const info = initials.infoComponent || {};
  const top = info.pornstarTop || {};
  const userModel = info.displayUserModel || {};
  const sub = info.subscribeButtonsProps?.subscribeButtonProps || {};
  const aboutComp = info.aboutMeComponent || {};
  const chInfo = initials.channelInfo || {};
  const type =
    chInfo.personType === "pornstar" || /\/pornstars\//i.test(finalUrl)
      ? "pornstar"
      : "creator";

  const mainVideos = (
    initials.trendingVideoSectionComponent?.videoListProps?.videoThumbProps ||
    initials.layoutPage?.videoListProps?.videoThumbProps ||
    []
  )
    .map(normalizeVideoThumb)
    .filter(Boolean)
    .slice(0, limit);

  const newestVideos = (initials.newestVideoSectionComponent?.videoListProps?.videoThumbProps || [])
    .map(normalizeVideoThumb)
    .filter(Boolean)
    .slice(0, limit);

  const shorts = (initials.momentsListComponent?.videoThumbProps || [])
    .map(normalizeVideoThumb)
    .filter(Boolean)
    .slice(0, limit);

  const boards = (initials.userGalleriesCollection || initials.galleriesComponent?.galleries || [])
    .map(normalizeBoardItem)
    .filter(Boolean)
    .slice(0, limit);

  return {
    type,
    id: chInfo.id ?? sub.id ?? null,
    name: top.name || userModel.displayName || userModel.name || slug,
    username: userModel.name || slug,
    slug: chInfo.slug || slug,
    url: finalUrl,
    userUrl: toAbsUrl(userModel.pageURL || info.urls?.pornstarUrl),
    avatar: toAbsUrl(top.thumbUrl || userModel.thumbURL),
    verified: Boolean(userModel.verified || userModel.awards?.hasIdentityVerification),
    country: top.translatedCountryName || top.country || userModel.personalInfo?.geo?.countryName || null,
    rank: top.rating ?? null,
    subscribers: sub.subscribers ?? null,
    videoCount: top.videoCount ?? null,
    viewsCount: top.viewsCount ?? null,
    galleriesCount:
      initials.uiTabSetComponent?.items?.find((t) => /photos/i.test(t?.link?.link || ""))?.counter ??
      (boards.length || 0),
    momentsCount:
      initials.uiTabSetComponent?.items?.find((t) => /shorts/i.test(t?.link?.link || ""))?.counter ??
      (shorts.length || 0),
    about: userModel.about || null,
    personalInfo: Array.isArray(aboutComp.personalInfoList)
      ? aboutComp.personalInfoList.map((p) => ({ label: p.label, value: p.value }))
      : [],
    socials: Array.isArray(info.socials)
      ? info.socials.map((s) => ({ name: s.name, label: s.hint || s.name, url: s.url }))
      : [],
    website: userModel.personalInfo?.website?.displayURL || null,
    page: initials.paginationComponent?.currentPageNumber ?? initials.page ?? 1,
    totalPages: initials.paginationComponent?.lastPageNumber ?? null,
    videos: mainVideos,
    newestVideos,
    shorts,
    boards,
  };
}

function parseChannelProfile(initials, finalUrl, slug, { limit = 20 } = {}) {
  const lp = initials.layoutPage || {};
  const cli = lp.channelLandingInfoProps || {};
  const sc = cli.sponsorChannel || {};
  const sub = cli.subscribeButtonsProps?.subscribeButtonProps || {};
  const chInfo = initials.channelInfo || {};
  const videos = (lp.videoListProps?.videoThumbProps || [])
    .map(normalizeVideoThumb)
    .filter(Boolean)
    .slice(0, limit);
  const relatedChannels = (lp.linkingHorizontalProps?.relatedSponsoredCategories || [])
    .map((c) => ({
      id: c.id ?? null,
      name: c.name || null,
      url: toAbsUrl(c.url),
      rating: c.rating ?? null,
    }))
    .slice(0, 15);

  return {
    type: "channel",
    kind: "channel",
    id: chInfo.id ?? sub.id ?? null,
    name: sc.channelName || slug,
    username: slug,
    slug: chInfo.slug || slug,
    url: finalUrl,
    avatar: toAbsUrl(sc.siteLogoURL),
    banner: toAbsUrl(sc.thumbURL),
    subscribers: sub.subscribers ?? null,
    videoCount: sc.videoCount ?? null,
    viewsCount: sc.viewsCount ?? null,
    rank: sc.rating ?? null,
    page: lp.paginationProps?.currentPageNumber ?? initials.page ?? 1,
    totalPages: lp.paginationProps?.lastPageNumber ?? null,
    videos,
    relatedChannels,
    boards: [],
  };
}

async function stalkUser(
  input,
  { page = 1, sort = "best", limit = 20, includeBoards = true, timeoutMs = 20_000 } = {}
) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Username or profile URL is required");

  const parsed = parseXhamsterUrl(raw);
  const slug = parsed.slug ? slugify(parsed.slug) : slugify(raw);
  if (!slug) throw new Error(`Invalid username or profile URL: ${input}`);

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Math.min(100, Number(limit) || 20));
  const sortSuffix = String(sort || "best").toLowerCase() === "newest" ? "/newest" : "";
  const pageSuffix = pageNum > 1 ? `/${pageNum}` : "";

  const candidates = [];
  if (isXhamsterUrl(raw)) {
    const cleanBase = raw.split(/[?#]/)[0].replace(/\/+$/, "").replace(/\/photos$/i, "");
    if (parsed.kind === "channel") {
      candidates.push({ url: `${cleanBase}${sortSuffix}${pageSuffix}`, kind: "channel" });
    } else if (parsed.kind === "creator" || parsed.kind === "pornstar") {
      candidates.push({ url: `${cleanBase}${sortSuffix}${pageSuffix}`, kind: "person" });
    } else {
      candidates.push({ url: cleanBase, kind: "user" });
    }
  } else {
    candidates.push({ url: `${ORIGIN}/creators/${encodeURIComponent(slug)}${sortSuffix}${pageSuffix}`, kind: "person" });
    candidates.push({ url: `${ORIGIN}/channels/${encodeURIComponent(slug)}${sortSuffix}${pageSuffix}`, kind: "channel" });
    candidates.push({ url: `${ORIGIN}/users/${encodeURIComponent(slug)}`, kind: "user" });
  }

  for (const cand of candidates) {
    const res = await fetchInitials(cand.url, { timeoutMs, allow404: true });
    if (res.status === 404 || !res.initials) continue;

    if (res.initials.infoComponent) {
      const profile = parseCreatorOrPornstarProfile(res.initials, res.finalUrl, slug, { limit: limitNum });
      if (includeBoards && !profile.boards.length && profile.galleriesCount > 0) {
        try {
          const base = res.finalUrl.split(/[?#]/)[0].replace(/\/(?:newest|best|\d+)$/i, "").replace(/\/+$/, "");
          const photosRes = await fetchInitials(`${base}/photos`, { timeoutMs, allow404: true });
          const rawBoards =
            photosRes.initials?.userGalleriesCollection ||
            photosRes.initials?.galleriesComponent?.galleries ||
            [];
          profile.boards = rawBoards.map(normalizeBoardItem).filter(Boolean).slice(0, limitNum);
        } catch {
          // Non-fatal: keep profile without boards.
        }
      }
      return profile;
    }

    if (res.initials.layoutPage?.channelLandingInfoProps) {
      return parseChannelProfile(res.initials, res.finalUrl, slug, { limit: limitNum });
    }

    if (cand.kind === "user" || res.initials.layoutPage?.pageType === "profile") {
      const lp = res.initials.layoutPage || {};
      const userObj = lp.userModel || lp.profile || {};
      const videos = (lp.videoListProps?.videoThumbProps || []).map(normalizeVideoThumb).filter(Boolean).slice(0, limitNum);
      return {
        type: "user",
        id: userObj.id ?? null,
        name: userObj.displayName || userObj.name || raw.replace(/^@+/, ""),
        username: userObj.name || slug,
        slug,
        url: res.finalUrl,
        avatar: toAbsUrl(userObj.thumbURL),
        ageRestricted: !Object.keys(userObj).length && !videos.length,
        videos,
        boards: [],
      };
    }
  }

  throw new Error(`xHamster profile not found: ${input}`);
}

async function searchBoards(query, pageOrOpts = 1) {
  const opts =
    typeof pageOrOpts === "object" && pageOrOpts !== null
      ? pageOrOpts
      : { page: Number(pageOrOpts) || 1 };
  const q = String(query || "").trim();
  if (!q) throw new Error("Board search query is required");

  const page = Math.max(1, Number(opts.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const timeoutMs = Number(opts.timeoutMs) || 20_000;

  const url = `${ORIGIN}/photos/search/${encodeURIComponent(q)}${page > 1 ? `?page=${page}` : ""}`;
  const { finalUrl, initials } = await fetchInitials(url, { timeoutMs });

  const comp = initials.searchResultsPhotoComponent || {};
  const list = Array.isArray(comp.list) ? comp.list : [];
  const boards = list.map(normalizeBoardItem).filter(Boolean).slice(0, limit);

  return {
    kind: "board_search",
    query: q,
    url: finalUrl,
    page: comp.pagination?.active ?? initials.entity?.paging?.active ?? page,
    totalPages: comp.pagination?.maxPages ?? initials.entity?.paging?.maxPages ?? null,
    total: initials.entity?.total ?? null,
    count: boards.length,
    boards,
  };
}

async function getBoard(
  input,
  { page = 1, sort = "best", limit = 30, timeoutMs = 20_000 } = {}
) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Board URL, gallery ID, username, or query is required");

  const parsed = parseXhamsterUrl(raw);
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Math.min(100, Number(limit) || 30));

  // 1. Photo gallery URL or numeric ID
  if (parsed.kind === "gallery" && parsed.id) {
    const url = `${ORIGIN}/photos/gallery/${encodeURIComponent(parsed.id)}${pageNum > 1 ? `/${pageNum}` : ""}`;
    const { finalUrl, initials } = await fetchInitials(url, { timeoutMs });
    const gp = initials.galleryPage || {};
    const info = gp.infoProps || {};
    const author = info.authorInfoProps || {};
    const rawItems = Array.isArray(gp.photoItems) ? gp.photoItems : [];
    const photos = rawItems
      .map((p) => ({
        id: p.id ?? null,
        url: toAbsUrl(p.link || p.pageURL),
        image: toAbsUrl(p.imageURL || p.imgSrc),
        thumb: toAbsUrl(p.imgSrc || p.thumbURL),
        width: p.originWidth ?? p.width ?? null,
        height: p.originHeight ?? p.height ?? null,
        alt: p.alt || p.title || null,
        commentsCount: p.commentsCount ?? null,
        isBlurred: Boolean(p.isBlurredMedia || p.isBlurred),
      }))
      .slice(0, limitNum);

    return {
      kind: "gallery",
      id: gp.id ?? parsed.id,
      title: gp.breadCrumbsProps?.items?.slice(-1)?.[0]?.text || info.title || `Gallery ${parsed.id}`,
      url: finalUrl,
      author: author.authorName
        ? { name: author.authorName, url: toAbsUrl(author.authorLink) }
        : null,
      views: info.viewsInfoProps?.views ?? null,
      photosCount: gp.photosCount ?? photos.length,
      page: gp.paginationProps?.currentPageNumber ?? pageNum,
      totalPages: gp.paginationProps?.lastPageNumber ?? 1,
      tags: Array.isArray(info.categoriesTags)
        ? info.categoriesTags.map((t) => ({ name: t.label, url: toAbsUrl(t.href) }))
        : [],
      ageRestricted: Boolean(gp.avPlaceholderProps),
      count: photos.length,
      photos,
    };
  }

  // 2. Category / tag URL
  if (parsed.kind === "category" && parsed.slug) {
    const cat = await searchByCategory(raw, { page: pageNum, sort, limit: limitNum, timeoutMs });
    return { kind: "category", ...cat };
  }

  // 3. Explicit board search URL
  if (parsed.kind === "board_search" && parsed.slug) {
    return searchBoards(parsed.slug, { page: pageNum, limit: limitNum, timeoutMs });
  }

  // 4. Explicit creator/pornstar/user photos URL or channel URL
  if (parsed.kind === "user_boards" || parsed.kind === "creator" || parsed.kind === "pornstar") {
    const base =
      parsed.profileType === "pornstar" || parsed.kind === "pornstar"
        ? `${ORIGIN}/pornstars/${encodeURIComponent(parsed.slug)}/photos`
        : `${ORIGIN}/creators/${encodeURIComponent(parsed.slug)}/photos`;
    const url = `${base}${pageNum > 1 ? `/${pageNum}` : ""}`;
    const res = await fetchInitials(url, { timeoutMs, allow404: true });
    if (res.status !== 404 && res.initials) {
      const info = res.initials.infoComponent || {};
      const top = info.pornstarTop || {};
      const rawBoards =
        res.initials.userGalleriesCollection || res.initials.galleriesComponent?.galleries || [];
      const boards = rawBoards.map(normalizeBoardItem).filter(Boolean).slice(0, limitNum);
      return {
        kind: "user_boards",
        name: top.name || info.displayUserModel?.name || parsed.slug,
        username: info.displayUserModel?.name || parsed.slug,
        url: res.finalUrl,
        page: res.initials.pagination?.active ?? res.initials.page ?? pageNum,
        totalPages: res.initials.pagination?.maxPages ?? null,
        total: boards.length,
        boards,
      };
    }
  }

  if (parsed.kind === "channel" && parsed.slug) {
    const sortSuffix = String(sort || "best").toLowerCase() === "newest" ? "/newest" : "";
    const pageSuffix = pageNum > 1 ? `/${pageNum}` : "";
    const url = `${ORIGIN}/channels/${encodeURIComponent(parsed.slug)}${sortSuffix}${pageSuffix}`;
    const { finalUrl, initials } = await fetchInitials(url, { timeoutMs });
    return parseChannelProfile(initials, finalUrl, parsed.slug, { limit: limitNum });
  }

  // 5. Bare username / @username / slug fallback: creator photos -> channel -> board search
  const slug = slugify(raw);
  if (slug) {
    const photosUrl = `${ORIGIN}/creators/${encodeURIComponent(slug)}/photos${pageNum > 1 ? `/${pageNum}` : ""}`;
    const pRes = await fetchInitials(photosUrl, { timeoutMs, allow404: true });
    if (pRes.status !== 404 && pRes.initials?.infoComponent) {
      const info = pRes.initials.infoComponent || {};
      const top = info.pornstarTop || {};
      const rawBoards =
        pRes.initials.userGalleriesCollection || pRes.initials.galleriesComponent?.galleries || [];
      const boards = rawBoards.map(normalizeBoardItem).filter(Boolean).slice(0, limitNum);
      return {
        kind: "user_boards",
        name: top.name || info.displayUserModel?.name || slug,
        username: info.displayUserModel?.name || slug,
        url: pRes.finalUrl,
        page: pRes.initials.pagination?.active ?? pRes.initials.page ?? pageNum,
        totalPages: pRes.initials.pagination?.maxPages ?? null,
        total: boards.length,
        boards,
      };
    }

    const chUrl = `${ORIGIN}/channels/${encodeURIComponent(slug)}${pageNum > 1 ? `/${pageNum}` : ""}`;
    const cRes = await fetchInitials(chUrl, { timeoutMs, allow404: true });
    if (cRes.status !== 404 && cRes.initials?.layoutPage?.channelLandingInfoProps) {
      return parseChannelProfile(cRes.initials, cRes.finalUrl, slug, { limit: limitNum });
    }
  }

  return searchBoards(raw.replace(/^@+/, ""), { page: pageNum, limit: limitNum, timeoutMs });
}

// Unified callable default export
async function xh(input, opts = {}) {
  const parsed = parseXhamsterUrl(input);
  if (parsed.kind === "video") return scrapeVideo(input, opts);
  if (parsed.kind === "gallery" || parsed.kind === "user_boards" || parsed.kind === "channel") {
    return getBoard(input, typeof opts === "object" && opts ? opts : {});
  }
  if (parsed.kind === "creator" || parsed.kind === "pornstar" || parsed.kind === "user") {
    return stalkUser(input, typeof opts === "object" && opts ? opts : {});
  }
  if (parsed.kind === "category") {
    return searchByCategory(input, opts);
  }
  if (parsed.kind === "categories") {
    return getCategories(typeof opts === "object" && opts ? opts : {});
  }
  if (parsed.kind === "board_search") {
    return searchBoards(parsed.slug || input, opts);
  }
  return searchVideos(input, opts);
}

xh.search = searchVideos;
xh.cat = searchByCategory;
xh.category = searchByCategory;
xh.categories = getCategories;
xh.video = scrapeVideo;
xh.get = scrapeVideo;
xh.dl = downloadVideoBuffer;
xh.buffer = downloadVideoBuffer;
xh.hls = resolveHlsPlaylist;
xh.stalk = stalkUser;
xh.user = stalkUser;
xh.board = getBoard;
xh.boards = searchBoards;
xh.gallery = getBoard;
xh.scrapeVideo = scrapeVideo;
xh.searchVideos = searchVideos;
xh.isUrl = isXhamsterUrl;
xh.parseUrl = parseXhamsterUrl;

const scrapeXhamster = xh;
const getVideo = scrapeVideo;
const stalkProfile = stalkUser;
const stalk = stalkUser;
const stalkBoard = getBoard;
const getGallery = getBoard;

export {
  ORIGIN,
  DEFAULT_HEADERS,
  DOWNLOAD_HEADERS,
  XPLAYER_CFG,
  decryptToken,
  decryptSources,
  decryptRevMap,
  applyCdnRev,
  extractInitials,
  parseQualityRank,
  formatBytes,
  slugify,
  isXhamsterUrl,
  parseXhamsterUrl,
  normalizeVideoThumb,
  resolveHlsPlaylist,
  scrapeVideo,
  getVideo,
  downloadVideoBuffer,
  searchVideos,
  getCategories,
  searchByCategory,
  stalkUser,
  stalkProfile,
  stalk,
  getBoard,
  stalkBoard,
  getGallery,
  searchBoards,
  xh,
  scrapeXhamster,
};

export default xh;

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
        "  node scrape/xhamster.js <url | @user | query>",
        "  node scrape/xhamster.js --search <query> [page] [sort] [quality]",
        "  node scrape/xhamster.js --cat <category> [page] [sort] [quality]",
        "  node scrape/xhamster.js --categories [filter] [limit]",
        "  node scrape/xhamster.js --video <url|slug> [quality|all]",
        "  node scrape/xhamster.js --dl <url|slug> [720p|1080p]",
        "  node scrape/xhamster.js --stalk <username|url> [page] [sort]",
        "  node scrape/xhamster.js --board <url|id|username> [page]",
        "  node scrape/xhamster.js --boards <query> [page]",
      ].join("\n")
    );
    process.exit(1);
  }

  let run;
  if (first === "--search") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --search <query> [page] [sort] [quality]");
      process.exit(1);
    }
    run = searchVideos(args[1], {
      page: Number(args[2]) || 1,
      sort: args[3] || "relevance",
      quality: args[4] || null,
    });
  } else if (first === "--cat") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --cat <category> [page] [sort] [quality]");
      process.exit(1);
    }
    run = searchByCategory(args[1], {
      page: Number(args[2]) || 1,
      sort: args[3] || "trending",
      quality: args[4] || null,
    });
  } else if (first === "--categories") {
    run = getCategories({ filter: args[1] || "", limit: Number(args[2]) || 50 });
  } else if (first === "--video") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --video <url|slug> [quality|all]");
      process.exit(1);
    }
    run = scrapeVideo(args[1], args[2] === "all" ? null : args[2] || "1080p");
  } else if (first === "--dl") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --dl <url|slug> [720p|1080p]");
      process.exit(1);
    }
    run = downloadVideoBuffer(args[1], { quality: args[2] || "1080p" }).then(({ buffer, ...meta }) => ({
      ...meta,
      bufferBytes: buffer.length,
    }));
  } else if (first === "--stalk") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --stalk <username|url> [page] [sort]");
      process.exit(1);
    }
    run = stalkUser(args[1], { page: Number(args[2]) || 1, sort: args[3] || "best" });
  } else if (first === "--board") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --board <url|id|username> [page]");
      process.exit(1);
    }
    run = getBoard(args[1], { page: Number(args[2]) || 1 });
  } else if (first === "--boards") {
    if (!args[1]) {
      console.error("Usage: node scrape/xhamster.js --boards <query> [page]");
      process.exit(1);
    }
    run = searchBoards(args[1], { page: Number(args[2]) || 1 });
  } else {
    run = xh(first);
  }

  run
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
