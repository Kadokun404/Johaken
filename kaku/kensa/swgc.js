import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { parseSwgcArgs } from "#waza/ne/swgc.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const USER_JID = "6280000000099@s.whatsapp.net";
const GROUP_JID = "120363000000000123@g.us";

function makeSock() {
  const sent = [];
  const relayed = [];
  return {
    sent,
    relayed,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async groupGetInviteInfo(code) {
      if (code === "GOODCODE") return { id: "120363000000000777@g.us" };
      throw new Error("not-authorized");
    },
    async waUploadToServer(filePath, opts) {
      return {
        mediaUrl: `https://mmg.whatsapp.net/mock/${opts?.mediaType || "video"}`,
        directPath: `/mock/${path.basename(String(filePath))}`,
        fileSha256: Buffer.alloc(32, 1),
        fileEncSha256: Buffer.alloc(32, 2),
        mediaKey: Buffer.alloc(32, 3),
        fileLength: 16
      };
    },
    async sendMessage(jid, content, opts) {
      sent.push({ jid, content, opts });
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      relayed.push({ jid, message, opts });
      return opts?.messageId || `R-${relayed.length}`;
    }
  };
}

async function makeTempRuntime(tmp) {
  const base = createDirs(rootDir);
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      viewOnceCache: path.join(tmp, "ichiji", "viewonce"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg"),
      backups: path.join(tmp, "hokan")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      SELF_MODE: "0",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  return runtime;
}

async function flushRuntime(runtime, tmp) {
  runtime.stop();
  await Promise.all([
    runtime.stores.people.flush(),
    runtime.stores.threads.flush(),
    runtime.stores.rooms.store.flush(),
    runtime.stores.aiMemory.store.flush(),
    runtime.stores.viewOnce.flush(),
    runtime.stores.antiDelete.flush(),
    runtime.stores.botMode.flush(),
    runtime.stores.botLock.flush()
  ]);
  await fs.rm(tmp, { recursive: true, force: true });
}

test("parseSwgcArgs parses colored text, fonts, emoji, name, invite links, and media captions", () => {
  const t = parseSwgcArgs("Hello world | merah | mono | 🔥 | News | https://chat.whatsapp.com/ABC123");
  assert.equal(t.caption, "Hello world");
  assert.equal(t.color, "merah");
  assert.equal(t.fontId, 10);
  assert.equal(t.emoji, "🔥");
  assert.equal(t.listName, "News");
  assert.equal(t.target, "https://chat.whatsapp.com/ABC123");

  const mNoCap = parseSwgcArgs("hijau ⚡", { hasMedia: true, quotedText: "ignored caption" });
  assert.equal(mNoCap.caption, "");
  assert.equal(mNoCap.color, "hijau");
  assert.equal(mNoCap.emoji, "⚡");

  const mCap = parseSwgcArgs("-c Watch this | biru | Demo", { hasMedia: true });
  assert.equal(mCap.caption, "Watch this");
  assert.equal(mCap.color, "biru");
  assert.equal(mCap.listName, "Demo");

  const qText = parseSwgcArgs("putih", { hasMedia: false, quotedText: "Quoted status text" });
  assert.equal(qText.caption, "Quoted status text");
  assert.equal(qText.color, "putih");
});

test("swgc plugin relays text, replied video without caption, invite links, and guards owner/group", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-swgc-"));
  const runtime = await makeTempRuntime(tmp);
  const sock = makeSock();
  try {
    // Non-owner rejected
    await runtime.ingest(
      {
        key: { id: "SW-0", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
        message: { conversation: ".swgc hello" }
      },
      sock
    );
    assert.equal(sock.relayed.filter((r) => r.opts?.groupStatus).length, 0);

    // Owner in private chat without target group rejected
    await runtime.ingest(
      {
        key: { id: "SW-1", remoteJid: OWNER_JID, fromMe: false },
        message: { conversation: ".swgc hello | biru" }
      },
      sock
    );
    assert.equal(sock.relayed.filter((r) => r.opts?.groupStatus).length, 0);
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /Target must be a group/);

    // Colored text status in group
    await runtime.ingest(
      {
        key: { id: "SW-2", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        message: { conversation: ".swgc Hello team | merah | mono | 🔥 | Updates" }
      },
      sock
    );
    const textRelay = sock.relayed.find((r) => r.opts?.groupStatus);
    assert.ok(textRelay);
    assert.equal(textRelay.jid, GROUP_JID);
    assert.deepEqual(textRelay.opts.additionalNodes, [{ tag: "meta", attrs: { is_group_status: "true" } }]);
    const etm = textRelay.message.groupStatusMessageV2.message.extendedTextMessage;
    assert.equal(etm.text, "Hello team");
    assert.equal(etm.font, 10);
    assert.equal(etm.backgroundArgb, (0xff000000 | 0xe53935) >>> 0);
    assert.equal(etm.textArgb, 0xffffffff);
    assert.deepEqual(etm.contextInfo.statusAudienceMetadata, {
      audienceType: 2,
      listName: "Updates",
      listEmoji: "🔥"
    });

    // Invite link resolution from private chat
    await runtime.ingest(
      {
        key: { id: "SW-3", remoteJid: OWNER_JID, fromMe: false },
        message: { conversation: ".swgc Linked post | https://chat.whatsapp.com/GOODCODE" }
      },
      sock
    );
    const linkRelays = sock.relayed.filter((r) => r.opts?.groupStatus);
    assert.equal(linkRelays.at(-1)?.jid, "120363000000000777@g.us");

    // Replied video with no caption — inject quoted video and stub download on stored frame via runtime.store
    const origVideoMsg = {
      key: { id: "VID-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: {
        videoMessage: {
          url: "https://mmg.whatsapp.net/mock/v",
          mimetype: "video/mp4",
          caption: "Original caption must not leak",
          mediaKey: Buffer.alloc(32, 7),
          directPath: "/mock/v",
          fileSha256: Buffer.alloc(32, 1),
          fileEncSha256: Buffer.alloc(32, 2),
          fileLength: 16
        }
      }
    };
    const prevRelayedLen = sock.relayed.filter((r) => r.opts?.groupStatus).length;
    const swgcMod = (await import("#waza/ne/swgc.js")).default;
    const { createFrame } = await import("#tsushin/waku.js");
    const vidFrame = createFrame({
      rawMessage: {
        key: { id: "SW-4", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        message: {
          extendedTextMessage: {
            text: ".swgc",
            contextInfo: {
              stanzaId: "VID-1",
              participant: USER_JID,
              quotedMessage: origVideoMsg.message
            }
          }
        }
      },
      sock,
      runtime
    });
    vidFrame.prefix = ".";
    vidFrame.alias = "swgc";
    vidFrame.argText = "";
    vidFrame.args = [];
    vidFrame.quoted.download = async () => Buffer.from("fake-mp4-bytes");
    await swgcMod(vidFrame);

    const statusRelays = sock.relayed.filter((r) => r.opts?.groupStatus);
    assert.equal(statusRelays.length, prevRelayedLen + 1);
    const vidRelay = statusRelays.at(-1);
    const vm = vidRelay.message.groupStatusMessageV2.message.videoMessage;
    assert.ok(vm);
    assert.equal(vm.caption || "", "");
    assert.equal(vm.contextInfo.isGroupStatus, true);
    assert.deepEqual(vm.contextInfo.statusAudienceMetadata, {
      audienceType: 2,
      listName: "Yuzuken",
      listEmoji: "✨"
    });
  } finally {
    await flushRuntime(runtime, tmp);
  }
});
