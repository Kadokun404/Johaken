import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import lensCmd from "#waza/baitai/lens.js";
import { lensByBuffer, lensByUrl, prepareLensImage } from "#hashi/lens.js";
import { createFrame } from "#tsushin/waku.js";

const MOCK_LENS_URL =
  "https://www.google.com/search?vsrid=mockVsrid&udm=26&gsessionid=mockG&lsessionid=mockL&hl=en";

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

test("prepareLensImage converts PNG/WebP stickers to JPEG with dimensions", async () => {
  const webp = await sharp({
    create: { width: 120, height: 80, channels: 4, background: { r: 10, g: 120, b: 240, alpha: 1 } }
  })
    .webp()
    .toBuffer();

  const out = await prepareLensImage(webp, "stickerMessage");
  assert.equal(out.mimeType, "image/jpeg");
  assert.equal(out.sourceKind, "sticker");
  assert.equal(out.width, 120);
  assert.equal(out.height, 80);
  assert.ok(out.buffer.length > 0);
});

test("lensByBuffer and lensByUrl parse Google Lens 303 redirects", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    assert.equal(init.redirect, "manual");
    if (s.startsWith("https://lens.google.com/v3/upload")) {
      assert.equal(init.method, "POST");
      assert.ok(init.body instanceof FormData);
      return new Response(null, { status: 303, headers: { location: MOCK_LENS_URL } });
    }
    if (s.startsWith("https://lens.google.com/uploadbyurl")) {
      return new Response(null, { status: 303, headers: { location: MOCK_LENS_URL } });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    const bRes = await lensByBuffer(Buffer.from([0xff, 0xd8, 0xff]), { width: 120, height: 80 });
    assert.equal(bRes.url, MOCK_LENS_URL);
    assert.equal(bRes.vsrid, "mockVsrid");

    const uRes = await lensByUrl("https://example.com/photo.jpg");
    assert.equal(uRes.url, MOCK_LENS_URL);
    assert.equal(uRes.gsessionid, "mockG");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("lens plugin handles replied image, sticker, and URL with Copy & Open buttons", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(null, { status: 303, headers: { location: MOCK_LENS_URL } });

  try {
    assert.deepEqual(lensCmd.meta.cmd, ["lens", "googlelens", "glens"]);
    const webp = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 50, b: 80, alpha: 1 } }
    })
      .webp()
      .toBuffer();

    const sock = makeSock();
    const frame = createFrame({
      rawMessage: {
        key: { id: "LENS-1", remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
        pushName: "Johaken",
        message: {
          extendedTextMessage: {
            text: ".lens",
            contextInfo: {
              stanzaId: "Q-STK-1",
              participant: "6280000000001@s.whatsapp.net",
              quotedMessage: { stickerMessage: { mimetype: "image/webp" } }
            }
          }
        }
      },
      sock,
      runtime: makeRuntime()
    });
    frame.prefix = ".";
    frame.alias = "lens";
    frame.args = [];
    frame.argText = "";
    frame.download = async () => webp;

    await lensCmd(frame);
    const relay = sock.sent.find((x) => x.kind === "relay" && x.message?.interactiveMessage);
    assert.ok(relay, "expected Google Lens interactiveMessage");
    const buttons = relay.message.interactiveMessage.nativeFlowMessage?.buttons || [];
    assert.ok(buttons.some((b) => b.name === "cta_copy" && JSON.parse(b.buttonParamsJson).copy_code === MOCK_LENS_URL));
    assert.ok(buttons.some((b) => b.name === "cta_url" && JSON.parse(b.buttonParamsJson).url === MOCK_LENS_URL));
  } finally {
    globalThis.fetch = origFetch;
  }
});
