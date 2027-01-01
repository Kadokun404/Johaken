// Pure Node.js fetch scraper for UC Share (uc-share.com / ucshare.* / drive.ucweb.com)
// Zero imports / zero dependencies — requires Node.js 18+ (global fetch, URL, URLSearchParams, AbortSignal, Buffer)

const DRIVE_API_ORIGIN = "https://m-intldrive.ucweb.com";
const SHARE_ORIGIN = "https://uc-share.com";
const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const DEFAULT_HEADERS = {
  "User-Agent": MOBILE_UA,
  "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
  Accept: "application/json, text/plain, */*",
  Origin: SHARE_ORIGIN,
  Referer: `${SHARE_ORIGIN}/`,
};

const DOWNLOAD_HEADERS = {
  "User-Agent": MOBILE_UA,
  Referer: `${SHARE_ORIGIN}/`,
};

const UCSHARE_HOST_RE =
  /^(?:www\.)?(?:uc-share\.com|ucshare\.(?:app|in|io|mobi|org|co\.in|org\.in)|drive\.ucweb\.com)$/i;

const EXT_MIME = {
  mp4: "video/mp4",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  webm: "video/webm",
  m4v: "video/x-m4v",
  "3gp": "video/3gpp",
  avi: "video/x-msvideo",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  pdf: "application/pdf",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
  apk: "application/vnd.android.package-archive",
  xapk: "application/xapk-package-archive",
  txt: "text/plain",
  json: "application/json",
};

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

function formatDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total < 0) return null;
  const whole = Math.floor(total);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function isUcShareUrl(value) {
  if (typeof value !== "string") return false;
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return UCSHARE_HOST_RE.test(u.hostname) && /^\/s\/[A-Za-z0-9]{6,32}\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

function extractShareId(input) {
  if (!input) return null;
  if (typeof input === "object") {
    const candidate = input.pwdId || input.url || input.shareUrl;
    if (!candidate || candidate === input) return null;
    const extracted = extractShareId(candidate);
    if (!extracted) return null;
    return {
      pwdId: extracted.pwdId,
      passcode: String(input.passcode || extracted.passcode || "").trim(),
    };
  }

  const raw = String(input).trim();
  if (!raw) return null;

  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      if (!UCSHARE_HOST_RE.test(u.hostname)) return null;
      const m = u.pathname.match(/^\/s\/([A-Za-z0-9]{6,32})\/?$/i);
      if (!m) return null;
      const passcode = String(u.searchParams.get("pwd") || u.searchParams.get("passcode") || "").trim();
      return { pwdId: m[1], passcode };
    } catch {
      return null;
    }
  }

  if (/^[A-Za-z0-9]{8,24}$/i.test(raw)) {
    return { pwdId: raw, passcode: "" };
  }
  return null;
}

function inferMime(fileName, formatType = "") {
  const ft = String(formatType || "").split(";")[0].trim().toLowerCase();
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(ft) && ft !== "application/octet-stream" && ft !== "binary/octet-stream") {
    return ft;
  }
  const name = String(fileName || "").trim();
  const dot = name.lastIndexOf(".");
  if (dot > -1 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(EXT_MIME, ext)) return EXT_MIME[ext];
  }
  return "application/octet-stream";
}

function mediaKindForMime(mime) {
  const m = String(mime || "").split(";")[0].trim().toLowerCase();
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("image/") && m !== "image/svg+xml") return "image";
  if (m.startsWith("audio/")) return "audio";
  return "document";
}

function normalizeFileEntry(item) {
  const fileName = String(item?.file_name || item?.name || "").trim() || String(item?.fid || "file");
  const mimetype = inferMime(fileName, item?.format_type || "");
  const kind = mediaKindForMime(mimetype);
  const sizeBytes = Number(item?.size || 0) || 0;
  return {
    fid: String(item?.fid || ""),
    name: fileName,
    pdirFid: String(item?.pdir_fid || "0"),
    size: formatBytes(sizeBytes),
    sizeBytes,
    mimetype,
    kind,
    objCategory: item?.obj_category || null,
    duration: Number(item?.duration || 0) || null,
    durationFormatted: item?.duration ? formatDuration(item.duration) : null,
    width: Number(item?.video_width || 0) || null,
    height: Number(item?.video_height || 0) || null,
    thumbnail: item?.thumbnail || null,
    bigThumbnail: item?.big_thumbnail || null,
    previewUrl: item?.preview_url || null,
    downloadUrl: item?.download_url || null,
    fidToken: String(item?.share_fid_token || ""),
  };
}

