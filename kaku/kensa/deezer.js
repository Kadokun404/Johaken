import test from "node:test";
import assert from "node:assert/strict";
import deezerCmd from "#waza/baitai/deezer.js";
import { scrapeDeezer, isDeezerUrl, formatDuration } from "#hashi/deezer.js";
import { createFrame } from "#tsushin/waku.js";

function mockTrack(overrides = {}) {
  return {
    id: 3135556,
    title: "Harder, Better, Faster, Stronger",
    title_short: "Harder, Better, Faster, Stronger",
    duration: 226,
    rank: 810329,
    explicit_lyrics: false,
    isrc: "GBDUW0000059",
    bpm: 123,
    release_date: "2001-03-12",
    link: "https://www.deezer.com/track/3135556",
    preview: "https://cdnt-preview.dzcdn.net/api/1/1/mock.mp3",
    artist: {
      id: 27,
      name: "Daft Punk",
      link: "https://www.deezer.com/artist/27",
      picture_xl: "https://cdn-images.dzcdn.net/images/artist/mock.jpg"
    },
    album: {
      id: 302127,
      title: "Discovery",
      link: "https://www.deezer.com/album/302127",
      cover_xl: "https://cdn-images.dzcdn.net/images/cover/mock.jpg",
      release_date: "2001-03-12"
    },
    ...overrides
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

async function runCmd(args) {
  const sock = makeSock();
  const frame = createFrame({
    rawMessage: {
      key: { id: `REQ-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `.dz ${args.join(" ")}` }
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "dz";
  frame.args = args;
  frame.argText = args.join(" ");
  await deezerCmd(frame);
  return sock;
}

test("deezer helpers validate URLs and format durations", () => {
  assert.equal(isDeezerUrl("https://www.deezer.com/en/track/3135556"), true);
  assert.equal(isDeezerUrl("https://dzr.page.link/abc123"), true);
  assert.equal(isDeezerUrl("https://example.com/track/1"), false);
  assert.equal(formatDuration(226), "03:46");
});

test("scrapeDeezer resolves track URL, album URL, and search query", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/track/3135556")) return Response.json(mockTrack());
    if (s.includes("/album/302127")) {
      return Response.json({
        id: 302127,
        title: "Discovery",
        nb_tracks: 1,
        release_date: "2001-03-07",
        link: "https://www.deezer.com/album/302127",
        cover_xl: "https://cdn-images.dzcdn.net/images/cover/mock.jpg",
        artist: { id: 27, name: "Daft Punk", link: "https://www.deezer.com/artist/27" },
        tracks: { data: [mockTrack()] }
      });
    }
    if (s.includes("/search/track")) {
      return Response.json({ total: 1, data: [mockTrack()] });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };
  try {
    const tr = await scrapeDeezer("https://www.deezer.com/track/3135556");
    assert.equal(tr.type, "track");
    assert.equal(tr.title, "Harder, Better, Faster, Stronger");
    assert.equal(tr.isrc, "GBDUW0000059");

    const al = await scrapeDeezer("https://www.deezer.com/en/album/302127");
    assert.equal(al.type, "album");
    assert.equal(al.tracks.length, 1);

    const sr = await scrapeDeezer("daft punk");
    assert.equal(sr.results.length, 1);
    assert.equal(sr.results[0].artist.name, "Daft Punk");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("deezer plugin renders SheetBuilder with Copy 30s MP3 button and sends audio on -dl", async () => {
  const origFetch = globalThis.fetch;
  const mp3Bytes = Buffer.from("ID3-mock-preview");
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/track/3135556")) return Response.json(mockTrack());
    if (s === "https://cdnt-preview.dzcdn.net/api/1/1/mock.mp3") {
      return new Response(mp3Bytes, { status: 200, headers: { "content-type": "audio/mpeg" } });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };
  try {
    assert.deepEqual(deezerCmd.meta.cmd, ["deezer", "dz"]);
    const s1 = await runCmd(["https://www.deezer.com/track/3135556"]);
    const relay = s1.sent.find((x) => x.kind === "relay" && x.message?.interactiveMessage);
    assert.ok(relay);
    const copy = (relay.message.interactiveMessage.nativeFlowMessage?.buttons || []).find(
      (b) => b.name === "cta_copy"
    );
    assert.equal(
      JSON.parse(copy.buttonParamsJson).copy_code,
      "https://cdnt-preview.dzcdn.net/api/1/1/mock.mp3"
    );

    const s2 = await runCmd(["https://www.deezer.com/track/3135556", "-dl"]);
    const audioMsg = s2.sent.find((x) => x.kind === "send" && x.content?.audio);
    assert.ok(audioMsg);
    assert.equal(Buffer.compare(audioMsg.content.audio, mp3Bytes), 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});
