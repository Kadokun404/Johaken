import test from "node:test";
import assert from "node:assert/strict";
import xnxxCmd from "#waza/baitai/xnxx.js";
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
  stalkProfile,
  pickXnxxStream
} from "#hashi/xnxx.js";
import { createFrame } from "#tsushin/waku.js";

function buildVideoPageHtml() {
  const ld = {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: "Synthetic Sample Clip",
    description: "Clean test description",
    thumbnailUrl: ["https://cdn.example.com/thumb169.jpg"],
    uploadDate: "2026-12-27T00:00:00+00:00",
    duration: "PT00H03M05S",
    contentUrl: "https://cdn.example.com/high.mp4",
    interactionStatistic: [
      { "@type": "InteractionCounter", interactionType: "https://schema.org/WatchAction", userInteractionCount: 12345 }
    ]
  };
  const related = [
    {
      id: 202,
      eid: "rel202",
      u: "/video-rel202/related_sample",
      i: "https://cdn.example.com/rel.jpg",
      tf: "Related Sample Clip",
      d: "5min",
      n: "50k",
      r: "95%",
      hp: 1,
      pn: "DemoCreator",
      pu: "/porn-maker/demo-creator"
    }
  ];
  return `<!doctype html><html><head>
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<script>
html5player.setVideoTitle('Synthetic Sample Clip');
html5player.setEncodedIdVideo('abc123');
html5player.setVideoUrlLow('https://cdn.example.com/low.mp4');
html5player.setVideoUrlHigh('https://cdn.example.com/high.mp4');
html5player.setVideoHLS('https://cdn.example.com/hls.m3u8');
html5player.setThumbUrl169('https://cdn.example.com/thumb169.jpg');
html5player.setUploaderName('DemoCreator');
html5player.setVideoURL('/video-abc123/sample_clip');
var video_related = ${JSON.stringify(related)};
</script></head><body>
<span class="metadata"><a class="free-plate" href="/porn-maker/demo-creator">DemoCreator</a> 3min - 1080p</span>
<span class="rating-box value">98.50%</span>
<a class="vote-action-good"><span class="value">900</span></a>
<a class="vote-action-bad"><span class="value">12</span></a>
<span class="nb-video-comments">44</span>
<div class="metadata-row video-tags"><a href="/search/1080p" class="is-keyword">1080p</a></div>
</body></html>`;
}

function buildMasterM3u8() {
  return `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
hls-360p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080
hls-1080p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720
hls-720p.m3u8`;
}

function buildFormatAHtml() {
  return `<!doctype html><html><body>
<div id="video-thumb-hit1" class="thumb-block video" data-video='{"id":"hit1","previewVideo":"https://cdn.example.com/p1.mp4"}'>
  <div class="thumb"><a class="thumb-link" href="/video-hit1/sample_hit_one"><picture><img data-src="https://cdn.example.com/t1.jpg" /></picture></a></div>
  <div class="thumb-under">
    <div class="uploader"><a class="name" href="/porn-maker/demo-creator">DemoCreator</a></div>
    <a class="title" href="/video-hit1/sample_hit_one" title="Sample Hit One">Sample Hit One</a>
    <div class="metadata"><span class="left">10min <span class="video-hd"> - 1080p</span></span><span class="right">1.2M <span class="icon-f icf-eye"></span><span class="superfluous">96%</span></span></div>
  </div>
</div>
<div class="pagination"><a href="/hits/1">2</a></div>
</body></html>`;
}

function buildFormatBHtml() {
  return `<!doctype html><html><body>
<div id="video_srch1" data-id="901" data-eid="srch1" class="thumb-block">
  <div class="thumb-inside"><div class="thumb"><a href="/video-srch1/sample_search_one"><img data-src="https://cdn.example.com/s1.jpg" data-pvv="https://cdn.example.com/sp1.mp4" /></a></div></div>
  <div class="uploader"><a href="/porn-maker/demo-creator"><span class="name">DemoCreator</span></a></div>
  <div class="thumb-under"><p><a href="/video-srch1/sample_search_one" title="Sample Search One">Sample Search One</a></p>
    <p class="metadata"><span class="right">45k <span class="icon-f icf-eye"></span><span class="superfluous">92%</span></span> 8min <span class="video-hd"> - 720p</span></p>
  </div>
</div>
<div class="pagination"><a href="/search/sample/1">2</a></div>
</body></html>`;
}

function buildTagsHtml() {
  return `<!doctype html><html><body>
<a href="/search/1080p">1080p</a><strong>7,146</strong>
<a href="/search/sample-tag">Sample Tag</a><strong>12,500</strong>
</body></html>`;
}

