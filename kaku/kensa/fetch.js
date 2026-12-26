import test from "node:test";
import assert from "node:assert/strict";
import fetchCmd from "#waza/baitai/fetch.js";
import { createFrame } from "#tsushin/waku.js";

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `S-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ kind: "send", jid, content, opts, msg });
      return msg;
    }
  };
}

function makeRuntime() {
  return {
    config: {
      botName: "Yuzuken",
      defaultPrefix: ".",
      displayMode: "plain",
      ownerNumbers: new Set(["6280000000001"]),
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
    },
    stores: { style: { get: () => ({ mode: "plain", thumbnail: false }) } },
    log: { info() {}, warn() {}, error() {} }
  };
}

async function runFetch(args, quotedText = "") {
  const sock = makeSock();
  const message = quotedText
    ? {
        extendedTextMessage: {
          text: `.f ${args.join(" ")}`.trim(),
          contextInfo: {
            stanzaId: "Q-1",
            participant: "6280000000001@s.whatsapp.net",
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    : { conversation: `.f ${args.join(" ")}`.trim() };

  const frame = createFrame({
    rawMessage: {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "f";
  frame.args = args;
  frame.argText = args.join(" ");
  await fetchCmd(frame);
  return sock;
}

test("f plugin replies with image for image/*, pretty JSON for JSON, text for text/*, and document for binary", async () => {
  const origFetch = globalThis.fetch;
  const imgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const binBytes = Buffer.from([0x25, 0x50, 0x44, 0x46]);

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://example.com/pic.jpg") {
      return new Response(imgBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    if (s === "https://example.com/data.json") {
      return new Response(JSON.stringify({ ok: true, n: 7 }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    if (s === "https://example.com/file.pdf") {
      return new Response(binBytes, { status: 200, headers: { "content-type": "application/pdf" } });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };

  try {
    assert.deepEqual(fetchCmd.meta.cmd, ["f", "fetch"]);

    const sImg = await runFetch(["https://example.com/pic.jpg"]);
    const imgMsg = sImg.sent.find((x) => x.content?.image);
    assert.ok(imgMsg);
    assert.equal(Buffer.compare(imgMsg.content.image, imgBytes), 0);

    // JSON via quoted reply
    const sJson = await runFetch([], "cek ini https://example.com/data.json");
    const jsonMsg = sJson.sent.find((x) => typeof x.content?.text === "string");
    assert.ok(jsonMsg);
    assert.equal(jsonMsg.content.text, '{\n  "ok": true,\n  "n": 7\n}');

    const sPdf = await runFetch(["https://example.com/file.pdf"]);
    const docMsg = sPdf.sent.find((x) => x.content?.document);
    assert.ok(docMsg);
    assert.equal(docMsg.content.fileName, "file.pdf");
    assert.equal(docMsg.content.mimetype, "application/pdf");
  } finally {
    globalThis.fetch = origFetch;
  }
});
