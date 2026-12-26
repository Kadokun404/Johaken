import { tone } from "#hyomen/hibiki.js";
import { lensByBuffer, lensByUrl, prepareLensImage } from "#hashi/lens.js";

const MEDIA_KINDS = ["imageMessage", "stickerMessage", "videoMessage", "documentMessage"];
const URL_RE = /^https?:\/\/[^\s]+/i;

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

const yuzuken = async (frame) => {
  const urlArg = frame.args.find((a) => URL_RE.test(String(a || "").trim()));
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
      const res = await lensByBuffer(prepared.buffer, {
        fileName: prepared.fileName,
        mimeType: prepared.mimeType,
        width: prepared.width,
        height: prepared.height
      });

      const footer = tone.pairs(
        [
          ["Source", tone.title(prepared.sourceKind)],
          ["Size", `${prepared.width}x${prepared.height}`],
          ["URL", res.url],
          ["Note", "Open in browser (Google search HTML requires JS)"]
        ],
        7
      );

      await frame
        .sheet()
        .title("Google Lens")
        .body("Visual search link ready")
        .footer(footer)
        .copyButton("Copy Lens URL", res.url)
        .urlButton("Open Lens", res.url)
        .send(`Google Lens\n\n${footer}`);
      await frame.react("✅").catch(() => {});
      return;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(err?.message || "Google Lens failed.");
    }
  }

  try {
    const res = await lensByUrl(urlArg);
    const footer = tone.pairs(
      [
        ["Source", "URL"],
        ["URL", res.url],
        ["Note", "Open in browser (Google search HTML requires JS)"]
      ],
      7
    );
    await frame
      .sheet()
      .title("Google Lens")
      .body("Visual search link ready")
      .footer(footer)
      .copyButton("Copy Lens URL", res.url)
      .urlButton("Open Lens", res.url)
      .send(`Google Lens\n\n${footer}`);
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Google Lens failed.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "tools.lens",
  name: "Lens",
  cmd: ["lens", "googlelens", "glens"],
  desc: "Upload an image, sticker, or video frame to Google Lens and return the search link",
  category: "tools",
  usage: "{p}lens [image-url] (reply or caption image/sticker/video)",
  guide: [
    ["{p}lens", "Reply to or caption an image, sticker, or video"],
    ["{p}lens <image-url>", "Search an image URL on Google Lens"]
  ],
  examples: ["{p}lens", "{p}lens https://example.com/photo.jpg"]
};
yuzuken.policy = { cooldownMs: 4000 };

export default yuzuken;
