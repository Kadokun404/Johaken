// Pure Node.js fetch scraper for xnxx.com (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, URL, AbortSignal)

const ORIGIN = "https://www.xnxx.com";
const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};
const PROFILE_PREFIXES = ["porn-maker", "pornstar", "model", "channel", "amateur", "user"];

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

function toAbsUrl(raw) {
  const s = decodeHtml(String(raw || "")).trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s, ORIGIN).toString();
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

function parseIsoDuration(iso) {
  const s = String(iso || "").trim();
  const m = s.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return { seconds: null, formatted: null };
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Number(m[3] || 0);
  const seconds = h * 3600 + min * 60 + sec;
  const pad = (v) => String(v).padStart(2, "0");
  const formatted = h > 0 ? `${h}:${pad(min)}:${pad(sec)}` : `${min}:${pad(sec)}`;
  return { seconds, formatted };
}

function isCloudflareChallenge(res, text) {
  if (res.headers.get("cf-mitigated") === "challenge") return true;
  if (
    res.status === 403 &&
    /Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare/i.test(String(text || "").slice(0, 4000))
  ) {
    return true;
  }
  return false;
}

async function fetchHtml(url, { headers = {}, timeoutMs = 20_000, allowNotFound = false } = {}) {
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, ...headers },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (isCloudflareChallenge(res, text)) {
    throw new Error(`Cloudflare challenge blocked access to ${url}`);
  }
  if (allowNotFound && res.status === 404) {
    return { url: res.url, status: 404, text };
  }
  if (!res.ok) {
    const err = new Error(`XNXX responded HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  return { url: res.url, status: res.status, text };
}

async function fetchJson(url, { headers = {}, timeoutMs = 20_000 } = {}) {
  const res = await fetch(url, {
    headers: {
      ...DEFAULT_HEADERS,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      Referer: `${ORIGIN}/`,
      ...headers,
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (isCloudflareChallenge(res, text)) {
    throw new Error(`Cloudflare challenge blocked access to ${url}`);
  }
  if (!res.ok) {
    const err = new Error(`XNXX JSON endpoint responded HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON returned from ${url}`);
  }
}

// --- URL Parsing ---

function isXnxxUrl(value) {
  const raw = String(value || "").trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return /(?:^|\.)xnxx\d?\.[a-z]{2,10}$/i.test(host);
  } catch {
    return false;
  }
}

function parseXnxxUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!/(?:^|\.)xnxx\d?\.[a-z]{2,10}$/i.test(host)) return null;

  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";

  const videoMatch = pathname.match(/^\/video-([a-z0-9]+)(?:\/(.+))?$/i);
  if (videoMatch) {
    const id = videoMatch[1];
    const rest = videoMatch[2] || "";
    const slug = rest.split("/").filter(Boolean).pop() || "";
    return {
      type: "video",
      id,
      slug,
      url: rest ? `${ORIGIN}/video-${id}/${rest}` : `${ORIGIN}/video-${id}/`,
    };
  }

  const profileMatch = pathname.match(
    /^\/(porn-maker|pornstar|model|amateur|channel|user)\/([^/]+)(?:\/|$)/i
  );
  if (profileMatch) {
    const kind = profileMatch[1].toLowerCase();
    const username = decodeURIComponent(profileMatch[2]);
    return {
      type: "profile",
      kind,
      username,
      url: `${ORIGIN}/${kind}/${encodeURIComponent(username)}`,
    };
  }

  const searchMatch = pathname.match(/^\/search\/(?:(hits|month|week|hd-only)\/)?([^/]+)(?:\/(\d+))?$/i);
  if (searchMatch) {
    const filter = (searchMatch[1] || "").toLowerCase();
    let query = searchMatch[2];
    try {
      query = decodeURIComponent(query);
    } catch {
      // Keep raw segment
    }
    const pageIdx = searchMatch[3] ? Number(searchMatch[3]) : 0;
    return {
      type: "search",
      query: query.replace(/\+/g, " "),
      sort: filter === "hits" ? "hits" : filter === "month" || filter === "week" ? filter : "relevance",
      hdOnly: filter === "hd-only",
      page: pageIdx + 1,
      url: `${ORIGIN}${pathname}`,
    };
  }

  if (/^\/todays-selection(?:\/(\d+))?$/i.test(pathname)) {
    const m = pathname.match(/\/(\d+)$/);
    return { type: "hot", page: m ? Number(m[1]) + 1 : 1, url: `${ORIGIN}${pathname}` };
  }

  const hitsMatch = pathname.match(/^\/hits(?:\/(week|month))?(?:\/(\d+))?$/i);
  if (hitsMatch) {
    return {
      type: "trending",
      period: (hitsMatch[1] || "now").toLowerCase(),
      page: hitsMatch[2] ? Number(hitsMatch[2]) + 1 : 1,
      url: `${ORIGIN}${pathname}`,
    };
  }

  const bestMatch = pathname.match(/^\/best(?:\/(\d{4}-\d{2}))?(?:\/(\d+))?$/i);
  if (bestMatch) {
    return {
      type: "trending",
      period: "best",
      month: bestMatch[1] || null,
      page: bestMatch[2] ? Number(bestMatch[2]) + 1 : 1,
      url: `${ORIGIN}${pathname}`,
    };
  }

  if (/^\/tags$/i.test(pathname)) {
    return { type: "categories", url: `${ORIGIN}/tags` };
  }

  const psMatch = pathname.match(/^\/pornstars(?:\/(\d+))?$/i);
  if (psMatch) {
    return { type: "pornstars", page: psMatch[1] ? Number(psMatch[1]) + 1 : 1, url: `${ORIGIN}${pathname}` };
  }

  return null;
}

// --- Video Card & Pagination Parsers ---

function parseCardsFormatA(html) {
  const results = [];
  const parts = String(html || "").split(/<div\s+id="video-thumb-/i);
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 4500);
    const idMatch = chunk.match(/^([a-z0-9]+)"/i);
    if (!idMatch) continue;
    const id = idMatch[1];

    let dataVideo = null;
    const dvMatch = chunk.match(/data-video='([^']+)'/i);
    if (dvMatch) {
      try {
        dataVideo = JSON.parse(decodeHtml(dvMatch[1]));
      } catch {
        dataVideo = null;
      }
    }

    const hrefMatch = chunk.match(/href="(\/video-[a-z0-9]+\/[^"]+)"/i);
    const url = hrefMatch ? toAbsUrl(hrefMatch[1]) : null;
    if (!url) continue;

    const thumbMatch =
      chunk.match(/data-src="([^"]+)"/i) ||
      chunk.match(/data-srcset="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="((?!.*blank\.gif)[^"]+)"/i);
    const thumbnail = toAbsUrl(thumbMatch?.[1] || dataVideo?.sfwThumbUrl || "");

    const titleMatch = chunk.match(
      /<a[^>]+class="title"[^>]*title="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i
    );
    const title = titleMatch ? decodeHtml(titleMatch[1] || stripTags(titleMatch[2])).trim() : null;

    const upMatch = chunk.match(
      /<div class="uploader">[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
    );
    const uploader = upMatch
      ? {
          name: stripTags(upMatch[2]) || null,
          url: toAbsUrl(upMatch[1]),
        }
      : null;

    const metaBlock = (chunk.match(/<div class="metadata">([\s\S]*?)<\/div>/i) || [])[1] || "";
    const durationMatch = metaBlock.match(/\b(\d+\s*(?:h|hr|hrs|min|m|sec|s)(?:\s*\d+\s*(?:min|m|sec|s))?)\b/i);
    const qualityMatch = metaBlock.match(/<span class="video-hd">[\s\S]*?(\d{3,4}p|4K|HD)/i);
    const viewsMatch = metaBlock.match(/([\d.,]+\s*[KMB]?)\s*<span class="icon-f icf-eye"/i);
    const ratingMatch = metaBlock.match(/<span class="superfluous">\s*(\d+(?:\.\d+)?%)\s*<\/span>/i);

    const viewsText = viewsMatch ? viewsMatch[1].replace(/\s+/g, "") : null;
    results.push({
      id,
      url,
      title,
      thumbnail,
      previewVideo: dataVideo?.previewVideo || null,
      mosaic: dataVideo?.mozaiqueListing || null,
      duration: durationMatch ? durationMatch[1].replace(/\s+/g, "") : null,
      quality: qualityMatch ? qualityMatch[1].trim() : null,
      viewsText,
      views: viewsText ? parseNumberText(viewsText) : null,
      rating: ratingMatch ? ratingMatch[1] : null,
      uploader,
    });
  }
  return results;
}

function parseCardsFormatB(html) {
  const results = [];
  const parts = String(html || "").split(/<div\s+id="video_/i);
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 4500);
    const idMatch = chunk.match(/^([a-z0-9]+)"/i);
    if (!idMatch) continue;
    const id = idMatch[1];

    const numIdMatch = chunk.match(/data-id="(\d+)"/i);
    const hrefMatch = chunk.match(/href="(\/video-[a-z0-9]+\/[^"]+)"/i);
    const url = hrefMatch ? toAbsUrl(hrefMatch[1]) : null;
    if (!url) continue;

    const thumbMatch =
      chunk.match(/data-src="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="((?!.*blank\.gif)[^"]+)"/i);
    const thumbnail = toAbsUrl(thumbMatch?.[1] || "");
    const previewVideo = toAbsUrl((chunk.match(/data-pvv="([^"]+)"/i) || [])[1] || "");
    const mosaic = toAbsUrl((chunk.match(/data-mzl="([^"]+)"/i) || [])[1] || "");

    const upMatch = chunk.match(
      /<div class="uploader">[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
    );
    const uploader = upMatch
      ? {
          name: stripTags(upMatch[2]) || null,
          url: toAbsUrl(upMatch[1]),
        }
      : null;

    const titleMatch = chunk.match(
      /<div class="thumb-under">[\s\S]*?<p>\s*<a[^>]*href="\/video-[^"]+"[^>]*title="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i
    );
    const title = titleMatch ? decodeHtml(titleMatch[1] || stripTags(titleMatch[2])).trim() : null;

    const metaBlock = (chunk.match(/<p class="metadata">([\s\S]*?)<\/p>/i) || [])[1] || "";
    const viewsMatch = metaBlock.match(/([\d.,]+\s*[KMB]?)\s*<span class="icon-f icf-eye"/i);
    const ratingMatch = metaBlock.match(/<span class="superfluous">\s*(\d+(?:\.\d+)?%)\s*<\/span>/i);
    const qualityMatch = metaBlock.match(/<span class="video-hd">[\s\S]*?(\d{3,4}p|4K|HD)/i);
    const strippedMeta = stripTags(
      metaBlock
        .replace(/<span class="right">[\s\S]*?<\/span>\s*<\/span>/i, " ")
        .replace(/<span class="video-hd">[\s\S]*?<\/span>/i, " ")
    );
    const durationMatch = strippedMeta.match(/\b(\d+\s*(?:h|hr|hrs|min|m|sec|s)(?:\s*\d+\s*(?:min|m|sec|s))?)\b/i);

    const viewsText = viewsMatch ? viewsMatch[1].replace(/\s+/g, "") : null;
    results.push({
      id,
      numericId: numIdMatch ? numIdMatch[1] : null,
      url,
      title,
      thumbnail,
      previewVideo,
      mosaic,
      duration: durationMatch ? durationMatch[1].replace(/\s+/g, "") : null,
      quality: qualityMatch ? qualityMatch[1].trim() : null,
      viewsText,
      views: viewsText ? parseNumberText(viewsText) : null,
      rating: ratingMatch ? ratingMatch[1] : null,
      uploader,
    });
  }
  return results;
}

function parseVideoCards(html) {
  const combined = [...parseCardsFormatA(html), ...parseCardsFormatB(html)];
  const seen = new Set();
  const out = [];
  for (const item of combined) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function parsePagination(html, currentPage = 1) {
  const pagBlock = (html.match(/<div class="pagination[\s\S]{0,4000}?<\/div>/i) || [])[0] || "";
  if (!pagBlock) return { hasNext: false };
  if (/class="[^"]*next-page[^"]*"/i.test(pagBlock)) return { hasNext: true };
  if (/>\s*Next\s*</i.test(pagBlock)) return { hasNext: true };
  const nextZeroIdx = Math.max(1, Number(currentPage) || 1);
  const re = new RegExp(`href="[^"]*/${nextZeroIdx}(?:[?"#/]|$)`, "i");
  return { hasNext: re.test(pagBlock) };
}

function normalizeJsonVideo(v) {
  if (!v || typeof v !== "object") return null;
  const eid = v.eid || null;
  const rawUrl = String(v.u || "").trim();
  let url = null;
  if (rawUrl.startsWith("/video-")) {
    url = toAbsUrl(rawUrl);
  } else if (eid) {
    const slug = rawUrl.split("/").filter(Boolean).pop() || "";
    url = slug ? `${ORIGIN}/video-${eid}/${slug}` : `${ORIGIN}/video-${eid}/`;
  } else {
    url = toAbsUrl(rawUrl);
  }

  let quality = null;
  if (v.fk) quality = "4K";
  else if (v.hp) quality = "1080p";
  else if (v.hm) quality = "720p";
  else if (v.h) quality = "HD";

  const viewsText = v.n != null ? String(v.n).trim() : null;
  return {
    id: eid || (v.id != null ? String(v.id) : null),
    numericId: v.id != null ? String(v.id) : null,
    url,
    title: v.tf ? decodeHtml(v.tf).trim() : v.t ? decodeHtml(v.t).trim() : null,
    thumbnail: toAbsUrl(v.il || v.i || v.ip || ""),
    previewVideo: toAbsUrl(v.ipu || ""),
    mosaic: toAbsUrl(v.mu || ""),
    duration: v.d ? String(v.d).trim() : null,
    quality,
    viewsText,
    views: viewsText ? parseNumberText(viewsText) : null,
    rating: v.r ? String(v.r).trim() : null,
    uploader: v.pn || v.p
      ? {
          name: v.pn ? decodeHtml(v.pn).trim() : v.p,
          url: v.pu ? toAbsUrl(v.pu) : null,
        }
      : null,
  };
}

// --- HLS Variant Parser ---

async function parseHlsVariants(masterUrl, referer, timeoutMs = 15_000) {
  if (!masterUrl) return [];
  try {
    const res = await fetch(masterUrl, {
      headers: { ...DEFAULT_HEADERS, Referer: referer || `${ORIGIN}/` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    const variants = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
      const next = (lines[i + 1] || "").trim();
      if (!next || next.startsWith("#")) continue;

      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      const bwMatch = line.match(/(?:^|[,:])BANDWIDTH=(\d+)/i);
      const width = resMatch ? Number(resMatch[1]) : null;
      const height = resMatch ? Number(resMatch[2]) : null;
      const bandwidth = bwMatch ? Number(bwMatch[1]) : null;
      let absUrl = next;
      try {
        absUrl = new URL(next, masterUrl).toString();
      } catch {
        // Keep raw
      }
      variants.push({
        quality: height ? `${height}p` : null,
        width,
        height,
        bandwidth,
        url: absUrl,
      });
    }

    variants.sort((a, b) => {
      const hDiff = (b.height || 0) - (a.height || 0);
      return hDiff || (b.bandwidth || 0) - (a.bandwidth || 0);
    });
    return variants;
  } catch {
    return [];
  }
}

// --- Video Setter Extractor ---

function readPlayerSetter(html, fnName) {
  const re = new RegExp(`html5player\\.${fnName}\\((["'])((?:\\\\.|(?!\\1).)*)\\1\\)`);
  const m = String(html || "").match(re);
  if (!m) return null;
  return m[2]
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\//g, "/")
    .replace(/\\\\/g, "\\");
}

// --- Public API Functions ---

async function getVideo(urlOrId, { resolveHlsVariants = true, timeoutMs = 20_000 } = {}) {
  const raw = String(urlOrId || "").trim();
  if (!raw) throw new Error("XNXX video URL or ID is required");

  let targetUrl = null;
  if (isXnxxUrl(raw)) {
    const parsed = parseXnxxUrl(raw);
    if (!parsed || parsed.type !== "video") {
      throw new Error(`Not an XNXX video URL: ${raw}`);
    }
    targetUrl = raw;
  } else if (/^video-[a-z0-9]+/i.test(raw)) {
    targetUrl = `${ORIGIN}/${raw.replace(/^\/+/, "")}`;
  } else if (/^[a-z0-9]{5,14}$/i.test(raw)) {
    targetUrl = `${ORIGIN}/video-${raw}/_`;
  } else {
    throw new Error(`Invalid XNXX video URL or ID: ${raw}`);
  }

  const page = await fetchHtml(targetUrl, { timeoutMs });
  const html = page.text;

  let ld = null;
  const ldMatch = html.match(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  if (ldMatch) {
    try {
      ld = JSON.parse(ldMatch[1]);
    } catch {
      ld = null;
    }
  }

  const encodedId =
    readPlayerSetter(html, "setEncodedIdVideo") ||
    parseXnxxUrl(page.url)?.id ||
    parseXnxxUrl(targetUrl)?.id ||
    null;

  const mp4High = toAbsUrl(readPlayerSetter(html, "setVideoUrlHigh") || "");
  const mp4Low = toAbsUrl(readPlayerSetter(html, "setVideoUrlLow") || "");
  const hls = toAbsUrl(readPlayerSetter(html, "setVideoHLS") || "");

  const setUrl = readPlayerSetter(html, "setVideoURL");
  const canonicalUrl = toAbsUrl(setUrl || page.url) || page.url;

  const title =
    decodeHtml(readPlayerSetter(html, "setVideoTitle") || ld?.name || "").trim() || null;
  const description = decodeHtml(ld?.description || "").trim() || null;

  const dur = parseIsoDuration(ld?.duration);
  let views = null;
  if (Array.isArray(ld?.interactionStatistic)) {
    const watch = ld.interactionStatistic.find((s) =>
      String(s?.interactionType || "").includes("WatchAction")
    );
    const cnt = watch?.userInteractionCount ?? ld.interactionStatistic[0]?.userInteractionCount;
    if (cnt != null) views = Number(cnt);
  } else if (ld?.interactionStatistic?.userInteractionCount != null) {
    views = Number(ld.interactionStatistic.userInteractionCount);
  }

  const uploaderName = readPlayerSetter(html, "setUploaderName");
  const uploaderAnchor = html.match(
    /<span class="metadata">[\s\S]{0,300}?<a[^>]*href="(\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i
  );
  const uploader =
    uploaderName || uploaderAnchor
      ? {
          name: stripTags(uploaderAnchor?.[2] || uploaderName || "") || null,
          url: uploaderAnchor ? toAbsUrl(uploaderAnchor[1]) : null,
        }
      : null;

  const metaSpan = (html.match(/<span class="metadata">([\s\S]{0,400}?)<\/span>/i) || [])[1] || "";
  const qualityMatch = stripTags(metaSpan).match(/\b(\d{3,4}p|4K|HD)\b/i);

  const rating = (html.match(/class="rating-box value"[^>]*>([^<]+)</i) || [])[1]?.trim() || null;
  const likesRaw = (html.match(/class="vote-action-good[\s\S]{0,200}?<span class="value">([^<]+)</i) || [])[1];
  const dislikesRaw = (html.match(/class="vote-action-bad[\s\S]{0,200}?<span class="value">([^<]+)</i) || [])[1];
  const commentsRaw = (html.match(/class="nb-video-comments"[^>]*>([^<]+)</i) || [])[1];

  const tagsSection = (html.match(/<div class="metadata-row video-tags">([\s\S]*?)<\/div>/i) || [])[1] || "";
  const tags = [];
  const tagSeen = new Set();
  const tagRe = /<a[^>]+href="\/search\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let tm;
  while ((tm = tagRe.exec(tagsSection)) !== null) {
    const label = stripTags(tm[2]);
    if (!label || tagSeen.has(label.toLowerCase())) continue;
    tagSeen.add(label.toLowerCase());
    tags.push(label);
  }

  let related = [];
  const relMatch = html.match(/var\s+video_related\s*=\s*(\[[\s\S]*?\]);/);
  if (relMatch) {
    try {
      const parsedRel = JSON.parse(relMatch[1]);
      if (Array.isArray(parsedRel)) {
        related = parsedRel.map(normalizeJsonVideo).filter(Boolean).slice(0, 10);
      }
    } catch {
      related = [];
    }
  }

  const hlsVariants =
    resolveHlsVariants && hls ? await parseHlsVariants(hls, canonicalUrl, Math.min(timeoutMs, 15_000)) : [];

  const thumbnail =
    toAbsUrl(readPlayerSetter(html, "setThumbUrl169") || "") ||
    toAbsUrl(readPlayerSetter(html, "setThumbUrl") || "") ||
    toAbsUrl(Array.isArray(ld?.thumbnailUrl) ? ld.thumbnailUrl[0] : ld?.thumbnailUrl || "");

  return {
    type: "video",
    id: encodedId,
    url: canonicalUrl,
    title,
    description,
    thumbnail,
    thumbSlide: toAbsUrl(readPlayerSetter(html, "setThumbSlide") || ""),
    thumbSlideBig: toAbsUrl(readPlayerSetter(html, "setThumbSlideBig") || ""),
    duration: dur.formatted,
    durationSeconds: dur.seconds,
    quality: qualityMatch ? qualityMatch[1] : hlsVariants[0]?.quality || null,
    uploadDate: ld?.uploadDate || null,
    uploader,
    stats: {
      views,
      rating,
      likes: likesRaw ? parseNumberText(likesRaw) : null,
      dislikes: dislikesRaw ? parseNumberText(dislikesRaw) : null,
      comments: commentsRaw ? parseNumberText(commentsRaw) : null,
    },
    tags,
    downloadUrl: mp4High || mp4Low || hls || null,
    streams: {
      mp4High,
      mp4Low,
      hls,
      hlsVariants,
    },
    headers: {
      ...DEFAULT_HEADERS,
      Referer: canonicalUrl,
    },
    related,
  };
}

function buildSearchPrefix({ sort = "relevance", period = null, hdOnly = false } = {}) {
  const s = String(sort || "relevance").toLowerCase();
  const p = String(period || "").toLowerCase();
  if (s === "hits" || s === "hot" || s === "views") return "hits/";
  if (s === "month" || p === "month" || s === "week" || p === "week") return "month/";
  if (hdOnly) return "hd-only/";
  return "";
}

async function searchVideos(
  query,
  { page = 1, sort = "relevance", period = null, hdOnly = false, limit = 25, timeoutMs = 20_000 } = {}
) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Search query is required");
  const pageNum = Math.max(1, Number(page) || 1);
  const prefix = buildSearchPrefix({ sort, period, hdOnly });
  const encodedQuery = encodeURIComponent(q.replace(/\s+/g, "+")).replace(/%2B/g, "+");
  const url = `${ORIGIN}/search/${prefix}${encodedQuery}${pageNum > 1 ? `/${pageNum - 1}` : ""}`;

  const res = await fetchHtml(url, { timeoutMs });
  const cards = parseVideoCards(res.text);
  const { hasNext } = parsePagination(res.text, pageNum);
  const maxItems = Math.max(1, Number(limit) || 25);
  const results = cards.slice(0, maxItems);

  return {
    type: "search",
    query: q,
    sort: String(sort || "relevance").toLowerCase(),
    hdOnly: Boolean(hdOnly),
    page: pageNum,
    hasNext,
    count: results.length,
    results,
  };
}

async function getHot({ page = 1, limit = 25, timeoutMs = 20_000 } = {}) {
  const pageNum = Math.max(1, Number(page) || 1);
  const url =
    pageNum === 1 ? `${ORIGIN}/todays-selection` : `${ORIGIN}/hits/${pageNum - 1}`;

  const res = await fetchHtml(url, { timeoutMs });
  const cards = parseVideoCards(res.text);
  const pag = pageNum === 1 ? { hasNext: true } : parsePagination(res.text, pageNum);
  const maxItems = Math.max(1, Number(limit) || 25);
  const results = cards.slice(0, maxItems);

  return {
    type: "hot",
    page: pageNum,
    hasNext: pag.hasNext,
    count: results.length,
    results,
  };
}

async function getTrending({ period = "now", page = 1, limit = 25, timeoutMs = 20_000 } = {}) {
  const p = String(period || "now").toLowerCase();
  const pageNum = Math.max(1, Number(page) || 1);
  let url;

  if (p === "best") {
    const base = await fetchHtml(`${ORIGIN}/best`, { timeoutMs });
    if (pageNum === 1) {
      const cards = parseVideoCards(base.text);
      const { hasNext } = parsePagination(base.text, 1);
      const results = cards.slice(0, Math.max(1, Number(limit) || 25));
      return { type: "trending", period: "best", page: 1, hasNext, count: results.length, results };
    }
    const basePath = base.url.replace(/\/+$/, "");
    url = `${basePath}/${pageNum - 1}`;
  } else if (p === "week") {
    url = `${ORIGIN}/hits/week${pageNum > 1 ? `/${pageNum - 1}` : ""}`;
  } else if (p === "month") {
    url = `${ORIGIN}/hits/month${pageNum > 1 ? `/${pageNum - 1}` : ""}`;
  } else {
    url = `${ORIGIN}/hits${pageNum > 1 ? `/${pageNum - 1}` : ""}`;
  }

  const res = await fetchHtml(url, { timeoutMs });
  const cards = parseVideoCards(res.text);
  const { hasNext } = parsePagination(res.text, pageNum);
  const results = cards.slice(0, Math.max(1, Number(limit) || 25));

  return {
    type: "trending",
    period: p,
    page: pageNum,
    hasNext,
    count: results.length,
    results,
  };
}

async function getCategories({ query = "", limit = 50, timeoutMs = 20_000 } = {}) {
  const res = await fetchHtml(`${ORIGIN}/tags`, { timeoutMs });
  const re = /<a href="(\/search\/([^"]+))"[^>]*>([\s\S]*?)<\/a>\s*<strong>([^<]+)<\/strong>/gi;
  const all = [];
  const seen = new Set();
  let m;

  while ((m = re.exec(res.text)) !== null) {
    const slug = decodeURIComponent(m[2]).trim();
    const name = stripTags(m[3]);
    if (!slug || !name || seen.has(slug.toLowerCase())) continue;
    seen.add(slug.toLowerCase());
    const countText = m[4].trim();
    all.push({
      name,
      slug,
      countText,
      count: parseNumberText(countText),
      url: toAbsUrl(m[1]),
    });
  }

  const needle = String(query || "").trim().toLowerCase();
  const filtered = needle
    ? all.filter((c) => c.name.toLowerCase().includes(needle) || c.slug.toLowerCase().includes(needle))
    : all;

  const maxItems = Math.max(1, Number(limit) || 50);
  const results = filtered.slice(0, maxItems);

  return {
    type: "categories",
    query: needle || null,
    total: filtered.length,
    count: results.length,
    results,
  };
}

async function searchByCategory(
  category,
  { page = 1, sort = "relevance", hdOnly = false, limit = 25, timeoutMs = 20_000 } = {}
) {
  const raw = String(category || "").trim();
  if (!raw) throw new Error("Category name or slug is required");
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) throw new Error(`Invalid category: ${category}`);

  const pageNum = Math.max(1, Number(page) || 1);
  const prefix = buildSearchPrefix({ sort, hdOnly });
  const url = `${ORIGIN}/search/${prefix}${encodeURIComponent(slug)}${pageNum > 1 ? `/${pageNum - 1}` : ""}`;

  const res = await fetchHtml(url, { timeoutMs });
  const cards = parseVideoCards(res.text);
  const { hasNext } = parsePagination(res.text, pageNum);
  const results = cards.slice(0, Math.max(1, Number(limit) || 25));

  return {
    type: "category",
    category: raw,
    slug,
    sort: String(sort || "relevance").toLowerCase(),
    hdOnly: Boolean(hdOnly),
    page: pageNum,
    hasNext,
    count: results.length,
    results,
  };
}

async function getPornstars({ page = 1, limit = 25, timeoutMs = 20_000 } = {}) {
  const pageNum = Math.max(1, Number(page) || 1);
  const url = `${ORIGIN}/pornstars${pageNum > 1 ? `/${pageNum - 1}` : ""}`;
  const res = await fetchHtml(url, { timeoutMs });

  const parts = res.text.split(/<div\s+id="profile_/i);
  const results = [];
  const seen = new Set();

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 3500);
    const slugMatch = chunk.match(/^([^"]+)"/i);
    if (!slugMatch) continue;
    const username = slugMatch[1];
    if (seen.has(username)) continue;
    seen.add(username);

    const linkMatch = chunk.match(/href="(\/(?:pornstar|porn-maker|model|channel|amateur|user)\/[^"]+)"/i);
    const imgMatch =
      chunk.match(/data-src="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="((?!.*blank\.gif)[^"]+)"/i);
    const nameMatch = chunk.match(/class="profile-name"[^>]*>([\s\S]*?)<\/(?:a|span|p)>/i);
    const countMatch = chunk.match(/(\d[\d.,]*)\s*videos?/i);

    results.push({
      username,
      name: nameMatch ? stripTags(nameMatch[1]) : username,
      url: linkMatch ? toAbsUrl(linkMatch[1]) : `${ORIGIN}/pornstar/${encodeURIComponent(username)}`,
      avatar: toAbsUrl(imgMatch?.[1] || ""),
      videoCount: countMatch ? parseNumberText(countMatch[1]) : null,
    });
  }

  const { hasNext } = parsePagination(res.text, pageNum);
  const sliced = results.slice(0, Math.max(1, Number(limit) || 25));

  return {
    type: "pornstars",
    page: pageNum,
    hasNext,
    count: sliced.length,
    results: sliced,
  };
}

// --- Profile Stalk ---

function extractXvConf(html) {
  const marker = html.indexOf("xv.conf");
  if (marker < 0) return null;
  const braceStart = html.indexOf("{", marker);
  if (braceStart < 0) return null;

  let depth = 0;
  let inStr = false;
  let quote = "";
  for (let i = braceStart; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === quote) inStr = false;
    } else if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(braceStart, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function sumCategoryCounts(obj) {
  if (!obj || typeof obj !== "object") return 0;
  return Object.values(obj).reduce((sum, val) => sum + (Number(val) || 0), 0);
}

async function resolveProfilePage(usernameOrUrl, timeoutMs = 20_000) {
  const raw = String(usernameOrUrl || "").trim();
  if (!raw) throw new Error("Username or profile URL is required");

  if (isXnxxUrl(raw)) {
    const parsed = parseXnxxUrl(raw);
    if (!parsed || parsed.type !== "profile") {
      throw new Error(`Not an XNXX profile URL: ${raw}`);
    }
    const page = await fetchHtml(parsed.url, { timeoutMs });
    return { kind: parsed.kind, page, conf: extractXvConf(page.text) };
  }

  const slug = raw.replace(/^@+/, "").split(/[/?#]/)[0].trim();
  if (!slug) throw new Error(`Invalid username: ${raw}`);

  for (const prefix of PROFILE_PREFIXES) {
    const url = `${ORIGIN}/${prefix}/${encodeURIComponent(slug)}`;
    const page = await fetchHtml(url, { timeoutMs, allowNotFound: true }).catch(() => null);
    if (!page || page.status !== 200) continue;
    const conf = extractXvConf(page.text);
    if (conf?.data?.user) {
      return { kind: prefix, page, conf };
    }
  }

  // Fallback: search pornstars directory for matching profile path
  const searchPage = await fetchHtml(
    `${ORIGIN}/search/pornstars/${encodeURIComponent(slug)}`,
    { timeoutMs, allowNotFound: true }
  ).catch(() => null);
  if (searchPage && searchPage.status === 200) {
    const matches = [
      ...new Set(
        [...searchPage.text.matchAll(/href="(\/(?:porn-maker|pornstar|model|channel|amateur|user)\/[^"/?#]+)"/gi)].map(
          (m) => m[1]
        )
      ),
    ];
    const needle = slug.toLowerCase().replace(/\s+/g, "-");
    const hitPath =
      matches.find((p) => p.toLowerCase().endsWith(`/${needle}`)) || matches[0];
    if (hitPath) {
      const kind = hitPath.split("/").filter(Boolean)[0].toLowerCase();
      const page = await fetchHtml(`${ORIGIN}${hitPath}`, { timeoutMs });
      return { kind, page, conf: extractXvConf(page.text) };
    }
  }

  throw new Error(`XNXX profile not found: ${raw}`);
}

async function stalkProfile(
  usernameOrUrl,
  { sort = "best", page = 1, videosLimit = 20, timeoutMs = 20_000 } = {}
) {
  const { kind, page: htmlPage, conf } = await resolveProfilePage(usernameOrUrl, timeoutMs);
  const html = htmlPage.text;
  const user = conf?.data?.user || {};
  const nb = conf?.data?.nb_videos || {};

  const username = user.username || parseXnxxUrl(htmlPage.url)?.username || null;
  const profilePath = user.url
    ? user.url.replace(/\/+$/, "")
    : `/${kind}/${encodeURIComponent(username || "")}`;
  const canonicalUrl = `${ORIGIN}${profilePath}`;

  const displayName =
    user.display ||
    stripTags((html.match(/class="profile-username"[^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "") ||
    username;

  const viewsMatch = html.match(/class="views"[^>]*>[\s\S]*?([\d,]+)\s*video views/i);
  const videoViewsText = viewsMatch ? viewsMatch[1].trim() : null;
  const videoViews = videoViewsText ? parseNumberText(videoViewsText) : null;

  const freeVideos = sumCategoryCounts(nb.free);
  const ppvVideos = Number(user.nb_ppv_videos ?? sumCategoryCounts(nb.ppv)) || 0;

  const sortMode = String(sort || "best").toLowerCase() === "new" ? "new" : "best";
  const pageNum = Math.max(1, Number(page) || 1);
  const limit = Math.max(0, Number(videosLimit) || 0);

  let videoData = null;
  let videos = [];
  if (limit > 0) {
    try {
      videoData = await fetchJson(
        `${ORIGIN}${profilePath}/videos/${sortMode}/${pageNum - 1}`,
        { headers: { Referer: canonicalUrl }, timeoutMs }
      );
      if (Array.isArray(videoData?.videos)) {
        videos = videoData.videos.map(normalizeJsonVideo).filter(Boolean).slice(0, limit);
      }
    } catch {
      videos = [];
    }
  }

  const totalVideos =
    videoData?.nb_videos != null ? Number(videoData.nb_videos) : freeVideos || null;
  const perPage = Number(videoData?.nb_per_page) || 50;
  const totalPages = totalVideos != null ? Math.max(1, Math.ceil(totalVideos / perPage)) : 1;

  return {
    type: "profile",
    id: user.id_user != null ? String(user.id_user) : null,
    username,
    displayName,
    kind,
    url: canonicalUrl,
    avatar: toAbsUrl(user.profile_picture || ""),
    avatarSmall: toAbsUrl(user.profile_picture_small || ""),
    gender: user.sex || null,
    isModel: Boolean(user.model),
    isChannel: Boolean(user.channel),
    hasMembership: Boolean(user.has_membership),
    membershipPrice: user.membership_price || null,
    stats: {
      videoViews,
      videoViewsText,
      totalVideos,
      freeVideos,
      ppvVideos,
    },
    categories: Array.isArray(conf?.data?.main_cats) ? conf.data.main_cats : [],
    sort: sortMode,
    page: pageNum,
    totalPages,
    videosCount: videos.length,
    videos,
  };
}

// --- Unified Entry ---

async function scrapeXnxx(input, opts = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("XNXX URL, @username, keyword, or mode is required");

  if (raw.startsWith("@")) {
    return stalkProfile(raw, opts);
  }

  if (isXnxxUrl(raw)) {
    const parsed = parseXnxxUrl(raw);
    if (!parsed) throw new Error(`Unsupported XNXX URL: ${raw}`);
    if (parsed.type === "video") return getVideo(raw, opts);
    if (parsed.type === "profile") return stalkProfile(raw, opts);
    if (parsed.type === "search") {
      return searchVideos(parsed.query, {
        sort: parsed.sort,
        hdOnly: parsed.hdOnly,
        page: opts.page ?? parsed.page,
        limit: opts.limit ?? 25,
      });
    }
    if (parsed.type === "hot") return getHot({ page: opts.page ?? parsed.page, limit: opts.limit ?? 25 });
    if (parsed.type === "trending") {
      return getTrending({
        period: opts.period ?? parsed.period,
        page: opts.page ?? parsed.page,
        limit: opts.limit ?? 25,
      });
    }
    if (parsed.type === "categories") return getCategories(opts);
    if (parsed.type === "pornstars") return getPornstars({ page: opts.page ?? parsed.page, limit: opts.limit ?? 25 });
  }

  const lower = raw.toLowerCase();
  const type = String(opts.type || "").toLowerCase();

  if (type === "stalk" || type === "profile") return stalkProfile(raw, opts);
  if (type === "category" || type === "cat") return searchByCategory(raw, opts);
  if (type === "categories" || type === "tags") return getCategories({ query: raw, ...opts });
  if (type === "hot" || (lower === "hot" && !type)) return getHot(opts);
  if (type === "trending" || (lower === "trending" && !type)) return getTrending(opts);
  if (lower === "categories" || lower === "tags") return getCategories(opts);
  if (type === "pornstars" || lower === "pornstars") return getPornstars(opts);
  if (type === "video" || /^video-[a-z0-9]+/i.test(raw)) return getVideo(raw, opts);

  return searchVideos(raw, opts);
}

export {
  ORIGIN,
  DEFAULT_HEADERS,
  PROFILE_PREFIXES,
  isXnxxUrl,
  parseXnxxUrl,
  parseVideoCards,
  getVideo,
  searchVideos,
  getHot,
  getTrending,
  getCategories,
  searchByCategory,
  getPornstars,
  stalkProfile,
  scrapeXnxx,
};

export default {
  isXnxxUrl,
  parseXnxxUrl,
  getVideo,
  searchVideos,
  getHot,
  getTrending,
  getCategories,
  searchByCategory,
  getPornstars,
  stalkProfile,
  scrapeXnxx,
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
        "  node scrape/xnxx.js <url | @username | query> [page] [limit]",
        "  node scrape/xnxx.js --video <url|id>",
        "  node scrape/xnxx.js --search <query> [page] [hits|month|hd|relevance]",
        "  node scrape/xnxx.js --cat <category> [page] [hits|month|hd|relevance]",
        "  node scrape/xnxx.js --categories [filter] [limit]",
        "  node scrape/xnxx.js --hot [page] [limit]",
        "  node scrape/xnxx.js --trending [now|week|month|best] [page] [limit]",
        "  node scrape/xnxx.js --stalk <username|url> [best|new] [page]",
        "  node scrape/xnxx.js --pornstars [page] [limit]",
      ].join("\n")
    );
    process.exit(1);
  }

  let run;
  if (first === "--video") {
    if (!args[1]) {
      console.error("Usage: node scrape/xnxx.js --video <url|id>");
      process.exit(1);
    }
    run = getVideo(args[1]);
  } else if (first === "--search") {
    if (!args[1]) {
      console.error("Usage: node scrape/xnxx.js --search <query> [page] [sort]");
      process.exit(1);
    }
    const sortArg = (args[3] || "relevance").toLowerCase();
    run = searchVideos(args[1], {
      page: Number(args[2]) || 1,
      sort: sortArg === "hd" ? "relevance" : sortArg,
      hdOnly: sortArg === "hd",
    });
  } else if (first === "--cat") {
    if (!args[1]) {
      console.error("Usage: node scrape/xnxx.js --cat <category> [page] [sort]");
      process.exit(1);
    }
    const sortArg = (args[3] || "relevance").toLowerCase();
    run = searchByCategory(args[1], {
      page: Number(args[2]) || 1,
      sort: sortArg === "hd" ? "relevance" : sortArg,
      hdOnly: sortArg === "hd",
    });
  } else if (first === "--categories") {
    run = getCategories({ query: args[1] || "", limit: Number(args[2]) || 50 });
  } else if (first === "--hot") {
    run = getHot({ page: Number(args[1]) || 1, limit: Number(args[2]) || 25 });
  } else if (first === "--trending") {
    run = getTrending({
      period: args[1] || "now",
      page: Number(args[2]) || 1,
      limit: Number(args[3]) || 25,
    });
  } else if (first === "--stalk") {
    if (!args[1]) {
      console.error("Usage: node scrape/xnxx.js --stalk <username|url> [best|new] [page]");
      process.exit(1);
    }
    run = stalkProfile(args[1], {
      sort: args[2] || "best",
      page: Number(args[3]) || 1,
    });
  } else if (first === "--pornstars") {
    run = getPornstars({ page: Number(args[1]) || 1, limit: Number(args[2]) || 25 });
  } else {
    run = scrapeXnxx(first, {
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
