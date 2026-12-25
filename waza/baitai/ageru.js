import { tone } from "#hyomen/hibiki.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MEDIA_KINDS = new Set([
  "imageMessage",
  "videoMessage",
  "audioMessage",
  "stickerMessage",
  "documentMessage"
]);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

const DEFAULT_META = {
  imageMessage: { fileName: "image.jpg", mimetype: "image/jpeg" },
  videoMessage: { fileName: "video.mp4", mimetype: "video/mp4" },
  audioMessage: { fileName: "audio.mp3", mimetype: "audio/mpeg" },
  stickerMessage: { fileName: "sticker.webp", mimetype: "image/webp" },
  documentMessage: { fileName: "file.bin", mimetype: "application/octet-stream" }
};

let fileTypeFn = null;
async function loadFileType() {
  if (!fileTypeFn) {
    const mod = await import("file-type");
    fileTypeFn = mod.fileTypeFromBuffer;
  }
  return fileTypeFn;
}

function declaredLength(node) {
  const raw = node?.fileLength;
  if (typeof raw === "number") return raw;
  if (typeof raw === "bigint") return Number(raw);
  if (raw && typeof raw === "object" && typeof raw.low === "number") {
    return raw.high ? raw.high * 4294967296 + (raw.low >>> 0) : raw.low >>> 0;
  }
  return Number(raw) || 0;
}

async function resolveMeta(buf, kind, node) {
  const fallback = DEFAULT_META[kind] || DEFAULT_META.documentMessage;
  const declaredMime = String(node?.mimetype || "").split(";")[0].trim().toLowerCase();
  const declaredName = String(node?.fileName || "").trim();

  let detected = null;
  try {
    const sniff = await loadFileType();
    detected = (await sniff(buf)) || null;
  } catch {
    detected = null;
  }

  const mimetype =
    (declaredMime && declaredMime !== "application/octet-stream" ? declaredMime : "") ||
    detected?.mime ||
    fallback.mimetype;

  let fileName = declaredName || fallback.fileName;
  if (!declaredName && detected?.ext) {
    const stem = fallback.fileName.replace(/\.[^.]+$/, "");
    fileName = `${stem}.${detected.ext}`;
  }
  return { fileName, mimetype };
}

