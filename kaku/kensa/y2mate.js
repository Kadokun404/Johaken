import test from "node:test";
import assert from "node:assert/strict";
import y2mateCmd from "#waza/baitai/y2mate.js";
import { scrapeY2mate, isYoutubeUrl } from "#hashi/y2mate.js";
import { createFrame } from "#tsushin/waku.js";

function mockPageHtml() {
  const uiData = { page_token: "1798184496.mocktoken" };
  return `<!doctype html><html><script id="uiData" type="application/json">${JSON.stringify(uiData)}</script></html>`;
}

function mockInfoJson() {
  return {
    title: "Sample YouTube Video",
    uploader: "SampleChannel",
    duration: 19,
    thumbnail: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
    token: "mock-video-token",
    expires_in: 3600,
    recommended_id: "merge:137+140",
    formats: [
      { id: "merge:137+140", ext: "mp4", type: "video+audio", height: 1080, width: 1920, filesize: 5000000, note: "MP4 1080p", mode: "merge" },
      { id: "merge:136+140", ext: "mp4", type: "video+audio", height: 720, width: 1280, filesize: 2500000, note: "MP4 720p", mode: "merge" },
      { id: "mp3:192:140", ext: "mp3", type: "audio_only", abr: 192, filesize: 456000, note: "MP3 192 kbps", mode: "mp3" }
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

async function runCmd(args) {
  const sock = makeSock();
  const frame = createFrame({
    rawMessage: {
      key: { id: `REQ-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `.y2mate ${args.join(" ")}` }
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "y2mate";
  frame.args = args;
  frame.argText = args.join(" ");
  await y2mateCmd(frame);
  return sock;
}

test("y2mate validates YouTube URLs", () => {
  assert.equal(isYoutubeUrl("https://www.youtube.com/watch?v=jNQXAC9IVRw"), true);
  assert.equal(isYoutubeUrl("https://youtu.be/jNQXAC9IVRw"), true);
  assert.equal(isYoutubeUrl("https://example.com/watch?v=123"), false);
});

test("scrapeY2mate parses uiData token, fetches /api/info, and resolves /api/download stream URL", async () => {
  const origFetch = globalThis.fetch;
  const seenTokens = [];
  const seenFormats = [];

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://y2mate.sbs/") return new Response(mockPageHtml(), { status: 200 });
    if (s === "https://y2mate.sbs/api/info") {
      seenTokens.push(new Headers(init.headers).get("x-y2mate-page"));
      return Response.json(mockInfoJson());
    }
    if (s === "https://y2mate.sbs/api/download") {
      const body = JSON.parse(init.body);
      seenFormats.push(body.format_id);
      return Response.json({
        download_url: `/api/stream?token=dlTok&format_id=${encodeURIComponent(body.format_id)}`,
        filename: body.format_id.startsWith("mp3") ? "sample.mp3" : "sample.mp4",
        ext: body.format_id.startsWith("mp3") ? "mp3" : "mp4"
      });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    const mp4 = await scrapeY2mate("https://www.youtube.com/watch?v=jNQXAC9IVRw", {
      type: "mp4",
      quality: "1080p"
    });
    assert.deepEqual(seenTokens, ["1798184496.mocktoken"]);
    assert.equal(mp4.selectedFormat.id, "merge:137+140");
    assert.equal(
      mp4.download.url,
      "https://y2mate.sbs/api/stream?token=dlTok&format_id=merge%3A137%2B140"
    );

    const mp3 = await scrapeY2mate("https://youtu.be/jNQXAC9IVRw", { type: "mp3", quality: "192" });
    assert.equal(mp3.selectedFormat.id, "mp3:192:140");
    assert.deepEqual(seenFormats, ["merge:137+140", "mp3:192:140"]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("y2mate plugin sends SheetBuilder with Copy URL button and sends audio on mp3 -dl", async () => {
  const origFetch = globalThis.fetch;
  const mp3Bytes = Buffer.from("ID3-y2mate-mp3");

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://y2mate.sbs/") return new Response(mockPageHtml(), { status: 200 });
    if (s === "https://y2mate.sbs/api/info") return Response.json(mockInfoJson());
    if (s === "https://y2mate.sbs/api/download") {
      const body = JSON.parse(init.body);
      return Response.json({
        download_url: `/api/stream?token=dlTok&format_id=${encodeURIComponent(body.format_id)}`,
        filename: body.format_id.startsWith("mp3") ? "sample.mp3" : "sample.mp4",
        ext: body.format_id.startsWith("mp3") ? "mp3" : "mp4"
      });
    }
    if (s.startsWith("https://y2mate.sbs/api/stream")) {
      return new Response(mp3Bytes, { status: 200, headers: { "content-type": "audio/mpeg" } });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    assert.deepEqual(y2mateCmd.meta.cmd, ["y2mate", "ym", "ytdl"]);
    const s1 = await runCmd(["https://www.youtube.com/watch?v=jNQXAC9IVRw"]);
    const relay = s1.sent.find((x) => x.kind === "relay" && x.message?.interactiveMessage);
    assert.ok(relay);
    const copy = (relay.message.interactiveMessage.nativeFlowMessage?.buttons || []).find(
      (b) => b.name === "cta_copy"
    );
    assert.equal(
      JSON.parse(copy.buttonParamsJson).copy_code,
      "https://y2mate.sbs/api/stream?token=dlTok&format_id=merge%3A137%2B140"
    );

    const s2 = await runCmd(["https://www.youtube.com/watch?v=jNQXAC9IVRw", "mp3", "-dl"]);
    const audioMsg = s2.sent.find((x) => x.kind === "send" && x.content?.audio);
    assert.ok(audioMsg);
    assert.equal(Buffer.compare(audioMsg.content.audio, mp3Bytes), 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});
