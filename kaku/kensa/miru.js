import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import catCmd from "#waza/baitai/miru.js";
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
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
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
        get: () => ({
          mode: "footer",
          title: "Yuzuken",
          description: "test",
          url: "https://yuzuken.dev",
          thumbnail: false
        })
      }
    },
    log: { info() {}, warn() {}, error() {} }
  };
}

function runCat({ quotedMsg = null, directMsg = null, args = [], buffer = null }) {
  const sock = makeSock();
  const message =
    directMsg ||
    (quotedMsg
      ? {
          extendedTextMessage: {
            text: [".cat", ...args].join(" "),
            contextInfo: {
              stanzaId: "Q-CAT",
              participant: OWNER_JID,
              quotedMessage: quotedMsg
            }
          }
        }
      : { conversation: [".cat", ...args].join(" ") });

  const frame = createFrame({
    rawMessage: {
      key: { id: `C-${Date.now()}-${Math.random()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "cat";
  frame.args = args;
  frame.argText = args.join(" ");
  if (buffer !== null) {
    frame.download = async () => buffer;
  }
  return catCmd(frame).then(() => sock);
}

function lastCopyButton(sock) {
  const buttons = sock.relayed.at(-1)?.message?.interactiveMessage?.nativeFlowMessage?.buttons || [];
  const btn = buttons.find((b) => b.name === "cta_copy");
  return btn ? JSON.parse(btn.buttonParamsJson) : null;
}

test("cat previews .js and .json documents with Copy button and supports -t plain", async () => {
  const jsCode = 'const greet = "hello";\nconsole.log(greet);';
  const jsSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "demo.js", mimetype: "application/javascript" } },
    buffer: Buffer.from(jsCode, "utf8")
  });
  const jsMsg = jsSock.relayed.at(-1)?.message?.interactiveMessage;
  assert.equal(jsMsg?.header?.title, "demo.js");
  assert.equal(jsMsg?.body?.text, jsCode);
  assert.match(jsMsg?.footer?.text || "", /JS · 2 lines/);
  assert.deepEqual(lastCopyButton(jsSock), { display_text: "Copy", copy_code: jsCode });

  const jsonText = '{\n  "ok": true\n}';
  const jsonSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "config.json", mimetype: "application/json" } },
    buffer: Buffer.from(jsonText, "utf8")
  });
  assert.equal(jsonSock.relayed.at(-1)?.message?.interactiveMessage?.header?.title, "config.json");
  assert.deepEqual(lastCopyButton(jsonSock), { display_text: "Copy", copy_code: jsonText });

  const plainSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "demo.js", mimetype: "application/javascript" } },
    args: ["-t"],
    buffer: Buffer.from(jsCode, "utf8")
  });
  assert.equal(plainSock.relayed.length, 0);
  assert.equal(plainSock.sent.find((s) => s.content?.text)?.content?.text, jsCode);
});

test("cat converts .jpg, .mp4, .mp3, .webp documents to native media and guards binary files", async () => {
  const jpegBuf = await sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 30, g: 30, b: 30 } }
  })
    .jpeg()
    .toBuffer();

  const imgSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "photo.jpg", mimetype: "application/octet-stream" } },
    buffer: jpegBuf
  });
  const imgMsg = imgSock.sent.find((s) => s.content?.image);
  assert.ok(imgMsg);
  assert.equal(imgMsg.content.mimetype, "image/jpeg");
  assert.equal(Buffer.compare(imgMsg.content.image, jpegBuf), 0);

  const mp4Buf = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const vidSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "clip.mp4", mimetype: "application/octet-stream" } },
    buffer: mp4Buf
  });
  const vidMsg = vidSock.sent.find((s) => s.content?.video);
  assert.ok(vidMsg);
  assert.equal(vidMsg.content.mimetype, "video/mp4");

  const mp3Buf = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const audSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "song.mp3", mimetype: "application/octet-stream" } },
    buffer: mp3Buf
  });
  const audMsg = audSock.sent.find((s) => s.content?.audio);
  assert.ok(audMsg);
  assert.equal(audMsg.content.ptt, false);

  const pttSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "voice.mp3", mimetype: "application/octet-stream" } },
    args: ["ptt"],
    buffer: mp3Buf
  });
  assert.equal(pttSock.sent.find((s) => s.content?.audio)?.content?.ptt, true);

  const webpBuf = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 1 } }
  })
    .webp()
    .toBuffer();
  const stkSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "pic.webp", mimetype: "application/octet-stream" } },
    buffer: webpBuf
  });
  assert.ok(stkSock.sent.find((s) => s.content?.sticker));

  const zipBuf = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]);
  const binSock = await runCat({
    quotedMsg: { documentMessage: { fileName: "bundle.zip", mimetype: "application/zip" } },
    buffer: zipBuf
  });
  const binCard = binSock.relayed.at(-1)?.message?.interactiveMessage;
  assert.equal(binCard?.body?.text, "Document");
  assert.match(binCard?.footer?.text || "", /bundle\.zip/);
});

test("cat resends direct/quoted media, copies quoted text, and handles missing input", async () => {
  const buf = Buffer.from("media-bytes");

  const imgSock = await runCat({
    quotedMsg: { imageMessage: { caption: "nice shot" } },
    buffer: buf
  });
  assert.equal(imgSock.sent.find((s) => s.content?.image)?.content?.caption, "nice shot");

  const vidSock = await runCat({
    quotedMsg: { videoMessage: { caption: "loop", gifPlayback: true } },
    buffer: buf
  });
  const vidMsg = vidSock.sent.find((s) => s.content?.video);
  assert.equal(vidMsg?.content?.gifPlayback, true);

  const audSock = await runCat({
    quotedMsg: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } },
    buffer: buf
  });
  assert.equal(audSock.sent.find((s) => s.content?.audio)?.content?.ptt, true);

  const stkSock = await runCat({
    quotedMsg: { stickerMessage: {} },
    buffer: buf
  });
  assert.ok(stkSock.sent.find((s) => s.content?.sticker));

  const txtSock = await runCat({
    quotedMsg: { conversation: "hello copy me" }
  });
  assert.deepEqual(lastCopyButton(txtSock), { display_text: "Copy", copy_code: "hello copy me" });

  const emptySock = await runCat({});
  assert.equal(emptySock.relayed.at(-1)?.message?.interactiveMessage?.body?.text, "Notice");
});
