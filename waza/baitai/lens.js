import crypto from "node:crypto";
import { prepareWAMessageMedia } from "baileys";
import { tone } from "#hyomen/hibiki.js";
import { NATIVE_FLOW_NODES, quoteInfo } from "#hyomen/todoke.js";
import { DEFAULT_HEADERS, searchLens, prepareLensImage } from "#hashi/lens.js";

const MEDIA_KINDS = ["imageMessage", "stickerMessage", "videoMessage", "documentMessage"];
const URL_RE = /^https?:\/\/[^\s]+/i;
const MAX_RESULTS = 5;

function resolveKind(picked) {
  if (!picked) return null;
  if (picked.kind === "documentMessage") {
    const mime = String(picked.node?.mimetype || "").split(";")[0].trim().toLowerCase();
    if (mime.startsWith("video/")) return "videoMessage";
    if (mime === "image/webp") return "stickerMessage";
    if (mime.startsWith("image/")) return "imageMessage";
    return null;
  }
  return picked.kind;
}

async function fetchCardImage(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length ? buf : null;
  } catch {
    return null;
  }
}

async function sendResultsCarousel(
  frame,
  results,
  { googleLensUrl = null, tags = [], sourceLabel = "Image" } = {}
) {
  const { sock, jid, rawMessage } = frame;
  const top = results.slice(0, MAX_RESULTS);
  const tagLine =
    Array.isArray(tags) && tags.length ? `Tags: ${tags.slice(0, 3).join(", ")}` : "";

  if (top.length && typeof sock.relayMessage === "function" && typeof sock.waUploadToServer === "function") {
    try {
      const preparedCards = await Promise.all(
        top.map(async (item, idx) => {
          const imgBuf = await fetchCardImage(item.thumbnailUrl || item.imageUrl || item.contentUrl);
          let header = { title: `${idx + 1}. ${(item.title || "Result").slice(0, 60)}`, hasMediaAttachment: false };
          if (imgBuf) {
            try {
              const media = await prepareWAMessageMedia({ image: imgBuf }, { upload: sock.waUploadToServer });
              if (media?.imageMessage) {
                header = {
                  imageMessage: media.imageMessage,
                  title: `${idx + 1}. ${(item.title || "Result").slice(0, 60)}`,
                  hasMediaAttachment: true
                };
              }
            } catch {
              // Keep text header if upload fails for one card
            }
          }

          return {
            header,
            body: { text: (item.title || "Visual match").slice(0, 120) },
            footer: { text: item.domain || "visual search" },
            nativeFlowMessage: {
              buttons: [
                {
                  name: "cta_copy",
                  buttonParamsJson: JSON.stringify({
                    display_text: "Copy URL",
                    copy_code: item.url
                  })
                },
                {
                  name: "cta_url",
                  buttonParamsJson: JSON.stringify({
                    display_text: "Open",
                    url: item.url,
                    merchant_url: item.url
                  })
                }
              ],
              messageVersion: 1
            }
          };
        })
      );

      const footerLines = [`Source: ${sourceLabel} · ${top.length} results`];
      if (tagLine) footerLines.push(tagLine);
      if (googleLensUrl) footerLines.push(`Lens: ${googleLensUrl}`);
      const headerFooter = footerLines.join("\n");

      const ctxInfo = quoteInfo(rawMessage);
      return await sock.relayMessage(
        jid,
        {
          interactiveMessage: {
            body: { text: "Google Lens · Visual Search" },
            footer: { text: headerFooter },
            carouselMessage: {
              cards: preparedCards,
              messageVersion: 1
            },
            ...(ctxInfo ? { contextInfo: ctxInfo } : {})
          },
          messageContextInfo: { messageSecret: crypto.randomBytes(32) }
        },
        { additionalNodes: NATIVE_FLOW_NODES }
      );
    } catch {
      // Fall back to SheetBuilder below
    }
  }

  const lines = top.map(
    (item, idx) => `${idx + 1}. ${item.title || "Match"}${item.domain ? ` (${item.domain})` : ""}\n   ${item.url}`
  );
  const footerParts = [];
  if (tagLine) footerParts.push(tagLine);
  if (lines.length) footerParts.push(lines.join("\n"));
  if (googleLensUrl) footerParts.push(`Google Lens:\n${googleLensUrl}`);
  const footer = footerParts.join("\n\n") || "No results found.";

  const sheet = frame
    .sheet()
    .title("Google Lens")
    .body(`${sourceLabel} · ${top.length || 0} results`)
    .footer(footer);
  if (googleLensUrl) {
    sheet.copyButton("Copy Lens URL", googleLensUrl);
    sheet.urlButton("Open Lens", googleLensUrl);
  } else if (top[0]?.url) {
    sheet.copyButton("Copy URL", top[0].url);
    sheet.urlButton("Open", top[0].url);
  }
  return sheet.send(`Google Lens\n\n${footer}`);
}

const findUrl = (s) =>
  (String(s || "").match(/https?:\/\/[^\s"'<>]+/i)?.[0] || "").replace(/[.,;:!?)\]"'”]+$/, "");

const yuzuken = async (frame) => {
  const urlArg =
    frame.args.find((a) => URL_RE.test(String(a || "").trim())) ||
    findUrl(frame.quoted?.text);
  const picked = frame.pickMedia(MEDIA_KINDS);

  if (!picked && !urlArg) {
    return frame.note(`Reply to or caption an image, sticker, or video. Usage: ${frame.prefix}${frame.alias} [image-url]`);
  }

  await frame.react("⏳").catch(() => {});

  if (picked) {
    const effectiveKind = resolveKind(picked);
    if (!effectiveKind) {
      await frame.react("❌").catch(() => {});
      return frame.note("Reply to an image, sticker, or video file.");
    }

    let rawBuf;
    try {
      rawBuf = await frame.download(picked.target);
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(err?.message || "Failed to download media.");
    }

    if (!rawBuf?.length) {
      await frame.react("❌").catch(() => {});
      return frame.err("Downloaded media is empty.");
    }

    try {
      const prepared = await prepareLensImage(rawBuf, effectiveKind);
      const data = await searchLens(prepared.buffer, {
        fileName: prepared.fileName,
        mimeType: prepared.mimeType,
        width: prepared.width,
        height: prepared.height,
        limit: MAX_RESULTS
      });
      await sendResultsCarousel(frame, data.results, {
        googleLensUrl: data.googleLensUrl,
        tags: data.tags || [],
        sourceLabel: `${tone.title(prepared.sourceKind)} (${prepared.width}x${prepared.height})`
      });
      await frame.react("✅").catch(() => {});
      return;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(err?.message || "Visual search failed.");
    }
  }

  try {
    const data = await searchLens(urlArg, { limit: MAX_RESULTS });
    await sendResultsCarousel(frame, data.results, {
      googleLensUrl: data.googleLensUrl,
      tags: data.tags || [],
      sourceLabel: "URL"
    });
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Visual search failed.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "tools.lens",
  name: "Lens",
  cmd: ["lens", "googlelens", "glens"],
  desc: "Visual search (5-card carousel with thumbnails & Copy buttons + Google Lens link) for image, sticker, video, or URL",
  category: "tools",
  usage: "{p}lens [image-url] (reply or caption image/sticker/video)",
  guide: [
    ["{p}lens", "Reply to or caption an image, sticker, video, or message with an image URL"],
    ["{p}lens <image-url>", "Search an image URL and return 5 visual matches"]
  ],
  examples: ["{p}lens", "{p}lens https://example.com/photo.jpg"]
};
yuzuken.policy = { cooldownMs: 4000 };

export default yuzuken;
