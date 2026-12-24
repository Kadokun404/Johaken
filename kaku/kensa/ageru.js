import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import tourlCmd from "#waza/baitai/ageru.js";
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

test("tourl uploads image via qu.ax and returns Copy URL + Open buttons", async () => {
  const origFetch = globalThis.fetch;
  const png = await sharp({
    create: { width: 8, height: 8, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } }
  })
    .png()
    .toBuffer();

  globalThis.fetch = async (url) => {
    assert.match(String(url), /qu\.ax\/upload\.php/);
    return Response.json({ files: [{ url: "https://qu.ax/AbCdE.png" }] });
  };

  try {
    const sock = await runTourl({ quotedMsg: { imageMessage: {} }, buffer: png });
    const card = sock.relayed.at(-1)?.message?.interactiveMessage;
    assert.equal(card?.header?.title, "ToURL");
    assert.equal(card?.body?.text, "https://qu.ax/AbCdE.png");
    assert.match(card?.footer?.text || "", /qu\.ax/);
    assert.deepEqual(getButton(sock, "cta_copy"), {
      display_text: "Copy URL",
      copy_code: "https://qu.ax/AbCdE.png"
    });
    assert.deepEqual(getButton(sock, "cta_url"), {
      display_text: "Open",
      url: "https://qu.ax/AbCdE.png",
      merchant_url: "https://qu.ax/AbCdE.png"
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("tourl falls back from qu.ax and pomf2 to tmpfiles /dl/ URL for .js files", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url) => {
    const s = String(url);
    calls.push(s);
    if (s.includes("qu.ax")) {
      return Response.json({ success: false, errors: [{ message: "file type is not allowed: .js" }] }, { status: 400 });
    }
    if (s.includes("pomf2.lain.la")) {
      return Response.json({ success: false, description: "File not permitted" }, { status: 500 });
    }
    if (s.includes("tmpfiles.org")) {
      return Response.json({ status: "success", data: { url: "https://tmpfiles.org/12345/demo.js" } });
    }
    throw new Error(`unexpected url: ${s}`);
  };

  try {
    const sock = await runTourl({
      quotedMsg: { documentMessage: { fileName: "demo.js", mimetype: "application/javascript" } },
      buffer: Buffer.from("console.log(1);", "utf8")
    });
    assert.equal(calls.length, 3);
    const card = sock.relayed.at(-1)?.message?.interactiveMessage;
    assert.equal(card?.body?.text, "https://tmpfiles.org/dl/12345/demo.js");
    assert.match(card?.footer?.text || "", /tmpfiles\.org/);
    assert.deepEqual(getButton(sock, "cta_copy"), {
      display_text: "Copy URL",
      copy_code: "https://tmpfiles.org/dl/12345/demo.js"
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("tourl supports explicit host, -t plain, quoted text, and missing input", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("pomf2.lain.la")) {
      return Response.json({ files: [{ url: "https://pomf2.lain.la/f/xyz.jpg" }] });
    }
    return Response.json({ files: [{ url: "https://qu.ax/txt12" }] });
  };

  try {
    const pomfSock = await runTourl({
      quotedMsg: { imageMessage: {} },
      args: ["pomf"],
      buffer: Buffer.from("img-bytes")
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0], /pomf2\.lain\.la/);
    assert.equal(pomfSock.relayed.at(-1)?.message?.interactiveMessage?.body?.text, "https://pomf2.lain.la/f/xyz.jpg");

    const plainSock = await runTourl({
      quotedMsg: { imageMessage: {} },
      args: ["-t"],
      buffer: Buffer.from("img-bytes")
    });
    assert.equal(plainSock.relayed.length, 0);
    assert.equal(plainSock.sent.find((s) => s.content?.text)?.content?.text, "https://qu.ax/txt12");

    const textSock = await runTourl({ quotedMsg: { conversation: "hello world" } });
    assert.match(textSock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /paste\.txt/);
    assert.deepEqual(getButton(textSock, "cta_copy"), {
      display_text: "Copy URL",
      copy_code: "https://qu.ax/txt12"
    });

    const emptySock = await runTourl({});
    assert.equal(emptySock.relayed.at(-1)?.message?.interactiveMessage?.body?.text, "Notice");
  } finally {
    globalThis.fetch = origFetch;
  }
});
