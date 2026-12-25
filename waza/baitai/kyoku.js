import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <title or spotify url>`);
  }

  await frame.react("⏳");
  const list = await frame.runtime.adapters.tracks.search(frame.argText, 5);
  if (!list.length) {
    await frame.react("❌");
    return frame.note("Track not found.");
  }

  const top = list[0];
  const rows = [
    ["Title", top.title],
    ...(top.artist ? [["Artist", top.artist]] : []),
    ...(top.album ? [["Album", top.album]] : []),
    ...(top.duration ? [["Length", top.duration]] : []),
    ["Source", tone.title(top.source)],
    ...(top.url ? [["URL", top.url]] : [])
  ];
  const meta = tone.pairs(rows, 8);

  try {
    const file = await frame.runtime.adapters.tracks.audio(top);
    const suffix = file.preview ? "\n\n30s preview · install yt-dlp for full audio." : "";
    await frame.reply(`${meta}${suffix}`, { head: "Track" });
    await frame.sendAudio(file.buffer, { mimetype: file.mimetype });
    await frame.react("✅");
  } catch (err) {
    await frame.react("⚠️");
    const others =
      list.length > 1
        ? "\n\n" + list.slice(1).map((t, i) => `${i + 2}. ${t.artist} - ${t.title}`).join("\n")
        : "";
    return frame.reply(`${meta}${others}\n\n${err.message}`, { head: "Track" });
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.track",
  name: "Track",
  cmd: ["music", "spotify", "sp"],
  desc: "Lookup tracks via Deezer, iTunes, or Spotify oEmbed",
  category: "downloader",
  usage: "{p}music <query | spotify url>",
  guide: [
    ["{p}music <song title>", "Find track info and audio preview"],
    ["{p}spotify <track url>", "Lookup a Spotify track link"]
  ],
  examples: ["{p}music night changes", "{p}spotify https://open.spotify.com/track/..."]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
