// Pure Node.js fetch scraper for xhamster.com (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch)

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const XPLAYER_CFG = {
  id: 1,
  key: 1237489019,
  table: "mK5kEwoGMevnTQcqLdYz-jt394J6xy_10hSIPAROBW8lCUrZiHVDp2gNufsbX7aF",
  order: [4, 5, 1, 0, 2, 3],
};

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
  const match = html.match(/window\.initials\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!match) throw new Error("Failed to locate window.initials in page HTML");
  return JSON.parse(match[1]);
}

async function scrapeVideo(videoUrl, quality = "1080p") {
  const res = await fetch(videoUrl, { headers: DEFAULT_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${videoUrl}`);
  const html = await res.text();
  const initials = extractInitials(html);

  const vm = initials.videoModel || {};
  const ve = initials.videoEntity || {};
  const rawSources = initials.xplayerSettings?.sources || {};
  const revMap = decryptRevMap(initials.xplayerRev);
  const allSources = applyCdnRev(decryptSources(rawSources), revMap);

  const filterByQuality = (items) =>
    quality ? items.filter((item) => item.quality === quality) : items;

  const filteredStandard = {};
  const mp4 = [];
  const m3u8 = [];
  for (const [codec, items] of Object.entries(allSources.standard || {})) {
    if (!Array.isArray(items)) continue;
    const kept = filterByQuality(items);
    if (kept.length) filteredStandard[codec] = kept;
    for (const item of kept) {
      for (const candidate of [item.url, item.fallback]) {
        if (!candidate) continue;
        const clean = candidate.split(/[?#]/)[0].toLowerCase();
        const entry = { codec, quality: item.quality, label: item.label, url: candidate };
        if (clean.endsWith(".mp4")) mp4.push(entry);
        else if (clean.endsWith(".m3u8")) m3u8.push(entry);
      }
    }
  }

  const h264Matches = filteredStandard.h264 || [];
  const firstStream = h264Matches[0] || Object.values(filteredStandard).flat()[0] || null;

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
    quality,
    download: firstStream
      ? {
          quality: firstStream.quality,
          type: firstStream.url.split(/[?#]/)[0].toLowerCase().endsWith(".mp4")
            ? "mp4"
            : "hls",
          url: firstStream.url,
          fallback: firstStream.fallback || null,
        }
      : null,
    sources: filteredStandard,
    mp4,
    m3u8,
  };
}

async function searchVideos(query, page = 1) {
  const url = `https://xhamster.com/search/${encodeURIComponent(query)}?page=${page}`;
  const res = await fetch(url, { headers: DEFAULT_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const html = await res.text();
  const initials = extractInitials(html);

  const items =
    initials.searchResult?.videoThumbProps ||
    initials.layoutPage?.videoListProps?.videoThumbProps ||
    [];

  return {
    query,
    page: initials.page ?? page,
    results: items.map((v) => ({
      id: v.id,
      title: v.title,
      url: v.pageURL,
      duration: v.duration,
      views: v.views,
      created: v.created,
      thumbURL: v.thumbURL,
      trailerURL: v.trailerURL,
      author: v.landing
        ? { name: v.landing.name, url: v.landing.link }
        : null,
    })),
  };
}

export {
  DEFAULT_HEADERS,
  XPLAYER_CFG,
  decryptToken,
  decryptSources,
  decryptRevMap,
  applyCdnRev,
  extractInitials,
  scrapeVideo,
  searchVideos,
};

export default { scrapeVideo, searchVideos };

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
  const first = process.argv[2];
  if (!first) {
    console.error("Usage: node xhamster.js <video-url> [quality|all] | --search <query> [page]");
    process.exit(1);
  }

  let run;
  if (first === "--search") {
    const query = process.argv[3];
    if (!query) {
      console.error("Usage: node xhamster.js --search <query> [page]");
      process.exit(1);
    }
    const page = Number(process.argv[4]) || 1;
    run = searchVideos(query, page);
  } else {
    const targetQuality = process.argv[3] === "all" ? null : process.argv[3] || "1080p";
    run = scrapeVideo(first, targetQuality);
  }

  run
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
