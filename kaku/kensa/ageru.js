import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import tourlCmd, { clearUploadCache } from "#waza/baitai/ageru.js";
import { createFrame } from "#tsushin/waku.js";

const OWNER_JID = "6280000000001@s.whatsapp.net";

function makeSock() {
  const sent = [];
  const relayed = [];
  return {
    sent,
    relayed,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      sent.push({ jid, content, opts });
      return { key: { id: `U-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      relayed.push({ jid, message, opts });
      return { key: { id: `R-${relayed.length}`, remoteJid: jid, fromMe: true } };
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

async function runTourl({ quotedMsg = null, args = [], buffer = null }) {
  const sock = makeSock();
  const message = quotedMsg
    ? {
        extendedTextMessage: {
          text: [".tourl", ...args].join(" "),
          contextInfo: {
            stanzaId: "Q-URL",
            participant: OWNER_JID,
            quotedMessage: quotedMsg
          }
        }
      }
    : { conversation: [".tourl", ...args].join(" ") };

  const frame = createFrame({
    rawMessage: {
      key: { id: `T-${Date.now()}-${Math.random()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "tourl";
  frame.args = args;
  frame.argText = args.join(" ");
  if (buffer !== null) frame.download = async () => buffer;
  await tourlCmd(frame);
  return sock;
}

function getButton(sock, name) {
  const buttons = sock.relayed.at(-1)?.message?.interactiveMessage?.nativeFlowMessage?.buttons || [];
  const btn = buttons.find((b) => b.name === name);
  return btn ? JSON.parse(btn.buttonParamsJson) : null;
}

test("tourl uploads to cloud.kadokun.tech, returns Copy URL + Open buttons, and caches identical buffers", async () => {
  clearUploadCache();
  const origFetch = globalThis.fetch;
  const calls = [];
  const png = await sharp({
    create: { width: 8, height: 8, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } }
  })
    .png()
    .toBuffer();

  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers, body: init.body });
    assert.equal(String(url), "https://cloud.kadokun.tech/api/upload");
    assert.equal(init.headers["x-filename"], "image.png");
    assert.equal(init.headers["x-expire"], "0");
    assert.equal(init.headers["Content-Type"], "image/png");
    return Response.json({
      url: "https://cloud.kadokun.tech/f/AbCdE.png",
      key: "AbCdE.png",
      storage: "vps"
    });
  };

  try {
    const sock1 = await runTourl({ quotedMsg: { imageMessage: {} }, buffer: png });
    assert.equal(calls.length, 1);
    const card1 = sock1.relayed.at(-1)?.message?.interactiveMessage;
    assert.equal(card1?.header?.title, "ToURL");
    assert.equal(card1?.body?.text, "https://cloud.kadokun.tech/f/AbCdE.png");
    assert.match(card1?.footer?.text || "", /cloud\.kadokun\.tech \(Permanent\)/);
    assert.deepEqual(getButton(sock1, "cta_copy"), {
      display_text: "Copy URL",
      copy_code: "https://cloud.kadokun.tech/f/AbCdE.png"
    });
    assert.deepEqual(getButton(sock1, "cta_url"), {
      display_text: "Open",
      url: "https://cloud.kadokun.tech/f/AbCdE.png",
      merchant_url: "https://cloud.kadokun.tech/f/AbCdE.png"
    });

    // Identical buffer hits SHA-256 cache without calling fetch again
    const sock2 = await runTourl({ quotedMsg: { imageMessage: {} }, buffer: png });
    assert.equal(calls.length, 1);
    const card2 = sock2.relayed.at(-1)?.message?.interactiveMessage;
    assert.equal(card2?.body?.text, "https://cloud.kadokun.tech/f/AbCdE.png");
    assert.match(card2?.footer?.text || "", /cached/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("tourl supports expiry flags, -t plain, quoted text, and missing input", async () => {
  clearUploadCache();
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers });
    return Response.json({ url: "https://cloud.kadokun.tech/f/demo123" });
  };

  try {
    const expSock = await runTourl({
      quotedMsg: { documentMessage: { fileName: "demo.js", mimetype: "application/javascript" } },
      args: ["1h"],
      buffer: Buffer.from("console.log(1);", "utf8")
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers["x-filename"], "demo.js");
    assert.equal(calls[0].headers["x-expire"], "3600");
    assert.match(expSock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /1h/);

    const plainSock = await runTourl({
      quotedMsg: { imageMessage: {} },
      args: ["-t"],
      buffer: Buffer.from("img-bytes-unique")
    });
    assert.equal(plainSock.relayed.length, 0);
    assert.equal(plainSock.sent.find((s) => s.content?.text)?.content?.text, "https://cloud.kadokun.tech/f/demo123");

    const textSock = await runTourl({ quotedMsg: { conversation: "hello world" } });
    assert.match(textSock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /paste\.txt/);
    assert.deepEqual(getButton(textSock, "cta_copy"), {
      display_text: "Copy URL",
      copy_code: "https://cloud.kadokun.tech/f/demo123"
    });

    const emptySock = await runTourl({});
    assert.equal(emptySock.relayed.at(-1)?.message?.interactiveMessage?.body?.text, "Notice");
  } finally {
    globalThis.fetch = origFetch;
  }
});
