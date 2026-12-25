import path from "node:path";
import { tone } from "#hyomen/hibiki.js";

const MEDIA_KINDS = new Set([
  "documentMessage",
  "imageMessage",
  "videoMessage",
  "audioMessage",
  "stickerMessage"
]);

const MAX_MEDIA_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_CHARS = 8_000;
const MAX_COPY_CHARS = 32_000;

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp", ".avif", ".tiff", ".tif"]);
const STICKER_EXTS = new Set([".webp"]);
const VIDEO_EXTS = new Set([".mp4", ".mkv", ".mov", ".webm", ".avi", ".3gp", ".m4v"]);
const AUDIO_EXTS = new Set([".mp3", ".ogg", ".opus", ".m4a", ".wav", ".flac", ".aac", ".amr"]);
const TEXT_EXTS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".jsonc",
  ".html", ".htm", ".css", ".scss", ".less", ".md", ".markdown",
  ".txt", ".xml", ".svg", ".yaml", ".yml", ".toml", ".ini", ".cfg",
  ".conf", ".env", ".sh", ".bash", ".zsh", ".py", ".rb", ".go", ".rs",
  ".java", ".kt", ".c", ".cpp", ".h", ".hpp", ".cs", ".php", ".sql",
  ".csv", ".tsv", ".log", ".lock", ".vue", ".svelte", ".lua"
]);
const TEXT_BASENAMES = new Set([
  "dockerfile", "makefile", "license", "readme", "procfile",
  ".env", ".gitignore", ".npmrc"
]);

let fileTypeFn = null;
async function loadFileType() {
  if (!fileTypeFn) {
    const mod = await import("file-type");
    fileTypeFn = mod.fileTypeFromBuffer;
  }
  return fileTypeFn;
}

