import test from "node:test";
import assert from "node:assert/strict";
import xhCmd from "#waza/baitai/xhamster.js";
import {
  scrapeVideo,
  searchVideos,
  pickStreams,
  isXhamsterUrl,
  formatDuration
} from "#hashi/xhamster.js";
import { createFrame } from "#tsushin/waku.js";

const XPLAYER_CFG = {
  id: 1,
  key: 1237489019,
  table: "mK5kEwoGMevnTQcqLdYz-jt394J6xy_10hSIPAROBW8lCUrZiHVDp2gNufsbX7aF",
  order: [4, 5, 1, 0, 2, 3]
};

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

function buildVideoHtml() {
  const initials = {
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
      author: { id: 1, name: "DemoCreator", pageURL: "https://xhamster.com/users/demo" }
    },
    xplayerSettings: {
      sources: {
        standard: {
          h264: [
            {
              url: encryptToken("https://placeholder.xhcdn.com/test/720p.h264.mp4.m3u8"),
              fallback: encryptToken("https://placeholder.xhcdn.com/test/720p.h264.mp4"),
              quality: "720p",
              label: "720p"
            },
            {
              url: encryptToken("https://placeholder.xhcdn.com/test/1080p.h264.mp4.m3u8"),
              fallback: encryptToken("https://placeholder.xhcdn.com/test/1080p.h264.mp4.m3u8"),
              quality: "1080p",
              label: "1080p"
            }
          ]
        }
      }
    },
    xplayerRev: encryptToken(
      JSON.stringify({
        "standard.h264.720p.prime": "video-nss",
        "standard.h264.720p.fallback": "video7",
        "standard.h264.1080p.prime": "video-nss",
        "standard.h264.1080p.fallback": "video7"
      })
    ),
    videoTagsComponent: {
      tags: [{ name: "Demo", slug: "demo", url: "https://xhamster.com/tags/demo" }]
    }
  };
  return `<!doctype html><html><script>window.initials = ${JSON.stringify(initials)};</script></html>`;
}

function buildSearchHtml() {
  const initials = {
    page: 1,
    searchResult: {
      videoThumbProps: [
        {
          id: 101,
          title: "Sample Result One",
          pageURL: "https://xhamster.com/videos/sample-one-xhOne",
          duration: 125,
          views: 1000,
          created: 1700000000,
          thumbURL: "https://placeholder.xhcdn.com/thumb/1.jpg",
          trailerURL: "https://placeholder.xhcdn.com/trailer/1.mp4",
          landing: { name: "CreatorOne", link: "https://xhamster.com/users/one" }
        },
        {
          id: 102,
          title: "Sample Result Two",
          pageURL: "https://xhamster.com/videos/sample-two-xhTwo",
          duration: 3665,
          views: 2500,
          created: 1700000100,
          thumbURL: "https://placeholder.xhcdn.com/thumb/2.jpg",
          trailerURL: "https://placeholder.xhcdn.com/trailer/2.mp4",
          landing: null
        }
      ]
    }
  };
  return `<!doctype html><html><script>window.initials = ${JSON.stringify(initials)};</script></html>`;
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
    stores: {
      style: {
        get: () => ({ mode: "footer", thumbnail: false })
      }
    },
    log: { info() {}, warn() {}, error() {} }
  };
}

