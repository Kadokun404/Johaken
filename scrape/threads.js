// Pure Node.js fetch scraper for Threads (threads.com / threads.net, zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch)

const THREADS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36";

const THREADS_HEADERS = {
  "user-agent": THREADS_UA,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "accept-encoding": "gzip, deflate, br, zstd",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none"
};

function findThreadsUrl(str) {
  if (!str) return null;
  const clean = String(str).replace(/^["'“”\s]+/, "");
  const match = clean.match(/https?:\/\/[^\s"']*(?:threads\.(?:com|net))[^\s"']*/i);
  if (!match) return null;
  const raw = match[0].replace(/[.,;:!?)\]"'”]+$/, "");
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractIdentifier(url) {
  const input = String(url || "");
  const postMatch = input.match(
    /threads\.(?:com|net)\/(?:@|%40)([A-Za-z0-9_.]+)\/post\/([A-Za-z0-9_-]+)/i
  );
  if (postMatch) {
    const code = postMatch[2];
    return { code, fetchUrl: `https://www.threads.com/@${postMatch[1]}/post/${code}/` };
  }
  const shareMatch = input.match(/threads\.(?:com|net)\/(?:share|t)\/([A-Za-z0-9_-]+)/i);
  if (shareMatch) {
    return { code: shareMatch[1], fetchUrl: `https://www.threads.com/share/${shareMatch[1]}/` };
  }
  const anyMatch = input.match(/threads\.(?:com|net)\/(?:post)\/([A-Za-z0-9_-]+)/i);
  if (anyMatch) {
    return { code: anyMatch[1], fetchUrl: `https://www.threads.com/share/${anyMatch[1]}/` };
  }
  return null;
}

function isThreadsUrl(str) {
  const url = findThreadsUrl(str);
  return Boolean(url && extractIdentifier(url));
}

function grabJson(html, start) {
  let depth = 0;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    } else if (c === '"') {
      i++;
      while (i < html.length && html[i] !== '"') {
        if (html[i] === "\\") i++;
        i++;
      }
    }
  }
  return "";
}

function extractRelayBlocks(html) {
  const blocks = [];
  let from = 0;
  const marker = '"result":{"data":';
  while (true) {
    const idx = html.indexOf(marker, from);
    if (idx < 0) break;
    const start = html.indexOf("{", idx);
    if (start < 0) break;
    const text = grabJson(html, start);
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object") blocks.push(parsed);
      } catch {
        // Ignore malformed inline JSON
      }
    }
    from = start + 1;
  }
  return blocks;
}

function postsFromRelated(block) {
  const posts = [];
  const related = block.data?.relatedPosts?.threads;
  if (Array.isArray(related)) {
    for (const thread of related) {
      for (const ti of thread?.thread_items ?? []) {
        if (ti?.post) posts.push(ti.post);
      }
    }
  }
  return posts;
}

function repliesFromDirect(block) {
  const out = [];
  const replyEdges = block.data?.media?.text_post_app_info?.direct_replies?.edges;
  if (Array.isArray(replyEdges)) {
    for (const edge of replyEdges) {
      for (const rep of edge?.node?.posts?.edges ?? []) {
        const reply = rep?.node;
        if (reply?.caption?.text || reply?.user?.username) {
          out.push({
            id: String(reply.id ?? reply.pk ?? ""),
            username: reply.user?.username || "-",
            text: reply.caption?.text || ""
          });
        }
      }
    }
  }
  return out;
}

async function fetchTextRetry(url, init, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 700 * i));
    try {
      const res = await fetch(url, {
        ...init,
        signal: init?.signal || AbortSignal.timeout(20_000)
      });
      if (res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      return { ok: res.ok, status: res.status, url: res.url, text };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function scrapeThreads(input) {
  const startedAt = Date.now();
  const url = findThreadsUrl(typeof input === "string" ? input : "");
  if (!url) throw new Error("No Threads URL found");
  const identifier = extractIdentifier(url);
  if (!identifier) throw new Error(`Invalid Threads URL: ${url}`);

  let res = null;
  try {
    res = await fetchTextRetry(identifier.fetchUrl, {
      headers: THREADS_HEADERS,
      redirect: "follow"
    });
  } catch {
    // Handled by check below
  }
  if (!res || !res.ok) throw new Error(`All Threads sources failed for: ${url}`);
  const html = res.text;

  const canonicalMatch = String(res.url || "").match(
    /threads\.(?:com|net)\/[^/]+\/post\/([A-Za-z0-9_-]+)/i
  );
  const canonical = canonicalMatch?.[1] || null;

  const blocks = extractRelayBlocks(html);
  const directReplies = blocks.flatMap(repliesFromDirect);

  let match = null;
  for (const block of blocks) {
    const edges = block.data?.data?.edges;
    const posts = [];
    const replies = [];
    if (Array.isArray(edges)) {
      edges.forEach((edge, i) => {
        const ti = edge?.node?.thread_items?.[0];
        if (!ti?.post) return;
        if (i === 0) {
          posts.push(ti.post);
        } else {
          const reply = ti.post;
          if (reply.caption?.text || reply.user?.username) {
            replies.push({
              username: reply.user?.username || "-",
              text: reply.caption?.text || ""
            });
          }
        }
      });
    } else {
      const mediaNode = block.data?.media;
      if (mediaNode?.pk || mediaNode?.fbid) posts.push(mediaNode);
    }
    if (!posts.length) continue;

    const wanted = posts.find(
      (p) => p.code === canonical || (identifier.code && p.code === identifier.code)
    );
    if (wanted) {
      match = { post: wanted, replies };
      break;
    }
    if (!match) match = { post: posts.find((p) => p.code) || posts[0], replies };
  }

  if (!match) {
    for (const block of blocks) {
      const wanted = postsFromRelated(block).find(
        (p) => p.code === canonical || (identifier.code && p.code === identifier.code)
      );
      if (wanted) {
        match = { post: wanted, replies: [] };
        break;
      }
    }
  }

  if (!match) throw new Error(`Media not found (private or invalid link): ${url}`);

  const seen = new Set();
  const merged = [];
  for (const r of [...match.replies, ...directReplies]) {
    const key = r.id || `${r.username}|${r.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ username: r.username, text: r.text });
  }

  const post = match.post;
  const pickImage = (iv) => iv?.candidates?.[0]?.url || "";
  const pickVideo = (versions) => {
    if (!versions || !versions.length) return "";
    return versions.find((v) => v.type === 101)?.url || versions[0].url || "";
  };

  const image = [];
  const video = [];
  const media = [];
  const ptype = post.media_type;

  if (ptype === 8 && Array.isArray(post.carousel_media)) {
    for (const item of post.carousel_media) {
      const isVideo = item.media_type === 2;
      const thumb = pickImage(item.image_versions2);
      const iurl = isVideo ? pickVideo(item.video_versions) : thumb;
      if (!iurl) continue;
      const entry = { url: iurl, thumbnail: thumb };
      (isVideo ? video : image).push(entry);
      media.push({ type: isVideo ? "video" : "image", ...entry });
    }
  } else if (ptype === 2) {
    const thumb = pickImage(post.image_versions2);
    const vurl = pickVideo(post.video_versions);
    if (vurl) {
      const entry = { url: vurl, thumbnail: thumb };
      video.push(entry);
      media.push({ type: "video", ...entry });
    }
  } else {
    const iurl = pickImage(post.image_versions2);
    if (iurl) {
      const entry = { url: iurl };
      image.push(entry);
      media.push({ type: "image", ...entry });
    }
  }

  if (!image.length && !video.length) {
    throw new Error(`This post has no media (text-only): ${url}`);
  }

  return {
    displayUri: image[0]?.url || video[0]?.thumbnail || "",
    user: {
      username: post.user?.username || "-",
      fullname: post.user?.full_name || "-",
      url: post.user?.username ? `https://www.threads.com/@${post.user.username}` : ""
    },
    post: {
      caption: post.caption?.text || "",
      likeCount: post.like_count ?? 0,
      commentCount: post.text_post_app_info?.direct_reply_count ?? 0,
      id: post.pk ?? post.fbid ?? "",
      permalink: canonicalMatch ? res.url : url
    },
    previewComment: merged.slice(0, 5).map((r) => ({
      username: r.username,
      text: r.text.replace(/\s*\n+\s*/g, " ").trim()
    })),
    type: video.length ? "video" : "image",
    image,
    video,
    media,
    audioOnly: [],
    elapsedMs: Date.now() - startedAt
  };
}

const tsdl = scrapeThreads;

export {
  THREADS_HEADERS,
  findThreadsUrl,
  extractIdentifier,
  isThreadsUrl,
  extractRelayBlocks,
  scrapeThreads,
  tsdl
};
export default scrapeThreads;

const isMain = (() => {
  const arg = process.argv[1];
  if (!arg) return false;
  const cwd = process.cwd().replace(/\\/g, "/");
  const entryPath = arg.startsWith("/")
    ? arg
    : decodeURIComponent(new URL(arg, `file://${cwd}/`).pathname);
  const selfPath = decodeURIComponent(new URL(import.meta.url).pathname);
  return selfPath === entryPath;
})();

if (isMain) {
  const input = process.argv.slice(2).join(" ").trim();
  if (!input) {
    console.error("Usage: node threads.js <threads-url>");
    process.exit(1);
  }
  scrapeThreads(input)
    .then((data) => console.log(JSON.stringify(data, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