const PROVIDERS = {
  async quax(buf, fileName, mimetype) {
    const fd = new FormData();
    fd.append("files[]", new Blob([buf], { type: mimetype }), fileName);
    const res = await fetch("https://qu.ax/upload.php?expiry=-1", {
      method: "POST",
      headers: { "User-Agent": UA },
      body: fd,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const json = await res.json().catch(() => null);
    const url = json?.files?.[0]?.url;
    if (!res.ok || !url || !/^https?:\/\//.test(url)) {
      throw new Error(json?.errors?.[0]?.message || json?.message || `HTTP ${res.status}`);
    }
    return { url, host: "qu.ax", expiry: "Permanent" };
  },

  async pomf(buf, fileName, mimetype) {
    const fd = new FormData();
    fd.append("files[]", new Blob([buf], { type: mimetype }), fileName);
    const res = await fetch("https://pomf2.lain.la/upload.php", {
      method: "POST",
      headers: { "User-Agent": UA },
      body: fd,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const json = await res.json().catch(() => null);
    const url = json?.files?.[0]?.url;
    if (!res.ok || !url || !/^https?:\/\//.test(url)) {
      throw new Error(json?.description || `HTTP ${res.status}`);
    }
    return { url, host: "pomf2.lain.la", expiry: "Permanent" };
  },

  async tmp(buf, fileName, mimetype) {
    const fd = new FormData();
    fd.append("file", new Blob([buf], { type: mimetype }), fileName);
    const res = await fetch("https://tmpfiles.org/api/v1/upload", {
      method: "POST",
      headers: { "User-Agent": UA },
      body: fd,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const json = await res.json().catch(() => null);
    const rawUrl = json?.data?.url;
    if (!res.ok || !rawUrl || !/^https?:\/\//.test(rawUrl)) {
      throw new Error(json?.message || `HTTP ${res.status}`);
    }
    const url = rawUrl.replace(/^https?:\/\/tmpfiles\.org\/(?!dl\/)/i, "https://tmpfiles.org/dl/");
    return { url, host: "tmpfiles.org", expiry: "60 min" };
  }
};

function parseHost(args) {
  for (const raw of args) {
    const tok = String(raw || "").toLowerCase();
    if (tok === "quax" || tok === "qu.ax") return "quax";
    if (tok === "pomf" || tok === "pomf2" || tok === "pomf2.lain.la") return "pomf";
    if (tok === "tmp" || tok === "temp" || tok === "tmpfiles") return "tmp";
  }
  return "";
}

async function uploadBuffer(buf, fileName, mimetype, preferredHost = "") {
  const order = preferredHost ? [preferredHost] : ["quax", "pomf", "tmp"];
  const errors = [];
  for (const name of order) {
    try {
      return await PROVIDERS[name](buf, fileName, mimetype);
    } catch (err) {
      errors.push(`${name}: ${err?.message || err}`);
    }
  }
  throw new Error(`Upload failed (${errors.join(" · ")})`);
}

const yuzuken = async (frame) => {
  const argsLow = frame.args.map((a) => String(a || "").toLowerCase());
  const plain = argsLow.includes("-t");
  const preferred = parseHost(argsLow);

  let buf = null;
  let fileName = "";
  let mimetype = "";

  const picked = frame.pickMedia(MEDIA_KINDS);
  if (!picked) {
    const quotedText = String(frame.quoted?.text || "");
    if (!quotedText.trim()) {
      return frame.note("Reply to or caption an image, video, audio, sticker, document, or text message.");
    }
    buf = Buffer.from(quotedText, "utf8");
    fileName = "paste.txt";
    mimetype = "text/plain";
  } else {
    const node = picked.node || {};
    if (declaredLength(node) > MAX_UPLOAD_BYTES) {
      return frame.note(`File exceeds ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`);
    }
    await frame.react("⏳").catch(() => {});
    try {
      buf = await frame.download(picked.target);
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(err?.message || "Failed to download media.");
    }
    if (!buf?.length) {
      await frame.react("❌").catch(() => {});
      return frame.err("Downloaded media is empty.");
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      await frame.react("❌").catch(() => {});
      return frame.err(`File exceeds ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`);
    }
    ({ fileName, mimetype } = await resolveMeta(buf, picked.kind, node));
  }

  if (!picked) await frame.react("⏳").catch(() => {});

  try {
    const res = await uploadBuffer(buf, fileName, mimetype, preferred);
    if (plain) {
      await frame.plain(res.url);
    } else {
      const footer = tone.pairs(
        [
          ["File", fileName],
          ["Type", mimetype],
          ["Size", tone.bytes(buf.length)],
          ["Host", `${res.host} (${res.expiry})`]
        ],
        6
      );
      await frame
        .sheet()
        .title("ToURL")
        .body(res.url)
        .footer(footer)
        .copyButton("Copy URL", res.url)
        .urlButton("Open", res.url)
        .send(`${res.url}\n\n${footer}`);
    }
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Upload failed.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.tourl",
  name: "ToURL",
  cmd: ["tourl", "upload"],
  desc: "Upload media or files to a direct URL with a Copy button",
  category: "tools",
  usage: "{p}tourl [quax | pomf | tmp | -t]",
  guide: [
    ["{p}tourl", "Reply to or caption any image, video, audio, sticker, document, or text"],
    ["{p}tourl pomf / tmp", "Upload using a specific host (pomf2 or tmpfiles)"],
    ["{p}tourl -t", "Send plain URL text without buttons"]
  ],
  examples: ["{p}tourl", "{p}tourl pomf", "{p}tourl -t"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
