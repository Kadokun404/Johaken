// Pure Node.js fetch scraper for deezer.com (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch)

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const API_BASE = "https://api.deezer.com";
const DEEZER_URL_RE =
  /^https?:\/\/(?:(?:www|m)\.)?deezer\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(track|album|playlist|artist)\/(\d+)/i;
const DEEZER_SHORT_RE =
  /^https?:\/\/(?:dzr\.page\.link|link\.deezer\.com)\/[^\s]+/i;

function isDeezerUrl(value) {
  const s = String(value || "").trim();
  return DEEZER_URL_RE.test(s) || DEEZER_SHORT_RE.test(s);
}

async function resolveDeezerUrl(url) {
  const clean = String(url || "").trim();
  const direct = clean.match(DEEZER_URL_RE);
  if (direct) {
    return { type: direct[1].toLowerCase(), id: direct[2], url: clean };
  }
  if (!DEEZER_SHORT_RE.test(clean)) return null;

  const res = await fetch(clean, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
  });
  await res.body?.cancel?.().catch(() => {});
  const finalUrl = res.url || clean;
  const hit = finalUrl.match(DEEZER_URL_RE);
  if (!hit) throw new Error(`Unsupported Deezer redirect target: ${finalUrl}`);
  return { type: hit[1].toLowerCase(), id: hit[2], url: finalUrl };
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: DEFAULT_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const data = await res.json();
  if (data?.error) {
    const msg = data.error.message || data.error.type || "Deezer API error";
    const err = new Error(msg);
    err.code = data.error.code;
    throw err;
  }
  return data;
}

function normalizeTrack(t) {
  return {
    type: "track",
    id: t.id ?? null,
    title: t.title || t.title_short || null,
    titleVersion: t.title_version || null,
    duration: t.duration ?? null,
    rank: t.rank ?? null,
    explicit: Boolean(t.explicit_lyrics),
    isrc: t.isrc || null,
    bpm: t.bpm ?? null,
    releaseDate: t.release_date || t.album?.release_date || null,
    url: t.link || (t.id ? `https://www.deezer.com/track/${t.id}` : null),
    previewUrl: t.preview || null,
    artist: t.artist
      ? {
          id: t.artist.id ?? null,
          name: t.artist.name || null,
          url: t.artist.link || null,
          picture: t.artist.picture_xl || t.artist.picture_big || t.artist.picture_medium || null,
        }
      : null,
    album: t.album
      ? {
          id: t.album.id ?? null,
          title: t.album.title || null,
          url: t.album.link || null,
          cover: t.album.cover_xl || t.album.cover_big || t.album.cover_medium || null,
        }
      : null,
  };
}

function normalizeAlbum(a) {
  return {
    type: "album",
    id: a.id ?? null,
    title: a.title || null,
    upc: a.upc || null,
    releaseDate: a.release_date || null,
    duration: a.duration ?? null,
    trackCount: a.nb_tracks ?? a.tracks?.data?.length ?? null,
    fans: a.fans ?? null,
    explicit: Boolean(a.explicit_lyrics),
    url: a.link || (a.id ? `https://www.deezer.com/album/${a.id}` : null),
    cover: a.cover_xl || a.cover_big || a.cover_medium || null,
    artist: a.artist
      ? {
          id: a.artist.id ?? null,
          name: a.artist.name || null,
          url: a.artist.link || null,
        }
      : null,
    genres: (a.genres?.data || []).map((g) => g.name).filter(Boolean),
    tracks: (a.tracks?.data || []).map((t) => normalizeTrack({ ...t, album: a })),
  };
}

function normalizePlaylist(p) {
  return {
    type: "playlist",
    id: p.id ?? null,
    title: p.title || null,
    description: p.description || null,
    duration: p.duration ?? null,
    trackCount: p.nb_tracks ?? p.tracks?.data?.length ?? null,
    fans: p.fans ?? null,
    url: p.link || (p.id ? `https://www.deezer.com/playlist/${p.id}` : null),
    cover: p.picture_xl || p.picture_big || p.picture_medium || null,
    creator: p.creator
      ? {
          id: p.creator.id ?? null,
          name: p.creator.name || null,
        }
      : null,
    tracks: (p.tracks?.data || []).map(normalizeTrack),
  };
}

