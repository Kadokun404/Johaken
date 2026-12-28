import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WAMessageStubType, proto } from "baileys";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { makeInMemoryStore } from "#kura/zo.js";
import { AntiDeleteAdapter, extractRevokeFromProtocol } from "#hashi/keshi.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const USER_JID = "6280000000099@s.whatsapp.net";
const GROUP_JID = "120363000000000555@g.us";

function makeSock() {
  const sent = [];
  const relayed = [];
  return {
    sent,
    relayed,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: "Test Group",
        participants: [
          { id: OWNER_JID, admin: "superadmin" },
          { id: USER_JID, admin: null }
        ]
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

async function makeTempRuntime(tmp, envExtra = {}) {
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
      LOG_LEVEL: "error",
      ...envExtra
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

test("makeInMemoryStore preserves deletedMessage and deletedKey when REVOKE update nulls message", () => {
  const handlers = new Map();
  const ev = {
    on: (name, fn) => handlers.set(name, fn),
    off: (name) => handlers.delete(name)
  };
  const store = makeInMemoryStore();
  store.bind(ev);

  const orig = {
    key: { id: "MSG-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
    message: { conversation: "secret deleted text" }
  };
  store.upsertMessage(orig);
  handlers.get("messages.update")([
    {
      key: { id: "MSG-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      update: { message: null, messageStubType: WAMessageStubType.REVOKE }
    }
  ]);

  const loaded = store.loadMessage(GROUP_JID, "MSG-1");
  assert.equal(loaded.message, null);
  assert.deepEqual(loaded.deletedMessage, orig.message);
  assert.deepEqual(loaded.deletedKey, orig.key);
});

test("AntiDeleteAdapter recovers deleted text/image, dedupes dual events, and honors all skip guards", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-ad-"));
  const runtime = await makeTempRuntime(tmp);
  const sock = makeSock();
  let dlFail = false;
  const adapter = new AntiDeleteAdapter({
    store: runtime.stores.antiDelete,
    stores: runtime.stores,
    waStore: runtime.store,
    config: runtime.config,
    downloader: async () => {
      if (dlFail) throw new Error("cdn expired");
      return Buffer.from("fake-jpg");
    }
  });

  try {
    const txtMsg = {
      key: { id: "TXT-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { conversation: "oops deleted" }
    };
    runtime.store.upsertMessage(txtMsg);
    runtime.stores.caches.messages.set(`${GROUP_JID}:TXT-1`, txtMsg);

    // Default off
    const offRes = await adapter.handleUpdates(
      [{ key: txtMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock
    );
    assert.equal(offRes.length, 0);
    assert.equal(sock.sent.length, 0);

    // Enable for group
    await runtime.stores.antiDelete.setChat(GROUP_JID, true);

    // Self mode skips
    await runtime.stores.botMode.setPublic(false);
    await adapter.handleUpdates(
      [{ key: txtMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock
    );
    assert.equal(sock.sent.length, 0);
    await runtime.stores.botMode.setPublic(true);

    // Lock mode skips
    await runtime.stores.botLock.lock("Yuzuken");
    await adapter.handleUpdates(
      [{ key: txtMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock
    );
    assert.equal(sock.sent.length, 0);
    await runtime.stores.botLock.unlock("Yuzuken");

    // Recover text via messages.update
    const res1 = await adapter.handleUpdates(
      [{ key: txtMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock
    );
    assert.equal(res1.length, 1);
    assert.match(sock.sent[0].content.text, /\*Anti-Delete\*/);
    assert.match(sock.sent[0].content.text, /oops deleted/);
    assert.deepEqual(sock.sent[0].content.mentions, [USER_JID]);

    // ProtocolMessage revoke for same ID is deduped
    const protoRevoke = {
      key: { id: "REV-P1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.REVOKE,
          key: txtMsg.key
        }
      }
    };
    assert.ok(extractRevokeFromProtocol(protoRevoke));
    const dupRes = await adapter.handleProtocolRevoke(protoRevoke, sock);
    assert.equal(dupRes, null);
    assert.equal(sock.sent.length, 1);

    // Recover via protocolMessage using deletedMessage snapshot in waStore
    const txt2 = {
      key: { id: "TXT-2", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { extendedTextMessage: { text: "from snapshot" } }
    };
    runtime.store.upsertMessage(txt2);
    // Simulate zo.js snapshot after update nulled message
    const bucketMsg = runtime.store.loadMessage(GROUP_JID, "TXT-2");
    bucketMsg.deletedMessage = bucketMsg.message;
    bucketMsg.deletedKey = bucketMsg.key;
    bucketMsg.message = null;
    await adapter.handleProtocolRevoke(
      {
        key: { id: "REV-P2", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        message: {
          protocolMessage: { type: proto.Message.ProtocolMessage.Type.REVOKE, key: txt2.key }
        }
      },
      sock
    );
    assert.equal(sock.sent.length, 2);
    assert.match(sock.sent[1].content.text, /from snapshot/);
    assert.match(sock.sent[1].content.text, /deleted by @6280000000001/);

    // Skip owner ❌ react-delete
    const reactDelMsg = {
      key: { id: "RD-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { conversation: "mod deleted" }
    };
    runtime.store.upsertMessage(reactDelMsg);
    const recentDeletes = new Map([[`${GROUP_JID}:RD-1`, true]]);
    await adapter.handleUpdates(
      [{ key: reactDelMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock,
      { recentDeletes }
    );
    assert.equal(sock.sent.length, 2);

    // Skip bot YZK- message and view-once message
    const yzkMsg = {
      key: { id: "YZK-ABC123", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { conversation: "bot msg" }
    };
    const voMsg = {
      key: { id: "VO-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { viewOnceMessageV2: { message: { imageMessage: { mediaKey: Buffer.alloc(32, 1) } } } }
    };
    runtime.store.upsertMessage(yzkMsg);
    runtime.store.upsertMessage(voMsg);
    await adapter.handleUpdates(
      [
        { key: yzkMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } },
        { key: voMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }
      ],
      sock
    );
    assert.equal(sock.sent.length, 2);

    // Image recovery success
    const imgMsg = {
      key: { id: "IMG-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { imageMessage: { caption: "photo cap", mimetype: "image/jpeg" } }
    };
    runtime.store.upsertMessage(imgMsg);
    await adapter.handleUpdates(
      [{ key: imgMsg.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock
    );
    assert.equal(sock.sent.length, 3);
    assert.ok(Buffer.isBuffer(sock.sent[2].content.image));
    assert.match(sock.sent[2].content.caption, /photo cap/);

    // Image download failure falls back to notice text
    dlFail = true;
    const imgMsg2 = {
      key: { id: "IMG-2", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
      message: { imageMessage: { caption: "lost photo", mimetype: "image/jpeg" } }
    };
    runtime.store.upsertMessage(imgMsg2);
    await adapter.handleUpdates(
      [{ key: imgMsg2.key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }],
      sock
    );
    assert.equal(sock.sent.length, 4);
    assert.match(sock.sent[3].content.text, /Type: imageMessage/);
    assert.match(sock.sent[3].content.text, /lost photo/);
    assert.equal(adapter.stats().recovered, 4);
  } finally {
    await flushRuntime(runtime, tmp);
  }
});

test("antidel plugin enforces group admin and owner permissions across on/off/reset/status", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-adcmd-"));
  const runtime = await makeTempRuntime(tmp);
  const sock = makeSock();
  const clearCooldowns = () => runtime.stores.caches.cooldowns.clear();
  try {
    // Non-admin in group cannot toggle
    await runtime.ingest(
      {
        key: { id: "AD-1", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
        message: { conversation: ".antidel on" }
      },
      sock
    );
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /Group admins only/);
    assert.equal(runtime.stores.antiDelete.isEnabled(GROUP_JID), false);

    // Non-owner in group cannot toggle global
    clearCooldowns();
    await runtime.ingest(
      {
        key: { id: "AD-2", remoteJid: GROUP_JID, participant: USER_JID, fromMe: false },
        message: { conversation: ".ad on global" }
      },
      sock
    );
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /Owner access only/);

    // Owner toggles chat on, checks status, toggles global on, resets chat
    clearCooldowns();
    await runtime.ingest(
      {
        key: { id: "AD-3", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        message: { conversation: ".antidel on" }
      },
      sock
    );
    assert.equal(runtime.stores.antiDelete.isEnabled(GROUP_JID), true);

    clearCooldowns();
    await runtime.ingest(
      {
        key: { id: "AD-4", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        message: { conversation: ".antidel status" }
      },
      sock
    );
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /On \(override\)/);

    clearCooldowns();
    await runtime.ingest(
      {
        key: { id: "AD-5", remoteJid: OWNER_JID, fromMe: false },
        message: { conversation: ".antidel on global" }
      },
      sock
    );
    assert.equal(runtime.stores.antiDelete.get().global, true);

    clearCooldowns();
    await runtime.ingest(
      {
        key: { id: "AD-6", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        message: { conversation: ".antidel reset" }
      },
      sock
    );
    assert.equal(runtime.stores.antiDelete.get().chats[GROUP_JID], undefined);
    assert.equal(runtime.stores.antiDelete.isEnabled(GROUP_JID), true);
  } finally {
    await flushRuntime(runtime, tmp);
  }
});
