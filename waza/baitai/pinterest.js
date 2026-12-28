import { tone } from "#hyomen/hibiki.js";
import {
  isPinterestUrl,
  findPinterestUrl,
  resolvePinterestUrl,
  searchPage,
  searchUsers,
  searchBoards,
  searchSuggestions,
  downloadPin,
  stalkUser,
  getUserPins,
  getBoard,
  downloadPinterestMedia,
  formatCount
} from "#hashi/pinterest.js";

const TARGET_PHOTOS = 20;
const TARGET_VIDEOS = 3;
const ALBUM_LIMIT = 10;
const PIN_ALBUM_LIMIT = 20;
const MAX_CACHE_KEYS = 40;
const DL_CONCURRENCY = 5;
const NUMERIC_ID_RE = /^\d{6,24}$/;
const PHOTO_PREFIXES = new Set(["foto", "img", "image", "-i", "mix", "all"]);
const VIDEO_PREFIXES = new Set(["video", "vid", "-v"]);
const STALK_PREFIXES = new Set(["stalk", "user", "profile"]);

const history = new Map();

function trimText(value, max = 300) {
  const s = String(value || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function getState(key) {
  let state = history.get(key);
  if (!state) {
    if (history.size >= MAX_CACHE_KEYS) history.delete(history.keys().next().value);
    state = { seen: new Set(), queue: [], bookmark: "", exhausted: false };
    history.set(key, state);
  }
  return state;
}

async function mapConcurrent(list, limit, fn) {
  const out = new Array(list.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      out[idx] = await fn(list[idx], idx);
    }
  };
  const count = Math.max(1, Math.min(limit, list.length));
  await Promise.all(Array.from({ length: count }, worker));
  return out;
}

function pinVideoUrl(pin) {
  return pin?.video?.mp4Url || pin?.video?.url || pin?.video?.hlsUrl || "";
}

async function collectMedia(state, query, isVideo, need) {
  const media = [];
  const scope = isVideo ? "videos" : "pins";
  const concurrency = isVideo ? 2 : DL_CONCURRENCY;
  let fetches = 0;

  while (media.length < need) {
    while (state.queue.length < need - media.length && !state.exhausted && fetches < 3) {
      fetches++;
      const page = await searchPage(query, {
        scope,
        bookmark: state.bookmark || null,
        pageSize: 25,
        resolveMp4: isVideo
      });
      for (const pin of page.results) {
        const url = isVideo ? pinVideoUrl(pin) : pin?.image || "";
        if (url && !state.seen.has(url) && !state.queue.includes(url)) {
          state.queue.push(url);
        }
      }
      state.bookmark = page.bookmark || "";
      if (!page.bookmark) state.exhausted = true;
    }

    if (!state.queue.length) break;
    const chunk = state.queue.splice(0, Math.min(concurrency, need - media.length));
    for (const url of chunk) state.seen.add(url);
    const bufs = await Promise.all(chunk.map((url) => downloadPinterestMedia(url)));
    for (const buf of bufs) {
      if (buf && media.length < need) media.push(buf);
    }
  }
  return media;
}

async function downloadPinEntries(pins, limit = ALBUM_LIMIT) {
  const candidates = (Array.isArray(pins) ? pins : [])
    .slice(0, limit)
    .map((pin) => {
      const videoUrl = pinVideoUrl(pin);
      if (videoUrl) return { type: "video", url: videoUrl, fallbackUrl: pin?.video?.hlsUrl || "" };
      if (pin?.image) return { type: "image", url: pin.image, fallbackUrl: "" };
      return null;
    })
    .filter(Boolean);

  const fetched = await mapConcurrent(candidates, DL_CONCURRENCY, async (entry) => {
    let buf = await downloadPinterestMedia(entry.url);
    if (!buf && entry.fallbackUrl && entry.fallbackUrl !== entry.url) {
      buf = await downloadPinterestMedia(entry.fallbackUrl);
    }
    return buf ? { type: entry.type, buf } : null;
  });

  return fetched.filter(Boolean);
}

function formatMediaSummary(pin) {
  const parts = [];
  if (pin.imageCount > 0) parts.push(`${pin.imageCount} photo${pin.imageCount === 1 ? "" : "s"}`);
  if (pin.videoCount > 0) parts.push(`${pin.videoCount} video${pin.videoCount === 1 ? "" : "s"}`);
  return parts.join(", ");
}

function formatPinCaption(pin) {
  const title = typeof pin.title === "string" ? trimText(pin.title, 120) : "";
  const statsParts = [];
  if (pin.stats?.saves != null) statsParts.push(`${formatCount(pin.stats.saves)} saves`);
  if (pin.stats?.views != null) statsParts.push(`${formatCount(pin.stats.views)} views`);
  if (pin.stats?.reactions != null) statsParts.push(`${formatCount(pin.stats.reactions)} reactions`);
  const mediaSummary = pin.mediaCount > 1 ? formatMediaSummary(pin) : "";

  const rows = [
    ...(title ? [["Title", title]] : []),
    ...(pin.pinner?.username ? [["Author", `@${pin.pinner.username}`]] : []),
    ...(pin.board?.name ? [["Board", pin.board.name]] : []),
    ...(mediaSummary ? [["Media", mediaSummary]] : []),
    ...(statsParts.length ? [["Stats", statsParts.join(" · ")]] : []),
    ...(pin.url ? [["URL", pin.url]] : [])
  ];

  const lines = rows.length ? [tone.pairs(rows, 8)] : [`Pinterest · ${pin.id}`];
  const desc = trimText(pin.description, 400);
  if (desc && desc !== title) lines.push("", desc);
  return lines.join("\n");
}

async function handleSearchAlbum(frame, query, isVideo) {
  const mode = isVideo ? "video" : "photo";
  const key = `${frame.jid}:${mode}:${query.toLowerCase()}`;
  const state = getState(key);

  await frame.react("🔍").catch(() => {});
  const buffers = await collectMedia(state, query, isVideo, isVideo ? TARGET_VIDEOS : TARGET_PHOTOS);
  if (!buffers.length) {
    await frame.react("❌").catch(() => {});
    if (state.seen.size > 0) {
      history.delete(key);
      return frame.note(`No more new results for "${query}". Run again to start over.`);
    }
    return frame.note(`No results found for "${query}".`);
  }

  const caption = `Pinterest · ${query} (${buffers.length})`;
  const items = buffers.map((buf, i) => ({
    [isVideo ? "video" : "image"]: buf,
    mimetype: isVideo ? "video/mp4" : "image/jpeg",
    ...(i === 0 ? { caption } : {})
  }));
  await frame.sendAlbum(items);
  await frame.react("✅").catch(() => {});
}

async function handlePin(frame, target) {
  await frame.react("⏳").catch(() => {});
  const pin = await downloadPin(target, { resolveMp4: true });
  const entries = (Array.isArray(pin.media) ? pin.media : []).slice(0, PIN_ALBUM_LIMIT);
  if (!entries.length) {
    throw new Error("No downloadable media found on this pin.");
  }

  const caption = formatPinCaption(pin);
  const fetched = await mapConcurrent(entries, DL_CONCURRENCY, async (entry) => {
    if (entry.type === "video") {
      const primaryUrl = entry.mp4Url || entry.url || entry.hlsUrl;
      let buf = await downloadPinterestMedia(primaryUrl);
      if (!buf && entry.hlsUrl && entry.hlsUrl !== primaryUrl) {
        buf = await downloadPinterestMedia(entry.hlsUrl);
      }
      return buf
        ? { type: "video", buf, durationSec: entry.durationSec ?? null, isGif: false }
        : null;
    }

    const buf = await downloadPinterestMedia(entry.url);
    return buf ? { type: "image", buf, durationSec: null, isGif: Boolean(entry.isGif) } : null;
  });

  const ok = fetched.filter(Boolean);
  if (!ok.length) {
    throw new Error("Failed to download pin media.");
  }

  if (ok.length > 1) {
    const items = ok.map((entry, idx) => ({
      [entry.type]: entry.buf,
      mimetype: entry.type === "video" ? "video/mp4" : entry.isGif ? "image/gif" : "image/jpeg",
      ...(idx === 0 ? { caption } : {})
    }));
    await frame.sendAlbum(items);
  } else if (ok[0].type === "video") {
    const opts = {
      mimetype: "video/mp4",
      ...(ok[0].durationSec ? { seconds: Math.round(ok[0].durationSec) } : {})
    };
    await frame.sendVideo(ok[0].buf, caption, opts);
  } else {
    await frame.sendImage(ok[0].buf, caption);
  }

  await frame.react("✅").catch(() => {});
}

function buildStalkSummary(profile) {
  const displayName = profile.fullName || profile.username;
  const nameLine = profile.isVerified ? `${displayName} ✓` : displayName;
  const stats = profile.stats || {};

  const pinParts = [];
  if (stats.videoPins > 0) pinParts.push(`${formatCount(stats.videoPins)} video`);
  if (stats.storyPins > 0) pinParts.push(`${formatCount(stats.storyPins)} story`);
  const pinsValue =
    stats.pins != null
      ? `${formatCount(stats.pins)}${pinParts.length ? ` (${pinParts.join(", ")})` : ""}`
      : null;

  const website = profile.websiteUrl || profile.domainUrl || "";
  const bio = trimText(profile.about, 240);

  const rows = [
    ["Name", nameLine],
    ...(profile.username ? [["Username", `@${profile.username}`]] : []),
    ...(bio ? [["Bio", bio]] : []),
    ...(stats.followers != null ? [["Followers", formatCount(stats.followers)]] : []),
    ...(stats.following != null ? [["Following", formatCount(stats.following)]] : []),
    ...(stats.monthlyViews != null ? [["Views", `${formatCount(stats.monthlyViews)}/mo`]] : []),
    ...(pinsValue ? [["Pins", pinsValue]] : []),
    ...(stats.boards != null ? [["Boards", formatCount(stats.boards)]] : []),
    ...(website ? [["Website", website]] : []),
    ...(profile.createdAt ? [["Joined", profile.createdAt]] : []),
    ...(profile.lastPinSaveTime ? [["Last Save", profile.lastPinSaveTime]] : []),
    ...(profile.url ? [["URL", profile.url]] : [])
  ];

  const lines = [tone.pairs(rows, 10)];
  const topBoards = Array.isArray(profile.boards) ? profile.boards.slice(0, 5) : [];
  if (topBoards.length) {
    lines.push(
      "",
      "Top Boards",
      ...topBoards.map(
        (b) => `• ${b.name || "Untitled"}${b.pinCount != null ? ` (${formatCount(b.pinCount)} pins)` : ""}`
      )
    );
  }
  return lines.join("\n");
}

async function handleStalk(frame, target) {
  await frame.react("🔍").catch(() => {});
  const profile = await stalkUser(target, { pinsLimit: 5, boardsLimit: 5 });
  const summary = buildStalkSummary(profile);
  const avatarBuf = profile.avatar ? await downloadPinterestMedia(profile.avatar) : null;

  if (avatarBuf) {
    await frame.sendImage(avatarBuf, summary);
  } else {
    const p = frame.prefix || ".";
    const sheet = frame
      .sheet()
      .title("Pinterest · User")
      .body(`@${profile.username || target}`)
      .footer(summary);
    if (profile.url) sheet.urlButton("Open Profile", profile.url);
    if (profile.username) sheet.replyButton("Recent Pins", `${p}pin userpins ${profile.username}`);
    await sheet.send(summary);
  }
  await frame.react("✅").catch(() => {});
}

async function handleUserPins(frame, target, type = "saved") {
  await frame.react("🔍").catch(() => {});
  const data = await getUserPins(target, { type, limit: ALBUM_LIMIT, resolveMp4: true });
  const media = await downloadPinEntries(data.results, ALBUM_LIMIT);
  if (!media.length) {
    await frame.react("❌").catch(() => {});
    return frame.note(`No downloadable ${data.type} pins found for @${data.username}.`);
  }

  const caption = `Pinterest · @${data.username} (${media.length})`;
  const items = media.map((entry, idx) => ({
    [entry.type]: entry.buf,
    mimetype: entry.type === "video" ? "video/mp4" : "image/jpeg",
    ...(idx === 0 ? { caption } : {})
  }));
  await frame.sendAlbum(items);
  await frame.react("✅").catch(() => {});
}

async function handleBoard(frame, target, maybeSlug) {
  await frame.react("🔍").catch(() => {});
  const board =
    typeof maybeSlug === "string"
      ? await getBoard(target, maybeSlug, { limit: ALBUM_LIMIT, resolveMp4: true })
      : await getBoard(target, { limit: ALBUM_LIMIT, resolveMp4: true });

  const desc = trimText(board.description, 240);
  const rows = [
    ...(board.name ? [["Board", board.name]] : []),
    ...(board.owner?.username ? [["Owner", `@${board.owner.username}`]] : []),
    ...(board.pinCount != null ? [["Pins", formatCount(board.pinCount)]] : []),
    ...(board.followerCount != null ? [["Followers", formatCount(board.followerCount)]] : []),
    ...(board.url ? [["URL", board.url]] : [])
  ];
  const caption = [tone.pairs(rows, 10), ...(desc ? ["", desc] : [])].join("\n");

  const media = await downloadPinEntries(board.pins, ALBUM_LIMIT);
  if (media.length) {
    const items = media.map((entry, idx) => ({
      [entry.type]: entry.buf,
      mimetype: entry.type === "video" ? "video/mp4" : "image/jpeg",
      ...(idx === 0 ? { caption } : {})
    }));
    await frame.sendAlbum(items);
  } else {
    const sheet = frame
      .sheet()
      .title("Pinterest · Board")
      .body(board.name || "Board")
      .footer(caption);
    if (board.url) sheet.urlButton("Open Board", board.url);
    await sheet.send(caption);
  }
  await frame.react("✅").catch(() => {});
}

async function handleSearchUsers(frame, query) {
  await frame.react("🔍").catch(() => {});
  const data = await searchUsers(query, { limit: 10 });
  if (!data.results.length) {
    await frame.react("❌").catch(() => {});
    return frame.note(`No Pinterest users found for "${query}".`);
  }

  const lines = data.results.map(
    (u, i) => `${i + 1}. @${u.username || "unknown"}${u.fullName ? ` — ${u.fullName}` : ""}`
  );
  const body = lines.join("\n");
  const p = frame.prefix || ".";
  const sheet = frame
    .sheet()
    .title("Pinterest · Users")
    .body(`"${query}" · ${data.results.length} results`)
    .footer(body);

  data.results.slice(0, 3).forEach((u) => {
    if (u.username) {
      sheet.replyButton(`Stalk @${u.username}`.slice(0, 40), `${p}pin stalk ${u.username}`);
    }
  });
  await sheet.send(`Pinterest · Users ("${query}")\n\n${body}`);
  await frame.react("✅").catch(() => {});
}

async function handleSearchBoards(frame, query) {
  await frame.react("🔍").catch(() => {});
  const data = await searchBoards(query, { limit: 10 });
  if (!data.results.length) {
    await frame.react("❌").catch(() => {});
    return frame.note(`No Pinterest boards found for "${query}".`);
  }

  const lines = data.results.map((b, i) => {
    const meta = [
      b.owner?.username ? `@${b.owner.username}` : "",
      b.pinCount != null ? `${formatCount(b.pinCount)} pins` : ""
    ]
      .filter(Boolean)
      .join(" · ");
    return `${i + 1}. ${b.name || "Untitled"}${meta ? ` (${meta})` : ""}`;
  });
  const body = lines.join("\n");
  const p = frame.prefix || ".";
  const sheet = frame
    .sheet()
    .title("Pinterest · Boards")
    .body(`"${query}" · ${data.results.length} results`)
    .footer(body);

  data.results.slice(0, 3).forEach((b) => {
    if (b.url) {
      sheet.replyButton(`Open ${b.name || "Board"}`.slice(0, 40), `${p}pin board ${b.url}`);
    }
  });
  await sheet.send(`Pinterest · Boards ("${query}")\n\n${body}`);
  await frame.react("✅").catch(() => {});
}

async function handleSuggest(frame, term) {
  await frame.react("🔍").catch(() => {});
  const data = await searchSuggestions(term);
  if (!data.suggestions.length) {
    await frame.react("❌").catch(() => {});
    return frame.note(`No suggestions found for "${term}".`);
  }

  const lines = data.suggestions.map((s, i) => `${i + 1}. ${s.query || s.label}`);
  const body = lines.join("\n");
  const p = frame.prefix || ".";
  const sheet = frame
    .sheet()
    .title("Pinterest · Suggestions")
    .body(`"${term}" · ${data.suggestions.length} suggestions`)
    .footer(body);

  data.suggestions.slice(0, 3).forEach((s) => {
    const q = s.query || s.label;
    if (q) sheet.replyButton(q.slice(0, 40), `${p}pin ${q}`);
  });
  await sheet.send(`Pinterest · Suggestions ("${term}")\n\n${body}`);
  await frame.react("✅").catch(() => {});
}

async function handleResolvedTarget(frame, target) {
  if (NUMERIC_ID_RE.test(target)) {
    return handlePin(frame, target);
  }
  const resolved = await resolvePinterestUrl(target);
  if (!resolved) {
    throw new Error(`Unsupported Pinterest URL: ${target}`);
  }
  if (resolved.type === "pin") return handlePin(frame, resolved.id);
  if (resolved.type === "board") return handleBoard(frame, resolved.url);
  if (resolved.type === "user") return handleStalk(frame, resolved.username);
  if (resolved.type === "search") {
    if (!resolved.query) return frame.note("Search URL is missing a query parameter.");
    if (resolved.scope === "videos") return handleSearchAlbum(frame, resolved.query, true);
    if (resolved.scope === "boards") return handleSearchBoards(frame, resolved.query);
    if (resolved.scope === "users") return handleSearchUsers(frame, resolved.query);
    return handleSearchAlbum(frame, resolved.query, false);
  }
  throw new Error(`Unsupported Pinterest URL: ${target}`);
}

const yuzuken = async (frame) => {
  const p = frame.prefix || ".";
  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  const firstRaw = args[0] || "";
  const first = firstRaw.toLowerCase();

  try {
    if (!args.length) {
      const quotedUrl = findPinterestUrl(frame.quoted?.text);
      if (quotedUrl) return await handleResolvedTarget(frame, quotedUrl);
      return frame.note(
        `Usage: ${p}pin <query | url | @user> · ${p}pin dl <url> · ${p}pin video <query> · ${p}pin stalk <user> · ${p}pin board <url>`
      );
    }

    if (first === "dl" || first === "download") {
      const target =
        findPinterestUrl(args.slice(1).join(" ")) ||
        args[1] ||
        findPinterestUrl(frame.quoted?.text);
      if (!target) return frame.note(`Usage: ${p}pin dl <url | pin-id>`);
      return await handleResolvedTarget(frame, target);
    }

    if (STALK_PREFIXES.has(first)) {
      const target = args.slice(1).join(" ").trim();
      if (!target) return frame.note(`Usage: ${p}pin stalk <username | profile-url>`);
      return await handleStalk(frame, target);
    }

    if (firstRaw.startsWith("@") && firstRaw.length > 1 && args.length === 1) {
      return await handleStalk(frame, firstRaw);
    }

    if (first === "userpins" || first === "upins") {
      const target = args[1] || "";
      if (!target) return frame.note(`Usage: ${p}pin userpins <username | url> [created|saved]`);
      const mode = String(args[2] || "").toLowerCase() === "created" ? "created" : "saved";
      return await handleUserPins(frame, target, mode);
    }

    if (first === "board") {
      if (!args[1]) return frame.note(`Usage: ${p}pin board <board-url> | <username> <slug>`);
      if (args[2] && !isPinterestUrl(args[1])) {
        return await handleBoard(frame, args[1], args[2]);
      }
      return await handleBoard(frame, args[1]);
    }

    if (first === "users") {
      const query = args.slice(1).join(" ").trim();
      if (!query) return frame.note(`Usage: ${p}pin users <query>`);
      return await handleSearchUsers(frame, query);
    }

    if (first === "boards") {
      const query = args.slice(1).join(" ").trim();
      if (!query) return frame.note(`Usage: ${p}pin boards <query>`);
      return await handleSearchBoards(frame, query);
    }

    if (first === "suggest" || first === "ac") {
      const term = args.slice(1).join(" ").trim();
      if (!term) return frame.note(`Usage: ${p}pin suggest <term>`);
      return await handleSuggest(frame, term);
    }

    if (isPinterestUrl(firstRaw) || (NUMERIC_ID_RE.test(firstRaw) && args.length === 1)) {
      return await handleResolvedTarget(frame, firstRaw);
    }

    const isVideo = VIDEO_PREFIXES.has(first);
    const stripFirst = isVideo || PHOTO_PREFIXES.has(first);
    const query = (stripFirst ? args.slice(1) : args).join(" ").trim();
    if (!query) {
      return frame.note(`Usage: ${p}pin <query> · ${p}pin video <query>`);
    }

    return await handleSearchAlbum(frame, query, isVideo);
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Pinterest failed: ${err?.message || err}`);
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.pin",
  name: "Pinterest",
  cmd: ["pin"],
  desc: "Search HD Pinterest photos/videos, download pin links (single image, video, multi-image/mixed album, pin.it), stalk users, and inspect boards",
  category: "downloader",
  usage: "{p}pin [dl|video|stalk|userpins|board|users|boards|suggest] <url | query | @user>",
  guide: [
    ["{p}pin dl <url | pin-id>", "Download a pin link (1 photo -> image, 1 video -> video, >1 photo or video+photo -> album; also works on reply)"],
    ["{p}pin <url | pin-id>", "Shortcut to download a pin, board, or user profile URL (supports pin.it)"],
    ["{p}pin <query>", "Send 20 HD photos as one album (repeat same query for the next 20)"],
    ["{p}pin video <query>", "Send up to 3 Pinterest videos (direct MP4) as an album"],
    ["{p}pin stalk <user | url>", "Show user profile stats, monthly views, avatar, and top boards (or {p}pin @user)"],
    ["{p}pin userpins <user> [created]", "Send up to 10 saved or created pins from a user as an album"],
    ["{p}pin board <url>", "Inspect a board and send up to 10 pins as an album"],
    ["{p}pin users <query>", "Search Pinterest users with quick-reply stalk buttons"],
    ["{p}pin boards <query>", "Search Pinterest boards with quick-reply open buttons"],
    ["{p}pin suggest <term>", "Show Pinterest search autocomplete suggestions"]
  ],
  examples: [
    "{p}pin dl https://pin.it/example",
    "{p}pin https://pin.it/example",
    "{p}pin minimal wallpaper",
    "{p}pin video anime edit",
    "{p}pin @pinterest",
    "{p}pin board https://www.pinterest.com/pinterest/official-news/",
    "{p}pin users anime",
    "{p}pin boards aesthetic",
    "{p}pin suggest anime"
  ]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;