function normalizeArtist(ar, topTracks = []) {
  return {
    type: "artist",
    id: ar.id ?? null,
    name: ar.name || null,
    albumCount: ar.nb_album ?? null,
    fans: ar.nb_fan ?? null,
    url: ar.link || (ar.id ? `https://www.deezer.com/artist/${ar.id}` : null),
    picture: ar.picture_xl || ar.picture_big || ar.picture_medium || null,
    topTracks: topTracks.map(normalizeTrack),
  };
}

async function getTrack(id) {
  const data = await fetchJson(`${API_BASE}/track/${encodeURIComponent(id)}`);
  return normalizeTrack(data);
}

async function getAlbum(id) {
  const data = await fetchJson(`${API_BASE}/album/${encodeURIComponent(id)}`);
  return normalizeAlbum(data);
}

async function getPlaylist(id) {
  const data = await fetchJson(`${API_BASE}/playlist/${encodeURIComponent(id)}`);
  return normalizePlaylist(data);
}

async function getArtist(id, topLimit = 10) {
  const [artist, top] = await Promise.all([
    fetchJson(`${API_BASE}/artist/${encodeURIComponent(id)}`),
    fetchJson(`${API_BASE}/artist/${encodeURIComponent(id)}/top?limit=${topLimit}`).catch(() => ({
      data: [],
    })),
  ]);
  return normalizeArtist(artist, top?.data || []);
}

async function getWebTrackState(trackUrl) {
  const res = await fetch(trackUrl, { headers: DEFAULT_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${trackUrl}`);
  const html = await res.text();
  const match = html.match(/window\.__DZR_APP_STATE__\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
  if (!match) throw new Error("Failed to locate __DZR_APP_STATE__ in Deezer page");
  return JSON.parse(match[1]);
}

async function searchDeezer(query, type = "track", limit = 10) {
  const kind = String(type || "track").toLowerCase();
  const valid = new Set(["track", "album", "artist", "playlist"]);
  const endpoint = valid.has(kind) ? `/search/${kind}` : "/search";
  const url = `${API_BASE}${endpoint}?q=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(50, Number(limit) || 10))}`;
  const json = await fetchJson(url);
  const items = Array.isArray(json?.data) ? json.data : [];

  return {
    query,
    type: kind,
    total: json?.total ?? items.length,
    results: items.map((item) => {
      if (kind === "album") return normalizeAlbum(item);
      if (kind === "playlist") return normalizePlaylist(item);
      if (kind === "artist") return normalizeArtist(item);
      return normalizeTrack(item);
    }),
  };
}

async function scrapeDeezer(input, { type = "track", limit = 10 } = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Deezer URL or query is required");

  if (isDeezerUrl(raw)) {
    const resolved = await resolveDeezerUrl(raw);
    if (!resolved) throw new Error(`Invalid Deezer URL: ${raw}`);
    if (resolved.type === "track") return getTrack(resolved.id);
    if (resolved.type === "album") return getAlbum(resolved.id);
    if (resolved.type === "playlist") return getPlaylist(resolved.id);
    if (resolved.type === "artist") return getArtist(resolved.id, limit);
  }

  return searchDeezer(raw, type, limit);
}

export {
  DEFAULT_HEADERS,
  API_BASE,
  isDeezerUrl,
  resolveDeezerUrl,
  getTrack,
  getAlbum,
  getPlaylist,
  getArtist,
  getWebTrackState,
  searchDeezer,
  scrapeDeezer,
};

export default {
  isDeezerUrl,
  getTrack,
  getAlbum,
  getPlaylist,
  getArtist,
  searchDeezer,
  scrapeDeezer,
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
  const first = process.argv[2];
  if (!first) {
    console.error("Usage: node deezer.js <deezer-url | query> [track|album|artist|playlist] [limit]");
    process.exit(1);
  }

  const type = process.argv[3] || "track";
  const limit = Number(process.argv[4]) || 10;

  scrapeDeezer(first, { type, limit })
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
