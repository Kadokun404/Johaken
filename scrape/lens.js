// Pure Node.js fetch scraper for visual search (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, FormData, Blob, URL)
//
// - Google Lens (lens.google.com/v3/upload and /uploadbyurl) returns a 303
//   redirect to the shareable www.google.com/search?vsrid=... results URL.
// - Bing Visual Search (www.bing.com/images/api/custom/knowledge) returns
//   structured JSON results (titles, page URLs, image URLs, and thumbnails)
//   without JS challenges, used to populate 5-card carousels.

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const LENS_ORIGIN = "https://lens.google.com";
const BING_KNOWLEDGE_URL = "https://www.bing.com/images/api/custom/knowledge";
const CONSENT_COOKIE = "SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVuIAEaBgiA_LyaBg";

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

function parseBingKnowledge(data, limit = 5) {
  const seen = new Set();
  const results = [];
  for (const tag of data?.tags || []) {
    for (const act of tag?.actions || []) {
      const list = act?.data?.value;
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const pageUrl = item?.hostPageUrl || item?.contentUrl || item?.webSearchUrl || "";
        const imageUrl = item?.thumbnailUrl || item?.contentUrl || "";
        if (!pageUrl || seen.has(pageUrl)) continue;
        seen.add(pageUrl);
        results.push({
          title: String(item?.name || "Visual match").trim(),
          url: pageUrl,
          contentUrl: item?.contentUrl || null,
          thumbnailUrl: item?.thumbnailUrl || null,
          imageUrl: imageUrl || null,
          domain: item?.hostPageDisplayUrl
            ? getDomain(/^https?:\/\//i.test(item.hostPageDisplayUrl) ? item.hostPageDisplayUrl : `https://${item.hostPageDisplayUrl}`)
            : getDomain(pageUrl),
        });
        if (results.length >= limit) return results;
      }
    }
  }
  return results;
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
  form.append(
    "knowledgeRequest",
    JSON.stringify({
      imageInfo: {},
      invokedSkillsRequestData: { enableEntityData: true },
      invokedSkills: ["SimilarImages", "PagesIncluding", "BestRepresentativeQuery"],
    })
  );
  form.append("image", blob, fileName);

  const res = await fetch(`${BING_KNOWLEDGE_URL}?iss=sbiupload&modules=SimilarImages,PagesIncluding`, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      Origin: "https://www.bing.com",
      Referer: "https://www.bing.com/images",
    },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Visual search failed (HTTP ${res.status})`);
  const data = await res.json();
  return {
    source: "bing_visual",
    results: parseBingKnowledge(data, limit),
  };
}

async function visualSearchByUrl(imageUrl, { limit = 5, timeoutMs = 25_000 } = {}) {
  const target = String(imageUrl || "").trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error("A valid http(s) image URL is required");
  }

  const qs = `${BING_KNOWLEDGE_URL}?iss=sbi&imgurl=${encodeURIComponent(target)}&modules=SimilarImages,PagesIncluding`;
  const res = await fetch(qs, {
    headers: {
      ...DEFAULT_HEADERS,
      Referer: "https://www.bing.com/images",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Visual search failed (HTTP ${res.status})`);
  const data = await res.json();
  return {
    source: "bing_visual",
    results: parseBingKnowledge(data, limit),
  };
}

async function searchLens(
  input,
  { fileName = "image.jpg", mimeType = "image/jpeg", width = 0, height = 0, limit = 5, hl = "en" } = {}
) {
  const isUrl = typeof input === "string" && /^https?:\/\//i.test(input.trim());
  const [lensRes, visualRes] = await Promise.allSettled([
    isUrl
      ? lensByUrl(input, { hl })
      : lensByBuffer(input, { fileName, mimeType, width, height, hl }),
    isUrl
      ? visualSearchByUrl(input, { limit })
      : visualSearchByBuffer(input, { fileName, mimeType, limit }),
  ]);

  const googleLens = lensRes.status === "fulfilled" ? lensRes.value : null;
  const results = visualRes.status === "fulfilled" ? visualRes.value.results : [];

  if (!googleLens && !results.length) {
    const errMsg =
      (lensRes.status === "rejected" && lensRes.reason?.message) ||
      (visualRes.status === "rejected" && visualRes.reason?.message) ||
      "Visual search returned no results";
    throw new Error(errMsg);
  }

  return {
    googleLensUrl: googleLens?.url || null,
    vsrid: googleLens?.vsrid || null,
    results,
  };
}

export {
  DEFAULT_HEADERS,
  LENS_ORIGIN,
  BING_KNOWLEDGE_URL,
  parseLensRedirect,
  parseBingKnowledge,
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
