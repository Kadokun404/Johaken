import { tone } from "#hyomen/hibiki.js";
import {
  scrapeY2mate,
  isYoutubeUrl,
  formatDuration,
  downloadStream
} from "#hashi/y2mate.js";

const QUALITY_RE = /^(?:128|192|256|320|144|240|360|480|720|1080|1440|2160)p?$/i;

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <youtube url> [1080p|720p|480p|360p|mp3] [-dl]`);
  }

  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  const urlArg = args.find((a) => isYoutubeUrl(a));
  if (!urlArg) {
    return frame.note(`Provide a valid YouTube URL. Usage: ${frame.prefix}${frame.alias} <youtube url> [mp4|mp3] [quality] [-dl]`);
  }

  const wantDl = args.some((a) => a.toLowerCase() === "-dl" || a.toLowerCase() === "--dl");
  const isMp3 = args.some((a) => ["mp3", "audio"].includes(a.toLowerCase()));
  const qualityTok = args.find((a) => QUALITY_RE.test(a));
  const type = isMp3 ? "mp3" : "mp4";
  const quality = qualityTok || (type === "mp3" ? "192" : "1080p");

  void frame.react("⏳").catch(() => {});
  let data;
  try {
    data = await scrapeY2mate(urlArg, { type, quality });
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Y2Mate failed: ${err?.message || err}`);
  }

  const fmt = data.selectedFormat || {};
  const dlUrl = data.download?.url || "";
  const availableMp4 = (data.mp4 || [])
    .map((f) => (f.height ? `${f.height}p` : f.id))
    .filter(Boolean);
  const availableMp3 = (data.mp3 || [])
    .map((f) => (f.abr ? `${Math.round(f.abr)}kbps` : f.id))
    .filter(Boolean);

  const buildFooter = (dlErr = "") => {
    const rows = [
      ...(data.title ? [["Title", data.title]] : []),
      ...(data.uploader ? [["Channel", data.uploader]] : []),
      ...(data.duration != null ? [["Duration", formatDuration(data.duration)]] : []),
      ["Format", fmt.note || `${(fmt.ext || type).toUpperCase()} ${fmt.height ? `${fmt.height}p` : fmt.abr ? `${Math.round(fmt.abr)}kbps` : ""}`.trim()],
      ...(fmt.filesize ? [["Size", tone.bytes(fmt.filesize)]] : []),
      ...(availableMp4.length ? [["MP4", availableMp4.join(", ")]] : []),
      ...(availableMp3.length ? [["MP3", availableMp3.join(", ")]] : []),
      ...(dlUrl ? [["Download", dlUrl]] : [])
    ];
    const base = tone.pairs(rows, 8);
    return dlErr ? `${base}\n\nDownload fallback: ${dlErr}` : base;
  };

  let downloadError = "";
  if (wantDl && dlUrl) {
    try {
      const buffer = await downloadStream(dlUrl);
      const footer = buildFooter();
      if (type === "mp3" || data.download?.ext === "mp3") {
        await frame.reply(footer, { head: "Y2Mate · Audio" });
        await frame.sendAudio(buffer, {
          mimetype: "audio/mpeg",
          seconds: data.duration || undefined,
          fileName: data.download?.filename || `${data.title || "audio"}.mp3`
        });
      } else {
        await frame.sendVideo(buffer, footer, { seconds: data.duration || undefined });
      }
      await frame.react("✅").catch(() => {});
      return;
    } catch (err) {
      downloadError = err?.message || String(err);
    }
  }

  const footer = buildFooter(downloadError);
  const title = data.title || "YouTube";
  const sheet = frame.sheet().title("Y2Mate").body(title).footer(footer);
  if (dlUrl) {
    sheet.copyButton(`Copy ${(data.download?.ext || type).toUpperCase()} URL`, dlUrl);
    sheet.urlButton("Download", dlUrl);
  }
  await sheet.send(`${title}\n\n${footer}`);
  await frame.react("✅").catch(() => {});
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.y2mate",
  name: "Y2Mate",
  cmd: ["y2mate", "ym", "ytdl"],
  desc: "Fetch YouTube MP4 (up to 1080p) and MP3 download links via y2mate.sbs",
  category: "downloader",
  usage: "{p}y2mate <youtube url> [1080p|720p|mp3] [-dl]",
  guide: [
    ["{p}y2mate <url>", "Get 1080p MP4 download link and available formats"],
    ["{p}y2mate <url> mp3 -dl", "Download 192kbps MP3 and send directly as audio"]
  ],
  examples: [
    "{p}y2mate https://www.youtube.com/watch?v=jNQXAC9IVRw",
    "{p}y2mate https://youtu.be/jNQXAC9IVRw mp3 -dl"
  ]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