function buildProfileHtml() {
  const conf = {
    data: {
      user: {
        id_user: 42,
        username: "demo_creator",
        display: "Demo Creator",
        profile_picture: "https://cdn.example.com/avatar.jpg",
        profile_picture_small: "https://cdn.example.com/avatar_sm.jpg",
        sex: "",
        channel: true,
        has_membership: true,
        membership_price: "$9.99",
        url: "/porn-maker/demo_creator"
      },
      nb_videos: { free: { straight: 25 } },
      main_cats: ["straight"]
    }
  };
  return `<!doctype html><html><head><script>window.xv.conf = ${JSON.stringify(conf)};</script></head><body>
<div id="profile-info">
  <h2 id="profile-info-title"><span class="profile-username">Demo Creator</span></h2>
  <div class="profile-info-views"><p class="views"> 1,234,567 video views </p></div>
</div></body></html>`;
}

function buildProfileVideosJson() {
  return {
    nb_videos: 25,
    nb_per_page: 50,
    current_page: 0,
    videos: [
      {
        id: 501,
        eid: "prof501",
        u: "/prof-video-click/upload/demo_creator/prof501/sample_creator_clip",
        i: "https://cdn.example.com/pv1.jpg",
        tf: "Sample Creator Clip",
        d: "7min",
        n: "88k",
        r: "99%",
        hp: 1,
        pn: "Demo Creator",
        pu: "/porn-maker/demo_creator"
      }
    ]
  };
}

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `S-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ kind: "send", jid, content, opts, msg });
      return msg;
    },
    async relayMessage(jid, message, opts) {
      const msg = { key: { id: `R-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ kind: "relay", jid, message, opts, msg });
      return msg;
    }
  };
}

function makeRuntime() {
  return {
    config: {
      botName: "Yuzuken",
      defaultPrefix: ".",
      displayMode: "footer",
      ownerNumbers: new Set(["6280000000001"]),
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
    },
    stores: { style: { get: () => ({ mode: "footer", thumbnail: false }) } },
    log: { info() {}, warn() {}, error() {} }
  };
}

