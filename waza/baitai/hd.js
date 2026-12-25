import { tone } from "#hyomen/hibiki.js";
import { upscaleImage, detectImageMeta } from "#hashi/iloveimg.js";

const MAX_INPUT_BYTES = 1024 * 1024 * 1024;
const MEDIA_KINDS = ["imageMessage", "documentMessage"];

function parseScale(args) {
  for (const raw of args) {
    const clean = String(raw || "").trim().toLowerCase();
    if (clean === "4" || clean === "4x") return 4;
    if (clean === "2" || clean === "2x") return 2;
  }
  return 2;
}

const yuzuken = async (frame) => {
  const picked = frame.pickMedia(MEDIA_KINDS);
  if (!picked) {
    return frame.note(`Reply to or caption an image. Usage: ${frame.prefix}${frame.alias} [2|4]`);
  }

  const node = picked.node || {};
  const declaredMime = String(node.mimetype || "").split(";")[0].trim().toLowerCase();
  if (picked.kind === "documentMessage" && declaredMime && !declaredMime.startsWith("image/")) {
    return frame.note("Reply to an image file (JPG, PNG, or WebP).");
  }

  const scale = parseScale(frame.args);
  await frame.react("⏳").catch(() => {});

  let inputBuf;
  try {
    inputBuf = await frame.download(picked.target);
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Failed to download image.");
  }

  if (!inputBuf?.length) {
    await frame.react("❌").catch(() => {});
    return frame.err("Downloaded image is empty.");
  }
  if (inputBuf.length > MAX_INPUT_BYTES) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Image exceeds ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} MB limit.`);
  }

  const meta = detectImageMeta(inputBuf);
  const fileName = node.fileName || `input.${meta.ext}`;
  const mimeType = declaredMime.startsWith("image/") ? declaredMime : meta.mimeType;

  try {
    const res = await upscaleImage(inputBuf, { scale, fileName, mimeType });
    const outBuf = Buffer.from(res.data);
    const caption = tone.pairs(
      [
        ["Scale", `${res.scale}x`],
        ["Size", tone.bytes(outBuf.length)],
        ["Source", "iLoveIMG"],
        ...(res.remaining != null ? [["Quota", `${res.remaining} left`]] : [])
      ],
      7
    );
    await frame.sendImage(outBuf, caption);
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Upscale failed.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.hd",
  name: "HD",
  cmd: ["hd", "upscale", "remini"],
  desc: "AI upscale images 2x or 4x via iloveimg.com",
  category: "media",
  usage: "{p}hd [2 | 4] (reply or caption image)",
  guide: [
    ["{p}hd", "Upscale replied/captioned image 2x"],
    ["{p}hd 4", "Upscale replied/captioned image 4x"]
  ],
  examples: ["{p}hd", "{p}hd 4"]
};
yuzuken.policy = { cooldownMs: 5000 };

export default yuzuken;
