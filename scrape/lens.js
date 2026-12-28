// Pure Node.js fetch scraper for visual search (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, FormData, Blob, URL, AbortSignal)
//
// - Google Lens (lens.google.com/v3/upload and /uploadbyurl) returns a 303
//   redirect to the shareable www.google.com/search?vsrid=... results URL.
// - Yandex CBIR (yandex.com/images/search?rpt=imageview) returns real visual
//   match results, thumbnails, recognized tags, and OCR text in embedded
//   data-state JSON without requiring JS execution.

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const LENS_ORIGIN = "https://lens.google.com";
const YANDEX_ORIGIN = "https://yandex.com";
const CONSENT_COOKIE = "SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVuIAEaBgiA_LyaBg";
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function parseLensRedirect(location) {
  if (!location || typeof location !== "string") {
    throw new Error("Google Lens did not return a redirect URL");
  }
  const absUrl = /^https?:\/\//i.test(location)
    ? location
    : new URL(location, LENS_ORIGIN).toString();
  if (/\/sorry\//i.test(absUrl)) {
    throw new Error("Google Lens returned a CAPTCHA/sorry redirect");
  }
  const u = new URL(absUrl);
  return {
    source: "google_lens",
    url: absUrl,
    vsrid: u.searchParams.get("vsrid") || null,
    gsessionid: u.searchParams.get("gsessionid") || null,
    lsessionid: u.searchParams.get("lsessionid") || null,
  };
}

function getDomain(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function decodeHtmlEntities(str) {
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
    .replace(/&amp;/g, "&");
}

function toHttpsUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  return null;
}

function cleanResultUrl(rawUrl) {
  const abs = toHttpsUrl(rawUrl);
  if (!abs) return null;
  try {
    const u = new URL(abs);
    if (u.searchParams.get("utm_source") === "yandexsmartcamera") {
      u.searchParams.delete("utm_source");
      if (u.searchParams.get("utm_medium") === "organic") {
        u.searchParams.delete("utm_medium");
      }
    }
    return u.toString();
  } catch {
    return abs;
  }
}

