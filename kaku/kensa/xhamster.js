import test from "node:test";
import assert from "node:assert/strict";
import xh, {
  XPLAYER_CFG,
  isXhamsterUrl,
  parseXhamsterUrl,
  parseQualityRank,
  scrapeVideo,
  downloadVideoBuffer,
  searchVideos,
  getCategories,
  searchByCategory,
  stalkUser,
  getBoard,
  searchBoards,
} from "../../scrape/xhamster.js";
import sysCmd, { evalContext } from "#waza/ne/taikaku.js";
import { createFrame } from "#tsushin/waku.js";

function rotl(x, n) {
  const s = n & 31;
  return ((x << s) | (x >>> (32 - s))) >>> 0;
}

function prngStep(mode, state) {
  switch (mode) {
    case 0: {
      const e = (state + 0x8164d35d) >>> 0;
      const n = Math.imul(e ^ (e >>> 15), 0x37c82373);
      const o = Math.imul(n ^ (n >>> 13), 0xa4955d1);
      return [e, (o ^ (o >>> 16)) & 255];
    }
    case 1: {
      const e = (Math.imul(state, 0xc2569a5d) + 0x299b133) >>> 0;
      return [e, ((e ^ (e >>> 17)) >>> ((e >>> 28) + 8)) & 255];
    }
    case 2: {
      const e = (state + 0x697d0bb7) >>> 0;
      const n = e ^ (e << 7);
      return [e, (Math.imul(n ^ (n >>> 11), 0xfb43a483) >>> 19) & 255];
    }
    case 3: {
      const e = (state + 0xe5939839) >>> 0;
      const n = ((rotl(e, 11) ^ e) + 0x2965c351) >>> 0;
      return [e, (Math.imul(n ^ (n >>> 12), 0x228ce65) >>> 21) & 255];
    }
    case 4: {
      const e = (Math.imul(state, 0xaadad1e9) + 0xec5e86a1) >>> 0;
      return [e, rotl((e ^ (e >>> 13)) >>> 0, 32 - (e >>> 27)) & 255];
    }
    default: {
      const e = (state + 0xa645b893) >>> 0;
      const n = Math.imul(e, 0x6a077c9d);
      const o = Math.imul(n ^ (n >>> 16), 0xd6ea4269);
      return [e, ((((o ^ (o >>> 12)) + (e >>> 7)) >>> 0) >>> 8) & 255];
    }
  }
}

function encodeTableBase64(bytes, table) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const acc = (b0 << 16) | (b1 << 8) | b2;
    out += table[(acc >>> 18) & 63];
    out += table[(acc >>> 12) & 63];
    if (has1) out += table[(acc >>> 6) & 63];
    if (has2) out += table[acc & 63];
  }
  return out;
}

function encryptToken(plaintext, cfg = XPLAYER_CFG, seed = 0x12345678) {
  const chars = [...plaintext].map((ch) => ch.charCodeAt(0));
  const check =
    chars.reduce((acc, ch) => Math.imul(acc ^ ch, 0x7b18fb91), cfg.key) >>> 24;
  const plain = [...chars, check];
  const mode = cfg.order[(Math.imul(seed, 0xe8980ba3) >>> 16) % 6];
  const raw = [];
  let state = (seed + cfg.key) >>> 0;
  for (let i = 0; i < plain.length; i++) {
    const [nextState, mask] = prngStep(mode, state);
    state = nextState;
    raw.push(plain[i] ^ mask);
  }
  const trailer = (seed ^ cfg.key) >>> 0;
  raw.push(
    trailer & 255,
    (trailer >>> 8) & 255,
    (trailer >>> 16) & 255,
    (trailer >>> 24) & 255
  );
  return encodeTableBase64(raw, cfg.table);
}