function isBinaryBuffer(buf) {
  return buf.subarray(0, 8192).includes(0);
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

function formatLabel(ext, mime) {
  if (ext) return ext.slice(1).toUpperCase();
  if (/json/i.test(mime)) return "JSON";
  if (/javascript|ecmascript/i.test(mime)) return "JS";
  if (/xml/i.test(mime)) return "XML";
  if (/yaml/i.test(mime)) return "YAML";
  return "TEXT";
}

async function detectDocumentKind(buf, fileName, declaredMime) {
  const cleanName = String(fileName || "").trim();
  const ext = path.extname(cleanName).toLowerCase();
  const base = path.basename(cleanName).toLowerCase();
  const mime = String(declaredMime || "").split(";")[0].trim().toLowerCase();

  if ((TEXT_EXTS.has(ext) || TEXT_BASENAMES.has(base)) && !isBinaryBuffer(buf)) {
    return { kind: "text", label: formatLabel(ext, mime), mimetype: mime || "text/plain" };
  }

  let detected = null;
  try {
    const sniff = await loadFileType();
    detected = (await sniff(buf)) || null;
  } catch {
    detected = null;
  }
  const sniffMime = String(detected?.mime || "").toLowerCase();

  if (STICKER_EXTS.has(ext) || sniffMime === "image/webp" || mime === "image/webp") {
    return { kind: "sticker", mimetype: "image/webp" };
  }
  if (IMAGE_EXTS.has(ext) || sniffMime.startsWith("image/") || mime.startsWith("image/")) {
    return {
      kind: "image",
      mimetype: sniffMime.startsWith("image/") ? sniffMime : mime.startsWith("image/") ? mime : "image/jpeg"
    };
  }
  if (VIDEO_EXTS.has(ext) || sniffMime.startsWith("video/") || mime.startsWith("video/")) {
    return {
      kind: "video",
      mimetype: sniffMime.startsWith("video/") ? sniffMime : mime.startsWith("video/") ? mime : "video/mp4"
    };
  }
  if (AUDIO_EXTS.has(ext) || sniffMime.startsWith("audio/") || mime.startsWith("audio/")) {
    return {
      kind: "audio",
      mimetype: sniffMime.startsWith("audio/") ? sniffMime : mime.startsWith("audio/") ? mime : "audio/mpeg"
    };
  }

  if (mime.startsWith("text/") || /json|javascript|ecmascript|xml|yaml|x-sh/i.test(mime) || !isBinaryBuffer(buf)) {
    return { kind: "text", label: formatLabel(ext, mime), mimetype: mime || "text/plain" };
  }

  return { kind: "binary", mimetype: sniffMime || mime || "application/octet-stream" };
}

async function sendTextWithCopy(frame, { text, title, label, bytes, plain }) {
  if (!text.length) {
    return frame.reply("(empty file)", { head: title, plain });
  }
  const lines = text.split(/\r?\n/).length;
  const preview =
    text.length > MAX_PREVIEW_CHARS
      ? `${text.slice(0, MAX_PREVIEW_CHARS)}\n\n... (showing first ${MAX_PREVIEW_CHARS.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} chars)`
      : text;

  if (plain) {
    return frame.plain(preview);
  }

  const copyCode = text.slice(0, MAX_COPY_CHARS);
  const footerParts = [
    label,
    `${lines} line${lines === 1 ? "" : "s"}`,
    tone.bytes(bytes)
  ];
  if (text.length > MAX_COPY_CHARS) {
    footerParts.push(`Copy capped at ${Math.round(MAX_COPY_CHARS / 1000)}k chars`);
  }

  return frame
    .sheet()
    .title(title)
    .body(preview)
    .footer(footerParts.join(" · "))
    .copyButton("Copy", copyCode)
    .send(preview);
}

const yuzuken = async (frame) => {
  const argsLow = frame.args.map((a) => String(a || "").toLowerCase());
  const plain = argsLow.includes("-t");
  const wantsPtt = argsLow.includes("ptt") || argsLow.includes("vn");

  const picked = frame.pickMedia(MEDIA_KINDS);
  if (!picked) {
    const quotedText = String(frame.quoted?.text || "");
    if (quotedText.trim()) {
      return sendTextWithCopy(frame, {
        text: quotedText,
        title: "Text",
        label: "Text",
        bytes: Buffer.byteLength(quotedText, "utf8"),
        plain
      });
    }
    return frame.note("Reply to or caption a document, image, video, audio, sticker, or text message.");
  }

  const node = picked.node || {};
  const estSize = declaredLength(node);
  if (estSize > MAX_MEDIA_BYTES) {
    return frame.note(`Media exceeds ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB limit.`);
  }

  await frame.react("⏳").catch(() => {});
  try {
    const buf = await frame.download(picked.target);
    if (!buf?.length) {
      await frame.react("❌").catch(() => {});
      return frame.err("Downloaded media is empty.");
    }
    if (buf.length > MAX_MEDIA_BYTES) {
      await frame.react("❌").catch(() => {});
      return frame.err(`Media exceeds ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB limit.`);
    }

    const caption = String(node.caption || "").trim();

    if (picked.kind === "documentMessage") {
      const fileName = String(node.fileName || "document").trim() || "document";
      const info = await detectDocumentKind(buf, fileName, node.mimetype);
      const mediaCaption = caption || fileName;

      if (info.kind === "image") {
        await frame.sendImage(buf, mediaCaption, { mimetype: info.mimetype });
      } else if (info.kind === "video") {
        await frame.sendVideo(buf, mediaCaption, { mimetype: info.mimetype });
      } else if (info.kind === "audio") {
        await frame.sendAudio(buf, { mimetype: info.mimetype, fileName, ptt: wantsPtt });
      } else if (info.kind === "sticker") {
        await frame.sendSticker(buf);
      } else if (info.kind === "text") {
        if (buf.length > MAX_TEXT_BYTES) {
          await frame.react("❌").catch(() => {});
          return frame.err(`Text file exceeds ${Math.round(MAX_TEXT_BYTES / 1024 / 1024)} MB preview limit.`);
        }
        await sendTextWithCopy(frame, {
          text: buf.toString("utf8"),
          title: fileName,
          label: info.label,
          bytes: buf.length,
          plain
        });
      } else {
        await frame.reply(
          tone.pairs(
            [
              ["File", fileName],
              ["Type", info.mimetype],
              ["Size", tone.bytes(buf.length)]
            ],
            6
          ),
          { head: "Document", plain }
        );
      }
    } else if (picked.kind === "imageMessage") {
      await frame.sendImage(buf, caption);
    } else if (picked.kind === "videoMessage") {
      await frame.sendVideo(buf, caption, { gifPlayback: Boolean(node.gifPlayback) });
    } else if (picked.kind === "audioMessage") {
      await frame.sendAudio(buf, {
        mimetype: node.mimetype || "audio/mpeg",
        ptt: wantsPtt ? true : Boolean(node.ptt)
      });
    } else if (picked.kind === "stickerMessage") {
      await frame.sendSticker(buf);
    }

    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err.message || "Failed to process media.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.cat",
  name: "Cat",
  cmd: ["cat", "readfile", "viewdoc"],
  desc: "Preview code/text with Copy button or resend documents and media natively",
  category: "tools",
  usage: "{p}cat [ptt | -t]",
  guide: [
    ["{p}cat", "Reply to or caption a document, image, video, audio, sticker, or text"],
    ["{p}cat (js, json, text)", "Show code/text preview with a one-tap Copy button"],
    ["{p}cat (jpg, mp4, mp3, webp)", "Send media documents back in their native WhatsApp format"],
    ["{p}cat ptt", "Send audio or audio documents as a voice note"],
    ["{p}cat -t", "Output code or text as a plain message without buttons"]
  ],
  examples: ["{p}cat", "{p}cat ptt", "{p}cat -t"]
};
yuzuken.policy = { cooldownMs: 2000 };

export default yuzuken;