function isLatinTag(text) {
  const latin = (text.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;
  const nonLatin = (text.match(/[\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
  return latin > 0 && latin >= nonLatin;
}

function sortTagsPreferLatin(tags) {
  const seen = new Set();
  const latin = [];
  const other = [];
  for (const raw of tags) {
    const text = String(raw || "").trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isLatinTag(text)) latin.push(text);
    else other.push(text);
  }
  return [...latin, ...other];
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

function isCaptchaHit(url, html = "") {
  if (/\/showcaptcha\b|\/checkcaptcha\b/i.test(String(url || ""))) return true;
  if (html && /\/showcaptcha\b|SmartCaptcha|\/checkcaptcha\b/i.test(html)) return true;
  return false;
}

function parseYandexVisualSearch(html, limit = 5) {
  const rawHtml = String(html || "");
  if (isCaptchaHit("", rawHtml)) {
    throw new Error("Yandex visual search returned a CAPTCHA");
  }

  let init = null;
  const stateRe = /data-state="([^"]+)"/g;
  let match;
  while ((match = stateRe.exec(rawHtml)) !== null) {
    try {
      const parsed = JSON.parse(decodeHtmlEntities(match[1]));
      const candidate = parsed?.initialState;
      if (
        candidate &&
        typeof candidate === "object" &&
        (candidate.cbirSites ||
          candidate.cbirSimilar ||
          candidate.cbirTags ||
          candidate.cbirPreview ||
          candidate.cbirOcr)
      ) {
        init = candidate;
        break;
      }
    } catch {
      // Skip non-JSON or unrelated data-state blocks
    }
  }

  if (!init) {
    return { yandexUrl: null, tags: [], ocr: null, results: [] };
  }

  const tags = sortTagsPreferLatin(
    (init.cbirTags?.tags || []).map((t) => String(t?.text || "").trim()).filter(Boolean)
  ).slice(0, 10);

  const ocrRaw =
    init.cbirOcr?.plainText ||
    (Array.isArray(init.cbirOcr?.blocks)
      ? init.cbirOcr.blocks.map((b) => String(b?.text || "").trim()).filter(Boolean).join("\n")
      : "");
  const ocr = String(ocrRaw || "").trim() || null;

  const yandexUrl = init.cbirPreview?.shareUrl
    ? toHttpsUrl(init.cbirPreview.shareUrl)
    : null;

  const maxItems = Math.max(1, Number(limit) || 5);
  const seen = new Set();
  const results = [];

  for (const site of init.cbirSites?.sites || []) {
    const url = cleanResultUrl(site?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);

    const contentUrl = toHttpsUrl(site?.originalImage?.url);
    const thumbnailUrl = toHttpsUrl(site?.thumb?.url);
    results.push({
      title: String(site?.title || site?.description || "Visual match").trim(),
      url,
      description: String(site?.description || "").trim() || null,
      contentUrl,
      thumbnailUrl,
      imageUrl: thumbnailUrl || contentUrl || null,
      domain: String(site?.domain || "").replace(/^www\./i, "") || getDomain(url),
      width: Number(site?.originalImage?.width) || null,
      height: Number(site?.originalImage?.height) || null,
    });
    if (results.length >= maxItems) {
      return { yandexUrl, tags, ocr, results };
    }
  }

  for (const thumb of init.cbirSimilar?.thumbs || []) {
    const linkRaw = thumb?.linkUrl || thumb?.url || "";
    let imgUrlParam = null;
    if (linkRaw) {
      try {
        imgUrlParam = new URL(linkRaw, YANDEX_ORIGIN).searchParams.get("img_url");
      } catch {
        imgUrlParam = null;
      }
    }
    const url = cleanResultUrl(thumb?.snippet?.url || imgUrlParam);
    if (!url || seen.has(url)) continue;
    seen.add(url);

    const thumbnailUrl = toHttpsUrl(thumb?.imageUrl || thumb?.thumb);
    const contentUrl = toHttpsUrl(imgUrlParam);
    results.push({
      title: String(thumb?.title || thumb?.snippet?.title || "Similar image").trim(),
      url,
      description: null,
      contentUrl,
      thumbnailUrl,
      imageUrl: thumbnailUrl || contentUrl || null,
      domain: getDomain(url),
      width: null,
      height: null,
    });
    if (results.length >= maxItems) break;
  }

  return { yandexUrl, tags, ocr, results };
}

async function downloadImageBytes(imageUrl, timeoutMs = 15_000) {
  const res = await fetch(imageUrl, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch image URL (HTTP ${res.status})`);
  }
  const mimeType = String(res.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!mimeType.startsWith("image/")) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`URL did not return an image (${mimeType || "unknown content-type"})`);
  }
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > MAX_IMAGE_BYTES) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error("Image exceeds 15 MB limit");
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error("Downloaded image is empty");
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("Image exceeds 15 MB limit");
  return { bytes, mimeType };
}

async function lensByBuffer(
  imageBytes,
  {
    fileName = "image.jpg",
    mimeType = "image/jpeg",
    width = 0,
    height = 0,
    hl = "en",
    timeoutMs = 20_000,
  } = {}
) {
  if (!imageBytes || !imageBytes.length) {
    throw new Error("Image buffer is empty");
  }

  const mime = String(mimeType || "image/jpeg").split(";")[0].trim().toLowerCase();
  const blob =
    typeof Blob !== "undefined" && imageBytes instanceof Blob
      ? imageBytes
      : new Blob([imageBytes], { type: mime });

  const form = new FormData();
  form.append("encoded_image", blob, fileName);
  if (width > 0 && height > 0) {
    form.append("original_width", String(Math.round(width)));
    form.append("original_height", String(Math.round(height)));
    form.append("processed_image_dimensions", `${Math.round(width)},${Math.round(height)}`);
  }

  const uploadUrl = `${LENS_ORIGIN}/v3/upload?hl=${encodeURIComponent(hl)}&re=df&stcs=${Date.now()}`;
  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      Origin: LENS_ORIGIN,
      Referer: `${LENS_ORIGIN}/`,
      Cookie: CONSENT_COOKIE,
    },
    body: form,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });

  const loc = res.headers.get("location");
  await res.body?.cancel?.().catch(() => {});

  if (res.status >= 300 && res.status < 400 && loc) {
    return parseLensRedirect(loc);
  }
  throw new Error(`Google Lens upload failed (HTTP ${res.status})`);
}

async function lensByUrl(imageUrl, { hl = "en", timeoutMs = 20_000 } = {}) {
  const target = String(imageUrl || "").trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error("A valid http(s) image URL is required");
  }

  const endpoint = `${LENS_ORIGIN}/uploadbyurl?url=${encodeURIComponent(target)}&hl=${encodeURIComponent(hl)}`;
  const res = await fetch(endpoint, {
    headers: {
      ...DEFAULT_HEADERS,
      Referer: `${LENS_ORIGIN}/`,
      Cookie: CONSENT_COOKIE,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });

  const loc = res.headers.get("location");
  await res.body?.cancel?.().catch(() => {});

  if (res.status >= 300 && res.status < 400 && loc) {
    return parseLensRedirect(loc);
  }
  throw new Error(`Google Lens uploadbyurl failed (HTTP ${res.status})`);
}

async function visualSearchByBuffer(
  imageBytes,
  { fileName = "image.jpg", mimeType = "image/jpeg", limit = 5, timeoutMs = 25_000 } = {}
) {
  if (!imageBytes || !imageBytes.length) {
    throw new Error("Image buffer is empty");
  }

  const mime = String(mimeType || "image/jpeg").split(";")[0].trim().toLowerCase();
  const blob =
    typeof Blob !== "undefined" && imageBytes instanceof Blob
      ? imageBytes
      : new Blob([imageBytes], { type: mime });

  const form = new FormData();
  form.append("upfile", blob, fileName);

  const reqParam = JSON.stringify({ blocks: [{ block: "b-page_type_search-by-image__link" }] });
  const uploadUrl = `${YANDEX_ORIGIN}/images/search?rpt=imageview&format=json&request=${encodeURIComponent(reqParam)}`;
  const upRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      Origin: YANDEX_ORIGIN,
      Referer: `${YANDEX_ORIGIN}/images/`,
    },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!upRes.ok) {
    throw new Error(`Yandex visual upload failed (HTTP ${upRes.status})`);
  }

  const cookie = cookiesFrom(upRes);
  const upJson = await upRes.json().catch(() => null);
  const params = upJson?.blocks?.[0]?.params || {};
  const cbirId = params.cbirId || "";
  const originalImageUrl = params.originalImageUrl || "";
  if (!cbirId || !originalImageUrl) {
    throw new Error("Yandex visual upload did not return cbirId/originalImageUrl");
  }

  const resultsUrl = `${YANDEX_ORIGIN}/images/search?rpt=imageview&url=${encodeURIComponent(
    originalImageUrl
  )}&cbir_id=${encodeURIComponent(cbirId)}`;
  const pageRes = await fetch(resultsUrl, {
    headers: {
      ...DEFAULT_HEADERS,
      Referer: `${YANDEX_ORIGIN}/images/`,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!pageRes.ok) {
    throw new Error(`Yandex visual search failed (HTTP ${pageRes.status})`);
  }
  const html = await pageRes.text();
  if (isCaptchaHit(pageRes.url, html)) {
    throw new Error("Yandex visual search returned a CAPTCHA");
  }

  const parsed = parseYandexVisualSearch(html, limit);
  return {
    source: "yandex_visual",
    yandexUrl: parsed.yandexUrl || resultsUrl,
    cbirId,
    uploadedImageUrl: originalImageUrl,
    tags: parsed.tags,
    ocr: parsed.ocr,
    results: parsed.results,
  };
}

async function visualSearchByUrl(imageUrl, { limit = 5, timeoutMs = 25_000 } = {}) {
  const target = String(imageUrl || "").trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error("A valid http(s) image URL is required");
  }

  const pageUrl = `${YANDEX_ORIGIN}/images/search?rpt=imageview&url=${encodeURIComponent(target)}`;
  const res = await fetch(pageUrl, {
    headers: {
      ...DEFAULT_HEADERS,
      Referer: `${YANDEX_ORIGIN}/images/`,
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Yandex visual search failed (HTTP ${res.status})`);
  }
  const html = await res.text();
  if (isCaptchaHit(res.url, html)) {
    throw new Error("Yandex visual search returned a CAPTCHA");
  }

  const parsed = parseYandexVisualSearch(html, limit);
  if (!parsed.results.length) {
    try {
      const downloaded = await downloadImageBytes(target, Math.min(timeoutMs, 15_000));
      return await visualSearchByBuffer(downloaded.bytes, {
        mimeType: downloaded.mimeType,
        limit,
        timeoutMs,
      });
    } catch {
      // Return empty parsed result if buffer fallback cannot fetch the image
    }
  }

  return {
    source: "yandex_visual",
    yandexUrl: parsed.yandexUrl || pageUrl,
    tags: parsed.tags,
    ocr: parsed.ocr,
    results: parsed.results,
  };
}

async function searchLens(
  input,
  { fileName = "image.jpg", mimeType = "image/jpeg", width = 0, height = 0, limit = 5, hl = "en" } = {}
) {
  const isUrl = typeof input === "string" && /^https?:\/\//i.test(input.trim());
  const target = isUrl ? input.trim() : input;

  const [lensRes, visualRes] = await Promise.allSettled([
    isUrl
      ? lensByUrl(target, { hl })
      : lensByBuffer(target, { fileName, mimeType, width, height, hl }),
    isUrl
      ? visualSearchByUrl(target, { limit })
      : visualSearchByBuffer(target, { fileName, mimeType, limit }),
  ]);

  let googleLens = lensRes.status === "fulfilled" ? lensRes.value : null;
  if (isUrl && !googleLens) {
    try {
      const downloaded = await downloadImageBytes(target);
      googleLens = await lensByBuffer(downloaded.bytes, {
        mimeType: downloaded.mimeType,
        hl,
      });
    } catch {
      // Keep null if URL download or buffer upload fallback fails
    }
  }

  const visual = visualRes.status === "fulfilled" ? visualRes.value : null;
  const results = visual?.results || [];

  if (!googleLens && !results.length) {
    const errMsg =
      (lensRes.status === "rejected" && lensRes.reason?.message) ||
      (visualRes.status === "rejected" && visualRes.reason?.message) ||
      "Visual search returned no results";
    throw new Error(errMsg);
  }

  return {
    source: visual?.source || "google_lens",
    googleLensUrl: googleLens?.url || null,
    yandexUrl: visual?.yandexUrl || null,
    vsrid: googleLens?.vsrid || null,
    tags: visual?.tags || [],
    ocr: visual?.ocr || null,
    results,
  };
}

export {
  DEFAULT_HEADERS,
  LENS_ORIGIN,
  YANDEX_ORIGIN,
  parseLensRedirect,
  parseYandexVisualSearch,
  lensByBuffer,
  lensByUrl,
  visualSearchByBuffer,
  visualSearchByUrl,
  searchLens,
};

export default {
  lensByBuffer,
  lensByUrl,
  visualSearchByBuffer,
  visualSearchByUrl,
  searchLens,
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
  const target = process.argv[2];
  if (!target || !/^https?:\/\//i.test(target)) {
    console.error("Usage: node lens.js <image-url> [limit] [hl]");
    process.exit(1);
  }
  const limit = Number(process.argv[3]) || 5;
  const hl = process.argv[4] || "en";
  searchLens(target, { limit, hl })
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
