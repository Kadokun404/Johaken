import { tone } from "#hyomen/hibiki.js";
import {
  isXnxxUrl,
  parseXnxxUrl,
  findXnxxUrl,
  getVideo,
  searchVideos,
  getHot,
  getTrending,
  getCategories,
  searchByCategory,
  getPornstars,
  stalkProfile,
  pickXnxxStream,
  downloadMedia,
  remuxHlsToMp4,
  formatCount
} from "#hashi/xnxx.js";

const QUALITY_RE = /^(?:high|low|4k|\d{3,4}p)$/i;
const VIDEO_ID_RE = /^(?:video-)?[a-z0-9]{5,14}$/i;
const LIST_LIMIT = 10;

function trimText(value, max = 100) {
  const s = String(value || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function buildVideoFooter(video, picked, qualityArg, downloadError = "") {
  const rows = [
    ...(video.title ? [["Title", trimText(video.title, 120)]] : []),
    ...(video.duration ? [["Duration", video.duration]] : []),
    ["Quality", picked.selected?.quality || video.quality || qualityArg],
    ...(video.stats?.views != null ? [["Views", formatCount(video.stats.views)]] : []),
    ...(video.stats?.rating ? [["Rating", video.stats.rating]] : []),
    ...(video.uploader?.name ? [["Uploader", video.uploader.name]] : []),
    ...(picked.availableQualities.length
      ? [["Formats", picked.availableQualities.join(", ")]]
      : []),
    ...(picked.mp4High ? [["MP4", picked.mp4High]] : picked.mp4Low ? [["MP4", picked.mp4Low]] : []),
    ...(picked.hls ? [["HLS", picked.hls]] : [])
  ];
  const base = tone.pairs(rows, 9);
  return downloadError ? `${base}\n\nDownload fallback: ${downloadError}` : base;
}

async function sendVideoListSheet(frame, { title, body, items, hasNext = false, nextCmd = "" }) {
  const top = (Array.isArray(items) ? items : []).slice(0, LIST_LIMIT);
  if (!top.length) {
    await frame.react("❌").catch(() => {});
    return frame.note("No results found.");
  }

  const lines = top.map((item, idx) => {
    const meta = [item.duration, item.viewsText || (item.views != null ? formatCount(item.views) : "")]
      .filter(Boolean)
      .join(" · ");
    return `${idx + 1}. ${trimText(item.title || "Untitled", 80)}${meta ? ` (${meta})` : ""}\n   ${item.url}`;
  });
  const text = lines.join("\n");
  const p = frame.prefix || ".";
  const sheet = frame.sheet().title(title).body(body).footer(text);

  if (top[0]?.url) {
    sheet.replyButton("Download #1", `${p}xnxx dl ${top[0].url}`);
  }
  if (hasNext && nextCmd) {
    sheet.replyButton("Next Page", nextCmd);
  }
  await sheet.send(`${title}\n${body}\n\n${text}`);
  await frame.react("✅").catch(() => {});
}

async function handleVideo(frame, target, { wantDl = false, qualityArg = "high" } = {}) {
  const p = frame.prefix || ".";
  await frame.react("⏳").catch(() => {});
  const video = await getVideo(target);
  const picked = pickXnxxStream(video, qualityArg);
  let downloadError = "";

  if (wantDl) {
    try {
      let buffer = null;
      if (picked.selected?.kind === "mp4" && picked.selected.url) {
        buffer = await downloadMedia(picked.selected.url, { headers: video.headers });
      } else if (picked.selected?.kind === "hls" && picked.selected.url) {
        try {
          buffer = await remuxHlsToMp4(picked.selected.url);
        } catch (hlsErr) {
          const fallbackMp4 = picked.mp4High || picked.mp4Low;
          if (!fallbackMp4) throw hlsErr;
          buffer = await downloadMedia(fallbackMp4, { headers: video.headers });
        }
      } else {
        throw new Error("No downloadable stream found");
      }

      const footer = buildVideoFooter(video, picked, qualityArg);
      await frame.sendVideo(buffer, footer, {
        mimetype: "video/mp4",
        seconds: video.durationSeconds || undefined
      });
      await frame.react("✅").catch(() => {});
      return;
    } catch (err) {
      downloadError = err?.message || String(err);
    }
  }

  const footer = buildVideoFooter(video, picked, qualityArg, downloadError);
  const bodyText = trimText(video.title || "Video", 120);
  const sheet = frame.sheet().title("XNXX").body(bodyText).footer(footer);

  if (video.url) {
    sheet.replyButton("Download Video", `${p}xnxx dl ${video.url}`);
  }
  if (picked.mp4High || picked.mp4Low) {
    sheet.copyButton("Copy MP4", picked.mp4High || picked.mp4Low);
  }
  if (picked.hls) {
    sheet.copyButton("Copy HLS", picked.hls);
  }
  if (video.url) {
    sheet.urlButton("Open", video.url);
  }

  await sheet.send(`${bodyText}\n\n${footer}`);
  await frame.react("✅").catch(() => {});
}

async function handleStalk(frame, target, { sort = "best", page = 1 } = {}) {
  await frame.react("🔍").catch(() => {});
  const profile = await stalkProfile(target, { sort, page, videosLimit: 8 });
  const stats = profile.stats || {};
  const membershipText = profile.hasMembership
    ? profile.membershipPrice
      ? `Yes (${profile.membershipPrice})`
      : "Yes"
    : "";

  const rows = [
    ["Name", profile.displayName || profile.username || target],
    ...(profile.username ? [["Username", profile.username]] : []),
    ...(profile.kind ? [["Kind", profile.kind]] : []),
    ...(stats.videoViews != null
      ? [["Views", formatCount(stats.videoViews)]]
      : stats.videoViewsText
      ? [["Views", stats.videoViewsText]]
      : []),
    ...(stats.totalVideos != null ? [["Videos", formatCount(stats.totalVideos)]] : []),
    ...(membershipText ? [["Member", membershipText]] : []),
    ...(profile.url ? [["URL", profile.url]] : [])
  ];

  const lines = [tone.pairs(rows, 9)];
  const topVideos = Array.isArray(profile.videos) ? profile.videos.slice(0, 5) : [];
  if (topVideos.length) {
    lines.push(
      "",
      "Videos",
      ...topVideos.map((v) => {
        const meta = [v.duration, v.viewsText || (v.views != null ? formatCount(v.views) : "")]
          .filter(Boolean)
          .join(" · ");
        return `• ${trimText(v.title || "Untitled", 70)}${meta ? ` (${meta})` : ""}\n  ${v.url}`;
      })
    );
  }
  const summary = lines.join("\n");

  const avatarBuf = profile.avatar
    ? await downloadMedia(profile.avatar, { timeoutMs: 12_000 }).catch(() => null)
    : null;

  if (avatarBuf) {
    await frame.sendImage(avatarBuf, summary);
  } else {
    const sheet = frame
      .sheet()
      .title("XNXX · Profile")
      .body(profile.displayName || profile.username || target)
      .footer(summary);
    if (profile.url) sheet.urlButton("Open Profile", profile.url);
    await sheet.send(summary);
  }
  await frame.react("✅").catch(() => {});
}

async function handleHot(frame, page = 1) {
  await frame.react("🔍").catch(() => {});
  const data = await getHot({ page, limit: LIST_LIMIT });
  const p = frame.prefix || ".";
  return sendVideoListSheet(frame, {
    title: "XNXX · Hot",
    body: `Page ${data.page} · ${data.count} results`,
    items: data.results,
    hasNext: data.hasNext,
    nextCmd: `${p}xnxx hot ${data.page + 1}`
  });
}

async function handleTrending(frame, period = "now", page = 1) {
  await frame.react("🔍").catch(() => {});
  const data = await getTrending({ period, page, limit: LIST_LIMIT });
  const p = frame.prefix || ".";
  return sendVideoListSheet(frame, {
    title: `XNXX · Trending (${data.period})`,
    body: `Page ${data.page} · ${data.count} results`,
    items: data.results,
    hasNext: data.hasNext,
    nextCmd: `${p}xnxx trending ${data.period} ${data.page + 1}`
  });
}

async function handleCategories(frame, filter = "") {
  await frame.react("🔍").catch(() => {});
  const data = await getCategories({ query: filter, limit: 20 });
  if (!data.results.length) {
    await frame.react("❌").catch(() => {});
    return frame.note(filter ? `No categories matching "${filter}".` : "No categories found.");
  }

  const lines = data.results.map(
    (c, i) => `${i + 1}. ${c.name}${c.countText ? ` (${c.countText})` : ""}`
  );
  const body = lines.join("\n");
  const p = frame.prefix || ".";
  const label = filter ? `"${filter}" · ${data.count}/${data.total}` : `${data.count} of ${data.total}`;
  const sheet = frame.sheet().title("XNXX · Categories").body(label).footer(body);

  data.results.slice(0, 3).forEach((c) => {
    sheet.replyButton(trimText(c.name, 30), `${p}xnxx cat ${c.slug}`);
  });
  await sheet.send(`XNXX · Categories (${label})\n\n${body}`);
  await frame.react("✅").catch(() => {});
}

async function handleCategorySearch(frame, category, { page = 1, sort = "relevance", hdOnly = false } = {}) {
  await frame.react("🔍").catch(() => {});
  const data = await searchByCategory(category, { page, sort, hdOnly, limit: LIST_LIMIT });
  const p = frame.prefix || ".";
  const sortSuffix = hdOnly ? " hd" : sort && sort !== "relevance" ? ` ${sort}` : "";
  return sendVideoListSheet(frame, {
    title: `XNXX · Category (${data.slug})`,
    body: `Page ${data.page} · ${data.count} results`,
    items: data.results,
    hasNext: data.hasNext,
    nextCmd: `${p}xnxx cat ${data.slug} ${data.page + 1}${sortSuffix}`
  });
}

async function handlePornstars(frame, page = 1) {
  await frame.react("🔍").catch(() => {});
  const data = await getPornstars({ page, limit: LIST_LIMIT });
  if (!data.results.length) {
    await frame.react("❌").catch(() => {});
    return frame.note("No creators found.");
  }

  const lines = data.results.map((c, i) => {
    const meta = c.videoCount != null ? ` (${formatCount(c.videoCount)} videos)` : "";
    return `${i + 1}. ${c.name || c.username}${meta}`;
  });
  const body = lines.join("\n");
  const p = frame.prefix || ".";
  const sheet = frame
    .sheet()
    .title("XNXX · Creators")
    .body(`Page ${data.page} · ${data.count} results`)
    .footer(body);

  data.results.slice(0, 3).forEach((c) => {
    if (c.username) {
      sheet.replyButton(`Stalk ${trimText(c.username, 28)}`, `${p}xnxx stalk ${c.username}`);
    }
  });
  await sheet.send(`XNXX · Creators (Page ${data.page})\n\n${body}`);
  await frame.react("✅").catch(() => {});
}

function parseSearchOptions(args) {
  let page = 1;
  let sort = "relevance";
  let hdOnly = false;
  const parts = [];

  for (let i = 0; i < args.length; i++) {
    const tok = String(args[i] || "").trim();
    const low = tok.toLowerCase();
    if (!tok) continue;
    if (i === 0 && low === "search") continue;
    if ((low === "-p" || low === "--page") && /^\d+$/.test(String(args[i + 1] || ""))) {
      page = Math.max(1, Number(args[i + 1]));
      i++;
      continue;
    }
    if (low === "--hits" || low === "--hot") {
      sort = "hits";
      continue;
    }
    if (low === "--month" || low === "--week") {
      sort = "month";
      continue;
    }
    if (low === "--hd") {
      hdOnly = true;
      continue;
    }
    parts.push(tok);
  }

  return { query: parts.join(" ").trim(), page, sort, hdOnly };
}

async function handleSearch(frame, query, { page = 1, sort = "relevance", hdOnly = false } = {}) {
  await frame.react("🔍").catch(() => {});
  const data = await searchVideos(query, { page, sort, hdOnly, limit: LIST_LIMIT });
  const p = frame.prefix || ".";
  const flags = [
    sort === "hits" ? "--hits" : sort === "month" ? "--month" : "",
    hdOnly ? "--hd" : ""
  ]
    .filter(Boolean)
    .join(" ");
  return sendVideoListSheet(frame, {
    title: "XNXX · Search",
    body: `"${data.query}" · Page ${data.page} · ${data.count} results`,
    items: data.results,
    hasNext: data.hasNext,
    nextCmd: `${p}xnxx ${data.query} -p ${data.page + 1}${flags ? ` ${flags}` : ""}`
  });
}

async function handleUrl(frame, url, { wantDl = false, qualityArg = "high" } = {}) {
  const parsed = parseXnxxUrl(url);
  if (!parsed) throw new Error(`Unsupported XNXX URL: ${url}`);
  if (parsed.type === "video") return handleVideo(frame, url, { wantDl, qualityArg });
  if (parsed.type === "profile") return handleStalk(frame, url);
  if (parsed.type === "hot") return handleHot(frame, parsed.page);
  if (parsed.type === "trending") return handleTrending(frame, parsed.period, parsed.page);
  if (parsed.type === "categories") return handleCategories(frame);
  if (parsed.type === "pornstars") return handlePornstars(frame, parsed.page);
  if (parsed.type === "search") {
    return handleSearch(frame, parsed.query, {
      page: parsed.page,
      sort: parsed.sort,
      hdOnly: parsed.hdOnly
    });
  }
  throw new Error(`Unsupported XNXX URL: ${url}`);
}

const yuzuken = async (frame) => {
  const p = frame.prefix || ".";
  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  const firstRaw = args[0] || "";
  const first = firstRaw.toLowerCase();

  try {
    if (!args.length) {
      const quotedUrl = findXnxxUrl(frame.quoted?.text);
      if (quotedUrl) return await handleUrl(frame, quotedUrl);
      return frame.note(
        `Usage: ${p}xnxx <url | query | hot | trending | cat | categories | stalk> [-dl] [-p page]`
      );
    }

    const hasDlFlag = args.some((a) => {
      const l = a.toLowerCase();
      return l === "-dl" || l === "--dl";
    });
    const qualityTok = args.slice(1).find((a) => QUALITY_RE.test(a));
    const qualityArg = qualityTok ? qualityTok.toLowerCase() : "high";

    if (first === "dl") {
      const target =
        args.slice(1).find((a) => isXnxxUrl(a) || VIDEO_ID_RE.test(a)) ||
        findXnxxUrl(frame.quoted?.text);
      if (!target) return frame.note(`Usage: ${p}xnxx dl <video-url | id> [high|low|1080p|720p]`);
      return await handleVideo(frame, target, { wantDl: true, qualityArg });
    }

    if (first === "hot") {
      const page = /^\d+$/.test(args[1] || "") ? Math.max(1, Number(args[1])) : 1;
      return await handleHot(frame, page);
    }

    if (first === "trending" || first === "trend") {
      const maybePeriod = (args[1] || "now").toLowerCase();
      if (/^\d+$/.test(maybePeriod)) {
        return await handleTrending(frame, "now", Math.max(1, Number(maybePeriod)));
      }
      const period = ["now", "week", "month", "best"].includes(maybePeriod) ? maybePeriod : "now";
      const page = /^\d+$/.test(args[2] || "") ? Math.max(1, Number(args[2])) : 1;
      return await handleTrending(frame, period, page);
    }

    if (first === "hits" || first === "best") {
      const page = /^\d+$/.test(args[1] || "") ? Math.max(1, Number(args[1])) : 1;
      return await handleTrending(frame, first === "best" ? "best" : "now", page);
    }

    if (first === "categories" || first === "cats" || first === "tags") {
      return await handleCategories(frame, args.slice(1).join(" ").trim());
    }

    if (first === "cat" || first === "category" || first === "tag") {
      const cat = args[1] || "";
      if (!cat) return frame.note(`Usage: ${p}xnxx cat <category> [page] [hits|month|hd]`);
      const page = /^\d+$/.test(args[2] || "") ? Math.max(1, Number(args[2])) : 1;
      const sortRaw = (args[3] || "relevance").toLowerCase();
      return await handleCategorySearch(frame, cat, {
        page,
        sort: sortRaw === "hd" ? "relevance" : sortRaw,
        hdOnly: sortRaw === "hd"
      });
    }

    if (first === "stalk" || first === "profile" || first === "user") {
      const target = args[1] || "";
      if (!target) return frame.note(`Usage: ${p}xnxx stalk <username | profile-url> [best|new] [page]`);
      const sort = (args[2] || "best").toLowerCase() === "new" ? "new" : "best";
      const page = /^\d+$/.test(args[3] || "") ? Math.max(1, Number(args[3])) : 1;
      return await handleStalk(frame, target, { sort, page });
    }

    if (firstRaw.startsWith("@") && firstRaw.length > 1) {
      const sort = (args[1] || "best").toLowerCase() === "new" ? "new" : "best";
      const page = /^\d+$/.test(args[2] || "") ? Math.max(1, Number(args[2])) : 1;
      return await handleStalk(frame, firstRaw, { sort, page });
    }

    if (first === "pornstars" || first === "creators" || first === "models") {
      const page = /^\d+$/.test(args[1] || "") ? Math.max(1, Number(args[1])) : 1;
      return await handlePornstars(frame, page);
    }

    if (isXnxxUrl(firstRaw)) {
      return await handleUrl(frame, firstRaw, { wantDl: hasDlFlag, qualityArg });
    }

    const cleanedArgs = args.filter((a) => {
      const l = a.toLowerCase();
      return l !== "-dl" && l !== "--dl";
    });
    const opts = parseSearchOptions(cleanedArgs);
    if (!opts.query) {
      return frame.note(
        `Usage: ${p}xnxx <url | query | hot | trending | cat | categories | stalk> [-dl] [-p page]`
      );
    }
    return await handleSearch(frame, opts.query, opts);
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`XNXX failed: ${err?.message || err}`);
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.xnxx",
  name: "XNXX",
  cmd: ["xnxx", "xn"],
  desc: "Search XNXX videos, download MP4/HLS, browse hot/trending/categories, and stalk creators",
  category: "media",
  usage: "{p}xnxx <url | query | hot | trending | cat | categories | stalk> [-dl] [-p page]",
  guide: [
    ["{p}xnxx <query> [-p page]", "Search videos with optional --hits, --month, or --hd filter"],
    ["{p}xnxx <video-url>", "Inspect video metadata, MP4/HLS links, and Download button"],
    ["{p}xnxx dl <url | id> [low|1080p]", "Download MP4 (or remux HLS) and send as WhatsApp video"],
    ["{p}xnxx hot [page]", "Browse hot selection videos"],
    ["{p}xnxx trending [now|week|month|best]", "Browse trending videos by period"],
    ["{p}xnxx categories [filter]", "List or filter available categories/tags"],
    ["{p}xnxx cat <category> [page]", "Search videos inside a category"],
    ["{p}xnxx stalk <user | url>", "Inspect creator profile, views, and videos (or {p}xnxx @user)"],
    ["{p}xnxx pornstars [page]", "Browse popular creators"]
  ],
  examples: [
    "{p}xnxx sample query",
    "{p}xnxx hot",
    "{p}xnxx trending week",
    "{p}xnxx categories 1080p",
    "{p}xnxx cat 1080p 1 hits",
    "{p}xnxx stalk demo_user",
    "{p}xnxx https://www.xnxx.com/video-demo123/sample_clip -dl"
  ]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
