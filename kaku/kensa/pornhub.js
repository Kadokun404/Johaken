import test from "node:test";
import assert from "node:assert/strict";
import { phdl, downloadVideoBuffer, extractViewkey } from "../../scrape/pornhub.js";
import sysCmd, { evalContext } from "#waza/ne/taikaku.js";
import { createFrame } from "#tsushin/waku.js";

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

const SAMPLE_URL = "https://www.pornhub.com/view_video.php?viewkey=6ab4f55ae607d";
const GET_MEDIA_URL = "https://www.pornhub.com/video/get_media?s=SIG&v=6ab4f55ae607d";

function buildVideoPageHtml() {
  const flashvars = {
    video_title: "-I\u2019m tooo horny! I'm not going to class until I cum!!",
    video_duration: 523,
    image_url: "https://pix-cdn77.phncdn.com/cover.jpg",
    isHD: true,
    mediaDefinitions: [
      { format: "hls", quality: "1080", width: 1080, height: 1920, videoUrl: "https://hv-h.phncdn.com/hls/1080P/master.m3u8" },
      { format: "hls", quality: "720", width: 720, height: 1280, videoUrl: "https://hv-h.phncdn.com/hls/720P/master.m3u8" },
      { format: "hls", quality: "480", width: 480, height: 852, videoUrl: "https://hv-h.phncdn.com/hls/480P/master.m3u8" },
      { format: "hls", quality: "240", width: 240, height: 426, videoUrl: "https://hv-h.phncdn.com/hls/240P/master.m3u8" },
      { format: "mp4", quality: [], remote: true, videoUrl: GET_MEDIA_URL },
      { format: "mp4", quality: "240", videoUrl: "https://ev.phncdn.com/inline/240P.mp4" },
    ],
  };

  const ld = {
    "@context": "http://schema.org",
    "@type": "VideoObject",
    name: flashvars.video_title,
    description: "Watch on Pornhub.com",
    uploadDate: "2026-09-24T10:56:05+00:00",
    duration: "PT8M43S",
    thumbnailUrl: "https://pix-cdn77.phncdn.com/cover.jpg",
    interactionStatistic: [
      { interactionType: "http://schema.org/WatchAction", userInteractionCount: "165,692" },
      { interactionType: "http://schema.org/LikeAction", userInteractionCount: "711" },
    ],
  };

  return `<html>
    <script type="application/ld+json">${JSON.stringify(ld)}</script>
    <script>var flashvars_63393925 = ${JSON.stringify(flashvars)};</script>
    <div class="userRow">
      <div class="usernameWrap" data-type="model">
        <a href="/model/kawaiisister">KawaiiSister</a>
      </div>
    </div>
    <div class="categoriesWrapper">
      <a href="/categories/teen">18-25</a>
      <a href="/video?c=3">Amateur</a>
      <a href="/video?c=15">Creampie</a>
    </div>
    <div class="tagsWrapper">
      <a href="/video/search?search=teenage">teenage</a>
      <a href="/video/search?search=short+skirt">short skirt</a>
    </div>
  </html>`;
}

const GET_MEDIA_JSON = [
  { format: "mp4", quality: "1080", videoUrl: "https://ev.phncdn.com/c6251/1080P.mp4" },
  { format: "mp4", quality: "720", videoUrl: "https://ev.phncdn.com/c6251/720P.mp4" },
  { format: "mp4", quality: "480", videoUrl: "https://ev.phncdn.com/c6251/480P.mp4" },
  { format: "mp4", quality: "240", videoUrl: "https://ev.phncdn.com/c6251/240P.mp4" },
];

function makePageResponse() {
  const res = new Response(buildVideoPageHtml(), { status: 200 });
  Object.defineProperty(res, "url", { value: SAMPLE_URL });
  return res;
}