async function runCmd(args, { quotedText = "" } = {}) {
  const sock = makeSock();
  const cmdText = `.xnxx ${args.join(" ")}`.trim();
  const message = quotedText
    ? {
        extendedTextMessage: {
          text: cmdText,
          contextInfo: {
            stanzaId: "Q-1",
            participant: "6280000000002@s.whatsapp.net",
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    : { conversation: cmdText };

  const frame = createFrame({
    rawMessage: {
      key: { id: `XN-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "xnxx";
  frame.args = args;
  frame.argText = args.join(" ");
  await xnxxCmd(frame);
  return sock;
}

function installMockFetch() {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith("/videos/best/0") || s.endsWith("/videos/new/0")) {
      return Response.json(buildProfileVideosJson());
    }
    if (s.includes("/porn-maker/demo_creator")) {
      return new Response(buildProfileHtml(), { status: 200 });
    }
    if (s.includes("/hls.m3u8")) {
      return new Response(buildMasterM3u8(), { status: 200 });
    }
    if (s.includes("/video-")) {
      return new Response(buildVideoPageHtml(), { status: 200 });
    }
    if (s.includes("/tags")) {
      return new Response(buildTagsHtml(), { status: 200 });
    }
    if (s.includes("/hits")) {
      return new Response(buildFormatAHtml(), { status: 200 });
    }
    if (s.includes("/todays-selection") || s.includes("/search/")) {
      return new Response(buildFormatBHtml(), { status: 200 });
    }
    if (s.includes("cdn.example.com/")) {
      return new Response(Buffer.from(`bytes:${s}`), { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  };
  return () => {
    globalThis.fetch = orig;
  };
}

test("xnxx URL helpers parse multi-segment videos, profiles, and quoted URLs", () => {
  assert.equal(isXnxxUrl("https://www.xnxx.com/video-abc123/sample_clip"), true);
  assert.equal(isXnxxUrl("https://example.com/video-abc123/sample"), false);
  assert.deepEqual(parseXnxxUrl("https://www.xnxx.com/video-abc123/999/0/sample_clip"), {
    type: "video",
    id: "abc123",
    slug: "sample_clip",
    url: "https://www.xnxx.com/video-abc123/999/0/sample_clip"
  });
  assert.equal(
    findXnxxUrl("check https://www.xnxx.com/video-abc123/sample_clip!"),
    "https://www.xnxx.com/video-abc123/sample_clip"
  );
});

test("getVideo and pickXnxxStream parse setters, ld+json, HLS variants, and related items", async () => {
  const restore = installMockFetch();
  try {
    const v = await getVideo("https://www.xnxx.com/video-abc123/sample_clip");
    assert.equal(v.id, "abc123");
    assert.equal(v.durationSeconds, 185);
    assert.equal(v.stats.views, 12345);
    assert.equal(v.stats.rating, "98.50%");
    assert.equal(v.related.length, 1);
    assert.equal(v.streams.hlsVariants[0].quality, "1080p");

    const hi = pickXnxxStream(v, "high");
    assert.equal(hi.selected.url, "https://cdn.example.com/high.mp4");
    const lo = pickXnxxStream(v, "low");
    assert.equal(lo.selected.url, "https://cdn.example.com/low.mp4");
    const p720 = pickXnxxStream(v, "720p");
    assert.equal(p720.selected.kind, "hls");
    assert.match(p720.selected.url, /hls-720p\.m3u8$/);
  } finally {
    restore();
  }
});

test("search, hot, trending, categories, searchByCategory, and stalkProfile parse all formats", async () => {
  const restore = installMockFetch();
  try {
    const hot = await getHot({ limit: 5 });
    assert.equal(hot.results.length, 1);
    assert.equal(hot.results[0].id, "srch1");

    const trend = await getTrending({ period: "week", limit: 5 });
    assert.equal(trend.results.length, 1);
    assert.equal(trend.results[0].id, "hit1");
    assert.equal(trend.results[0].views, 1200000);
    assert.equal(trend.hasNext, true);

    const srch = await searchVideos("sample", { page: 1, limit: 5 });
    assert.equal(srch.results.length, 1);
    assert.equal(srch.hasNext, true);

    const cats = await getCategories({ query: "1080p" });
    assert.equal(cats.results.length, 1);
    assert.equal(cats.results[0].count, 7146);

    const byCat = await searchByCategory("1080p", { limit: 5 });
    assert.equal(byCat.results.length, 1);

    const prof = await stalkProfile("demo_creator", { videosLimit: 5 });
    assert.equal(prof.username, "demo_creator");
    assert.equal(prof.stats.videoViews, 1234567);
    assert.equal(prof.stats.totalVideos, 25);
    assert.equal(prof.videos[0].url, "https://www.xnxx.com/video-prof501/sample_creator_clip");
  } finally {
    restore();
  }
});

test("xnxx plugin supports inspect sheet, dl sendVideo, hot, trending, categories, cat, stalk/@user, search, and quoted URL", async () => {
  const restore = installMockFetch();
  try {
    assert.deepEqual(xnxxCmd.meta.cmd, ["xnxx", "xn"]);

    // Video inspect sheet
    const sInspect = await runCmd(["https://www.xnxx.com/video-abc123/sample_clip"]);
    const inspectIm = sInspect.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage;
    assert.ok(inspectIm, "expected inspect interactiveMessage");
    assert.equal(inspectIm.header?.title, "XNXX");
    assert.match(inspectIm.footer?.text || "", /high\.mp4/);
    assert.ok(inspectIm.nativeFlowMessage?.buttons?.some((b) => b.name === "quick_reply"));
    assert.ok(inspectIm.nativeFlowMessage?.buttons?.some((b) => b.name === "cta_copy"));

    // Video download
    const sDl = await runCmd(["dl", "https://www.xnxx.com/video-abc123/sample_clip"]);
    const vidMsg = sDl.sent.find((x) => x.content?.video);
    assert.ok(vidMsg, "expected sendVideo message");
    assert.equal(vidMsg.content.mimetype, "video/mp4");

    // Quoted video URL
    const sQuoted = await runCmd([], { quotedText: "Watch https://www.xnxx.com/video-abc123/sample_clip" });
    assert.ok(sQuoted.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage);

    // Hot, trending, categories, cat, search
    const sHot = await runCmd(["hot"]);
    assert.match(sHot.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage?.header?.title || "", /Hot/);

    const sTrend = await runCmd(["trending", "week"]);
    assert.match(sTrend.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage?.footer?.text || "", /Sample Hit One/);

    const sCats = await runCmd(["categories", "1080p"]);
    assert.match(sCats.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage?.footer?.text || "", /7,146/);

    const sCat = await runCmd(["cat", "1080p"]);
    assert.match(sCat.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage?.header?.title || "", /1080p/);

    const sSearch = await runCmd(["sample", "query"]);
    assert.match(sSearch.sent.find((x) => x.kind === "relay")?.message?.interactiveMessage?.footer?.text || "", /Sample Search One/);

    // Stalk & @user
    const sStalk = await runCmd(["stalk", "demo_creator"]);
    const stalkImg = sStalk.sent.find((x) => x.content?.image);
    assert.ok(stalkImg, "expected avatar image for stalk");
    assert.match(stalkImg.content.caption, /1,234,567/);
    assert.match(stalkImg.content.caption, /Sample Creator Clip/);

    const sAt = await runCmd(["@demo_creator"]);
    assert.ok(sAt.sent.find((x) => x.content?.image), "expected avatar image for @user");
  } finally {
    restore();
  }
});
