// Pure Node.js fetch scraper for Android APKs (Play Store metadata + d.apkpure.net downloads)
// Zero imports / zero dependencies — requires Node.js 18+ (global fetch, URL, AbortSignal, Buffer)

const PLAY_ORIGIN = "https://play.google.com";
const APKPURE_ORIGIN = "https://apkpure.com";
const APKPURE_DL_ORIGIN = "https://d.apkpure.net";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_HEADERS = {
  "User-Agent": DEFAULT_UA,
  "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

const DOWNLOAD_HEADERS = {
  "User-Agent": DEFAULT_UA,
};

const PKG_RE = /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+$/;
const NON_PKG_EXT_RE = /\.(?:html?|php|aspx?|jsp|x?apk|zip|rar|7z|pdf|txt|json|xml|js|mjs|cjs|css|png|jpe?g|webp|gif|svg|mp[34]|mkv|webm)$/i;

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
  return decodeHtml(String(str || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`;
}

function extractVersionFromFilename(filename) {
  const s = String(filename || "").trim();
  if (!s) return null;
  const m = s.match(/_([0-9]+(?:\.[0-9A-Za-z-]+)*)_APKPure\.(?:x?apk)$/i);
  if (m) return m[1];
  const m2 = s.match(/_v?(\d+\.\d+(?:\.\d+)*)\.(?:x?apk)$/i);
  return m2 ? m2[1] : null;
}

function toAbsPlayUrl(raw) {
  const s = decodeHtml(String(raw || "")).trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s, PLAY_ORIGIN).toString();
  } catch {
    return null;
  }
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

function isValidPackageId(value) {
  const s = String(value || "").trim();
  if (!s || s.length > 200) return false;
  if (NON_PKG_EXT_RE.test(s)) return false;
  return PKG_RE.test(s);
}

function isApkUrl(value) {
  if (typeof value !== "string") return false;
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "play.google.com") {
      return /^\/store\/apps\/details/i.test(u.pathname) || Boolean(u.searchParams.get("id"));
    }
    return /^(?:(?:www|d)\.)?apkpure\.(?:com|net)$/i.test(host);
  } catch {
    return false;
  }
}

function extractPackageId(input) {
  if (!input) return null;

  if (typeof input === "object") {
    const candidate = input.packageId || input.id || input.url || input.apkpureUrl;
    return candidate && candidate !== input ? extractPackageId(candidate) : null;
  }

  const raw = String(input).trim();
  if (!raw) return null;

  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();

      if (host === "play.google.com") {
        const id = u.searchParams.get("id");
        return isValidPackageId(id) ? id.trim() : null;
      }

      if (/^(?:www\.)?d\.apkpure\.(?:net|com)$/i.test(host) || /^d\.apkpure\.(?:net|com)$/i.test(host)) {
        const m = u.pathname.match(/^\/b\/(?:APK|XAPK)\/([^/?#]+)/i);
        if (m) {
          const id = decodeURIComponent(m[1]).trim();
          return isValidPackageId(id) ? id : null;
        }
        return null;
      }

      if (/^(?:www\.)?apkpure\.(?:com|net)$/i.test(host)) {
        const segs = u.pathname
          .split("/")
          .map((seg) => {
            try {
              return decodeURIComponent(seg).trim();
            } catch {
              return seg.trim();
            }
          })
          .filter(Boolean);
        while (
          segs.length &&
          /^(?:download|versions|old-versions|how-to-install|faq|pre-register|amp)$/i.test(
            segs[segs.length - 1]
          )
        ) {
          segs.pop();
        }
        for (let i = segs.length - 1; i >= 0; i--) {
          if (isValidPackageId(segs[i])) return segs[i];
        }
        return null;
      }

      return null;
    } catch {
      return null;
    }
  }

  // Relative Play Store details link
  if (raw.startsWith("/store/apps/details")) {
    try {
      const u = new URL(raw, PLAY_ORIGIN);
      const id = u.searchParams.get("id");
      return isValidPackageId(id) ? id.trim() : null;
    } catch {
      return null;
    }
  }

  return isValidPackageId(raw) ? raw : null;
}

function extractBalancedJson(str, startIdx) {
  if (typeof str !== "string" || startIdx < 0 || startIdx >= str.length) return null;
  const open = str[startIdx];
  if (open !== "[" && open !== "{") return null;

  const stack = [open === "[" ? "]" : "}"];
  let inString = false;
  let quoteChar = '"';
  let escaped = false;

  for (let i = startIdx + 1; i < str.length; i++) {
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
    } else if (ch === "[") {
      stack.push("]");
    } else if (ch === "{") {
      stack.push("}");
    } else if (ch === "]" || ch === "}") {
      if (stack[stack.length - 1] !== ch) return null;
      stack.pop();
      if (stack.length === 0) return str.slice(startIdx, i + 1);
    }
  }
  return null;
}

function extractInitDataCallback(html, key) {
  const src = String(html || "");
  const escapedKey = String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const markerRe = new RegExp(
    `AF_initDataCallback\\(\\{\\s*key\\s*:\\s*['"]${escapedKey}['"][\\s\\S]*?\\bdata\\s*:\\s*`
  );
  const m = markerRe.exec(src);
  if (!m) return null;
  const start = m.index + m[0].length;
  const jsonText = extractBalancedJson(src, start);
  if (!jsonText) return null;
  try {
    return JSON.parse(jsonText);
  } catch {
    return null;
  }
}

function buildResultItem({
  packageId,
  title,
  developer = null,
  rating = null,
  ratingText = null,
  installs = null,
  icon = null,
  summary = "",
  url = null,
}) {
  const pkg = String(packageId || "").trim();
  const absUrl = toAbsPlayUrl(url) || `${PLAY_ORIGIN}/store/apps/details?id=${encodeURIComponent(pkg)}`;
  const numericRating = typeof rating === "number" && Number.isFinite(rating) ? Number(rating.toFixed(2)) : null;
  return {
    packageId: pkg,
    title: title ? decodeHtml(title) : pkg,
    developer: developer ? decodeHtml(developer) : null,
    rating: numericRating,
    ratingText: ratingText ? String(ratingText).trim() : numericRating !== null ? numericRating.toFixed(1) : null,
    installs: installs ? String(installs).trim() : null,
    icon: icon ? decodeHtml(icon) : null,
    summary: summary ? stripTags(summary).slice(0, 200) : "",
    url: absUrl,
    apkpureUrl: `${APKPURE_ORIGIN}/app/${pkg}`,
  };
}

async function searchApps(
  query,
  { limit = 10, lang = "en", country = "ID", timeoutMs = 20_000 } = {}
) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Query is required");

  const limitNum = Math.max(1, Math.min(50, Number(limit) || 10));
  const params = new URLSearchParams({
    q,
    c: "apps",
    hl: lang || "en",
    gl: country || "ID",
  });
  const searchUrl = `${PLAY_ORIGIN}/store/search?${params.toString()}`;

  const res = await fetch(searchUrl, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const html = await res.text();
  if (isCloudflareChallenge(res, html)) {
    throw new Error(`Cloudflare challenge blocked access to ${searchUrl}`);
  }
  if (!res.ok) {
    throw new Error(`Play Store search responded HTTP ${res.status}`);
  }

  const results = [];
  const seen = new Set();
  const pushUnique = (item) => {
    if (!item || !isValidPackageId(item.packageId)) return;
    const key = item.packageId.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(buildResultItem(item));
  };

  const ds4 = extractInitDataCallback(html, "ds:4");
  const sections = Array.isArray(ds4?.[0]?.[1]) ? ds4[0][1] : [];

  for (const sec of sections) {
    const feat = sec?.[23]?.[16];
    if (feat && typeof feat === "object") {
      const featUrl = feat?.[2]?.[41]?.[0]?.[2] || null;
      const featPkg = extractPackageId(featUrl) || feat?.[11]?.[0]?.[0] || null;
      if (featPkg) {
        pushUnique({
          packageId: featPkg,
          title: feat?.[2]?.[0]?.[0] || null,
          developer: feat?.[2]?.[68]?.[0] || null,
          ratingText: feat?.[2]?.[51]?.[0]?.[0] || null,
          rating: feat?.[2]?.[51]?.[0]?.[1] ?? null,
          installs: feat?.[2]?.[13]?.[0] || null,
          icon: feat?.[2]?.[95]?.[0]?.[3]?.[2] || null,
          summary: feat?.[2]?.[73]?.[0]?.[1] || "",
          url: featUrl,
        });
      }
    }

    const list = sec?.[22]?.[0];
    if (Array.isArray(list)) {
      for (const entry of list) {
        const core = entry?.[0];
        if (!Array.isArray(core)) continue;
        const itemUrl = core?.[10]?.[4]?.[2] || null;
        const pkg = core?.[0]?.[0] || extractPackageId(itemUrl) || null;
        if (!pkg) continue;
        pushUnique({
          packageId: pkg,
          title: core?.[3] || null,
          developer: core?.[14] || null,
          ratingText: core?.[4]?.[0] || null,
          rating: core?.[4]?.[1] ?? null,
          installs: null,
          icon: core?.[1]?.[3]?.[2] || null,
          summary: core?.[13]?.[1] || "",
          url: itemUrl,
        });
      }
    }
  }

  // Fallback if ds:4 layout changes
  if (!results.length) {
    const linkRe = /\/store\/apps\/details\?id=([a-zA-Z0-9._]+)/g;
    let m;
    while ((m = linkRe.exec(html)) !== null) {
      const pkg = m[1].trim();
      if (!isValidPackageId(pkg)) continue;
      pushUnique({ packageId: pkg, title: pkg });
      if (results.length >= limitNum) break;
    }
  }

  const sliced = results.slice(0, limitNum);
  return {
    query: q,
    country: country || "ID",
    lang: lang || "en",
    total: sliced.length,
    results: sliced,
  };
}

async function getAppDetail(
  input,
  { lang = "en", country = "ID", throwOnNotFound = false, timeoutMs = 20_000 } = {}
) {
  const packageId = extractPackageId(input);
  if (!packageId) throw new Error(`Invalid APK URL or package ID: ${input}`);

  const params = new URLSearchParams({
    id: packageId,
    hl: lang || "en",
    gl: country || "ID",
  });
  const detailUrl = `${PLAY_ORIGIN}/store/apps/details?${params.toString()}`;

  const res = await fetch(detailUrl, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const html = await res.text();
  if (isCloudflareChallenge(res, html)) {
    throw new Error(`Cloudflare challenge blocked access to ${detailUrl}`);
  }
  if (res.status === 404) {
    if (throwOnNotFound) throw new Error(`App not found on Play Store: ${packageId}`);
    return null;
  }
  if (!res.ok) {
    throw new Error(`Play Store detail responded HTTP ${res.status} for ${packageId}`);
  }

  let ld = null;
  const ldMatch = html.match(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
  if (ldMatch) {
    try {
      ld = JSON.parse(ldMatch[1]);
    } catch {
      ld = null;
    }
  }

  const ds5 = extractInitDataCallback(html, "ds:5");
  const d = ds5?.[1]?.[2];

  const ratingRaw =
    typeof d?.[51]?.[0]?.[1] === "number"
      ? d[51][0][1]
      : ld?.aggregateRating?.ratingValue !== undefined
        ? Number(ld.aggregateRating.ratingValue)
        : null;
  const rating = typeof ratingRaw === "number" && Number.isFinite(ratingRaw) ? Number(ratingRaw.toFixed(2)) : null;
  const ratingsCountRaw = d?.[51]?.[2]?.[1] ?? ld?.aggregateRating?.ratingCount ?? null;
  const ratingsCount = ratingsCountRaw !== null && Number.isFinite(Number(ratingsCountRaw)) ? Number(ratingsCountRaw) : null;
  const rawVersion = d?.[140]?.[0]?.[0]?.[0];
  const version = typeof rawVersion === "string" && rawVersion.trim() && !/varies/i.test(rawVersion) ? rawVersion.trim() : null;
  const androidVersionRaw = d?.[140]?.[1]?.[1]?.[0]?.[0]?.[1];
  const androidVersion = typeof androidVersionRaw === "string" && androidVersionRaw.trim() ? androidVersionRaw.trim() : null;
  const updatedRaw = d?.[145]?.[0]?.[0];
  const updated = typeof updatedRaw === "string" && updatedRaw.trim() ? updatedRaw.trim() : null;

  return {
    packageId,
    title: d?.[0]?.[0] ? decodeHtml(d[0][0]) : ld?.name ? decodeHtml(ld.name) : packageId,
    developer: d?.[68]?.[0] ? decodeHtml(d[68][0]) : ld?.author?.name ? decodeHtml(ld.author.name) : null,
    category: d?.[79]?.[0]?.[0]?.[0] ? decodeHtml(d[79][0][0][0]) : ld?.applicationCategory || null,
    installs: d?.[13]?.[0] || null,
    installsExact: typeof d?.[13]?.[2] === "number" ? d[13][2] : null,
    rating,
    ratingText: d?.[51]?.[0]?.[0] || (rating !== null ? rating.toFixed(1) : null),
    ratingsCount,
    icon: d?.[95]?.[0]?.[3]?.[2] || ld?.image || null,
    version,
    updated,
    androidVersion,
    summary: stripTags(d?.[73]?.[0]?.[1] || ld?.description || ""),
    url: `${PLAY_ORIGIN}/store/apps/details?id=${encodeURIComponent(packageId)}`,
    apkpureUrl: `${APKPURE_ORIGIN}/app/${packageId}`,
  };
}

async function probeApkpureVariant(packageId, format, { verifyCdn = true, timeoutMs = 20_000 } = {}) {
  const fmt = String(format || "APK").toUpperCase() === "XAPK" ? "XAPK" : "APK";
  const endpoint = `${APKPURE_DL_ORIGIN}/b/${fmt}/${encodeURIComponent(packageId)}?version=latest`;

  const res = await fetch(endpoint, {
    method: "HEAD",
    headers: DEFAULT_HEADERS,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (isCloudflareChallenge(res, "")) {
    throw new Error(`Cloudflare challenge blocked access to ${endpoint}`);
  }
  if (res.status !== 301 && res.status !== 302 && res.status !== 303 && res.status !== 307 && res.status !== 308) {
    return null;
  }

  const rawLocation = res.headers.get("location");
  if (!rawLocation || rawLocation === "/") return null;

  let downloadUrl;
  let locUrl;
  try {
    locUrl = new URL(rawLocation, endpoint);
    if (locUrl.protocol !== "http:" && locUrl.protocol !== "https:") return null;
    downloadUrl = locUrl.toString();
  } catch {
    return null;
  }

  let filename = locUrl.searchParams.get("filename") || "";
  if (!filename) {
    filename = `${packageId}.${fmt.toLowerCase()}`;
  }
  let sizeBytes = Number(locUrl.searchParams.get("full_size") || 0);
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) sizeBytes = 0;
  let contentType =
    fmt === "XAPK"
      ? "application/xapk-package-archive"
      : "application/vnd.android.package-archive";

  if (verifyCdn) {
    try {
      const cdnRes = await fetch(downloadUrl, {
        method: "HEAD",
        headers: DOWNLOAD_HEADERS,
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (cdnRes.ok) {
        const cl = Number(cdnRes.headers.get("content-length") || 0);
        if (Number.isFinite(cl) && cl > 0) sizeBytes = cl;
        const ct = cdnRes.headers.get("content-type");
        if (ct && ct.trim()) contentType = ct.split(";")[0].trim();
      }
    } catch {
      // Non-fatal: keep query metadata from redirect URL.
    }
  }

  return {
    format: fmt,
    filename,
    version: extractVersionFromFilename(filename),
    size: formatBytes(sizeBytes),
    sizeBytes,
    contentType,
    downloadUrl,
  };
}

async function downloadApk(
  input,
  {
    format = "auto",
    includeDetail = true,
    verifyCdn = true,
    lang = "en",
    country = "ID",
    timeoutMs = 20_000,
  } = {}
) {
  const packageId = extractPackageId(input);
  if (!packageId) {
    throw new Error(`Invalid APK URL or package ID: ${input}`);
  }

  let requestedFormat = String(format || "auto").trim().toLowerCase();
  if (
    requestedFormat === "auto" &&
    typeof input === "string" &&
    /\/b\/XAPK\//i.test(input)
  ) {
    requestedFormat = "xapk";
  }
  if (requestedFormat !== "auto" && requestedFormat !== "apk" && requestedFormat !== "xapk") {
    throw new Error(`Unsupported format: ${format} (use "auto", "apk", or "xapk")`);
  }

  const [apkVar, xapkVar, detail] = await Promise.all([
    probeApkpureVariant(packageId, "APK", { verifyCdn, timeoutMs }),
    probeApkpureVariant(packageId, "XAPK", { verifyCdn, timeoutMs }),
    includeDetail ? getAppDetail(packageId, { lang, country, timeoutMs }).catch(() => null) : Promise.resolve(null),
  ]);

  let primary = null;
  if (requestedFormat === "apk") {
    primary = apkVar;
    if (!primary) throw new Error(`APK not found on APKPure for package: ${packageId}`);
  } else if (requestedFormat === "xapk") {
    primary = xapkVar;
    if (!primary) throw new Error(`XAPK not found on APKPure for package: ${packageId}`);
  } else {
    primary = apkVar || xapkVar;
    if (!primary) throw new Error(`APK/XAPK not found on APKPure for package: ${packageId}`);
  }

  const fallbackTitle = primary.filename.replace(/_[^_]+_APKPure\.(?:x?apk)$/i, "").replace(/\.(?:x?apk)$/i, "");
  return {
    packageId,
    title: detail?.title || fallbackTitle || packageId,
    developer: detail?.developer || null,
    category: detail?.category || null,
    version: primary.version || detail?.version || null,
    updated: detail?.updated || null,
    androidVersion: detail?.androidVersion || null,
    rating: detail?.rating ?? null,
    ratingText: detail?.ratingText || null,
    installs: detail?.installs || null,
    icon: detail?.icon || null,
    summary: detail?.summary || null,
    url: `${PLAY_ORIGIN}/store/apps/details?id=${encodeURIComponent(packageId)}`,
    apkpureUrl: `${APKPURE_ORIGIN}/app/${packageId}`,
    format: primary.format,
    filename: primary.filename,
    size: primary.size,
    sizeBytes: primary.sizeBytes,
    contentType: primary.contentType,
    downloadUrl: primary.downloadUrl,
    variants: { apk: apkVar, xapk: xapkVar },
    headers: { ...DOWNLOAD_HEADERS },
  };
}

async function readResponseBytesBounded(res, maxBytes) {
  const clHeader = res.headers?.get?.("content-length");
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > 0 && cl > maxBytes) {
      throw new Error(`APK download exceeds maxBytes limit (${cl} > ${maxBytes})`);
    }
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`APK download exceeds maxBytes limit (${buf.length} > ${maxBytes})`);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const parts = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    total += chunk.length;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation errors.
      }
      throw new Error(`APK download exceeds maxBytes limit (${total} > ${maxBytes})`);
    }
    parts.push(chunk);
  }

  return Buffer.concat(parts, total);
}

async function downloadApkBuffer(
  input,
  { format = "auto", maxBytes = 1024 * 1024 * 1024, timeoutMs = 120_000 } = {}
) {
  const info =
    input && typeof input === "object" && input.downloadUrl
      ? input
      : await downloadApk(input, { format, timeoutMs });

  const headers = { ...DOWNLOAD_HEADERS, ...(info.headers || {}) };
  const res = await fetch(info.downloadUrl, {
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`APK download responded HTTP ${res.status}`);
  }
  const buffer = await readResponseBytesBounded(res, maxBytes);
  return {
    ...info,
    bytes: buffer.length,
    buffer,
  };
}

// Callable unified helper: apk("wa") -> search, apk("https://...") -> download, apk.dl("url") -> download
async function apk(input, opts = {}) {
  if (isApkUrl(input)) {
    return downloadApk(input, opts);
  }
  return searchApps(input, opts);
}

apk.dl = downloadApk;
apk.download = downloadApk;
apk.search = searchApps;
apk.detail = getAppDetail;
apk.buffer = downloadApkBuffer;
apk.isUrl = isApkUrl;
apk.extractPackageId = extractPackageId;

const scrapeApkpure = apk;

export {
  PLAY_ORIGIN,
  APKPURE_ORIGIN,
  APKPURE_DL_ORIGIN,
  DEFAULT_HEADERS,
  DOWNLOAD_HEADERS,
  isApkUrl,
  extractPackageId,
  searchApps,
  getAppDetail,
  downloadApk,
  downloadApkBuffer,
  apk,
  scrapeApkpure,
};

export default apk;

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
        "  node scrape/apkpure.js <query | url>",
        "  node scrape/apkpure.js --search <query> [limit]",
        "  node scrape/apkpure.js --dl <url|packageId> [apk|xapk]",
        "  node scrape/apkpure.js --detail <url|packageId>",
      ].join("\n")
    );
    process.exit(1);
  }

  let run;
  if (first === "--search") {
    if (!args[1]) {
      console.error("Usage: node scrape/apkpure.js --search <query> [limit]");
      process.exit(1);
    }
    run = searchApps(args[1], { limit: Number(args[2]) || 10 });
  } else if (first === "--dl") {
    if (!args[1]) {
      console.error("Usage: node scrape/apkpure.js --dl <url|packageId> [apk|xapk]");
      process.exit(1);
    }
    run = downloadApk(args[1], { format: args[2] || "auto" });
  } else if (first === "--detail") {
    if (!args[1]) {
      console.error("Usage: node scrape/apkpure.js --detail <url|packageId>");
      process.exit(1);
    }
    run = getAppDetail(args[1], { throwOnNotFound: true });
  } else {
    run = apk(first);
  }

  run
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