test("phdl returns exact requested JSON schema with ld+json, categories objects, MP4 streams, and HLS", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === SAMPLE_URL) {
      return makePageResponse();
    }
    if (s === GET_MEDIA_URL) {
      assert.equal(init.headers.Origin, "https://www.pornhub.com");
      assert.equal(init.headers["Sec-Fetch-Site"], "same-origin");
      return new Response(JSON.stringify(GET_MEDIA_JSON), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const res = await phdl(SAMPLE_URL);
    assert.deepEqual(Object.keys(res), [
      "type",
      "source",
      "id",
      "url",
      "via",
      "title",
      "duration",
      "uploadDate",
      "views",
      "likes",
      "description",
      "cover",
      "channel",
      "pornstars",
      "categories",
      "tags",
      "streams",
      "hls",
      "mp4",
      "elapsedMs",
    ]);
    assert.equal(res.type, "video");
    assert.equal(res.source, "pornhub");
    assert.equal(res.id, "6ab4f55ae607d");
    assert.equal(res.url, SAMPLE_URL);
    assert.equal(res.via, "direct");
    assert.equal(res.duration, 523);
    assert.equal(res.uploadDate, "2026-09-24T10:56:05+00:00");
    assert.equal(res.views, 165692);
    assert.equal(res.likes, 711);
    assert.equal(res.description, "Watch on Pornhub.com");
    assert.equal(res.cover, "https://pix-cdn77.phncdn.com/cover.jpg");
    assert.deepEqual(res.channel, {
      name: "KawaiiSister",
      url: "https://www.pornhub.com/model/kawaiisister",
    });
    assert.deepEqual(res.pornstars, []);
    assert.deepEqual(res.categories, [
      { name: "18-25", url: "https://www.pornhub.com/categories/teen" },
      { name: "Amateur", url: "https://www.pornhub.com/video?c=3" },
      { name: "Creampie", url: "https://www.pornhub.com/video?c=15" },
    ]);
    assert.deepEqual(res.tags, ["teenage", "short skirt"]);
    assert.equal(res.streams.length, 5); // 4 remote + 1 inline 240p
    assert.deepEqual(
      res.streams.slice(0, 4).map((x) => ({ format: x.format, quality: x.quality, width: x.width, height: x.height })),
      [
        { format: "mp4", quality: "1080", width: 1920, height: 1080 },
        { format: "mp4", quality: "720", width: 1280, height: 720 },
        { format: "mp4", quality: "480", width: 852, height: 480 },
        { format: "mp4", quality: "240", width: 426, height: 240 },
      ]
    );
    assert.equal(res.hls.length, 4);
    assert.equal(res.hls[0].format, "hls");
    assert.equal(res.hls[0].quality, "1080");
    assert.equal(res.hls[0].width, 1920);
    assert.equal(res.hls[0].height, 1080);
    assert.equal(res.mp4, "https://ev.phncdn.com/inline/240P.mp4");
    assert.equal(typeof res.elapsedMs, "number");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("downloadVideoBuffer supports streams MP4, HLS fallback, and maxBytes", async () => {
  const origFetch = globalThis.fetch;
  const mockMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  const seg1 = Buffer.from("SEG1");
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("720P.mp4")) {
      return new Response(mockMp4, { status: 200, headers: { "content-length": String(mockMp4.length) } });
    }
    if (s === "https://hv-h.phncdn.com/hls/720P/master.m3u8") {
      return new Response("#EXTM3U\n#EXTINF:4,\nseg1.ts\n", { status: 200 });
    }
    if (s === "https://hv-h.phncdn.com/hls/720P/seg1.ts") {
      return new Response(seg1, { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const vid = {
      id: "6ab4f55ae607d",
      viewkey: "6ab4f55ae607d",
      title: "Test",
      streams: [
        { format: "mp4", quality: "1080", width: 1080, height: 1920, url: "https://ev.phncdn.com/c6251/1080P.mp4" },
        { format: "mp4", quality: "720", width: 720, height: 1280, url: "https://ev.phncdn.com/c6251/720P.mp4" },
      ],
      hls: [],
    };
    const r = await downloadVideoBuffer(vid, { quality: "720" });
    assert.equal(r.format, "mp4");
    assert.equal(r.quality, "720");
    assert.equal(Buffer.compare(r.buffer, mockMp4), 0);

    await assert.rejects(() => downloadVideoBuffer(vid, { quality: "720", maxBytes: 4 }), /maxBytes/i);

    const hlsFallback = await downloadVideoBuffer(
      {
        viewkey: "abc",
        title: "HLS",
        streams: [],
        hls: [{ format: "hls", quality: "720", width: 1280, height: 720, url: "https://hv-h.phncdn.com/hls/720P/master.m3u8" }],
      },
      { quality: "720" }
    );
    assert.equal(hlsFallback.format, "hls");
    assert.equal(hlsFallback.buffer.toString(), "SEG1");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("! phdl returns JSON, while ! phdl.send and ! ph.dl auto-send WA document (or video with document: false)", async () => {
  const origFetch = globalThis.fetch;
  const mockMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === SAMPLE_URL) return makePageResponse();
    if (s === GET_MEDIA_URL) {
      return new Response(JSON.stringify(GET_MEDIA_JSON), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (s.includes("1080P.mp4") || s.includes("720P.mp4")) {
      return new Response(mockMp4, { status: 200, headers: { "content-length": String(mockMp4.length) } });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const s1 = makeSock();
    const f1 = makeFrame("!", `phdl("${SAMPLE_URL}")`, s1);
    assert.equal(typeof evalContext(f1).phdl, "function");
    await sysCmd(f1);
    const out1 = s1.sent[0]?.content?.text || "";
    assert.ok(!out1.includes("Promise { <pending> }"));
    assert.ok(out1.includes("6ab4f55ae607d"));
    assert.ok(out1.includes("KawaiiSister"));
    assert.ok(out1.includes("1080P.mp4"));
    assert.ok(!s1.sent.some((x) => x.content?.video || x.content?.document));

    const s2 = makeSock();
    await sysCmd(makeFrame("!", `phdl.send("${SAMPLE_URL}", "1080p")`, s2));
    const d2 = s2.sent.find((x) => x.content?.document);
    assert.ok(d2);
    assert.equal(Buffer.compare(d2.content.document, mockMp4), 0);
    assert.equal(d2.content.mimetype, "video/mp4");
    assert.ok(d2.content.fileName.endsWith("_1080p.mp4"));
    assert.ok(d2.content.caption.includes("I\u2019m tooo horny"));
    assert.ok(d2.content.caption.includes("KawaiiSister"));
    assert.ok(d2.content.caption.includes("8:43"));
    assert.match(d2.content.caption, /165[.,]692/);
    assert.ok(d2.content.caption.includes("711"));
    assert.ok(d2.content.caption.includes("1080p"));
    assert.ok(d2.content.caption.includes("teenage"));
    assert.ok(d2.content.caption.includes(SAMPLE_URL));
    assert.ok(s2.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!s2.sent.some((x) => x.content?.text));

    const s3 = makeSock();
    await sysCmd(makeFrame("!", `ph.dl("${SAMPLE_URL}", "720p")`, s3));
    const d3 = s3.sent.find((x) => x.content?.document);
    assert.ok(d3);
    assert.ok(d3.content.fileName.endsWith("_720p.mp4"));
    assert.ok(!s3.sent.some((x) => x.content?.text));

    const s4 = makeSock();
    await sysCmd(makeFrame("!", `phdl.send("${SAMPLE_URL}", { quality: "720p", document: false })`, s4));
    const v4 = s4.sent.find((x) => x.content?.video);
    assert.ok(v4);
    assert.equal(Buffer.compare(v4.content.video, mockMp4), 0);
    assert.equal(v4.content.seconds, 523);
    assert.ok(v4.content.caption.includes("720p"));
    assert.ok(!s4.sent.some((x) => x.content?.text));
  } finally {
    globalThis.fetch = origFetch;
  }
});

function buildSearchPageHtml() {
  return `<html>
    <ul>
      <li class="pcVideoListItem videoblock" data-video-id="74180185" data-video-vkey="6ab4f55ae607d">
        <a class="thumbnailTitle" href="/view_video.php?viewkey=6ab4f55ae607d" title="MSBREEWC - Mr. Claus">MSBREEWC - Mr. Claus</a>
        <img data-mediumthumb="https://pix-fl.phncdn.com/thumb1.jpg" data-mediabook="https://ew.phncdn.com/preview1.webm" />
        <var class="duration">12:34</var>
        <span class="views"><var>120K</var> views</span>
        <div class="usernameWrap"><a href="/model/msbreewc">msbreewc</a></div>
        <span class="hd-thumbnail">HD</span>
      </li>
      <li class="pcVideoListItem videoblock" data-video-id="60284665" data-video-vkey="6a8ee59a3d7df">
        <a class="thumbnailTitle" href="/view_video.php?viewkey=6a8ee59a3d7df" title="MSBREEWC - Second">MSBREEWC - Second</a>
        <img data-mediumthumb="https://pix-fl.phncdn.com/thumb2.jpg" data-mediabook="https://kw.phncdn.com/preview2.webm" />
        <div class="usernameWrap"><a href="/model/msbreewc">msbreewc</a></div>
      </li>
    </ul>
    <div class="pagination3">
      <li class="page_next"><a href="/video/search?search=msbreewc&amp;page=2">Next</a></li>
    </div>
  </html>`;
}

test("extractViewkey rejects word queries and accepts real viewkeys and URLs", () => {
  assert.equal(extractViewkey("msbreewc"), null);
  assert.equal(extractViewkey("japanese"), null);
  assert.equal(extractViewkey("deadbeefcafe"), null);
  assert.equal(extractViewkey("6b2faecfa7727"), "6b2faecfa7727");
  assert.equal(extractViewkey("ph5e3c1a2b3c4d5"), "ph5e3c1a2b3c4d5");
  assert.equal(extractViewkey("1234567890"), "1234567890");
  assert.equal(extractViewkey(SAMPLE_URL), "6ab4f55ae607d");
  assert.equal(extractViewkey("https://www.pornhub.com/embed/6ab4f55ae607d"), "6ab4f55ae607d");
});

test("phdl supports search query JSON schema, ! phdl query eval, and ! phdl.send query auto-resolve", async () => {
  const origFetch = globalThis.fetch;
  const mockMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pornhub.com/video/search?search=msbreewc") {
      const res = new Response(buildSearchPageHtml(), { status: 200 });
      Object.defineProperty(res, "url", { value: s });
      return res;
    }
    if (s === SAMPLE_URL) return makePageResponse();
    if (s === GET_MEDIA_URL) {
      return new Response(JSON.stringify(GET_MEDIA_JSON), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (s.includes("720P.mp4")) {
      return new Response(mockMp4, { status: 200, headers: { "content-length": String(mockMp4.length) } });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const res = await phdl("msbreewc");
    assert.deepEqual(Object.keys(res), [
      "type",
      "source",
      "query",
      "page",
      "hasMore",
      "total",
      "items",
    ]);
    assert.equal(res.type, "search");
    assert.equal(res.source, "pornhub");
    assert.equal(res.query, "msbreewc");
    assert.equal(res.page, 1);
    assert.equal(res.hasMore, true);
    assert.equal(res.total, 2);
    assert.equal(res.items.length, 2);
    assert.deepEqual(Object.keys(res.items[0]), [
      "viewkey",
      "url",
      "title",
      "thumb",
      "duration",
      "durationSec",
      "views",
      "viewsCount",
      "channel",
      "channelUrl",
      "hd",
      "preview",
    ]);
    assert.deepEqual(res.items[0], {
      viewkey: "6ab4f55ae607d",
      url: SAMPLE_URL,
      title: "MSBREEWC - Mr. Claus",
      thumb: "https://pix-fl.phncdn.com/thumb1.jpg",
      duration: "12:34",
      durationSec: 754,
      views: "120K",
      viewsCount: 120000,
      channel: "msbreewc",
      channelUrl: "/model/msbreewc",
      hd: true,
      preview: "https://ew.phncdn.com/preview1.webm",
    });
    assert.equal(res.items[1].duration, "");
    assert.equal(res.items[1].durationSec, 0);
    assert.equal(res.items[1].views, "");
    assert.equal(res.items[1].viewsCount, 0);
    assert.equal(res.items[1].hd, false);

    const s1 = makeSock();
    await sysCmd(makeFrame("!", 'phdl("msbreewc")', s1));
    const out1 = s1.sent[0]?.content?.text || "";
    assert.ok(out1.includes("type: 'search'"));
    assert.ok(out1.includes("channelUrl: '/model/msbreewc'"));
    assert.ok(out1.includes("hasMore: true"));
    assert.ok(!s1.sent.some((x) => x.content?.document || x.content?.video));

    const s2 = makeSock();
    await sysCmd(makeFrame("!", 'phdl.send("msbreewc", "720p")', s2));
    const d2 = s2.sent.find((x) => x.content?.document);
    assert.ok(d2);
    assert.equal(Buffer.compare(d2.content.document, mockMp4), 0);
    assert.ok(d2.content.fileName.endsWith("_720p.mp4"));
    assert.ok(d2.content.caption.includes("KawaiiSister"));
    assert.ok(s2.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!s2.sent.some((x) => x.content?.text));
  } finally {
    globalThis.fetch = origFetch;
  }
});
