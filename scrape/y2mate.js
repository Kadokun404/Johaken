// Pure Node.js fetch scraper for YouTube music/video search + y2mate (y2mate.sbs & y2mate.gs)
// Zero imports / zero dependencies — requires Node.js 18+ (global fetch, URL, atob, Buffer, AbortSignal)

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const Y2MATE_ORIGIN = "https://y2mate.sbs";
const Y2MATE_GS_ORIGIN = "https://y2mate.gs";
const Y2MATE_GS_DEFAULT_ENDPOINT = "etacloud.org";
const Y2MATE_GS_DEFAULT_WORKER =
  "https://floral-haze-c337.holy-breeze-fec5.workers.dev/?m=i";
const YOUTUBE_ORIGIN = "https://www.youtube.com";

const YOUTUBE_URL_RE =
  /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function isYoutubeUrl(value) {
  return YOUTUBE_URL_RE.test(String(value || "").trim());
}

function extractVideoId(value) {
  const raw = String(value || "").trim();
  const m = raw.match(YOUTUBE_URL_RE);
  if (m) return m[1];
  if (VIDEO_ID_RE.test(raw)) return raw;
  return null;
}

function resolveStreamUrl(rawUrl, origin = Y2MATE_ORIGIN) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  return new URL(rawUrl, origin).toString();
}

