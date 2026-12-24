import { tone } from "#hyomen/hibiki.js";

function buildMeta(item, cacheNote = "") {
  const rows = [
    ["Title", item.title],
    ["Channel", item.channel],
    ...(item.duration ? [["Length", item.duration]] : []),
    ["URL", item.url],
    ...(cacheNote ? [["Cache", cacheNote]] : [])
  ];
  return tone.pairs(rows, 8);
}

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <query or url>`);
  }

  const isVideo = frame.alias === "ytv";
  const yt = frame.runtime.adapters.youtube;

  if (!isVideo) {
    const t0 = performance.now();
    const hot = yt.peekSearch?.(frame.argText)?.[0];
    if (hot && frame.hasAudioCache?.(hot.id)) {
      const hitMs = Math.max(0.01, performance.now() - t0).toFixed(2);
      const meta = buildMeta(hot, `Instant (${hitMs}ms)`);
      try {
        await Promise.all([
          frame.reply(meta, { head: "YouTube · Audio" }),
          frame.sendAudio(null, {
            cacheKey: hot.id,
            mimetype: "audio/mp4",
            seconds: hot.seconds || undefined,
            fileName: `${hot.title}.m4a`
          })
        ]);
        await frame.react("✅").catch(() => {});
        return;
      } catch {
        // Stale WA media handle; fall through to disk/fetch path
      }
    }
  }

  void frame.react("⏳").catch(() => {});
  let item;
  try {
    item = (await yt.search(frame.argText, 1))[0];
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Search failed: ${err.message}`);
  }
  if (!item) {
    await frame.react("❌").catch(() => {});
    return frame.note("No results found.");
  }

  try {
    const file = isVideo ? await yt.video(item.url) : await yt.audio(item.url, item.title);
    const meta = buildMeta(item, file.cached ? "Disk" : "");
    if (isVideo) {
      await frame.sendVideo(file.buffer, meta);
    } else {
      const ext = file.ext || (file.mimetype === "audio/mp4" ? "m4a" : "mp3");
      await Promise.all([
        frame.reply(meta, { head: "YouTube · Audio" }),
        frame.sendAudio(file.buffer, {
          cacheKey: item.id,
          mimetype: file.mimetype,
          seconds: file.seconds || item.seconds || undefined,
          fileName: `${item.title}.${ext}`
        })
      ]);
    }
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("⚠️").catch(() => {});
    return frame.reply(`${buildMeta(item)}\n\nDownload unavailable: ${err.message}`, {
      head: "YouTube"
    });
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.yt",
  name: "YouTube",
  cmd: ["play", "yt", "ytv"],
  desc: "Search and fetch YouTube audio or video directly from youtube.com",
  category: "media",
  usage: "{p}play <query | url> · {p}ytv <query | url>",
  guide: [
    ["{p}play <query or url>", "Fetch audio directly from youtube.com with instant repeat cache"],
    ["{p}ytv <query or url>", "Fetch MP4 video directly from youtube.com"]
  ],
  examples: ["{p}play lofi beats", "{p}ytv https://youtu.be/dQw4w9WgXcQ"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
