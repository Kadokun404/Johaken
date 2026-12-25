// Pure Node.js fetch scraper for y2mate (via y2mate.sbs, zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch)

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const Y2MATE_ORIGIN = "https://y2mate.sbs";
const YOUTUBE_URL_RE =
  /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;

function isYoutubeUrl(value) {
  return YOUTUBE_URL_RE.test(String(value || "").trim());
}

function extractVideoId(value) {
  const m = String(value || "").trim().match(YOUTUBE_URL_RE);
  return m ? m[1] : null;
}

function resolveStreamUrl(rawUrl, origin = Y2MATE_ORIGIN) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  return new URL(rawUrl, origin).toString();
}

async function getY2mateSession(origin = Y2MATE_ORIGIN) {
  const res = await fetch(`${origin}/`, { headers: DEFAULT_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${origin}/`);
  const setCookies = res.headers.getSetCookie?.() || [res.headers.get("set-cookie")].filter(Boolean);
  const cookie = setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  const html = await res.text();
  const match = html.match(/<script[^>]*id="uiData"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) throw new Error("Failed to locate uiData token in y2mate page");
  const uiData = JSON.parse(match[1]);
  if (!uiData?.page_token) throw new Error("Missing page_token in y2mate uiData");
  return {
    origin,
    pageToken: uiData.page_token,
    cookie,
  };
}

function buildApiHeaders(session) {
  return {
    ...DEFAULT_HEADERS,
    "Content-Type": "application/json",
    Origin: session.origin,
    Referer: `${session.origin}/`,
    "X-Y2mate-Page": session.pageToken,
    ...(session.cookie ? { Cookie: session.cookie } : {}),
  };
}

async function getVideoInfo(youtubeUrl, sessionArg = null) {
  const cleanUrl = String(youtubeUrl || "").trim();
  if (!cleanUrl) throw new Error("YouTube URL is required");
  const session = sessionArg || (await getY2mateSession());

  const res = await fetch(`${session.origin}/api/info`, {
    method: "POST",
    headers: buildApiHeaders(session),
    body: JSON.stringify({ url: cleanUrl }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.error) {
    const msg = data?.message || data?.error || data?.code || `HTTP ${res.status}`;
    throw new Error(`y2mate /api/info failed: ${msg}`);
  }

  const formats = Array.isArray(data.formats) ? data.formats : [];
  const mp4 = formats
    .filter((f) => f.type === "video+audio" && f.ext === "mp4")
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  const mp3 = formats
    .filter((f) => f.type === "audio_only" && f.ext === "mp3")
    .sort((a, b) => (b.abr || 0) - (a.abr || 0));
  const audio = formats
    .filter((f) => f.type === "audio_only")
    .sort((a, b) => Number(b.ext === "mp3") - Number(a.ext === "mp3") || (b.abr || 0) - (a.abr || 0));

  return {
    session,
    videoId: extractVideoId(cleanUrl),
    url: cleanUrl,
    title: data.title || null,
    uploader: data.uploader || null,
    duration: data.duration ?? null,
    thumbnail: data.thumbnail || null,
    token: data.token || null,
    expiresIn: data.expires_in ?? null,
    recommendedId: data.recommended_id || null,
    formats,
    mp4,
    mp3,
    audio,
  };
}

function pickFormat(info, { type = "mp4", quality = "1080p" } = {}) {
  const wantType = String(type || "mp4").toLowerCase();
  const qNum = Number(String(quality || "").replace(/[^\d]/g, "")) || 0;

  if (wantType === "mp3" || wantType === "audio") {
    const pool = wantType === "mp3" && info.mp3.length ? info.mp3 : info.audio;
    if (qNum) {
      const match = pool.find((f) => Math.round(f.abr || 0) === qNum);
      if (match) return match;
    }
    return pool[0] || info.formats[0] || null;
  }

  const mp4Pool = info.mp4;
  if (mp4Pool.length) {
    if (qNum) {
      const exact = mp4Pool.find((f) => Number(f.height) === qNum);
      if (exact) return exact;
      const below = mp4Pool.find((f) => Number(f.height || 0) <= qNum);
      if (below) return below;
    }
    return mp4Pool[0];
  }

  if (info.recommendedId) {
    const rec = info.formats.find((f) => f.id === info.recommendedId);
    if (rec) return rec;
  }
  return info.formats[0] || null;
}

async function getDownloadLink(token, formatId, sessionArg = null) {
  if (!token || !formatId) throw new Error("token and formatId are required");
  const session = sessionArg || (await getY2mateSession());

  const res = await fetch(`${session.origin}/api/download`, {
    method: "POST",
    headers: buildApiHeaders(session),
    body: JSON.stringify({ token, format_id: formatId }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.error) {
    const msg = data?.message || data?.error || data?.code || `HTTP ${res.status}`;
    throw new Error(`y2mate /api/download failed: ${msg}`);
  }

  const rawDl = data.download_url || data.url || data.stream_url || null;
  const downloadUrl = resolveStreamUrl(rawDl, session.origin);
  return {
    url: downloadUrl,
    directUrl: data.direct_url ? resolveStreamUrl(data.direct_url, session.origin) : null,
    filename: data.filename || null,
    title: data.title || null,
    ext: data.ext || null,
    delivery: data.delivery || null,
    mode: data.mode || null,
  };
}

async function scrapeY2mate(youtubeUrl, { type = "mp4", quality = "1080p", formatId = null } = {}) {
  const info = await getVideoInfo(youtubeUrl);
  const selected = formatId
    ? info.formats.find((f) => f.id === formatId) || null
    : pickFormat(info, { type, quality });

  if (!selected) throw new Error("No matching format found");
  const download = await getDownloadLink(info.token, selected.id, info.session);

  return {
    videoId: info.videoId,
    url: info.url,
    title: info.title,
    uploader: info.uploader,
    duration: info.duration,
    thumbnail: info.thumbnail,
    selectedFormat: selected,
    download,
    formats: info.formats,
    mp4: info.mp4,
    mp3: info.mp3,
  };
}

export {
  DEFAULT_HEADERS,
  Y2MATE_ORIGIN,
  isYoutubeUrl,
  extractVideoId,
  getY2mateSession,
  getVideoInfo,
  pickFormat,
  getDownloadLink,
  scrapeY2mate,
};

export default {
  isYoutubeUrl,
  getVideoInfo,
  getDownloadLink,
  scrapeY2mate,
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
    console.error("Usage: node y2mate.js <youtube-url> [mp4|mp3] [quality]");
    process.exit(1);
  }

  const arg2 = String(process.argv[3] || "mp4").toLowerCase();
  const arg3 = process.argv[4];
  const isQualityOnly = /^\d{3,4}p?$/i.test(arg2);
  const type = arg2 === "mp3" || arg2 === "audio" ? "mp3" : "mp4";
  const quality = isQualityOnly ? arg2 : arg3 || (type === "mp3" ? "192" : "1080p");

  scrapeY2mate(first, { type, quality })
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
