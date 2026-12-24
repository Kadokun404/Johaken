import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <query or url>`);
  }

  const isVideo = frame.alias === "ytv";
  await frame.react("⏳");
  const yt = frame.runtime.adapters.youtube;
  const found = await yt.search(frame.argText, 1);
  const item = found[0];
  if (!item) {
    await frame.react("❌");
    return frame.note("No results found.");
  }

  const meta = tone.pairs(
    [
      ["Title", item.title],
      ["Channel", item.channel],
      ["Length", item.duration],
      ["URL", item.url]
    ],
    8
  );

  try {
    const file = isVideo ? await yt.video(item.url) : await yt.audio(item.url, item.title);
    if (isVideo) {
      await frame.sendVideo(file.buffer, meta);
    } else {
      await frame.reply(meta, { head: "YouTube · Audio" });
      await frame.sendAudio(file.buffer, { mimetype: file.mimetype, fileName: `${item.title}.mp3` });
    }
    await frame.react("✅");
  } catch (err) {
    await frame.react("⚠️");
    return frame.reply(`${meta}\n\nDownload unavailable: ${err.message}`, { head: "YouTube" });
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.yt",
  name: "YouTube",
  cmd: ["play", "yt", "ytv"],
  desc: "Search and download YouTube audio or video",
  category: "media",
  usage: "{p}play <query | url> · {p}ytv <query | url>",
  guide: [
    ["{p}play <query or url>", "Search YouTube and send audio (MP3)"],
    ["{p}ytv <query or url>", "Search YouTube and send video"]
  ],
  examples: ["{p}play lofi beats", "{p}ytv https://youtu.be/dQw4w9WgXcQ"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