function wrapInitials(obj) {
  return `<html><script>window.initials=${JSON.stringify(obj)};</script></html>`;
}

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `S-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ jid, content, opts, msg });
      return msg;
    },
  };
}

function makeRuntime() {
  return {
    config: {
      botName: "Yuzuken",
      defaultPrefix: ".",
      displayMode: "plain",
      ownerNumbers: new Set(["6280000000001"]),
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" },
    },
    stores: { style: { get: () => ({ mode: "plain", thumbnail: false }) } },
    store: {},
    adapters: {},
    loader: {},
    gc: () => {},
    log: { info() {}, warn() {}, error() {} },
  };
}

function makeFrame(alias, argText, sock) {
  const frame = createFrame({
    rawMessage: {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `${alias} ${argText}` },
    },
    sock,
    runtime: makeRuntime(),
  });
  frame.prefix = "";
  frame.alias = alias;
  frame.argText = argText;
  frame.args = argText ? argText.split(/\s+/) : [];
  return frame;
}

function buildRichVideoInitials() {
  return {
    videoModel: {
      id: 9001,
      idHashSlug: "xhDemo1",
      pageURL: "https://xhamster.com/videos/sample-demo-xhDemo1",
      title: "Sample Demo Video",
      description: "Synthetic test fixture",
      duration: 185,
      views: 4200,
      rating: { value: 96 },
      resolution: [1920, 1080],
      author: { id: 1, name: "DemoCreator", pageURL: "https://xhamster.com/users/demo" },
    },
    xplayerRev: encryptToken(
      JSON.stringify({
        "standard.h264.1080p.prime": "cdn1080",
        "standard.h264.1080p.fallback": "fb1080",
        "hls.h264": "hls1",
      })
    ),
    xplayerSettings: {
      sources: {
        hls: {
          h264: {
            url: encryptToken("https://old.xhcdn.com/key/master.m3u8"),
          },
        },
        standard: {
          h264: [
            {
              quality: "1080p",
              label: "1080p",
              url: encryptToken("https://old.xhcdn.com/key/1080p.h264.mp4.m3u8"),
              fallback: encryptToken("https://old.xhcdn.com/key/1080p.h264.mp4"),
            },
            {
              quality: "480p",
              label: "480p",
              url: encryptToken("https://old.xhcdn.com/key/480p.h264.mp4"),
            },
          ],
        },
      },
    },
    downloadDropdownComponent: {
      sources: {
        mp4: {
          "720p": "https://video7.xhcdn.com/key/720p.h264.mp4",
          "480p": "https://video7.xhcdn.com/key/480p.h264.mp4",
        },
        download: {
          "720p": { link: "https://xhamster.com/movies/xhDemo1/download/720p", size: 77521223 },
          "480p": { link: "https://xhamster.com/movies/xhDemo1/download/480p", size: 28867297 },
        },
      },
    },
  };
}

test("xhamster URL helpers and quality ranking", () => {
  assert.equal(isXhamsterUrl("https://xhamster.com/videos/sample-xhDemo1"), true);
  assert.equal(isXhamsterUrl("https://id.xhamster.com/categories/japanese"), true);
  assert.equal(isXhamsterUrl("https://example.com/videos/sample"), false);

  assert.equal(parseXhamsterUrl("https://xhamster.com/videos/sample-xhDemo1").kind, "video");
  assert.equal(parseXhamsterUrl("xhDemo1").kind, "video");
  assert.equal(parseXhamsterUrl("https://xhamster.com/categories/japanese").kind, "category");
  assert.equal(parseXhamsterUrl("https://xhamster.com/tags/amateur").isTag, true);
  assert.equal(parseXhamsterUrl("https://xhamster.com/photos/gallery/16579444").kind, "gallery");
  assert.equal(parseXhamsterUrl("16579444").kind, "gallery");
  assert.equal(parseXhamsterUrl("https://xhamster.com/creators/bustymilf47/photos").kind, "user_boards");
  assert.equal(parseXhamsterUrl("https://xhamster.com/creators/comatozze").kind, "creator");
  assert.equal(parseXhamsterUrl("https://xhamster.com/pornstars/coco-lovelock").kind, "pornstar");
  assert.equal(parseXhamsterUrl("https://xhamster.com/channels/shameless-archives").kind, "channel");
  assert.equal(parseXhamsterUrl("https://xhamster.com/users/kazmaxa").kind, "user");
  assert.equal(parseXhamsterUrl("@comatozze").kind, "user");

  assert.equal(parseQualityRank("4k"), 2160);
  assert.equal(parseQualityRank("1080p"), 1080);
  assert.equal(parseQualityRank("720p"), 720);
  assert.equal(parseQualityRank("fhd"), 1080);
  assert.equal(parseQualityRank("hd"), 720);
  assert.equal(parseQualityRank("auto"), 0);
});

test("scrapeVideo decrypts xplayerSettings + xplayerRev and merges downloadDropdownComponent MP4s", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(wrapInitials(buildRichVideoInitials()), { status: 200 });
  try {
    const data = await scrapeVideo("https://xhamster.com/videos/sample-demo-xhDemo1", null);
    assert.equal(data.id, 9001);
    assert.equal(data.idHashSlug, "xhDemo1");
    assert.deepEqual(data.availableQualities, ["1080p", "720p", "480p"]);
    assert.ok(data.mp4.some((m) => m.quality === "1080p" && m.url.startsWith("https://fb1080.xhcdn.com/")));
    const mp4_720 = data.mp4.find((m) => m.quality === "720p");
    assert.ok(mp4_720);
    assert.equal(mp4_720.sizeBytes, 77521223);
    assert.ok(data.m3u8.some((m) => m.quality === "1080p" && m.url.startsWith("https://cdn1080.xhcdn.com/")));
    assert.ok(data.hls.some((h) => h.masterUrl.startsWith("https://hls1.xhcdn.com/")));
    assert.ok(data.hdStreams.every((s) => parseQualityRank(s.quality) >= 720 && parseQualityRank(s.quality) <= 1080));
    assert.equal(data.download.quality, "1080p");
    assert.equal(data.download.type, "mp4");

    const data720 = await scrapeVideo("xhDemo1", "720p");
    assert.equal(data720.download.quality, "720p");
    assert.equal(data720.download.url, "https://video7.xhcdn.com/key/720p.h264.mp4");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("downloadVideoBuffer supports direct MP4, HLS fMP4, HLS TS, maxBytes, and AV wall error", async () => {
  const origFetch = globalThis.fetch;
  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  const initBytes = Buffer.from("INIT");
  const seg1 = Buffer.from("SEG1");
  const seg2 = Buffer.from("SEG2");

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("video7.xhcdn.com/key/720p")) {
      return new Response(mp4Bytes, { status: 200, headers: { "content-length": String(mp4Bytes.length) } });
    }
    if (s.includes("fb1080.xhcdn.com/key/1080p")) {
      return new Response(mp4Bytes, { status: 200, headers: { "content-length": String(mp4Bytes.length) } });
    }
    if (s === "https://cdn.xh/master.m3u8") {
      return new Response(
        [
          "#EXTM3U",
          '#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1280x720',
          "720p/index.m3u8",
          '#EXT-X-STREAM-INF:BANDWIDTH=3000,RESOLUTION=1920x1080',
          "1080p/index.m3u8",
        ].join("\n"),
        { status: 200 }
      );
    }
    if (s === "https://cdn.xh/1080p/index.m3u8") {
      return new Response(
        [
          "#EXTM3U",
          '#EXT-X-MAP:URI="init.mp4"',
          "#EXTINF:4.0,",
          "seg1.m4s",
          "#EXTINF:4.0,",
          "seg2.m4s",
        ].join("\n"),
        { status: 200 }
      );
    }
    if (s === "https://cdn.xh/1080p/init.mp4") return new Response(initBytes, { status: 200 });
    if (s === "https://cdn.xh/1080p/seg1.m4s") return new Response(seg1, { status: 200 });
    if (s === "https://cdn.xh/1080p/seg2.m4s") return new Response(seg2, { status: 200 });
    if (s === "https://cdn.xh/ts/index.m3u8") {
      return new Response(["#EXTM3U", "#EXTINF:4.0,", "part1.ts", "#EXTINF:4.0,", "part2.ts"].join("\n"), {
        status: 200,
      });
    }
    if (s === "https://cdn.xh/ts/part1.ts") return new Response(seg1, { status: 200 });
    if (s === "https://cdn.xh/ts/part2.ts") return new Response(seg2, { status: 200 });
    throw new Error(`Unexpected fetch: ${s}`);
  };

  try {
    const vidObj = {
      id: 1,
      title: "Test",
      url: "https://xhamster.com/videos/xh1",
      mp4: [
        { codec: "h264", quality: "1080p", type: "mp4", url: "https://fb1080.xhcdn.com/key/1080p.mp4" },
        { codec: "h264", quality: "720p", type: "mp4", url: "https://video7.xhcdn.com/key/720p.mp4" },
      ],
      m3u8: [],
      hls: [],
    };
    const r720 = await downloadVideoBuffer(vidObj, { quality: "720p" });
    assert.equal(r720.quality, "720p");
    assert.equal(r720.type, "mp4");
    assert.equal(Buffer.compare(r720.buffer, mp4Bytes), 0);

    await assert.rejects(
      () => downloadVideoBuffer(vidObj, { quality: "1080p", maxBytes: 4 }),
      /maxBytes/i
    );

    const hlsFmp4 = await downloadVideoBuffer(
      { id: 2, title: "HLS fMP4", mp4: [], m3u8: [], hls: [{ masterUrl: "https://cdn.xh/master.m3u8", url: "https://cdn.xh/master.m3u8" }] },
      { quality: "1080p" }
    );
    assert.equal(hlsFmp4.quality, "1080p");
    assert.equal(hlsFmp4.type, "hls");
    assert.equal(hlsFmp4.container, "mp4");
    assert.equal(hlsFmp4.mimetype, "video/mp4");
    assert.equal(hlsFmp4.buffer.toString(), "INITSEG1SEG2");

    const hlsTs = await downloadVideoBuffer(
      { id: 3, title: "HLS TS", mp4: [], m3u8: [{ quality: "720p", type: "hls", url: "https://cdn.xh/ts/index.m3u8" }], hls: [] },
      { quality: "720p" }
    );
    assert.equal(hlsTs.container, "ts");
    assert.equal(hlsTs.mimetype, "video/mp2t");
    assert.equal(hlsTs.buffer.toString(), "SEG1SEG2");

    await assert.rejects(
      () => downloadVideoBuffer({ id: 4, ageRestricted: true, mp4: [], m3u8: [], hls: [] }),
      /age-verification/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("searchVideos, getCategories, and searchByCategory parse filters and pagination", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith("https://xhamster.com/search/")) {
      assert.ok(s.includes("sort=best"));
      assert.ok(s.includes("quality=1080p"));
      assert.ok(s.includes("page=2"));
      return new Response(
        wrapInitials({
          page: 2,
          pagination: { maxPages: 12 },
          entity: { total: 500 },
          searchResult: {
            videoThumbProps: [
              {
                id: 11,
                title: "Query Hit",
                pageURL: "https://xhamster.com/videos/hit-xh11",
                duration: 300,
                views: 999,
                landing: { type: "creator", id: 5, name: "Alice", link: "https://xhamster.com/creators/alice" },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (s === "https://xhamster.com/categories") {
      return new Response(
        wrapInitials({
          layoutPage: {
            popular: { trending: { items: [{ id: 87, name: "Japanese", url: "https://xhamster.com/categories/japanese" }] } },
            body: {
              list: {
                A: [{ id: 4, name: "Amateur", url: "https://xhamster.com/categories/amateur" }],
                J: [{ id: 87, name: "Japanese", url: "https://xhamster.com/categories/japanese" }],
              },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (s.startsWith("https://xhamster.com/categories/japanese/best/2")) {
      return new Response(
        wrapInitials({
          page: 2,
          pagesCategoryComponent: {
            categoryInfoProps: { pageTitle: "Japanese Porn Videos" },
            paginationProps: { currentPageNumber: 2, lastPageNumber: 20 },
            trendingVideoListProps: {
              videoThumbProps: [{ id: 22, title: "Cat Hit", pageURL: "https://xhamster.com/videos/cat-xh22", duration: 120 }],
            },
          },
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const sRes = await searchVideos("japanese", { page: 2, sort: "best", quality: "1080p" });
    assert.equal(sRes.page, 2);
    assert.equal(sRes.totalPages, 12);
    assert.equal(sRes.results[0].author.name, "Alice");

    const cats = await getCategories({ filter: "ama" });
    assert.equal(cats.total, 1);
    assert.equal(cats.categories[0].slug, "amateur");
    assert.equal(cats.trending[0].slug, "japanese");

    const catRes = await searchByCategory("Japanese", { page: 2, sort: "best" });
    assert.equal(catRes.category, "japanese");
    assert.equal(catRes.title, "Japanese Porn Videos");
    assert.equal(catRes.totalPages, 20);
    assert.equal(catRes.results[0].title, "Cat Hit");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("stalkUser and getBoard/searchBoards handle creator, pornstar, channel, AV-walled user, and galleries", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://xhamster.com/creators/comatozze") {
      return new Response(
        wrapInitials({
          channelInfo: { id: 363853, slug: "comatozze", personType: "creator" },
          infoComponent: {
            pornstarTop: { name: "Comatozze", viewsCount: 2553, videoCount: 243, rating: 1, thumbUrl: "https://img/c.jpg" },
            displayUserModel: { name: "cumatozz", pageURL: "https://xhamster.com/users/cumatozz", verified: true },
            subscribeButtonsProps: { subscribeButtonProps: { subscribers: 715000 } },
            aboutMeComponent: { personalInfoList: [{ label: "I am", value: "Female" }] },
            socials: [{ name: "twitter", hint: "X", url: "https://twitter.com/x" }],
          },
          uiTabSetComponent: { items: [{ link: { link: "https://xhamster.com/creators/comatozze/shorts" }, counter: 143 }] },
          trendingVideoSectionComponent: { videoListProps: { videoThumbProps: [{ id: 1, title: "Vid1", pageURL: "https://xhamster.com/videos/xh1" }] } },
          paginationComponent: { currentPageNumber: 1, lastPageNumber: 6 },
        }),
        { status: 200 }
      );
    }
    if (s === "https://xhamster.com/creators/coco-lovelock") {
      const res = new Response(
        wrapInitials({
          channelInfo: { id: 107867, slug: "coco-lovelock", personType: "pornstar" },
          infoComponent: {
            pornstarTop: { name: "Coco Lovelock", viewsCount: 1000, videoCount: 658, rating: 1 },
            displayUserModel: { name: "coco", pageURL: "https://xhamster.com/users/coco" },
            subscribeButtonsProps: { subscribeButtonProps: { subscribers: 50000 } },
          },
        }),
        { status: 200 }
      );
      Object.defineProperty(res, "url", { value: "https://xhamster.com/pornstars/coco-lovelock" });
      return res;
    }
    if (s === "https://xhamster.com/creators/shameless-archives" || s === "https://xhamster.com/creators/shameless-archives/photos") {
      return new Response("", { status: 404 });
    }
    if (s === "https://xhamster.com/channels/shameless-archives") {
      return new Response(
        wrapInitials({
          channelInfo: { id: 445955, slug: "shameless-archives" },
          layoutPage: {
            channelLandingInfoProps: {
              sponsorChannel: { channelName: "Shameless archives", videoCount: 1867, viewsCount: 174897635, rating: 387 },
              subscribeButtonsProps: { subscribeButtonProps: { subscribers: 13164 } },
            },
            videoListProps: { videoThumbProps: [{ id: 9, title: "ChVid", pageURL: "https://xhamster.com/videos/xh9" }] },
            paginationProps: { currentPageNumber: 1, lastPageNumber: 10 },
          },
        }),
        { status: 200 }
      );
    }
    if (s === "https://xhamster.com/creators/kazmaxa") return new Response("", { status: 404 });
    if (s === "https://xhamster.com/channels/kazmaxa") return new Response("", { status: 404 });
    if (s === "https://xhamster.com/users/kazmaxa") {
      return new Response(wrapInitials({ layoutPage: { pageType: "profile" } }), { status: 200 });
    }
    if (s === "https://xhamster.com/photos/gallery/16579444") {
      return new Response(
        wrapInitials({
          galleryPage: {
            id: 16579444,
            photosCount: 19,
            infoProps: {
              authorInfoProps: { authorName: "Bustymilf47", authorLink: "https://xhamster.com/users/profiles/bustymilf47" },
              viewsInfoProps: { views: 71562 },
              categoriesTags: [{ label: "MILF", href: "https://xhamster.com/categories/milf" }],
            },
            photoItems: [{ id: 520008820, imgSrc: "https://img/p1.jpg", link: "https://xhamster.com/photos/gallery/16579444/520008820", originWidth: 1092, originHeight: 2000 }],
          },
        }),
        { status: 200 }
      );
    }
    if (s === "https://xhamster.com/creators/bustymilf47/photos") {
      return new Response(
        wrapInitials({
          infoComponent: { pornstarTop: { name: "Bustymilf47" }, displayUserModel: { name: "bustymilf47" } },
          userGalleriesCollection: [{ galleryID: 16579444, title: "Posing", pageURL: "https://xhamster.com/photos/gallery/16579444", quantity: 19, views: 71562 }],
        }),
        { status: 200 }
      );
    }
    if (s.startsWith("https://xhamster.com/photos/search/japanese")) {
      return new Response(
        wrapInitials({
          entity: { total: 1143 },
          searchResultsPhotoComponent: {
            pagination: { active: 1, maxPages: 20 },
            list: [{ id: 16575177, titleLocalized: "JP Board", pageURL: "https://xhamster.com/photos/gallery/16575177", imgCount: 20, views: 10143 }],
          },
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  try {
    const cr = await stalkUser("@comatozze");
    assert.equal(cr.type, "creator");
    assert.equal(cr.name, "Comatozze");
    assert.equal(cr.subscribers, 715000);
    assert.equal(cr.videos.length, 1);

    const ps = await stalkUser("coco-lovelock");
    assert.equal(ps.type, "pornstar");
    assert.equal(ps.name, "Coco Lovelock");

    const ch = await stalkUser("shameless-archives");
    assert.equal(ch.type, "channel");
    assert.equal(ch.videoCount, 1867);

    const usr = await stalkUser("kazmaxa");
    assert.equal(usr.type, "user");
    assert.equal(usr.ageRestricted, true);

    const gal = await getBoard("https://xhamster.com/photos/gallery/16579444");
    assert.equal(gal.kind, "gallery");
    assert.equal(gal.photosCount, 19);
    assert.equal(gal.author.name, "Bustymilf47");

    const uBoards = await getBoard("bustymilf47");
    assert.equal(uBoards.kind, "user_boards");
    assert.equal(uBoards.boards[0].id, 16579444);

    const chBoard = await getBoard("shameless-archives");
    assert.equal(chBoard.kind, "channel");
    assert.equal(chBoard.name, "Shameless archives");

    const bs = await searchBoards("japanese");
    assert.equal(bs.kind, "board_search");
    assert.equal(bs.total, 1143);
    assert.equal(bs.boards[0].id, 16575177);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("! xh supports search, auto-send video on xh.dl (720p & 1080p), xh.info/{send:false}, and error reaction", async () => {
  const origFetch = globalThis.fetch;
  const mockMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith("https://xhamster.com/search/")) {
      return new Response(
        wrapInitials({
          page: 1,
          searchResult: { videoThumbProps: [{ id: 1, title: "Eval Hit", pageURL: "https://xhamster.com/videos/xhEval" }] },
        }),
        { status: 200 }
      );
    }
    if (s.startsWith("https://xhamster.com/videos/sample-demo-xhDemo1")) {
      return new Response(wrapInitials(buildRichVideoInitials()), { status: 200 });
    }
    if (s.startsWith("https://video7.xhcdn.com/key/720p") || s.startsWith("https://fb1080.xhcdn.com/key/1080p")) {
      return new Response(mockMp4, { status: 200, headers: { "content-length": String(mockMp4.length) } });
    }
    if (s.startsWith("https://xhamster.com/videos/xh404")) {
      return new Response("", { status: 404 });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    assert.equal(globalThis.xh, xh);
    assert.equal(globalThis.xhamster, xh);

    const s1 = makeSock();
    const f1 = makeFrame("!", 'xh("japanese")', s1);
    assert.equal(typeof evalContext(f1).xh, "function");
    await sysCmd(f1);
    assert.ok((s1.sent[0]?.content?.text || "").includes("Eval Hit"));
    assert.ok(!s1.sent.some((x) => x.content?.video));

    const s2 = makeSock();
    await sysCmd(makeFrame("!", 'xh.dl("https://xhamster.com/videos/sample-demo-xhDemo1", "720p")', s2));
    const v2 = s2.sent.find((x) => x.content?.video);
    assert.ok(v2);
    assert.equal(Buffer.compare(v2.content.video, mockMp4), 0);
    assert.ok(v2.content.caption.includes("720p"));
    assert.ok(s2.sent.some((x) => x.content?.react?.text === "⏳"));
    assert.ok(s2.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!s2.sent.some((x) => x.content?.text));

    const s3 = makeSock();
    await sysCmd(makeFrame("!", 'xh.dl("https://xhamster.com/videos/sample-demo-xhDemo1", "1080p")', s3));
    const v3 = s3.sent.find((x) => x.content?.video);
    assert.ok(v3);
    assert.ok(v3.content.caption.includes("1080p"));
    assert.ok(!s3.sent.some((x) => x.content?.text));

    const s4 = makeSock();
    await sysCmd(makeFrame("!", 'xh.info("https://xhamster.com/videos/sample-demo-xhDemo1")', s4));
    assert.ok(!s4.sent.some((x) => x.content?.video));
    assert.ok((s4.sent[0]?.content?.text || "").includes("Sample Demo Video"));

    const s5 = makeSock();
    await sysCmd(makeFrame("!", 'xh.dl("https://xhamster.com/videos/sample-demo-xhDemo1", { send: false })', s5));
    assert.ok(!s5.sent.some((x) => x.content?.video));
    assert.ok((s5.sent[0]?.content?.text || "").includes("Sample Demo Video"));

    const s6 = makeSock();
    await sysCmd(makeFrame("!", 'xh.dl("https://xhamster.com/videos/xh404")', s6));
    assert.ok(s6.sent.some((x) => x.content?.react?.text === "❌"));
    assert.ok(s6.sent.some((x) => /404/.test(x.content?.text || "")));
  } finally {
    globalThis.fetch = origFetch;
  }
});
