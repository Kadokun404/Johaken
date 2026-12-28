import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import lensCmd from "#waza/baitai/lens.js";
import {
  lensByBuffer,
  lensByUrl,
  visualSearchByBuffer,
  visualSearchByUrl,
  parseYandexVisualSearch,
  searchLens,
  prepareLensImage
} from "#hashi/lens.js";
import { createFrame } from "#tsushin/waku.js";

const MOCK_LENS_URL =
  "https://www.google.com/search?vsrid=mockVsrid&udm=26&gsessionid=mockG&lsessionid=mockL&hl=en";

function escapeAttr(jsonStr) {
  return jsonStr
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function mockYandexUploadJson() {
  return {
    blocks: [
      {
        name: { block: "b-page_type_search-by-image__link" },
        params: {
          cbirId: "123456/mockCbirId",
          originalImageUrl: "https://avatars.mds.yandex.net/get-images-cbir/123456/mockCbirId/orig"
        }
      }
    ]
  };
}

function mockYandexHtml() {
  const state = {
    location: "/images/search/",
    initialState: {
      cbirPreview: {
        cbirId: "123456/mockCbirId",
        shareUrl: "//yandex.com/images/search?rpt=imageview&cbir_id=123456%2FmockCbirId"
      },
      cbirTags: {
        tags: [
          { text: "киберпанк бегущие по краю" },
          { text: "Cyberpunk Edgerunners" },
          { text: "david and lucy moon" }
        ]
      },
      cbirOcr: {
        plainText: "NIGHT CITY"
      },
      cbirSites: {
        sites: Array.from({ length: 6 }, (_, i) => ({
          title: `Match ${i + 1}`,
          description: `Description ${i + 1}`,
          url: `https://example.com/item-${i + 1}?utm_medium=organic&utm_source=yandexsmartcamera`,
          domain: `www.example.com`,
          thumb: { url: `//avatars.mds.yandex.net/thumb-${i + 1}.jpg` },
          originalImage: { url: `https://cdn.example.com/full-${i + 1}.jpg`, width: 1280, height: 720 }
        }))
      }
    }
  };
  return `<!doctype html><html><body><div data-state="${escapeAttr(JSON.stringify(state))}"></div></body></html>`;
}

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async waUploadToServer() {
      return { mediaUrl: "https://mmg.whatsapp.net/mock", directPath: "/mock/thumb.jpg" };
    },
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

test("parseYandexVisualSearch normalizes URLs, strips UTM params, prefers Latin tags, and extracts OCR", () => {
  const parsed = parseYandexVisualSearch(mockYandexHtml(), 5);
  assert.equal(parsed.results.length, 5);
  assert.equal(parsed.results[0].url, "https://example.com/item-1");
  assert.equal(parsed.results[0].thumbnailUrl, "https://avatars.mds.yandex.net/thumb-1.jpg");
  assert.equal(parsed.results[0].domain, "example.com");
  assert.equal(parsed.results[0].width, 1280);
  assert.equal(parsed.results[0].height, 720);
  assert.equal(parsed.yandexUrl, "https://yandex.com/images/search?rpt=imageview&cbir_id=123456%2FmockCbirId");
  assert.deepEqual(parsed.tags, [
    "Cyberpunk Edgerunners",
    "david and lucy moon",
    "киберпанк бегущие по краю"
  ]);
  assert.equal(parsed.ocr, "NIGHT CITY");
});

test("lensByBuffer, lensByUrl, visualSearchByBuffer, visualSearchByUrl, and searchLens work together", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s.startsWith("https://lens.google.com/v3/upload")) {
      assert.equal(init.redirect, "manual");
      return new Response(null, { status: 303, headers: { location: MOCK_LENS_URL } });
    }
    if (s.startsWith("https://lens.google.com/uploadbyurl")) {
      return new Response(null, { status: 303, headers: { location: MOCK_LENS_URL } });
    }
    if (s.startsWith("https://yandex.com/images/search") && s.includes("format=json")) {
      return Response.json(mockYandexUploadJson(), {
        headers: { "set-cookie": "yandexuid=mockuid; Path=/" }
      });
    }
    if (s.startsWith("https://yandex.com/images/search?rpt=imageview")) {
      return new Response(mockYandexHtml(), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    const bRes = await lensByBuffer(Buffer.from([0xff, 0xd8, 0xff]), { width: 120, height: 80 });
    assert.equal(bRes.vsrid, "mockVsrid");

    const uRes = await lensByUrl("https://example.com/photo.jpg");
    assert.equal(uRes.gsessionid, "mockG");

    const vRes = await visualSearchByBuffer(Buffer.from([0xff, 0xd8, 0xff]), { limit: 5 });
    assert.equal(vRes.source, "yandex_visual");
    assert.equal(vRes.cbirId, "123456/mockCbirId");
    assert.equal(vRes.results.length, 5);
    assert.equal(vRes.results[0].domain, "example.com");
    assert.equal(vRes.results[0].url, "https://example.com/item-1");

    const vUrlRes = await visualSearchByUrl("https://example.com/photo.jpg", { limit: 5 });
    assert.equal(vUrlRes.results.length, 5);
    assert.equal(vUrlRes.tags[0], "Cyberpunk Edgerunners");

    const combined = await searchLens(Buffer.from([0xff, 0xd8, 0xff]), { limit: 5 });
    assert.equal(combined.source, "yandex_visual");
    assert.equal(combined.googleLensUrl, MOCK_LENS_URL);
    assert.equal(combined.results.length, 5);
    assert.equal(combined.ocr, "NIGHT CITY");
    assert.equal(combined.tags[0], "Cyberpunk Edgerunners");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("lens plugin sends 5-card carousel with thumbnails, Tags, Copy URL, and Open buttons", async () => {
  const origFetch = globalThis.fetch;
  const thumbJpg = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 30, g: 140, b: 90 } }
  })
    .jpeg()
    .toBuffer();

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith("https://lens.google.com/")) {
      return new Response(null, { status: 303, headers: { location: MOCK_LENS_URL } });
    }
    if (s.startsWith("https://yandex.com/images/search") && s.includes("format=json")) {
      return Response.json(mockYandexUploadJson());
    }
    if (s.startsWith("https://yandex.com/images/search?rpt=imageview")) {
      return new Response(mockYandexHtml(), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }
    if (s.startsWith("https://avatars.mds.yandex.net/thumb-")) {
      return new Response(thumbJpg, { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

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
    const relay = sock.sent.find((x) => x.kind === "relay" && x.message?.interactiveMessage?.carouselMessage);
    assert.ok(relay, "expected carouselMessage relay");
    const cards = relay.message.interactiveMessage.carouselMessage.cards || [];
    assert.equal(cards.length, 5);
    assert.equal(cards[0].header?.hasMediaAttachment, true);
    assert.ok(cards[0].nativeFlowMessage?.buttons?.some((b) => b.name === "cta_copy"));
    assert.ok(cards[0].nativeFlowMessage?.buttons?.some((b) => b.name === "cta_url"));
    const footer = relay.message.interactiveMessage.footer?.text || "";
    assert.match(footer, /mockVsrid/);
    assert.match(footer, /Tags:\s*Cyberpunk Edgerunners/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
