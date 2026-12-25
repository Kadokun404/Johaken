import { tone } from "#hyomen/hibiki.js";
import {
  scrapeVideo,
  searchVideos,
  isXhamsterUrl,
  formatDuration,
  pickStreams,
  downloadMp4,
  remuxHlsToMp4,
  isMp4Url
} from "#hashi/xhamster.js";

const QUALITY_RE = /^(?:144|240|480|720|1080|2160)p$/i;

function parseSearchArgs(args) {
  let page = 1;
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    const tok = String(args[i] || "").trim();
    if (!tok) continue;
    if (i === 0 && tok.toLowerCase() === "search") continue;
    if ((tok === "--page" || tok === "-p") && /^\d+$/.test(String(args[i + 1] || ""))) {
      page = Math.max(1, Number(args[i + 1]));
      i++;
      continue;
    }
    parts.push(tok);
  }
  return { query: parts.join(" ").trim(), page };
}

function buildVideoFooter(data, picked, qualityArg, downloadError = "") {
  const rows = [
    ...(data.title ? [["Title", data.title]] : []),
    ...(data.duration != null ? [["Duration", formatDuration(data.duration)]] : []),
    ...(data.views != null ? [["Views", Number(data.views).toLocaleString("en-US")]] : []),
    ...(data.rating != null ? [["Rating", `${data.rating}%`]] : []),
    ...(data.author?.name ? [["Author", data.author.name]] : []),
    ["Quality", picked.selected?.quality || qualityArg],
    ...(picked.availableQualities.length
      ? [["Formats", picked.availableQualities.join(", ")]]
      : []),
    ...(picked.hls?.url ? [["Stream", picked.hls.url]] : []),
    [
      "MP4",
      picked.directMp4?.url
        ? `${picked.directMp4.quality} · ${picked.directMp4.url}`
        : "HLS only"
    ]
  ];
  const base = tone.pairs(rows, 8);
  return downloadError ? `${base}\n\nDownload fallback: ${downloadError}` : base;
}

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <url | query> [1080p|720p] [-dl]`);
  }

  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  const wantDl = args.some((a) => a.toLowerCase() === "-dl" || a.toLowerCase() === "--dl");
  const qualityTok = args.find((a) => QUALITY_RE.test(a));
  const qualityArg = qualityTok ? qualityTok.toLowerCase() : "1080p";
  const urlArg = args.find((a) => isXhamsterUrl(a));

  if (urlArg) {
    void frame.react("⏳").catch(() => {});
    let data;
    try {
      data = await scrapeVideo(urlArg, null);
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(`Scrape failed: ${err?.message || err}`);
    }

    const picked = pickStreams(data, qualityArg);
    let downloadError = "";

    if (wantDl) {
      try {
        const directForQuality = (data.mp4 || []).find(
          (item) => String(item.quality || "").toLowerCase() === qualityArg
        );
        let buffer;
        if (directForQuality?.url) {
          buffer = await downloadMp4(directForQuality.url);
        } else if (picked.selected?.url && isMp4Url(picked.selected.url)) {
          buffer = await downloadMp4(picked.selected.url);
        } else if (picked.selected?.fallback && isMp4Url(picked.selected.fallback)) {
          buffer = await downloadMp4(picked.selected.fallback);
        } else if (picked.hls?.url) {
          buffer = await remuxHlsToMp4(picked.hls.url);
        } else if (picked.directMp4?.url) {
          buffer = await downloadMp4(picked.directMp4.url);
        } else {
          throw new Error("No downloadable stream found");
        }
        const footer = buildVideoFooter(data, picked, qualityArg);
        await frame.sendVideo(buffer, footer, { seconds: data.duration || undefined });
        await frame.react("✅").catch(() => {});
        return;
      } catch (err) {
        downloadError = err?.message || String(err);
      }
    }

    const footer = buildVideoFooter(data, picked, qualityArg, downloadError);
    const bodyText = data.title || "Video";
    const sheet = frame.sheet().title("xHamster").body(bodyText).footer(footer);
    if (picked.hls?.url) sheet.copyButton(`Copy ${picked.hls.quality} HLS`, picked.hls.url);
    if (picked.directMp4?.url) {
      sheet.copyButton(`Copy ${picked.directMp4.quality} MP4`, picked.directMp4.url);
    }
    if (data.url) sheet.urlButton("Open", data.url);
    await sheet.send(`${bodyText}\n\n${footer}`);
    await frame.react("✅").catch(() => {});
    return;
  }

  const { query, page } = parseSearchArgs(args);
  if (!query) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <url | query> [1080p|720p] [-dl]`);
  }

  void frame.react("⏳").catch(() => {});
  let res;
  try {
    res = await searchVideos(query, page);
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Search failed: ${err?.message || err}`);
  }

  const top = (res.results || []).slice(0, 10);
  if (!top.length) {
    await frame.react("❌").catch(() => {});
    return frame.note("No results found.");
  }

  const body = top
    .map((item, idx) => {
      const dur = item.duration != null ? ` (${formatDuration(item.duration)})` : "";
      return `${idx + 1}. ${item.title || "Untitled"}${dur}\n   ${item.url}`;
    })
    .join("\n");

  await frame.reply(body, { head: `xHamster · Search (${top.length})` });
  await frame.react("✅").catch(() => {});
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.xhamster",
  name: "xHamster",
  cmd: ["xh", "xhamster"],
  desc: "Scrape xHamster video metadata/streams (1080p HLS & direct MP4) or search videos",
  category: "media",
  usage: "{p}xh <url | query> [1080p | 720p] [-dl]",
  guide: [
    ["{p}xh <url>", "Scrape video info and 1080p stream + MP4 links with Copy buttons"],
    ["{p}xh <url> 720p -dl", "Download 720p MP4 (or remux HLS) and send as WhatsApp video"],
    ["{p}xh <query>", "Search xHamster videos and return top 10 results"]
  ],
  examples: ["{p}xh https://xhamster.com/videos/...", "{p}xh sample query"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