async function parseJsonResponse(res, label) {
  const enc = String(res.headers?.get?.("x-u-content-encoding") || "").toLowerCase();
  const text = await res.text();
  if (enc === "wg") {
    throw new Error(`UC Share ${label} returned encrypted WG payload (HTTP ${res.status})`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`UC Share ${label} returned non-JSON response (HTTP ${res.status})`);
  }
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    throw new Error(`UC Share error (${json.code ?? res.status}): ${json.message || "request failed"}`);
  }
  return json;
}

async function mapConcurrent(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  const limit = Math.max(1, Math.min(8, Number(concurrency) || 4));
  let cursor = 0;

  async function run() {
    while (true) {
      const idx = cursor++;
      if (idx >= list.length) break;
      out[idx] = await worker(list[idx], idx);
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(limit, list.length); i++) workers.push(run());
  await Promise.all(workers);
  return out;
}

async function getShareDetail(
  input,
  {
    passcode = "",
    pdirFid = "0",
    page = 1,
    size = 50,
    recursive = true,
    maxDepth = 3,
    maxFiles = 20,
    timeoutMs = 20_000,
  } = {}
) {
  const parsed = extractShareId(input);
  if (!parsed) throw new Error(`Invalid UC Share URL or ID: ${input}`);
  const pwdId = parsed.pwdId;
  const pass = String(passcode || parsed.passcode || "").trim();

  const detailUrl = `${DRIVE_API_ORIGIN}/1/clouddrive/share/sharepage/v2/detail?pr=UCBrowser&fr=pc`;
  const res = await fetch(detailUrl, {
    method: "POST",
    headers: { ...DEFAULT_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({
      pwd_id: pwdId,
      passcode: pass,
      force: 0,
      page: Math.max(1, Number(page) || 1),
      size: Math.max(1, Math.min(100, Number(size) || 50)),
      fetch_banner: 1,
      fetch_share: 1,
      fetch_total: 1,
      sort: "",
    }),
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await parseJsonResponse(res, "v2/detail");

  const tokenInfo = json.data?.token_info || {};
  const detailInfo = json.data?.detail_info || {};
  const share = detailInfo.share || {};
  const author = tokenInfo.author || null;
  const stoken = String(tokenInfo.stoken || "");

  const files = [];
  const dirQueue = [];
  const seenDirs = new Set([String(pdirFid || "0")]);
  const seenFids = new Set();

  const pushEntries = (entries, depth) => {
    for (const item of Array.isArray(entries) ? entries : []) {
      if (!item || typeof item !== "object") continue;
      const isDir = item.dir === true || item.file_type === 0;
      const fid = String(item.fid || "");
      if (isDir) {
        if (recursive && depth < maxDepth && fid && !seenDirs.has(fid)) {
          seenDirs.add(fid);
          dirQueue.push({ fid, depth: depth + 1 });
        }
        continue;
      }
      if (fid && seenFids.has(fid)) continue;
      if (fid) seenFids.add(fid);
      files.push(normalizeFileEntry(item));
      if (files.length >= maxFiles) return;
    }
  };

  pushEntries(detailInfo.list, 0);

  if (recursive && stoken) {
    while (dirQueue.length > 0 && files.length < maxFiles) {
      const next = dirQueue.shift();
      const params = new URLSearchParams({
        pr: "UCBrowser",
        fr: "pc",
        pwd_id: pwdId,
        stoken,
        pdir_fid: next.fid,
        force: "0",
        _page: "1",
        _size: String(Math.max(1, Math.min(100, Number(size) || 50))),
        _fetch_banner: "0",
        _fetch_share: "0",
        _fetch_total: "1",
      });
      const subUrl = `${DRIVE_API_ORIGIN}/1/clouddrive/share/sharepage/detail?${params.toString()}`;
      const subRes = await fetch(subUrl, {
        headers: DEFAULT_HEADERS,
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const subJson = await parseJsonResponse(subRes, "detail");
      pushEntries(subJson.data?.list, next.depth);
    }
  }

  const totalSize = Number(share.size || 0) || files.reduce((acc, f) => acc + (f.sizeBytes || 0), 0);
  return {
    pwdId,
    shareId: share.share_id || null,
    url: share.share_url || `${SHARE_ORIGIN}/s/${pwdId}`,
    title: share.title || tokenInfo.title || pwdId,
    size: formatBytes(totalSize),
    sizeBytes: totalSize,
    fileCount: Number(share.file_num || files.length),
    author: author
      ? {
          name: author.nick_name || null,
          memberType: author.member_type || null,
          avatar: author.avatar_url || null,
        }
      : null,
    stoken,
    files,
  };
}

async function resolveVideoPreview(
  { pwdId, stoken, fid, fidToken = "" } = {},
  { timeoutMs = 20_000 } = {}
) {
  if (!pwdId || !stoken || !fid) {
    throw new Error("pwdId, stoken, and fid are required for video_preview");
  }
  const params = new URLSearchParams({
    pr: "UCBrowser",
    fr: "h5",
    pwd_id: String(pwdId),
    stoken: String(stoken),
    fid: String(fid),
    fid_token: String(fidToken || ""),
  });
  const url = `${DRIVE_API_ORIGIN}/1/clouddrive/share/sharepage/video_preview?${params.toString()}`;
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, "x-clouddrive-st": String(stoken) },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await parseJsonResponse(res, "video_preview");
  const data = json.data || {};
  const playInfo = data.play_info || null;
  const fallbackListUrl = Array.isArray(data.video_list)
    ? data.video_list.find((v) => v?.video_info?.url)?.video_info?.url || null
    : null;
  const downloadUrl = playInfo?.url || fallbackListUrl || null;
  const duration = Number(playInfo?.duration || data.duration || 0) || null;

  return {
    downloadUrl,
    previewUrl: data.preview_url || null,
    duration,
    durationFormatted: duration ? formatDuration(duration) : null,
    sizeBytes: Number(playInfo?.size || 0) || null,
    width: Number(playInfo?.width || 0) || null,
    height: Number(playInfo?.height || 0) || null,
    resolution: playInfo?.resolution || null,
    codec: playInfo?.codec || null,
    format: playInfo?.format || null,
  };
}

async function scrapeUcShare(
  input,
  {
    passcode = "",
    recursive = true,
    maxDepth = 3,
    maxFiles = 20,
    resolveMedia = true,
    timeoutMs = 20_000,
  } = {}
) {
  const detail = await getShareDetail(input, {
    passcode,
    recursive,
    maxDepth,
    maxFiles,
    timeoutMs,
  });

  let resolvedFiles = detail.files;
  if (resolveMedia && detail.files.length > 0) {
    resolvedFiles = await mapConcurrent(detail.files, 4, async (file) => {
      if (file.kind === "video" || file.objCategory === "video") {
        try {
          const vp = await resolveVideoPreview(
            {
              pwdId: detail.pwdId,
              stoken: detail.stoken,
              fid: file.fid,
              fidToken: file.fidToken,
            },
            { timeoutMs }
          );
          const nextSize = vp.sizeBytes || file.sizeBytes || 0;
          const nextDuration = vp.duration || file.duration || null;
          return {
            ...file,
            downloadUrl: vp.downloadUrl || file.downloadUrl || null,
            previewUrl: vp.previewUrl || file.previewUrl || null,
            duration: nextDuration,
            durationFormatted: nextDuration ? formatDuration(nextDuration) : file.durationFormatted,
            width: vp.width || file.width || null,
            height: vp.height || file.height || null,
            sizeBytes: nextSize,
            size: formatBytes(nextSize),
            resolution: vp.resolution || null,
            codec: vp.codec || null,
          };
        } catch (err) {
          return { ...file, error: err?.message || String(err) };
        }
      }

      if (file.kind === "image") {
        return {
          ...file,
          downloadUrl: file.downloadUrl || file.bigThumbnail || file.previewUrl || file.thumbnail || null,
        };
      }

      if (file.kind === "audio") {
        if (file.downloadUrl) return file;
        try {
          const vp = await resolveVideoPreview(
            {
              pwdId: detail.pwdId,
              stoken: detail.stoken,
              fid: file.fid,
              fidToken: file.fidToken,
            },
            { timeoutMs }
          );
          return {
            ...file,
            downloadUrl: vp.downloadUrl || file.previewUrl || null,
            duration: vp.duration || file.duration || null,
            durationFormatted: vp.duration ? formatDuration(vp.duration) : file.durationFormatted,
          };
        } catch {
          return { ...file, downloadUrl: file.previewUrl || null };
        }
      }

      return { ...file, downloadUrl: file.downloadUrl || file.previewUrl || null };
    });
  }

  const media = resolvedFiles.filter((f) => Boolean(f.downloadUrl));
  return {
    ...detail,
    files: resolvedFiles,
    media,
    downloadHeaders: { ...DOWNLOAD_HEADERS },
  };
}

async function readResponseBytesBounded(res, maxBytes) {
  const clHeader = res.headers?.get?.("content-length");
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > 0 && cl > maxBytes) {
      throw new Error(`UC Share download exceeds maxBytes limit (${cl} > ${maxBytes})`);
    }
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`UC Share download exceeds maxBytes limit (${buf.length} > ${maxBytes})`);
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
      throw new Error(`UC Share download exceeds maxBytes limit (${total} > ${maxBytes})`);
    }
    parts.push(chunk);
  }

  return Buffer.concat(parts, total);
}

async function downloadUcShareBuffer(
  entryOrUrl,
  { maxBytes = 1024 * 1024 * 1024, headers = DOWNLOAD_HEADERS, timeoutMs = 60_000 } = {}
) {
  const isObj = Boolean(entryOrUrl && typeof entryOrUrl === "object");
  const entry = isObj ? entryOrUrl : null;
  const downloadUrl = String(isObj ? entry.downloadUrl || entry.url || "" : entryOrUrl || "").trim();
  if (!downloadUrl) throw new Error("Download URL is required");

  // Always use GET because Aliyun OSS presigned URLs are signed for GET and reject HEAD.
  const res = await fetch(downloadUrl, {
    method: "GET",
    headers: { ...DOWNLOAD_HEADERS, ...(headers || {}) },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`UC Share media download responded HTTP ${res.status}`);
  }

  const buffer = await readResponseBytesBounded(res, maxBytes);
  const ctHeader = String(res.headers?.get?.("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  let mimetype = entry?.mimetype || inferMime(entry?.name || "", "");
  if (
    (!mimetype || mimetype === "application/octet-stream") &&
    ctHeader &&
    ctHeader !== "binary/octet-stream" &&
    ctHeader !== "application/octet-stream" &&
    ctHeader !== "text/html"
  ) {
    mimetype = ctHeader;
  }
  const kind = mediaKindForMime(mimetype);

  return {
    buffer,
    bytes: buffer.length,
    size: formatBytes(buffer.length),
    mimetype,
    kind,
    name: entry?.name || "file",
    duration: entry?.duration || null,
    width: entry?.width || null,
    height: entry?.height || null,
    downloadUrl,
  };
}

async function ucs(input, opts = {}) {
  return scrapeUcShare(input, opts);
}

ucs.get = scrapeUcShare;
ucs.info = scrapeUcShare;
ucs.detail = getShareDetail;
ucs.video = resolveVideoPreview;
ucs.buffer = downloadUcShareBuffer;
ucs.isUrl = isUcShareUrl;
ucs.extractShareId = extractShareId;
ucs.inferMime = inferMime;
ucs.mediaKindForMime = mediaKindForMime;

export {
  DRIVE_API_ORIGIN,
  SHARE_ORIGIN,
  DEFAULT_HEADERS,
  DOWNLOAD_HEADERS,
  isUcShareUrl,
  extractShareId,
  inferMime,
  mediaKindForMime,
  formatBytes,
  getShareDetail,
  resolveVideoPreview,
  scrapeUcShare,
  downloadUcShareBuffer,
  ucs,
};

export default ucs;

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
  if (!args[0]) {
    console.error("Usage: node scrape/ucshare.js <url|pwdId> [passcode]");
    process.exit(1);
  }
  scrapeUcShare(args[0], { passcode: args[1] || "" })
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