function sanitizeFilename(name, fallback = "audio") {
  const cleaned = String(name || "")
    .replace(/[\\/:*?"<>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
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

async function readResponseBytesBounded(res, maxBytes) {
  const clHeader = res.headers?.get?.("content-length");
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > 0 && cl > maxBytes) {
      throw new Error(`Download exceeds maxBytes limit (${cl} > ${maxBytes})`);
    }
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Download exceeds maxBytes limit (${buf.length} > ${maxBytes})`);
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
      throw new Error(`Download exceeds maxBytes limit (${total} > ${maxBytes})`);
    }
    parts.push(chunk);
  }

  return Buffer.concat(parts, total);
}

function extractBalancedJson(str, startIdx) {
  if (typeof str !== "string" || startIdx < 0 || startIdx >= str.length) return null;
  if (str[startIdx] !== "{") return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return str.slice(startIdx, i + 1);
    }
  }
  return null;
}

async function searchYoutube(query, { limit = 10, lang = "id", timeoutMs = 20_000 } = {}) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Search query is required");

  const limitNum = Math.max(1, Math.min(50, Number(limit) || 10));
  const searchUrl = `${YOUTUBE_ORIGIN}/results?search_query=${encodeURIComponent(q)}`;
  const res = await fetch(searchUrl, {
    headers: {
      "User-Agent": DEFAULT_HEADERS["User-Agent"],
      "Accept-Language":
        lang === "id" ? "id-ID,id;q=0.9,en-US;q=0.8" : "en-US,en;q=0.9",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`YouTube search responded HTTP ${res.status}`);
  const html = await res.text();

  let data = null;
  const marker = html.match(/var\s+ytInitialData\s*=\s*/);
  if (marker) {
    const start = marker.index + marker[0].length;
    const rawJson = extractBalancedJson(html, start);
    if (rawJson) {
      try {
        data = JSON.parse(rawJson);
      } catch {
        data = null;
      }
    }
  }

  const results = [];
  const seen = new Set();

  if (data) {
    const sections =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
        ?.contents || [];
    for (const sec of sections) {
      const items = sec?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const vr = item?.videoRenderer;
        const videoId = vr?.videoId;
        if (!videoId || seen.has(videoId)) continue;
        seen.add(videoId);

        const title = Array.isArray(vr.title?.runs)
          ? vr.title.runs.map((r) => r.text).join("").trim()
          : vr.title?.simpleText || null;
        const author = Array.isArray(vr.ownerText?.runs)
          ? vr.ownerText.runs.map((r) => r.text).join("").trim()
          : Array.isArray(vr.longBylineText?.runs)
            ? vr.longBylineText.runs.map((r) => r.text).join("").trim()
            : null;
        const thumbs = vr.thumbnail?.thumbnails || [];
        const thumbUrl = thumbs.length ? thumbs[thumbs.length - 1]?.url || null : null;

        results.push({
          videoId,
          title,
          author,
          duration: vr.lengthText?.simpleText || null,
          views: vr.viewCountText?.simpleText || vr.shortViewCountText?.simpleText || null,
          thumbnail: thumbUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          url: `${YOUTUBE_ORIGIN}/watch?v=${videoId}`,
        });
        if (results.length >= limitNum) break;
      }
      if (results.length >= limitNum) break;
    }
  }

  return {
    query: q,
    count: results.length,
    results,
  };
}

async function resolveYoutubeTarget(input, { lang = "id", timeoutMs = 20_000 } = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("YouTube URL, video ID, or search query is required");

  const directId = extractVideoId(raw);
  if (isYoutubeUrl(raw) || VIDEO_ID_RE.test(raw)) {
    const videoId = directId;
    const url = isYoutubeUrl(raw) ? raw : `${YOUTUBE_ORIGIN}/watch?v=${videoId}`;
    return { videoId, url, searchHit: null };
  }

  const found = await searchYoutube(raw, { limit: 1, lang, timeoutMs });
  const hit = found.results[0];
  if (!hit) throw new Error(`No YouTube results found for query: ${raw}`);
  return { videoId: hit.videoId, url: hit.url, searchHit: hit };
}

async function getY2mateSession(origin = Y2MATE_ORIGIN, { timeoutMs = 20_000 } = {}) {
  const res = await fetch(`${origin}/`, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${origin}/`);
  const setCookies =
    res.headers.getSetCookie?.() || [res.headers.get("set-cookie")].filter(Boolean);
  const cookie = setCookies
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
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

async function getVideoInfo(youtubeUrl, sessionArg = null, { timeoutMs = 25_000 } = {}) {
  const cleanUrl = String(youtubeUrl || "").trim();
  if (!cleanUrl) throw new Error("YouTube URL is required");
  const session = sessionArg || (await getY2mateSession(Y2MATE_ORIGIN, { timeoutMs }));

  const res = await fetch(`${session.origin}/api/info`, {
    method: "POST",
    headers: buildApiHeaders(session),
    body: JSON.stringify({ url: cleanUrl }),
    signal: AbortSignal.timeout(timeoutMs),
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
    .sort(
      (a, b) =>
        Number(b.ext === "mp3") - Number(a.ext === "mp3") || (b.abr || 0) - (a.abr || 0)
    );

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

async function getDownloadLink(
  token,
  formatId,
  sessionArg = null,
  { timeoutMs = 25_000 } = {}
) {
  if (!token || !formatId) throw new Error("token and formatId are required");
  const session = sessionArg || (await getY2mateSession(Y2MATE_ORIGIN, { timeoutMs }));

  const res = await fetch(`${session.origin}/api/download`, {
    method: "POST",
    headers: buildApiHeaders(session),
    body: JSON.stringify({ token, format_id: formatId }),
    signal: AbortSignal.timeout(timeoutMs),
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

function safeAtob(b64) {
  try {
    return atob(b64);
  } catch {
    return null;
  }
}

async function getY2mateGsSession(origin = Y2MATE_GS_ORIGIN, { timeoutMs = 20_000 } = {}) {
  const res = await fetch(`${origin}/`, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${origin}/`);
  const finalUrl = res.url || `${origin}/`;
  const u = new URL(finalUrl);
  const resolvedOrigin = u.origin;
  const hostname = u.hostname;
  const html = await res.text();

  const tokMatch = html.match(/var\s+token\s*=\s*(\{[^}]+\})/);
  if (!tokMatch) {
    throw new Error(`Failed to locate init token in ${resolvedOrigin}`);
  }
  const token = JSON.parse(tokMatch[1]);
  if (!token?.signature || !token?.expires) {
    throw new Error(`Invalid init token in ${resolvedOrigin}`);
  }

  let endpoint = Y2MATE_GS_DEFAULT_ENDPOINT;
  let workerUrl = Y2MATE_GS_DEFAULT_WORKER;
  const jsPath = html.match(/<script[^>]+src=["']([^"']*y2mate\.js[^"']*)["']/i)?.[1];
  if (jsPath) {
    try {
      const jsRes = await fetch(new URL(jsPath, resolvedOrigin).toString(), {
        headers: { ...DEFAULT_HEADERS, Referer: `${resolvedOrigin}/` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (jsRes.ok) {
        const jsText = await jsRes.text();
        const epMatch = jsText.match(/endpoint\s*=\s*atob\(["']([^"']+)["']\)/);
        if (epMatch) {
          const decodedEp = safeAtob(epMatch[1]);
          if (decodedEp) endpoint = decodedEp.trim();
        }
        const workerMatch = jsText.match(
          /open\(\s*["']GET["']\s*,\s*atob\(["']([^"']+)["']\)/
        );
        if (workerMatch) {
          const decodedWorker = safeAtob(workerMatch[1]);
          if (decodedWorker && /^https?:\/\//i.test(decodedWorker)) {
            workerUrl = decodedWorker.trim();
          }
        }
      }
    } catch {
      // Non-fatal: keep known defaults.
    }
  }

  return {
    origin: resolvedOrigin,
    hostname,
    token,
    endpoint,
    workerUrl,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scrapeY2mateGs(
  input,
  {
    type = "mp3",
    maxPolls = 30,
    pollIntervalMs = 2000,
    timeoutMs = 20_000,
    session = null,
    lang = "id",
  } = {}
) {
  const { videoId, url, searchHit } = await resolveYoutubeTarget(input, { lang, timeoutMs });
  const rawType = String(type || "mp3").trim().toLowerCase();
  const fmt = rawType === "mp4" || rawType === "video" ? "mp4" : "mp3";

  const gsSession =
    session || (await getY2mateGsSession(Y2MATE_GS_ORIGIN, { timeoutMs }));
  const corsHeaders = {
    ...DEFAULT_HEADERS,
    Accept: "*/*",
    Origin: gsSession.origin,
    Referer: `${gsSession.origin}/`,
  };
  const initHeaders = {
    ...corsHeaders,
    "X-Init-Token": `${gsSession.token.signature},${gsSession.token.expires}`,
  };

  let initData = null;
  let initError = null;
  try {
    const initRes = await fetch(
      `https://eta.${gsSession.endpoint}/api/v1/init?_=${Date.now()}`,
      {
        headers: initHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
    const json = await initRes.json().catch(() => null);
    if (initRes.ok && json && !(json.error > 0)) {
      initData = { mode: "eta", json };
    } else {
      initError = new Error(
        `y2mate.gs init rejected (HTTP ${initRes.status}${json?.error ? `, error ${json.error}` : ""})`
      );
    }
  } catch (err) {
    initError = err;
  }

  if (!initData && gsSession.workerUrl) {
    const sep = gsSession.workerUrl.includes("?") ? "&" : "?";
    const wRes = await fetch(
      `${gsSession.workerUrl}${sep}v=${encodeURIComponent(videoId)}&f=${fmt}&_=${Date.now()}`,
      {
        headers: initHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
    const wJson = await wRes.json().catch(() => null);
    if (wRes.ok && wJson && !(wJson.error > 0)) {
      initData = { mode: "worker", json: wJson };
    } else {
      const wErr = `worker HTTP ${wRes.status}${wJson?.error ? `, error ${wJson.error}` : ""}`;
      throw new Error(
        `${initError ? `${initError.message}; ` : ""}y2mate.gs fallback failed (${wErr})`
      );
    }
  }

  if (!initData) {
    throw initError || new Error("y2mate.gs init failed");
  }

  let title = "";
  let downloadBase = null;
  let progressUrl = null;
  let needsPoll = false;

  if (initData.mode === "worker") {
    const wj = initData.json;
    title = wj.title || "";
    downloadBase = wj.downloadURL || null;
    if (wj.status === "progress" && wj.progressURL) {
      progressUrl = wj.progressURL;
      needsPoll = true;
    }
  } else {
    let convertUrl = initData.json.convertURL;
    if (!convertUrl) {
      throw new Error("y2mate.gs init response missing convertURL");
    }
    let isRedir = 0;
    let convJson = null;

    for (let hop = 0; hop < 4; hop++) {
      const base = convertUrl.includes("&v=") ? convertUrl.split("&v=")[0] : convertUrl;
      const sep = base.includes("?") ? "&" : "?";
      const convRes = await fetch(
        `${base}${sep}v=${encodeURIComponent(videoId)}&f=${fmt}&_=${Date.now()}`,
        {
          headers: corsHeaders,
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      convJson = await convRes.json().catch(() => null);
      if (!convRes.ok || !convJson) {
        throw new Error(`y2mate.gs convert responded HTTP ${convRes.status}`);
      }
      if (convJson.error > 0) {
        throw new Error(`y2mate.gs convert error ${convJson.error}`);
      }
      if (isRedir === 0 && Number(convJson.redirect) === 1 && convJson.redirectURL) {
        convertUrl = convJson.redirectURL;
        isRedir = 1;
        continue;
      }
      break;
    }

    title = convJson?.title || "";
    downloadBase = convJson?.downloadURL || null;
    if (isRedir === 0 && convJson?.progressURL) {
      progressUrl = convJson.progressURL;
      needsPoll = true;
    }
  }

  if (needsPoll && progressUrl) {
    let completed = false;
    for (let i = 0; i < maxPolls; i++) {
      const sep = progressUrl.includes("?") ? "&" : "?";
      const pRes = await fetch(`${progressUrl}${sep}_=${Date.now()}`, {
        headers: corsHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const pj = await pRes.json().catch(() => null);
      if (!pRes.ok || !pj) {
        throw new Error(`y2mate.gs progress responded HTTP ${pRes.status}`);
      }
      if (pj.error > 0) {
        throw new Error(`y2mate.gs progress error ${pj.error}`);
      }
      if (pj.title && !title) title = pj.title;
      if (Number(pj.progress) >= 3) {
        completed = true;
        break;
      }
      if (pollIntervalMs > 0) await sleep(pollIntervalMs);
    }
    if (!completed) {
      throw new Error("y2mate.gs conversion timed out before completion");
    }
  }

  if (!downloadBase) {
    throw new Error("y2mate.gs response missing downloadURL");
  }

  const sep = downloadBase.includes("?") ? "&" : "?";
  const finalUrl = `${downloadBase}${sep}v=${encodeURIComponent(videoId)}&f=${fmt}&r=${encodeURIComponent(gsSession.hostname)}`;
  const resolvedTitle = title || searchHit?.title || null;

  return {
    provider: "gs",
    videoId,
    url,
    title: resolvedTitle,
    uploader: searchHit?.author || null,
    duration: null,
    thumbnail: searchHit?.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    selectedFormat: {
      id: `gs:${fmt}`,
      ext: fmt,
      type: fmt === "mp3" ? "audio_only" : "video+audio",
    },
    download: {
      url: finalUrl,
      directUrl: finalUrl,
      filename: `${sanitizeFilename(resolvedTitle, videoId)}.${fmt}`,
      title: resolvedTitle,
      ext: fmt,
      delivery: "direct",
      mode: fmt,
    },
    downloadHeaders: {
      ...DEFAULT_HEADERS,
      Referer: `${gsSession.origin}/`,
    },
    formats: [],
    mp4: [],
    mp3: [],
  };
}

async function scrapeY2mate(
  input,
  {
    type = "mp4",
    quality = null,
    formatId = null,
    provider = "auto",
    timeoutMs = 25_000,
    lang = "id",
  } = {}
) {
  const { url, searchHit } = await resolveYoutubeTarget(input, { lang, timeoutMs });
  const rawType = String(type || "mp4").trim().toLowerCase();
  const wantType =
    rawType === "audio" || rawType === "mp3" || rawType === "music" ? "mp3" : "mp4";
  const targetQuality = quality || (wantType === "mp3" ? "192" : "1080p");
  const mode = String(provider || "auto").trim().toLowerCase();

  if (mode === "gs") {
    return scrapeY2mateGs(url, { type: wantType, timeoutMs, lang });
  }

  const runSbs = async () => {
    const info = await getVideoInfo(url, null, { timeoutMs });
    const selected = formatId
      ? info.formats.find((f) => f.id === formatId) || null
      : pickFormat(info, { type: wantType, quality: targetQuality });
    if (!selected) throw new Error("No matching format found");
    const download = await getDownloadLink(info.token, selected.id, info.session, {
      timeoutMs,
    });
    return {
      provider: "sbs",
      videoId: info.videoId,
      url: info.url,
      title: info.title || searchHit?.title || null,
      uploader: info.uploader || searchHit?.author || null,
      duration: info.duration,
      thumbnail: info.thumbnail || searchHit?.thumbnail || null,
      selectedFormat: selected,
      download,
      downloadHeaders: {
        ...DEFAULT_HEADERS,
        Referer: `${info.session.origin}/`,
      },
      formats: info.formats,
      mp4: info.mp4,
      mp3: info.mp3,
    };
  };

  if (mode === "sbs") {
    return runSbs();
  }

  let sbsErr;
  try {
    return await runSbs();
  } catch (err) {
    sbsErr = err;
  }

  try {
    return await scrapeY2mateGs(url, { type: wantType, timeoutMs, lang });
  } catch (gsErr) {
    throw new Error(`y2mate sbs failed (${sbsErr.message}); gs failed (${gsErr.message})`);
  }
}

async function downloadY2mateBuffer(
  input,
  {
    type = "mp3",
    quality = null,
    provider = "auto",
    maxBytes = 1024 * 1024 * 1024,
    timeoutMs = 180_000,
  } = {}
) {
  const info =
    input && typeof input === "object" && input.download?.url
      ? input
      : await scrapeY2mate(input, {
          type,
          quality,
          provider,
          timeoutMs: Math.min(timeoutMs, 30_000),
        });

  if (!info?.download?.url) {
    throw new Error("No downloadable URL found from y2mate");
  }

  const res = await fetch(info.download.url, {
    headers: { ...DEFAULT_HEADERS, ...(info.downloadHeaders || {}) },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`y2mate stream responded HTTP ${res.status}`);
  }
  const buffer = await readResponseBytesBounded(res, maxBytes);
  if (!buffer.length) {
    throw new Error("Downloaded y2mate media is empty");
  }

  const ext = String(
    info.download.ext || info.selectedFormat?.ext || (type === "mp4" ? "mp4" : "mp3")
  )
    .replace(/^\./, "")
    .toLowerCase();
  const mimetype = ext === "mp4" ? "video/mp4" : "audio/mpeg";
  const filename =
    info.download.filename || `${sanitizeFilename(info.title, info.videoId || "audio")}.${ext}`;

  return {
    ...info,
    ext,
    mimetype,
    filename,
    bytes: buffer.length,
    size: formatBytes(buffer.length),
    buffer,
  };
}

// Unified callable helper: y2mate("query") -> YT search, y2mate("https://youtu.be/...") -> scrape info/link
async function y2mate(input, opts = {}) {
  const raw = String(input || "").trim();
  if (isYoutubeUrl(raw) || VIDEO_ID_RE.test(raw)) {
    return scrapeY2mate(raw, opts);
  }
  return searchYoutube(raw, opts);
}

y2mate.search = searchYoutube;
y2mate.info = getVideoInfo;
y2mate.dl = scrapeY2mate;
y2mate.download = scrapeY2mate;
y2mate.mp3 = (input, opts = {}) => {
  const o = typeof opts === "string" ? { quality: opts } : opts || {};
  return scrapeY2mate(input, { ...o, type: "mp3" });
};
y2mate.music = y2mate.mp3;
y2mate.mp4 = (input, opts = {}) => {
  const o = typeof opts === "string" ? { quality: opts } : opts || {};
  return scrapeY2mate(input, { ...o, type: "mp4" });
};
y2mate.gs = scrapeY2mateGs;
y2mate.buffer = downloadY2mateBuffer;
y2mate.isUrl = isYoutubeUrl;
y2mate.extractVideoId = extractVideoId;

// Backward-compatible aliases
y2mate.isYoutubeUrl = isYoutubeUrl;
y2mate.getVideoInfo = getVideoInfo;
y2mate.getDownloadLink = getDownloadLink;
y2mate.pickFormat = pickFormat;
y2mate.scrapeY2mate = scrapeY2mate;

export {
  DEFAULT_HEADERS,
  Y2MATE_ORIGIN,
  Y2MATE_GS_ORIGIN,
  Y2MATE_GS_DEFAULT_ENDPOINT,
  Y2MATE_GS_DEFAULT_WORKER,
  YOUTUBE_ORIGIN,
  isYoutubeUrl,
  extractVideoId,
  formatBytes,
  searchYoutube,
  getY2mateSession,
  getVideoInfo,
  pickFormat,
  getDownloadLink,
  getY2mateGsSession,
  scrapeY2mateGs,
  scrapeY2mate,
  downloadY2mateBuffer,
  y2mate,
};

export default y2mate;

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
        "  node scrape/y2mate.js <youtube-url> [mp4|mp3] [quality]",
        "  node scrape/y2mate.js --search <query> [limit]",
        "  node scrape/y2mate.js --mp3 <url|query> [quality]",
        "  node scrape/y2mate.js --mp4 <url|query> [quality]",
        "  node scrape/y2mate.js --gs <url|query> [mp3|mp4]",
      ].join("\n")
    );
    process.exit(1);
  }

  let run;
  if (first === "--search") {
    if (!args[1]) {
      console.error("Usage: node scrape/y2mate.js --search <query> [limit]");
      process.exit(1);
    }
    run = searchYoutube(args[1], { limit: Number(args[2]) || 10 });
  } else if (first === "--mp3") {
    if (!args[1]) {
      console.error("Usage: node scrape/y2mate.js --mp3 <url|query> [quality]");
      process.exit(1);
    }
    run = scrapeY2mate(args[1], { type: "mp3", quality: args[2] || "192" });
  } else if (first === "--mp4") {
    if (!args[1]) {
      console.error("Usage: node scrape/y2mate.js --mp4 <url|query> [quality]");
      process.exit(1);
    }
    run = scrapeY2mate(args[1], { type: "mp4", quality: args[2] || "1080p" });
  } else if (first === "--gs") {
    if (!args[1]) {
      console.error("Usage: node scrape/y2mate.js --gs <url|query> [mp3|mp4]");
      process.exit(1);
    }
    run = scrapeY2mateGs(args[1], { type: args[2] || "mp3" });
  } else {
    const arg2 = String(args[1] || "mp4").toLowerCase();
    const arg3 = args[2];
    const isQualityOnly = /^\d{3,4}p?$/i.test(arg2);
    const type = arg2 === "mp3" || arg2 === "audio" ? "mp3" : "mp4";
    const quality = isQualityOnly ? arg2 : arg3 || (type === "mp3" ? "192" : "1080p");
    run = scrapeY2mate(first, { type, quality });
  }

  run
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
