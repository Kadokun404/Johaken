import test from "node:test";
import assert from "node:assert/strict";
import hdCmd from "#waza/baitai/hd.js";
import { upscaleImage, detectImageMeta } from "#hashi/iloveimg.js";
import { createFrame } from "#tsushin/waku.js";

function mockPageHtml() {
  const cfg = {
    token: "mock-jwt-token",
    servers: ["api1g"],
    tool: "upscaleimage"
  };
  return `<!doctype html><script>var ilovepdfConfig = ${JSON.stringify(cfg)};\nilovepdfConfig.taskId = 'mock-task-id';</script>`;
}

function makeSock(downloadBuf) {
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
    },
    downloadBuf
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

test("detectImageMeta identifies PNG, WebP, and JPEG headers", () => {
  assert.deepEqual(detectImageMeta(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00])), {
    mimeType: "image/png",
    ext: "png"
  });
  assert.deepEqual(
    detectImageMeta(Buffer.from("RIFF\x00\x00\x00\x00WEBP", "latin1")),
    { mimeType: "image/webp", ext: "webp" }
  );
  assert.deepEqual(detectImageMeta(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), {
    mimeType: "image/jpeg",
    ext: "jpg"
  });
});

test("upscaleImage runs full iloveimg session -> upload -> gensp -> upscale flow", async () => {
  const origFetch = globalThis.fetch;
  const inputBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const outputBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6]);
  const calls = [];

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    calls.push(s);
    if (s === "https://www.iloveimg.com/upscale-image") {
      return new Response(mockPageHtml(), {
        status: 200,
        headers: { "set-cookie": "sess=abc; Path=/" }
      });
    }
    if (s === "https://api1g.iloveimg.com/v1/upload") {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer mock-jwt-token");
      return Response.json({ server_filename: "srv-123.jpg" });
    }
    if (s.startsWith("https://www.iloveimg.com/b/gensp/upscaleimage")) {
      assert.match(new Headers(init.headers).get("cookie") || "", /sess=abc/);
      return Response.json({ payload: "sp-xyz", exp: 1999999999, remaining: 2 });
    }
    if (s === "https://api1g.iloveimg.com/v1/upscale") {
      assert.equal(init.body.get("scale"), "4");
      assert.equal(init.body.get("server_filename"), "srv-123.jpg");
      assert.equal(init.body.get("sp"), "sp-xyz");
      return new Response(outputBytes, {
        status: 200,
        headers: { "content-type": "image/jpeg" }
      });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    const res = await upscaleImage(inputBytes, { scale: 4 });
    assert.equal(res.scale, 4);
    assert.equal(res.contentType, "image/jpeg");
    assert.equal(res.remaining, 2);
    assert.equal(Buffer.compare(Buffer.from(res.data), outputBytes), 0);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("upscaleImage reports quota exhaustion cleanly", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.iloveimg.com/upscale-image") {
      return new Response(mockPageHtml(), { status: 200 });
    }
    if (s === "https://api1g.iloveimg.com/v1/upload") {
      return Response.json({ server_filename: "srv-123.jpg" });
    }
    if (s.startsWith("https://www.iloveimg.com/b/gensp/upscaleimage")) {
      return Response.json({ code: "free-premium-exhausted" }, { status: 403 });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    await assert.rejects(() => upscaleImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), /quota exhausted/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("hd plugin upscales replied image and sends image response", async () => {
  const origFetch = globalThis.fetch;
  const inputBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  const outputBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 3, 4, 5]);

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.iloveimg.com/upscale-image") {
      return new Response(mockPageHtml(), { status: 200 });
    }
    if (s === "https://api1g.iloveimg.com/v1/upload") {
      return Response.json({ server_filename: "srv-123.jpg" });
    }
    if (s.startsWith("https://www.iloveimg.com/b/gensp/upscaleimage")) {
      return Response.json({ payload: "sp-abc", remaining: 1 });
    }
    if (s === "https://api1g.iloveimg.com/v1/upscale") {
      return new Response(outputBytes, {
        status: 200,
        headers: { "content-type": "image/jpeg" }
      });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    assert.deepEqual(hdCmd.meta.cmd, ["hd", "upscale", "remini"]);
    const sock = makeSock(inputBytes);
    const frame = createFrame({
      rawMessage: {
        key: { id: "HD-1", remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
        pushName: "Johaken",
        message: {
          imageMessage: { mimetype: "image/jpeg", caption: ".hd 4" }
        }
      },
      sock,
      runtime: makeRuntime()
    });
    frame.prefix = ".";
    frame.alias = "hd";
    frame.args = ["4"];
    frame.argText = "4";
    frame.download = async () => inputBytes;

    await hdCmd(frame);
    const imgMsg = sock.sent.find((x) => x.kind === "send" && x.content?.image);
    assert.ok(imgMsg, "expected upscaled image message");
    assert.equal(Buffer.compare(imgMsg.content.image, outputBytes), 0);
    assert.match(imgMsg.content.caption || "", /4x/);
    assert.match(imgMsg.content.caption || "", /iLoveIMG/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
