// Pure Node.js fetch scraper for sfile.co (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch)

const ORIGIN = "https://sfile.co";
const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
};
const SFILE_URL_RE = /^https?:\/\/(?:www\.)?sfile\.co\/(?!search|latest|trends|signin|signup|download\/)([A-Za-z0-9]{6,})\/?(?:[?#].*)?$/i;
const DIRECT_RE = /https?:\\?\/\\?\/download\d*\.sfile\.co\\?\/downloadfile\\?\/[^"'\s<>\\]*(?:\\\/[^"'\s<>\\]*)*/;

function isSfileUrl(value) {
  return SFILE_URL_RE.test(String(value || "").trim());
}

function decodeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .trim();
}

function cookiesFrom(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return list.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
}

async function getHtml(url, { cookie = "", referer = ORIGIN + "/", timeoutMs = 25_000 } = {}) {
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, Referer: referer, ...(cookie ? { Cookie: cookie } : {}) },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`sfile.co responded ${res.status}`);
  return { html: await res.text(), cookie: cookiesFrom(res), url: res.url };
}

function parseSize(text) {
  const m = String(text || "").match(/([\d.,]+)\s*(B|KB|MB|GB|TB)\b/i);
  if (!m) return 0;
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[m[2].toUpperCase()];
  return Math.round(parseFloat(m[1].replace(/,/g, "")) * mult);
}

function parseSearchPage(html, seen) {
  const items = [];
  const re =
    /<a href="(https:\/\/sfile\.co\/[A-Za-z0-9]{6,})"[^>]*class="search-result-link block[^>]*>\s*([\s\S]*?)\s*<\/a>\s*<p[^>]*>\s*([\s\S]*?)\s*<\/p>/g;
  let m;
  while ((m = re.exec(html))) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const title = decodeHtml(m[2].replace(/<[^>]+>/g, ""));
    const [size = "", date = ""] = decodeHtml(m[3].replace(/<[^>]+>/g, ""))
      .split("•")
      .map((s) => s.trim());
    items.push({
      id: m[1].split("/").pop(),
      title,
      size,
      sizeBytes: parseSize(size),
      date,
      ext: (title.match(/\.([A-Za-z0-9]{1,8})$/) || [])[1]?.toLowerCase() || "",
      url: m[1]
    });
  }
  return items;
}

function matchScore(title, words) {
  const raw = String(title || "").toLowerCase();
  const norm = raw.replace(/[^a-z0-9]+/g, " ");
  let hits = 0;
  for (const w of words) {
    if (raw.includes(w) || norm.includes(w)) hits += 1;
  }
  return hits;
}

// Search by query -> [{ title, size, sizeBytes, date, url, id, ext }]
async function searchSfile(query, { page = 1, limit = 10, maxPages = 3 } = {}) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Query is required");

  const words = [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))];
  const seen = new Set();
  const pool = [];
  let firstTotal = 0;

  const pagesToFetch = words.length > 1 ? Math.max(1, Number(maxPages) || 1) : 1;
  for (let offset = 0; offset < pagesToFetch; offset++) {
    const curPage = page + offset;
    const url = `${ORIGIN}/search?q=${encodeURIComponent(q)}${curPage > 1 ? `&page=${curPage}` : ""}`;
    const { html } = await getHtml(url);
    if (offset === 0) {
      firstTotal = Number((html.match(/(\d+)\s+results? for/i) || [])[1] || 0);
    }
    const pageItems = parseSearchPage(html, seen);
    if (!pageItems.length) break;
    pool.push(...pageItems);

    if (words.length <= 1) {
      if (pool.length >= limit) break;
    } else {
      const exactCount = pool.filter((item) => matchScore(item.title, words) === words.length).length;
      if (exactCount >= limit) break;
      if (!new RegExp(`[?&]page=${curPage + 1}\\b`).test(html)) break;
    }
  }

  let results = pool;
  if (words.length > 1 && pool.length) {
    const scored = pool.map((item, idx) => ({
      item,
      idx,
      score: matchScore(item.title, words)
    }));
    const exact = scored.filter((s) => s.score === words.length);
    if (exact.length) {
      results = exact.map((s) => s.item);
    } else {
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
      const partial = scored.filter((s) => s.score > 0);
      results = (partial.length ? partial : scored).map((s) => s.item);
    }
  }

  const sliced = results.slice(0, limit);
  const total = words.length > 1 ? results.length : firstTotal || sliced.length;
  return { query: q, page, total, results: sliced };
}

// Resolve a file page link -> { title, size, uploader, description, downloadUrl, filename, headers }
async function getSfileDownload(link) {
  const clean = String(link || "").trim();
  if (!isSfileUrl(clean)) throw new Error("Not a valid sfile.co file link");
  const id = clean.match(SFILE_URL_RE)[1];
  const page = await getHtml(`${ORIGIN}/${id}`);

  const title = decodeHtml((page.html.match(/<title>\s*Download\s+([\s\S]*?)\s*\(/i) || [])[1] || id);
  const size = decodeHtml((page.html.match(/<title>[^<]*\(([^,)]+),\s*([^)]+)\)/i) || [])[2] || "");
  const uploader = decodeHtml((page.html.match(/diunggah oleh\s+([^<.]+)/i) || page.html.match(/uploaded by\s+([^<.]+)/i) || [])[1] || "");
  const description = decodeHtml((page.html.match(/og:description" content="([^"]*)"/) || [])[1] || "");

  const dwPath = (page.html.match(/data-dw-url="([^"]+)"/) || [])[1];
  if (!dwPath) throw new Error("Download button not found (file removed?)");
  const dwUrl = decodeHtml(dwPath);

  const dl = await getHtml(dwUrl, { cookie: page.cookie, referer: page.url });
  const raw = dl.html.match(DIRECT_RE)?.[0];
  if (!raw) throw new Error("Direct download link not found");
  const downloadUrl = raw.replace(/\\\//g, "/").replace(/\\u0026/g, "&");

  return {
    id,
    url: `${ORIGIN}/${id}`,
    title,
    filename: decodeURIComponent(downloadUrl.split("?")[0].split("/").pop() || title),
    size,
    sizeBytes: parseSize(size),
    uploader,
    description,
    downloadUrl,
    headers: {
      ...DEFAULT_HEADERS,
      Referer: dwUrl,
      ...(dl.cookie || page.cookie ? { Cookie: [page.cookie, dl.cookie].filter(Boolean).join("; ") } : {})
    }
  };
}

// Unified: link -> resolve download, otherwise search
async function scrapeSfile(input, opts = {}) {
  return isSfileUrl(input) ? getSfileDownload(input) : searchSfile(input, opts);
}

export { DEFAULT_HEADERS, ORIGIN, isSfileUrl, searchSfile, getSfileDownload, scrapeSfile };
export default { isSfileUrl, searchSfile, getSfileDownload, scrapeSfile };
