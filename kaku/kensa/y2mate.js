import test from "node:test";
import assert from "node:assert/strict";
import y2mate, {
  isYoutubeUrl,
  extractVideoId,
  searchYoutube,
  scrapeY2mate,
  scrapeY2mateGs,
  downloadY2mateBuffer,
} from "../../scrape/y2mate.js";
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

function ytSearchHtml() {
  const payload = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      videoRenderer: {
                        videoId: "QqJ-Vp8mvbk",
                        title: { runs: [{ text: "TULUS - Monokrom (Official Music Video)" }] },
                        ownerText: { runs: [{ text: "Tulus" }] },
                        lengthText: { simpleText: "3:39" },
                        viewCountText: { simpleText: "167M views" },
                        thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/QqJ-Vp8mvbk/hqdefault.jpg" }] },
                      },
                    },
                    {
                      // duplicate should be skipped
                      videoRenderer: {
                        videoId: "QqJ-Vp8mvbk",
                        title: { runs: [{ text: "Dup" }] },
                      },
                    },
                    {
                      videoRenderer: {
                        videoId: "ma4sO59mcC4",
                        title: { runs: [{ text: "TULUS - Monokrom (Lyric Video)" }] },
                        ownerText: { runs: [{ text: "Tulus" }] },
                        lengthText: { simpleText: "3:48" },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  };
  return `<html><script>var ytInitialData = ${JSON.stringify(payload)};</script></html>`;
}

function sbsHomeHtml() {
  return `<html><script id="uiData" type="application/json">${JSON.stringify({ page_token: "TOK_SBS" })}</script></html>`;
}

