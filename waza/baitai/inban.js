function parsePack(raw, fallbackAuthor) {
  if (!raw) return { pack: fallbackAuthor, author: fallbackAuthor };
  const [pack, author] = raw.split("|").map((s) => s.trim());
  return { pack: pack || fallbackAuthor, author: author || fallbackAuthor };
}

const yuzuken = async (frame) => {
  const webp = frame.runtime.adapters.webp;

  if (frame.alias === "toimg") {
    const target =
      frame.kind === "stickerMessage"
        ? frame.rawMessage
        : frame.quoted?.kind === "stickerMessage"
          ? frame.quoted
          : null;
    if (!target) return frame.note(`Reply to a sticker with ${frame.prefix}toimg.`);

    await frame.react("⏳");
    const png = await webp.toPng(await frame.download(target));
    await frame.sendImage(png, "Converted to PNG.");
    return frame.react("✅");
  }

  const target =
    frame.kind === "imageMessage"
      ? frame.rawMessage
      : frame.quoted?.kind === "imageMessage"
        ? frame.quoted
        : null;
  if (!target) return frame.note(`Send or reply to an image with ${frame.prefix}s [pack | author].`);

  await frame.react("⏳");
  const meta = parsePack(frame.argText, frame.runtime.config.botName);
  const out = await webp.toSticker(await frame.download(target), meta);
  await frame.sendSticker(out);
  return frame.react("✅");
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.webp",
  name: "Sticker",
  cmd: ["sticker", "s", "toimg"],
  desc: "Convert image to 512x512 WebP sticker or sticker to PNG",
  category: "media",
  usage: "{p}s [pack | author] · reply sticker with {p}toimg",
  examples: ["{p}s Yuzuken | Johaken", "{p}toimg"]
};
yuzuken.policy = { cooldownMs: 2000 };

export default yuzuken;
