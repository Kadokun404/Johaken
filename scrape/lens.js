// Pure Node.js fetch scraper for Google Lens (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, FormData, Blob, URL)
//
// Note: Google's lens.google.com/v3/upload and /uploadbyurl endpoints work
// directly via pure fetch and return a 303 redirect to the live Google Lens
// search URL (www.google.com/search?vsrid=...). Fetching the search results
// HTML itself is gated by Google's JS/SG_SS check, so this module returns the
// shareable Lens URL directly without attempting to bypass any check.

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const LENS_ORIGIN = "https://lens.google.com";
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
    note: "Open url in a browser to view full Google Lens results (Google search HTML requires JS).",
  };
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

export {
  DEFAULT_HEADERS,
  LENS_ORIGIN,
  parseLensRedirect,
  lensByBuffer,
  lensByUrl,
};

export default {
  lensByBuffer,
  lensByUrl,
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
    console.error("Usage: node lens.js <image-url> [hl]");
    process.exit(1);
  }
  const hl = process.argv[3] || "en";
  lensByUrl(target, { hl })
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