function sbsInfoResponse() {
  return new Response(
    JSON.stringify({
      title: "TULUS - Monokrom",
      uploader: "Tulus",
      duration: 219,
      thumbnail: "https://i.ytimg.com/vi/QqJ-Vp8mvbk/hqdefault.jpg",
      token: "INFO_TOK",
      formats: [
        { id: "mp3:192:251", ext: "mp3", type: "audio_only", abr: 192, note: "MP3 192 kbps" },
        { id: "mp3:128:251", ext: "mp3", type: "audio_only", abr: 128, note: "MP3 128 kbps" },
        { id: "merge:136+140", ext: "mp4", type: "video+audio", height: 720, note: "720p HD" },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function gsHomeHtml() {
  return `<html><script>var token={"signature":"SIG123","expires":1999999999};</script><script src="/js/123/y2mate.js"></script></html>`;
}

function gsClientJs() {
  return `var endpoint=atob("${btoa("etacloud.org")}");e.open("GET",atob("${btoa("https://worker.example/?m=i")}")+"&v="+ytV);`;
}

test("y2mate URL helpers parse watch, youtu.be, shorts, music URLs, and 11-char IDs", () => {
  assert.equal(isYoutubeUrl("https://www.youtube.com/watch?v=QqJ-Vp8mvbk"), true);
  assert.equal(isYoutubeUrl("https://youtu.be/QqJ-Vp8mvbk?si=abc"), true);
  assert.equal(isYoutubeUrl("https://youtube.com/shorts/QqJ-Vp8mvbk"), true);
  assert.equal(isYoutubeUrl("https://music.youtube.com/watch?v=QqJ-Vp8mvbk"), true);
  assert.equal(isYoutubeUrl("https://example.com/watch?v=QqJ-Vp8mvbk"), false);
  assert.equal(isYoutubeUrl("monokrom tulus"), false);

  assert.equal(extractVideoId("https://youtu.be/QqJ-Vp8mvbk"), "QqJ-Vp8mvbk");
  assert.equal(extractVideoId("https://music.youtube.com/watch?v=QqJ-Vp8mvbk"), "QqJ-Vp8mvbk");
  assert.equal(extractVideoId("QqJ-Vp8mvbk"), "QqJ-Vp8mvbk");
  assert.equal(extractVideoId("not a video"), null);
});

test("searchYoutube parses ytInitialData and deduplicates results", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.ok(String(url).startsWith("https://www.youtube.com/results?search_query="));
    return new Response(ytSearchHtml(), { status: 200 });
  };
  try {
    const res = await searchYoutube("monokrom tulus", { limit: 5 });
    assert.equal(res.count, 2);
    assert.equal(res.results[0].videoId, "QqJ-Vp8mvbk");
    assert.equal(res.results[0].author, "Tulus");
    assert.equal(res.results[1].videoId, "ma4sO59mcC4");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("scrapeY2mate resolves query via sbs, supports gs redirect+poll+worker, and auto-fallbacks sbs -> gs", async () => {
  const origFetch = globalThis.fetch;
  let failSbs = false;
  let failEta = false;
  let pollCount = 0;

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s.startsWith("https://www.youtube.com/results?")) return new Response(ytSearchHtml(), { status: 200 });
    if (s === "https://y2mate.sbs/") {
      if (failSbs) return new Response("down", { status: 503 });
      return new Response(sbsHomeHtml(), { status: 200, headers: { "set-cookie": "sid=abc; Path=/" } });
    }
    if (s === "https://y2mate.sbs/api/info") {
      assert.equal(init.headers["X-Y2mate-Page"], "TOK_SBS");
      return sbsInfoResponse();
    }
    if (s === "https://y2mate.sbs/api/download") {
      const body = JSON.parse(init.body);
      const ext = body.format_id.startsWith("mp3") ? "mp3" : "mp4";
      return new Response(
        JSON.stringify({
          download_url: `/api/stream?fmt=${ext}`,
          filename: `Monokrom.${ext}`,
          title: "TULUS - Monokrom",
          ext,
          delivery: "proxy",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s === "https://y2mate.gs/") {
      const r = new Response(gsHomeHtml(), { status: 200 });
      Object.defineProperty(r, "url", { value: "https://y2-mate.sc/" });
      return r;
    }
    if (s === "https://y2-mate.sc/js/123/y2mate.js") {
      return new Response(gsClientJs(), { status: 200 });
    }
    if (s.startsWith("https://eta.etacloud.org/api/v1/init")) {
      assert.equal(init.headers["X-Init-Token"], "SIG123,1999999999");
      if (failEta) return new Response("<html>403</html>", { status: 403 });
      return new Response(
        JSON.stringify({ convertURL: "https://conv1.etacloud.org/convert?sig=1", error: 0 }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s.startsWith("https://conv1.etacloud.org/convert")) {
      return new Response(
        JSON.stringify({
          redirect: 1,
          redirectURL: "https://conv2.etacloud.org/convert?sig=2",
          error: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s.startsWith("https://conv2.etacloud.org/convert")) {
      return new Response(
        JSON.stringify({
          title: "GS Title",
          progressURL: "https://conv2.etacloud.org/progress?id=9",
          downloadURL: "https://dl.etacloud.org/file?id=9",
          error: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s.startsWith("https://conv2.etacloud.org/progress")) {
      pollCount++;
      return new Response(
        JSON.stringify({ title: "GS Title", progress: pollCount >= 2 ? 3 : 1, error: 0 }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s.startsWith("https://worker.example/?m=i")) {
      return new Response(
        JSON.stringify({
          status: "download",
          title: "Worker Title",
          downloadURL: "https://dl.worker.example/get?id=1",
          error: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  try {
    // 1. sbs query auto-resolution (MP3)
    const sbsMp3 = await scrapeY2mate("monokrom tulus", { type: "mp3" });
    assert.equal(sbsMp3.provider, "sbs");
    assert.equal(sbsMp3.selectedFormat.id, "mp3:192:251");
    assert.equal(sbsMp3.download.url, "https://y2mate.sbs/api/stream?fmt=mp3");

    // 2. Direct y2mate.gs redirect + progress polling
    pollCount = 0;
    const gsRes = await scrapeY2mateGs("https://youtu.be/QqJ-Vp8mvbk", {
      type: "mp3",
      pollIntervalMs: 1,
    });
    assert.equal(gsRes.provider, "gs");
    assert.equal(gsRes.title, "GS Title");
    assert.ok(gsRes.download.url.includes("https://dl.etacloud.org/file?id=9"));
    assert.ok(gsRes.download.url.includes("r=y2-mate.sc"));

    // 3. y2mate.gs worker fallback when eta returns 403
    failEta = true;
    const gsWorker = await scrapeY2mateGs("QqJ-Vp8mvbk", { type: "mp3", pollIntervalMs: 1 });
    assert.equal(gsWorker.title, "Worker Title");
    assert.ok(gsWorker.download.url.includes("https://dl.worker.example/get?id=1"));

    // 4. Auto fallback sbs -> gs
    failSbs = true;
    failEta = false;
    pollCount = 2;
    const autoFb = await scrapeY2mate("https://youtu.be/QqJ-Vp8mvbk", { type: "mp3" });
    assert.equal(autoFb.provider, "gs");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("downloadY2mateBuffer fetches bytes and enforces maxBytes", async () => {
  const origFetch = globalThis.fetch;
  const mockAudio = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  globalThis.fetch = async () =>
    new Response(mockAudio, { status: 200, headers: { "content-length": String(mockAudio.length) } });
  try {
    const ok = await downloadY2mateBuffer(
      {
        videoId: "QqJ-Vp8mvbk",
        title: "Monokrom",
        download: { url: "https://cdn.example/a.mp3", ext: "mp3", filename: "Monokrom.mp3" },
      },
      { maxBytes: 20 }
    );
    assert.equal(ok.mimetype, "audio/mpeg");
    assert.equal(ok.bytes, mockAudio.length);
    assert.equal(Buffer.compare(ok.buffer, mockAudio), 0);

    await assert.rejects(
      () =>
        downloadY2mateBuffer(
          {
            videoId: "QqJ-Vp8mvbk",
            title: "Monokrom",
            download: { url: "https://cdn.example/a.mp3", ext: "mp3" },
          },
          { maxBytes: 3 }
        ),
      /maxBytes/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("! y2mate supports search, auto-send mp3/mp4/gs, {send:false}, and error reaction", async () => {
  const origFetch = globalThis.fetch;
  const mockBytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 0xaa, 0xbb]);

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s.startsWith("https://www.youtube.com/results?")) return new Response(ytSearchHtml(), { status: 200 });
    if (s === "https://y2mate.sbs/") return new Response(sbsHomeHtml(), { status: 200 });
    if (s === "https://y2mate.sbs/api/info") return sbsInfoResponse();
    if (s === "https://y2mate.sbs/api/download") {
      const body = JSON.parse(init.body);
      const ext = body.format_id.startsWith("mp3") ? "mp3" : "mp4";
      return new Response(
        JSON.stringify({ download_url: `/api/stream?fmt=${ext}`, filename: `Song.${ext}`, ext }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s.startsWith("https://y2mate.sbs/api/stream")) {
      return new Response(mockBytes, { status: 200, headers: { "content-length": String(mockBytes.length) } });
    }
    if (s === "https://y2mate.gs/") {
      const r = new Response(gsHomeHtml(), { status: 200 });
      Object.defineProperty(r, "url", { value: "https://y2-mate.sc/" });
      return r;
    }
    if (s === "https://y2-mate.sc/js/123/y2mate.js") return new Response(gsClientJs(), { status: 200 });
    if (s.startsWith("https://eta.etacloud.org/api/v1/init")) {
      return new Response("<html>403</html>", { status: 403 });
    }
    if (s.startsWith("https://worker.example/?m=i")) {
      if (s.includes("BADID000000")) {
        return new Response(JSON.stringify({ error: 10 }), { status: 403 });
      }
      return new Response(
        JSON.stringify({
          status: "download",
          title: "GS Song",
          downloadURL: "https://dl.worker.example/get?id=1",
          error: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (s.startsWith("https://dl.worker.example/get")) {
      return new Response(mockBytes, { status: 200, headers: { "content-length": String(mockBytes.length) } });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  try {
    assert.equal(globalThis.y2mate, y2mate);

    // 1. Search query prints JSON results
    const s1 = makeSock();
    const f1 = makeFrame("!", 'y2mate("monokrom tulus")', s1);
    assert.equal(typeof evalContext(f1).y2mate, "function");
    await sysCmd(f1);
    assert.ok((s1.sent[0]?.content?.text || "").includes("QqJ-Vp8mvbk"));
    assert.ok(!s1.sent.some((x) => x.content?.audio));

    // 2. y2mate.mp3(query) sends WA audio without text spam
    const s2 = makeSock();
    await sysCmd(makeFrame("!", 'y2mate.mp3("monokrom tulus")', s2));
    const a2 = s2.sent.find((x) => x.content?.audio);
    assert.ok(a2);
    assert.equal(a2.content.mimetype, "audio/mpeg");
    assert.equal(a2.content.ptt, false);
    assert.equal(a2.content.fileName, "Song.mp3");
    assert.ok(s2.sent.some((x) => x.content?.react?.text === "⏳"));
    assert.ok(s2.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!s2.sent.some((x) => x.content?.text));

    // 3. y2mate.mp3(url) sends WA audio
    const s3 = makeSock();
    await sysCmd(makeFrame("!", 'y2mate.mp3("https://youtu.be/QqJ-Vp8mvbk")', s3));
    assert.ok(s3.sent.some((x) => x.content?.audio));
    assert.ok(!s3.sent.some((x) => x.content?.text));

    // 4. y2mate.mp4(url) sends WA video
    const s4 = makeSock();
    await sysCmd(makeFrame("!", 'y2mate.mp4("https://youtu.be/QqJ-Vp8mvbk")', s4));
    assert.ok(s4.sent.some((x) => x.content?.video));
    assert.ok(!s4.sent.some((x) => x.content?.text));

    // 5. y2mate.gs(url, "mp3") forces gs provider and sends audio
    const s5 = makeSock();
    await sysCmd(makeFrame("!", 'y2mate.gs("https://youtu.be/QqJ-Vp8mvbk", "mp3")', s5));
    const a5 = s5.sent.find((x) => x.content?.audio);
    assert.ok(a5);
    assert.equal(a5.content.fileName, "GS Song.mp3");
    assert.ok(!s5.sent.some((x) => x.content?.text));

    // 6. y2mate.mp3(url, { send: false }) prints JSON metadata only
    const s6 = makeSock();
    await sysCmd(makeFrame("!", 'y2mate.mp3("https://youtu.be/QqJ-Vp8mvbk", { send: false })', s6));
    assert.ok(!s6.sent.some((x) => x.content?.audio));
    assert.ok((s6.sent[0]?.content?.text || "").includes("https://y2mate.sbs/api/stream"));

    // 7. Error reacts ❌ and outputs error text
    const s7 = makeSock();
    await sysCmd(makeFrame("!", 'y2mate.gs("BADID000000", "mp3")', s7));
    assert.ok(s7.sent.some((x) => x.content?.react?.text === "❌"));
    assert.ok(s7.sent.some((x) => /y2mate\.gs/i.test(x.content?.text || "")));
  } finally {
    globalThis.fetch = origFetch;
  }
});
