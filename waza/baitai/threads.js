import { tone } from "#hyomen/hibiki.js";
import { downloadThreadsMedia, findThreadsUrl, scrapeThreads } from "#hashi/threads.js";

const ALBUM_CONCURRENCY = 4;

function summarizeMedia(images, videos) {
  const parts = [];
  if (images > 0) parts.push(`${images} photo${images === 1 ? "" : "s"}`);
  if (videos > 0) parts.push(`${videos} video${videos === 1 ? "" : "s"}`);
  return parts.join(", ") || "0 items";
}

function buildSummary(data) {
  const user = data.user || {};
  const post = data.post || {};
  const author =
    user.fullname && user.fullname !== "-" && user.fullname !== user.username
      ? `@${user.username} (${user.fullname})`
      : `@${user.username || "-"}`;
  const rows = [
    ["Author", author],
    ["Stats", `${post.likeCount ?? 0} likes · ${post.commentCount ?? 0} replies`],
    ["Media", summarizeMedia(data.image?.length || 0, data.video?.length || 0)]
  ];

  const lines = [tone.pairs(rows, 8)];
  const rawCaption = String(post.caption || "").trim();
  if (rawCaption) {
    const caption = rawCaption.length > 900 ? `${rawCaption.slice(0, 897)}...` : rawCaption;
    lines.push("", caption);
  }

  const comments = Array.isArray(data.previewComment) ? data.previewComment.slice(0, 3) : [];
  if (comments.length) {
    lines.push(
      "",
      "Replies",
      ...comments.map((c) => `• @${c.username}: ${String(c.text || "").slice(0, 120)}`)
    );
  }

  return lines.join("\n");
}

async function fetchBufferOrUrl(item) {
  try {
    return await downloadThreadsMedia(item.url);
  } catch {
    return { url: item.url };
  }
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

const yuzuken = async (frame) => {
  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  const infoOnly = args.some((a) => a.toLowerCase() === "-i" || a.toLowerCase() === "--info");
  const rawSource = [frame.argText, frame.quoted?.text].filter(Boolean).join(" ");
  const url = findThreadsUrl(rawSource);

  if (!url) {
    return frame.note(`Provide or reply to a Threads URL. Usage: ${frame.prefix}${frame.alias} <url> [-i]`);
  }

  void frame.react("⏳").catch(() => {});
  let data;
  try {
    data = await scrapeThreads(url);
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Threads failed: ${err?.message || err}`);
  }

  const summary = buildSummary(data);
  const items = data.media?.length
    ? data.media
    : [
        ...(data.image || []).map((x) => ({ type: "image", ...x })),
        ...(data.video || []).map((x) => ({ type: "video", ...x }))
      ];

  if (infoOnly) {
    const firstUrl = items[0]?.url || "";
    const title = `@${data.user?.username || "threads"}`;
    const sheet = frame.sheet().title("Threads").body(title).footer(summary);
    if (data.post?.permalink) sheet.urlButton("Open Post", data.post.permalink);
    if (firstUrl) sheet.copyButton("Copy Media URL", firstUrl);
    await sheet.send(`${title}\n\n${summary}`);
    await frame.react("✅").catch(() => {});
    return;
  }

  try {
    if (items.length === 1) {
      const single = items[0];
      const payload = await fetchBufferOrUrl(single);
      if (single.type === "video") {
        await frame.sendVideo(payload, summary, { mimetype: "video/mp4" });
      } else {
        await frame.sendImage(payload, summary);
      }
    } else {
      const albumItems = await mapConcurrent(items, ALBUM_CONCURRENCY, async (item, idx) => {
        const mediaInput = await fetchBufferOrUrl(item);
        const cap = idx === 0 ? { caption: summary } : {};
        return item.type === "video"
          ? { video: mediaInput, mimetype: "video/mp4", ...cap }
          : { image: mediaInput, ...cap };
      });
      await frame.sendAlbum(albumItems);
    }
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(`Threads send failed: ${err?.message || err}`);
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.threads",
  name: "Threads",
  cmd: ["threads", "tsdl", "th", "tdl"],
  desc: "Download Threads photos, videos, or mixed carousels as a WhatsApp album",
  category: "downloader",
  usage: "{p}threads <threads url> [-i]",
  guide: [
    ["{p}threads <url>", "Download photo, video, or mixed carousel album from Threads"],
    ["{p}threads <url> -i", "Inspect post info, caption, comments, and links without downloading"],
    ["{p}threads (reply link)", "Download from a replied message containing a Threads link"]
  ],
  examples: [
    "{p}threads https://www.threads.com/@user/post/C_example",
    "{p}tsdl https://www.threads.net/t/C_example -i"
  ]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
