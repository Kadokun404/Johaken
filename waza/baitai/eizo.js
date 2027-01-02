import { tone } from "#hyomen/hibiki.js";
import { isYoutubeShortUrl } from "#hashi/eizo.js";

function buildMeta(item, { cacheNote = "", quality = "" } = {}) {
  const rows = [
    ["Title", item.title],
    ["Channel", item.channel],
    ...(item.duration ? [["Length", item.duration]] : []),
    ...(quality ? [["Quality", quality]] : []),
    ["URL", item.url],
    ...(cacheNote ? [["Cache", cacheNote]] : [])
  ];
  return tone.pairs(rows, 8);
}

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <query or url>`);
  }

  const isShortCmd = frame.alias === "yts" || frame.alias === "shorts";
  const isVideo = isShortCmd || frame.alias === "ytv" || frame.alias === "ytmp4";
  const yt = frame.runtime.adapters.youtube;

  const t0 = performance.now();
  const hot = yt.peekSearch?.(frame.argText, { shortsOnly: isShortCmd })?.[0];
  if (hot) {
    if (!isVideo && frame.hasAudioCache?.(hot.id)) {
      const hitMs = Math.max(0.01, performance.now() - t0).toFixed(2);
      const meta = buildMeta(hot, { cacheNote: `Instant (${hitMs}ms)` });
      try {
        await Promise.all([
          frame.reply(meta, { head: "YouTube · Audio" }),
          frame.sendAudio(null, {
            cacheKey: hot.id,
            seconds: hot.seconds || undefined
          })
        ]);
        await frame.react("✅").catch(() => {});
        return;
      } catch {
        // Stale WA media handle; fall through to disk/fetch path
      }
    }
    if (isVideo && frame.hasVideoCache?.(hot.id)) {
      const hitMs = Math.max(0.01, performance.now() - t0).toFixed(2);
      const meta = buildMeta(hot, { cacheNote: `Instant (${hitMs}ms)` });
      try {
        await frame.sendVideo(null, meta, {
          cacheKey: hot.id,
          seconds: hot.seconds || undefined
        });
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
    item = (await yt.search(frame.argText, 1, { shortsOnly: isShortCmd }))[0];
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Search failed: ${err.message}`);
  }
  if (!item) {
    await frame.react("❌").catch(() => {});
    return frame.note("No results found.");
  }

  try {
    const isShort = isShortCmd || isYoutubeShortUrl(frame.argText) || Boolean(item.isShort);
    const file = isVideo
      ? await yt.video(item.url, { isShort })
      : await yt.audio(item.url, item.title);
    const meta = buildMeta(item, {
      cacheNote: file.cached ? "Disk" : "",
      quality: isVideo ? file.quality || "" : ""
    });
    if (isVideo) {
      await frame.sendVideo(file.buffer, meta, {
        cacheKey: item.id,
        seconds: file.seconds || item.seconds || undefined
      });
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
  cmd: ["play", "yt", "ytv", "ytmp4", "yts", "shorts"],
  desc: "Search and download directly from youtube.com only (audio, HD MP4, Shorts) with WARP SOCKS5 & cache",
  category: "downloader",
  usage: "{p}play <query | url> · {p}ytv <query | url> · {p}shorts <query | url>",
  guide: [
    ["{p}play <query or url>", "Download YouTube audio (M4A/WEBM) directly from youtube.com (no external fallback) with WARP SOCKS5 & 3-layer cache"],
    ["{p}ytv <query or url>", "Fetch 720p HD MP4 video directly from youtube.com (muxed via ffmpeg, 360p fallback)"],
    ["{p}shorts <query or url>", "Search or download YouTube Shorts up to 1080p MP4 directly from youtube.com"]
  ],
  examples: [
    "{p}play lofi beats",
    "{p}ytv https://youtu.be/dQw4w9WgXcQ",
    "{p}shorts funny cat"
  ]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
