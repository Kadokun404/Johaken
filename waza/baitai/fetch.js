import path from "node:path";
import { tone } from "#hyomen/hibiki.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const URL_RE = /https?:\/\/[^\s<>"')]+/i;
const WA_CHUNK_SIZE = 60_000;
const MAX_TEXT_INLINE_BYTES = 120 * 1024;
const TIMEOUT_MS = 30_000;

function extractUrl(frame) {
  const fromArg = String(frame.argText || "").match(URL_RE)?.[0];
  if (fromArg) return fromArg;
  const fromQuoted = String(frame.quoted?.text || "").match(URL_RE)?.[0];
  return fromQuoted || "";
}

function guessFileName(rawUrl, contentDisposition, fallbackExt = "bin") {
  const cdMatch = String(contentDisposition || "").match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i);
  if (cdMatch?.[1]) {
    try {
      return decodeURIComponent(cdMatch[1].trim());
    } catch {
      return cdMatch[1].trim();
    }
  }
  try {
    const base = path.posix.basename(new URL(rawUrl).pathname);
    if (base && base !== "/") return base;
  } catch {
    // ignore
  }
  return `fetch.${fallbackExt}`;
}

function tryFormatJson(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return null;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return null;
  }
}

async function sendChunkedText(frame, text) {
  const body = String(text || "(empty)");
  if (body.length <= WA_CHUNK_SIZE) {
    return frame.plain(body);
  }
  let last;
  for (let i = 0; i < body.length; i += WA_CHUNK_SIZE) {
    last = await frame.plain(body.slice(i, i + WA_CHUNK_SIZE), i === 0 ? {} : { quoted: false });
  }
  return last;
}

const yuzuken = async (frame) => {
  const target = extractUrl(frame);
  if (!target) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <url> (or reply to a message containing a URL)`);
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(target);
  } catch {
    return frame.err("Invalid URL.");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return frame.err("Only http:// and https:// URLs are supported.");
  }

  await frame.react("⏳").catch(() => {});

  let res;
  try {
    res = await fetch(parsedUrl.toString(), {
      headers: {
        "User-Agent": UA,
        "Accept-Language": "en-US,en;q=0.9"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Fetch failed: ${err?.message || err}`);
  }

  const contentType = String(res.headers.get("content-type") || "application/octet-stream")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const contentDisposition = res.headers.get("content-disposition") || "";
  const finalUrl = res.url || parsedUrl.toString();

  let buffer;
  try {
    buffer = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Failed to read response: ${err?.message || err}`);
  }

  if (!buffer.length) {
    await frame.react("⚠️").catch(() => {});
    return frame.note(`HTTP ${res.status} · Empty response (${contentType})`);
  }

  const caption = tone.pairs(
    [
      ["Status", String(res.status)],
      ["Type", contentType],
      ["Size", tone.bytes(buffer.length)],
      ["URL", finalUrl]
    ],
    7
  );

  try {
    if (contentType.startsWith("image/") && res.ok) {
      await frame.sendImage(buffer, caption);
      await frame.react("✅").catch(() => {});
      return;
    }

    if (contentType.startsWith("video/") && res.ok) {
      await frame.sendVideo(buffer, caption);
      await frame.react("✅").catch(() => {});
      return;
    }

    if (contentType.startsWith("audio/") && res.ok) {
      const ext = contentType.split("/")[1]?.replace("mpeg", "mp3") || "mp3";
      await frame.sendAudio(buffer, {
        mimetype: contentType,
        fileName: guessFileName(finalUrl, contentDisposition, ext)
      });
      await frame.react("✅").catch(() => {});
      return;
    }

    const isJsonHeader = contentType === "application/json" || contentType.endsWith("+json");
    const isTextHeader =
      contentType.startsWith("text/") ||
      contentType === "application/xml" ||
      contentType === "application/javascript" ||
      contentType === "application/x-www-form-urlencoded";

    if (isJsonHeader || isTextHeader) {
      const text = buffer.toString("utf8");
      const prettyJson = isJsonHeader ? tryFormatJson(text) || text : tryFormatJson(text);

      if (buffer.length > MAX_TEXT_INLINE_BYTES) {
        const ext = prettyJson ? "json" : contentType === "text/html" ? "html" : "txt";
        await frame.sendDoc(Buffer.from(prettyJson || text, "utf8"), {
          fileName: guessFileName(finalUrl, contentDisposition, ext),
          mimetype: prettyJson ? "application/json" : contentType,
          caption
        });
      } else {
        await sendChunkedText(frame, prettyJson || text);
      }
      await frame.react(res.ok ? "✅" : "⚠️").catch(() => {});
      return;
    }

    // Fallback: check if octet-stream is actually JSON text
    if (contentType === "application/octet-stream" && buffer.length <= MAX_TEXT_INLINE_BYTES) {
      const maybeJson = tryFormatJson(buffer.toString("utf8"));
      if (maybeJson) {
        await sendChunkedText(frame, maybeJson);
        await frame.react(res.ok ? "✅" : "⚠️").catch(() => {});
        return;
      }
    }

    await frame.sendDoc(buffer, {
      fileName: guessFileName(finalUrl, contentDisposition, "bin"),
      mimetype: contentType,
      caption
    });
    await frame.react(res.ok ? "✅" : "⚠️").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Failed to send fetched response.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "tools.fetch",
  name: "Fetch",
  cmd: ["f", "fetch"],
  desc: "Fetch a URL and reply with matching type (image, video, audio, JSON, text, or document)",
  category: "tools",
  usage: "{p}f <url> (or reply to message containing a URL)",
  guide: [
    ["{p}f <url>", "Fetch URL and auto-reply as image, video, audio, JSON, text, or file"],
    ["{p}f (reply)", "Fetch the first URL from the replied message"]
  ],
  examples: ["{p}f https://api.github.com", "{p}f https://example.com/photo.jpg"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