async function runCmd(args) {
  const sock = makeSock();
  const frame = createFrame({
    rawMessage: {
      key: { id: `REQ-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `.xh ${args.join(" ")}` }
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "xh";
  frame.args = args;
  frame.argText = args.join(" ");
  await xhCmd(frame);
  return sock;
}

test("helpers validate URLs and format durations", () => {
  assert.equal(isXhamsterUrl("https://xhamster.com/videos/sample-demo-xhDemo1"), true);
  assert.equal(isXhamsterUrl("https://example.com/videos/sample"), false);
  assert.equal(formatDuration(185), "03:05");
  assert.equal(formatDuration(3665), "1:01:05");
});

test("scrapeVideo decrypts sources, applies xplayerRev subdomains, and filters 1080p by default", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(buildVideoHtml(), { status: 200 });
  try {
    const data = await scrapeVideo("https://xhamster.com/videos/sample-demo-xhDemo1");
    assert.equal(data.id, 9001);
    assert.equal(data.quality, "1080p");
    assert.equal(data.mp4.length, 0);
    assert.equal(data.m3u8.length, 2);
    assert.equal(data.m3u8[0].url, "https://video-nss.xhcdn.com/test/1080p.h264.mp4.m3u8");
    assert.equal(data.m3u8[1].url, "https://video7.xhcdn.com/test/1080p.h264.mp4.m3u8");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("pickStreams returns 1080p HLS primary while surfacing 720p direct MP4", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(buildVideoHtml(), { status: 200 });
  try {
    const all = await scrapeVideo("https://xhamster.com/videos/sample-demo-xhDemo1", null);
    const picked = pickStreams(all, "1080p");
    assert.equal(picked.selected?.quality, "1080p");
    assert.equal(picked.hls?.quality, "1080p");
    assert.equal(picked.hls?.url, "https://video-nss.xhcdn.com/test/1080p.h264.mp4.m3u8");
    assert.equal(picked.directMp4?.quality, "720p");
    assert.equal(picked.directMp4?.url, "https://video7.xhcdn.com/test/720p.h264.mp4");
    assert.deepEqual(picked.availableQualities, ["1080p", "720p"]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("searchVideos parses window.initials.searchResult.videoThumbProps", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(buildSearchHtml(), { status: 200 });
  try {
    const res = await searchVideos("sample query", 1);
    assert.equal(res.query, "sample query");
    assert.equal(res.page, 1);
    assert.equal(res.results.length, 2);
    assert.equal(res.results[0].url, "https://xhamster.com/videos/sample-one-xhOne");
    assert.deepEqual(res.results[0].author, {
      name: "CreatorOne",
      url: "https://xhamster.com/users/one"
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("xhamster plugin sends SheetBuilder with 1080p HLS, 720p MP4, and Copy buttons in URL mode and lists results in Search mode", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/search/")) return new Response(buildSearchHtml(), { status: 200 });
    return new Response(buildVideoHtml(), { status: 200 });
  };
  try {
    assert.deepEqual(xhCmd.meta.cmd, ["xh", "xhamster"]);
    const sUrl = await runCmd(["https://xhamster.com/videos/sample-demo-xhDemo1"]);
    const relay = sUrl.sent.find((x) => x.kind === "relay" && x.message?.interactiveMessage);
    assert.ok(relay, "expected interactiveMessage relay");
    const im = relay.message.interactiveMessage;
    assert.equal(im.header?.title, "xHamster");
    assert.match(im.footer?.text || "", /https:\/\/video-nss\.xhcdn\.com\/test\/1080p\.h264\.mp4\.m3u8/);
    assert.match(im.footer?.text || "", /https:\/\/video7\.xhcdn\.com\/test\/720p\.h264\.mp4/);
    const copyBtns = (im.nativeFlowMessage?.buttons || []).filter((b) => b.name === "cta_copy");
    assert.equal(copyBtns.length, 2);
    const copyCodes = copyBtns.map((b) => JSON.parse(b.buttonParamsJson).copy_code);
    assert.ok(copyCodes.includes("https://video-nss.xhcdn.com/test/1080p.h264.mp4.m3u8"));
    assert.ok(copyCodes.includes("https://video7.xhcdn.com/test/720p.h264.mp4"));

    const sSearch = await runCmd(["sample", "query"]);
    const searchRelay = sSearch.sent.find((x) => x.kind === "relay" && x.message?.interactiveMessage);
    assert.ok(searchRelay, "expected search reply relay");
    assert.match(searchRelay.message.interactiveMessage.footer?.text || "", /Sample Result One/);
    assert.match(searchRelay.message.interactiveMessage.footer?.text || "", /https:\/\/xhamster\.com\/videos\/sample-one-xhOne/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
