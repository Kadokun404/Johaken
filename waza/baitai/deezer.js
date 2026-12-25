import { tone } from "#hyomen/hibiki.js";
import {
  scrapeDeezer,
  isDeezerUrl,
  formatDuration,
  downloadPreview
} from "#hashi/deezer.js";

const SEARCH_TYPES = new Set(["track", "album", "artist", "playlist"]);

function buildTrackFooter(t) {
  const rows = [
    ...(t.title ? [["Title", t.title]] : []),
    ...(t.artist?.name ? [["Artist", t.artist.name]] : []),
    ...(t.album?.title ? [["Album", t.album.title]] : []),
    ...(t.duration != null ? [["Duration", formatDuration(t.duration)]] : []),
    ...(t.releaseDate ? [["Released", t.releaseDate]] : []),
    ...(t.isrc ? [["ISRC", t.isrc]] : []),
    ...(t.url ? [["URL", t.url]] : []),
    ...(t.previewUrl ? [["Preview", t.previewUrl]] : [])
  ];
  return tone.pairs(rows, 8);
}

const yuzuken = async (frame) => {
  if (!frame.argText) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <deezer url | query> [track|album|artist|playlist] [-dl]`);
  }

  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  const wantDl = args.some((a) => a.toLowerCase() === "-dl" || a.toLowerCase() === "--dl");
  const filtered = args.filter((a) => a.toLowerCase() !== "-dl" && a.toLowerCase() !== "--dl");

  const urlArg = filtered.find((a) => isDeezerUrl(a));
  let searchType = "track";
  const queryParts = [];
  for (const tok of filtered) {
    if (!urlArg && SEARCH_TYPES.has(tok.toLowerCase())) {
      searchType = tok.toLowerCase();
    } else if (tok !== urlArg) {
      queryParts.push(tok);
    }
  }

  const target = urlArg || queryParts.join(" ").trim();
  if (!target) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <deezer url | query> [track|album|artist|playlist] [-dl]`);
  }

  void frame.react("⏳").catch(() => {});
  let data;
  try {
    data = await scrapeDeezer(target, { type: searchType, limit: 10 });
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Deezer lookup failed: ${err?.message || err}`);
  }

  if (data.type === "track" || Array.isArray(data.results)) {
    const track = data.type === "track" ? data : data.results?.[0];
    if (!track) {
      await frame.react("❌").catch(() => {});
      return frame.note("No Deezer results found.");
    }

    if (track.type === "track") {
      const footer = buildTrackFooter(track);
      const extraList =
        Array.isArray(data.results) && data.results.length > 1
          ? "\n\n" +
            data.results
              .slice(1, 6)
              .map((r, i) => `${i + 2}. ${r.artist?.name || "Unknown"} - ${r.title}`)
              .join("\n")
          : "";

      if (wantDl && track.previewUrl) {
        try {
          const buf = await downloadPreview(track.previewUrl);
          await frame.reply(`${footer}${extraList}\n\n30s official preview`, {
            head: "Deezer · Track"
          });
          await frame.sendAudio(buf, {
            mimetype: "audio/mpeg",
            seconds: 30,
            fileName: `${track.artist?.name || "Deezer"} - ${track.title || "preview"}.mp3`
          });
          await frame.react("✅").catch(() => {});
          return;
        } catch {
          // Fall through to metadata sheet
        }
      }

      const sheet = frame
        .sheet()
        .title("Deezer · Track")
        .body(`${track.artist?.name || "Unknown"} - ${track.title || "Track"}`)
        .footer(`${footer}${extraList}`);
      if (track.previewUrl) sheet.copyButton("Copy 30s MP3", track.previewUrl);
      if (track.url) sheet.urlButton("Open", track.url);
      await sheet.send(`${track.title}\n\n${footer}${extraList}`);
      await frame.react("✅").catch(() => {});
      return;
    }

    const lines = data.results
      .slice(0, 10)
      .map((item, idx) => `${idx + 1}. ${item.title || item.name} — ${item.url}`);
    await frame.reply(lines.join("\n"), { head: `Deezer · ${tone.title(data.type)}` });
    await frame.react("✅").catch(() => {});
    return;
  }

  if (data.type === "album" || data.type === "playlist") {
    const tracks = (data.tracks || []).slice(0, 10);
    const meta = tone.pairs(
      [
        ["Title", data.title || "Untitled"],
        ...(data.artist?.name ? [["Artist", data.artist.name]] : []),
        ...(data.creator?.name ? [["Creator", data.creator.name]] : []),
        ...(data.trackCount != null ? [["Tracks", String(data.trackCount)]] : []),
        ...(data.releaseDate ? [["Released", data.releaseDate]] : []),
        ...(data.url ? [["URL", data.url]] : [])
      ],
      9
    );
    const listText = tracks.length
      ? "\n\n" +
        tracks
          .map((t, i) => `${i + 1}. ${t.title} (${formatDuration(t.duration)})`)
          .join("\n")
      : "";
    const sheet = frame
      .sheet()
      .title(`Deezer · ${tone.title(data.type)}`)
      .body(data.title || "Collection")
      .footer(`${meta}${listText}`);
    if (data.url) sheet.urlButton("Open", data.url);
    await sheet.send(`${data.title}\n\n${meta}${listText}`);
    await frame.react("✅").catch(() => {});
    return;
  }

  if (data.type === "artist") {
    const top = (data.topTracks || []).slice(0, 8);
    const meta = tone.pairs(
      [
        ["Artist", data.name || "Unknown"],
        ...(data.fans != null ? [["Fans", Number(data.fans).toLocaleString("en-US")]] : []),
        ...(data.albumCount != null ? [["Albums", String(data.albumCount)]] : []),
        ...(data.url ? [["URL", data.url]] : [])
      ],
      8
    );
    const topText = top.length
      ? "\n\n" + top.map((t, i) => `${i + 1}. ${t.title} (${formatDuration(t.duration)})`).join("\n")
      : "";
    const sheet = frame
      .sheet()
      .title("Deezer · Artist")
      .body(data.name || "Artist")
      .footer(`${meta}${topText}`);
    if (data.url) sheet.urlButton("Open", data.url);
    await sheet.send(`${data.name}\n\n${meta}${topText}`);
    await frame.react("✅").catch(() => {});
    return;
  }

  await frame.reply(JSON.stringify(data, null, 2), { head: "Deezer" });
  await frame.react("✅").catch(() => {});
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.deezer",
  name: "Deezer",
  cmd: ["deezer", "dz"],
  desc: "Scrape Deezer track, album, playlist, or artist metadata and 30s MP3 previews",
  category: "downloader",
  usage: "{p}dz <deezer url | query> [track|album|artist|playlist] [-dl]",
  guide: [
    ["{p}dz <url>", "Lookup Deezer track, album, playlist, or artist link"],
    ["{p}dz <query> [-dl]", "Search Deezer tracks and optionally send 30s MP3 preview"]
  ],
  examples: ["{p}dz https://www.deezer.com/track/3135556", "{p}dz daft punk -dl"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
