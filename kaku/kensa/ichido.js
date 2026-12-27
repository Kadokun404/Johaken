import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Browsers, BufferJSON, generateWAMessageFromContent, initAuthCreds } from "baileys";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { collectGarbage } from "#kaku/seiso.js";
import { WaClient, resolveBrowserIdentity } from "#tsushin/sen.js";
import { ViewOnceAdapter, detectViewOnce, stripViewOnceMessage } from "#hashi/ichido.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const ADMIN_JID = "6280000000002@s.whatsapp.net";
const USER_JID = "6285555555555@s.whatsapp.net";
const ROOM_JID = "120363000000000888@g.us";

const FAKE_MEDIA_KEY = Buffer.alloc(32, 7);

async function bootTempRuntime(tmp, extraEnv = {}) {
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
      lockFile: path.join(tmp, "fuin.json")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error",
      ...extraEnv
    }
  });
  await runtime.init();
  return runtime;
}

async function flushAndStop(runtime) {
  await runtime.stop();
  await Promise.all([
    runtime.stores.people.flush(),
    runtime.stores.threads.flush(),
    runtime.stores.botMode.flush(),
    runtime.stores.botLock.flush(),
    runtime.stores.viewOnce.flush()
  ]);
}

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      sent.push({ kind: "send", jid, content, opts });
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      sent.push({ kind: "relay", jid, message, opts });
      return { key: { id: `R-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: "VO Room",
        participants: [
          { id: "15550001234@s.whatsapp.net", admin: "admin" },
          { id: OWNER_JID, admin: "superadmin" },
          { id: ADMIN_JID, admin: "admin" },
          { id: USER_JID, admin: null }
        ]
      };
    }
  };
}

function lastText(sock) {
  for (let i = sock.sent.length - 1; i >= 0; i--) {
    const item = sock.sent[i];
    if (item.content?.react) continue;
    return item.kind === "relay"
      ? item.message?.interactiveMessage?.footer?.text || ""
      : item.content?.text || "";
  }
  return "";
}

function makeMockSocketFactory(calls) {
  return (cfg) => {
    calls.push(cfg);
    return {
      ev: {
        on() {},
        process() {}
      },
      async sendMessage(jid, content, opts) {
        return { key: { id: opts?.messageId || "M-1", remoteJid: jid, fromMe: true }, content };
      },
      async relayMessage(_jid, _msg, opts) {
        return opts?.messageId || "R-1";
      },
      end() {}
    };
  };
}

function emit(runtime, sock, text, { jid = ROOM_JID, participant = OWNER_JID, quotedMsg = null, id = null } = {}) {
  const message = quotedMsg
    ? {
        extendedTextMessage: {
          text,
          contextInfo: {
            stanzaId: quotedMsg.key.id,
            participant: quotedMsg.key.participant || quotedMsg.key.remoteJid,
            quotedMessage: quotedMsg.message
          }
        }
      }
    : { conversation: text };
  return runtime.ingest(
    {
      key: { id: id || `CMD-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
      pushName: "Tester",
      message
    },
    sock
  );
}

test("resolveBrowserIdentity switches Chrome/Android across registration, mode, and fallback", () => {
  assert.deepEqual(resolveBrowserIdentity({ registered: false, mode: "auto" }), {
    browser: Browsers.windows("Chrome"),
    isAndroid: false
  });
  assert.deepEqual(resolveBrowserIdentity({ registered: true, mode: "auto" }), {
    browser: Browsers.android("Mobile"),
    isAndroid: true
  });
  assert.deepEqual(resolveBrowserIdentity({ registered: false, mode: "android" }), {
    browser: Browsers.android("Mobile"),
    isAndroid: true
  });
  assert.deepEqual(resolveBrowserIdentity({ registered: true, mode: "chrome" }), {
    browser: Browsers.windows("Chrome"),
    isAndroid: false
  });
  assert.deepEqual(resolveBrowserIdentity({ registered: true, mode: "web" }), {
    browser: Browsers.windows("Chrome"),
    isAndroid: false
  });
  assert.deepEqual(resolveBrowserIdentity({ registered: true, mode: "auto", fallbackWeb: true }), {
    browser: Browsers.windows("Chrome"),
    isAndroid: false
  });
});

test("WaClient connects registered session as Android and falls back to Chrome on pre-open 401 without wiping auth", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-wa-fallback-"));
  const authDir = path.join(tmp, "ninsho");
  await fs.mkdir(authDir, { recursive: true });
  const creds = initAuthCreds();
  creds.registered = true;
  creds.me = { id: "15550001234:1@s.whatsapp.net", name: "Yuzuken" };
  const credsPath = path.join(authDir, "creds.json");
  await fs.writeFile(credsPath, JSON.stringify(creds, BufferJSON.replacer, 2), "utf8");

  const calls = [];
  const client = new WaClient({
    dirs: { data: tmp, auth: authDir, pairingFile: path.join(tmp, "tsunagi.txt") },
    config: { botName: "Yuzuken", waBrowser: "auto", waLogLevel: "silent" },
    caches: null,
    store: null,
    log: { info() {}, ok() {}, warn() {}, error() {}, debug() {} },
    socketFactory: makeMockSocketFactory(calls)
  });

  try {
    const sock1 = await client.connect();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].browser, Browsers.android("Mobile"));
    assert.equal(client.isAndroid(), true);
    assert.equal(client.getBrowserMode(), "Android");

    const state = await client.handleConnection(
      {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 401 }, message: "Unauthorized" } }
      },
      sock1
    );
    assert.equal(state, "fallback");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].browser, Browsers.windows("Chrome"));
    assert.equal(client.isAndroid(), false);
    assert.equal(client.getBrowserMode(), "Web");

    // Verify auth directory and creds.json were preserved untouched
    const stillExists = await fs.access(credsPath).then(() => true, () => false);
    assert.equal(stillExists, true, "creds.json must not be deleted on Android fallback");
  } finally {
    await client.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("detectViewOnce and stripViewOnceMessage handle all wrappers, empty mediaKey stubs, and normal media", () => {
  const imgNode = { url: "https://mmg.whatsapp.net/a", mediaKey: FAKE_MEDIA_KEY, mimetype: "image/jpeg", caption: "hi", viewOnce: true };
  const vidNode = { url: "https://mmg.whatsapp.net/b", mediaKey: FAKE_MEDIA_KEY, mimetype: "video/mp4", seconds: 5 };
  const audNode = { url: "https://mmg.whatsapp.net/c", mediaKey: FAKE_MEDIA_KEY, mimetype: "audio/ogg; codecs=opus", ptt: true };

  assert.equal(detectViewOnce({ key: { id: "N1" }, message: { imageMessage: { url: "x", mediaKey: FAKE_MEDIA_KEY } } }), null);

  const d1 = detectViewOnce({ key: { id: "V1" }, message: { viewOnceMessage: { message: { imageMessage: imgNode } } } });
  assert.equal(d1.unavailable, false);
  assert.equal(d1.kind, "imageMessage");
  assert.equal(d1.caption, "hi");
  const stripped = stripViewOnceMessage(d1.inner, d1.kind);
  assert.equal(stripped.imageMessage.viewOnce, undefined);
  assert.equal(imgNode.viewOnce, true, "original node must not be mutated");

  const d2 = detectViewOnce({ key: { id: "V2" }, message: { viewOnceMessageV2: { message: { videoMessage: vidNode } } } });
  assert.equal(d2.unavailable, false);
  assert.equal(d2.kind, "videoMessage");
  assert.equal(d2.seconds, 5);

  const d3 = detectViewOnce({
    key: { id: "V3" },
    message: { ephemeralMessage: { message: { viewOnceMessageV2Extension: { message: { audioMessage: audNode } } } } }
  });
  assert.equal(d3.unavailable, false);
  assert.equal(d3.kind, "audioMessage");
  assert.equal(d3.ptt, true);

  const d4 = detectViewOnce({ key: { id: "V4" }, message: { imageMessage: imgNode } });
  assert.equal(d4.unavailable, false);
  assert.equal(d4.kind, "imageMessage");

  const stub = detectViewOnce({
    key: { id: "S1", isViewOnce: true },
    message: { viewOnceMessageV2: { message: { imageMessage: { url: "https://mmg.whatsapp.net/x" } } } }
  });
  assert.equal(stub.isViewOnce, true);
  assert.equal(stub.unavailable, true);
  assert.equal(stub.hasMediaKey, false);

  const emptyKey = detectViewOnce({ key: { id: "S2", isViewOnce: true }, message: null });
  assert.equal(emptyKey.isViewOnce, true);
  assert.equal(emptyKey.unavailable, true);
});

test("ViewOnceAdapter caches to disk, persists across re-init, prunes via GC, respects Self mode, and supports relay fallback", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-vo-adapter-"));
  const cacheDir = path.join(tmp, "ichiji", "viewonce");
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();
  let dlMode = "ok";

  const adapter = new ViewOnceAdapter({
    cacheDir,
    store: runtime.stores.viewOnce,
    stores: runtime.stores,
    config: runtime.config,
    maxEntries: 2,
    ttlMs: 60_000,
    downloader: async () => {
      if (dlMode === "fail") throw new Error("network down");
      return Buffer.from("FAKE-JPEG-DATA");
    }
  });
  await adapter.init();
  runtime.adapters.viewOnce = adapter;

  const mkVo = (id, { fromMe = false, jid = ROOM_JID } = {}) => ({
    key: { id, remoteJid: jid, participant: USER_JID, fromMe },
    message: {
      viewOnceMessageV2: {
        message: {
          imageMessage: {
            url: "https://mmg.whatsapp.net/pic",
            mediaKey: FAKE_MEDIA_KEY,
            mimetype: "image/jpeg",
            caption: `cap-${id}`
          }
        }
      }
    }
  });

  try {
    // Default auto-reveal is off, so capture only caches silently
    const m1 = mkVo("VO-1");
    const e1 = await adapter.capture(m1, sock);
    assert.equal(e1.unavailable, false);
    assert.ok(e1.filePath);
    assert.equal(sock.sent.length, 0);

    // Persistence across re-init
    const reloaded = new ViewOnceAdapter({ cacheDir, store: runtime.stores.viewOnce, stores: runtime.stores, config: runtime.config });
    await reloaded.init();
    assert.equal(reloaded.lookup(ROOM_JID, "VO-1")?.caption, "cap-VO-1");

    // Manual reveal from disk cache works even when quoted message has empty mediaKey
    const emptyQuote = {
      key: { id: "VO-1", remoteJid: ROOM_JID, participant: USER_JID },
      message: { viewOnceMessageV2: { message: { imageMessage: { url: "x" } } } }
    };
    const r1 = await reloaded.reveal({ sock, targetJid: ROOM_JID, rawMessage: emptyQuote, quoted: emptyQuote });
    assert.equal(r1.method, "buffer");
    assert.equal(sock.sent[sock.sent.length - 1].content.image.toString(), "FAKE-JPEG-DATA");

    // Enable auto-reveal in chat -> auto-reveals in Public mode
    await runtime.stores.viewOnce.setChat(ROOM_JID, true);
    const beforeAuto = sock.sent.length;
    await adapter.capture(mkVo("VO-2"), sock);
    assert.equal(sock.sent.length, beforeAuto + 1);
    assert.equal(sock.sent[sock.sent.length - 1].content.caption, "cap-VO-2");

    // Self mode silences auto-reveal while still caching passively
    await runtime.stores.botMode.setPublic(false, "6280000000001");
    const beforeSelf = sock.sent.length;
    await adapter.capture(mkVo("VO-3"), sock);
    assert.equal(sock.sent.length, beforeSelf, "auto-reveal must be silenced in Self mode");
    assert.ok(adapter.lookup(ROOM_JID, "VO-3"), "view-once must still be cached passively in Self mode");
    // maxEntries=2 trims oldest VO-1
    assert.equal(adapter.lookup(ROOM_JID, "VO-1"), null);

    // Relay fallback when download fails
    await runtime.stores.botMode.setPublic(true, "6280000000001");
    dlMode = "fail";
    const m4 = mkVo("VO-4");
    const beforeRelay = sock.sent.length;
    const e4 = await adapter.capture(m4, sock);
    assert.equal(e4.filePath, null);
    assert.equal(sock.sent.length, beforeRelay + 1);
    assert.equal(sock.sent[sock.sent.length - 1].kind, "relay");
    assert.equal(Boolean(sock.sent[sock.sent.length - 1].message.imageMessage.viewOnce), false);

    // Withheld stub throws clear error
    const stubMsg = { key: { id: "STUB-1", remoteJid: ROOM_JID, isViewOnce: true }, message: null };
    await adapter.capture(stubMsg, sock);
    await assert.rejects(
      () => adapter.reveal({ sock, targetJid: ROOM_JID, rawMessage: stubMsg }),
      /withheld mediaKey/i
    );

    // collectGarbage prunes expired entries
    const expAdapter = new ViewOnceAdapter({
      cacheDir,
      store: runtime.stores.viewOnce,
      stores: runtime.stores,
      config: runtime.config,
      ttlMs: 1000,
      downloader: async () => Buffer.from("X")
    });
    await expAdapter.init();
    const expiredMeta = path.join(cacheDir, "expired-entry.json");
    await fs.writeFile(
      expiredMeta,
      JSON.stringify({ id: "EXP-1", jid: ROOM_JID, unavailable: false, kind: "imageMessage", fileName: null, savedAt: Date.now() - 10_000 }),
      "utf8"
    );
    await expAdapter.init();
    assert.equal(expAdapter.lookup(ROOM_JID, "EXP-1"), null);
    runtime.adapters.viewOnce = { prune: async () => 1 };
    const gcRes = await collectGarbage(runtime, { aggressive: false, passes: 1 });
    assert.equal(gcRes.pruned.viewOnce, 1);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("media.viewonce plugin enforces permissions and renders status", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-vo-plugin-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    // Non-owner cannot toggle global
    await emit(runtime, sock, ".avo on global", { jid: ROOM_JID, participant: ADMIN_JID });
    assert.match(lastText(sock), /Owner access only/);

    // Non-admin member cannot toggle chat
    runtime.stores.caches.cooldowns.clear();
    await emit(runtime, sock, ".avo on", { jid: ROOM_JID, participant: USER_JID });
    assert.match(lastText(sock), /Group admins only/);

    // Admin can toggle chat
    runtime.stores.caches.cooldowns.clear();
    await emit(runtime, sock, ".avo on", { jid: ROOM_JID, participant: ADMIN_JID });
    assert.match(lastText(sock), /enabled for this chat/i);
    assert.equal(runtime.stores.viewOnce.isEnabled(ROOM_JID), true);

    // Owner can toggle global
    await emit(runtime, sock, ".avo on global", { jid: ROOM_JID, participant: OWNER_JID });
    assert.match(lastText(sock), /Global auto-reveal enabled/i);
    assert.equal(runtime.stores.viewOnce.get().global, true);

    // Status output includes Chat, Global, Cached, and Socket
    runtime.stores.caches.cooldowns.clear();
    await emit(runtime, sock, ".avo status", { jid: ROOM_JID, participant: USER_JID });
    const status = lastText(sock);
    assert.match(status, /Chat/);
    assert.match(status, /Global/);
    assert.match(status, /Cached/);
    assert.match(status, /Socket/);
    assert.match(status, /override/);

    // Reset clears override
    runtime.stores.caches.cooldowns.clear();
    await emit(runtime, sock, ".avo reset", { jid: ROOM_JID, participant: ADMIN_JID });
    assert.match(lastText(sock), /inherit global/i);
    assert.equal(runtime.stores.viewOnce.get().chats[ROOM_JID], undefined);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("ViewOnce preserves original replied message across disk reload, buffer send, and relay fallback", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-vo-origquote-"));
  const cacheDir = path.join(tmp, "ichiji", "viewonce");
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();
  let dlFail = false;

  const adapter = new ViewOnceAdapter({
    cacheDir,
    store: runtime.stores.viewOnce,
    stores: runtime.stores,
    config: runtime.config,
    downloader: async () => {
      if (dlFail) throw new Error("download failed");
      return Buffer.from("FAKE-VO-BYTES");
    }
  });
  await adapter.init();

  const imgWithReply = {
    url: "https://mmg.whatsapp.net/reply-pic",
    mediaKey: FAKE_MEDIA_KEY,
    mimetype: "image/jpeg",
    caption: "hai",
    viewOnce: true,
    contextInfo: {
      stanzaId: "RIJAL-1",
      participant: USER_JID,
      quotedMessage: { conversation: "apa lo" }
    }
  };
  const voWithReply = {
    key: { id: "VO-REPLY-1", remoteJid: ROOM_JID, participant: OWNER_JID, fromMe: true },
    message: { viewOnceMessageV2: { message: { imageMessage: imgWithReply } } }
  };
  const voNoReply = {
    key: { id: "VO-PLAIN-1", remoteJid: ROOM_JID, participant: OWNER_JID, fromMe: true },
    message: {
      viewOnceMessageV2: {
        message: {
          imageMessage: {
            url: "https://mmg.whatsapp.net/plain-pic",
            mediaKey: FAKE_MEDIA_KEY,
            mimetype: "image/jpeg",
            caption: "plain"
          }
        }
      }
    }
  };
  const rvoCmdMsg = {
    key: { id: "RVO-CMD-1", remoteJid: ROOM_JID, participant: OWNER_JID, fromMe: false },
    message: { conversation: ".rvo" }
  };

  try {
    // 1. detectViewOnce extracts originalQuote; null when absent
    const dReply = detectViewOnce(voWithReply);
    assert.deepEqual(dReply.originalQuote, {
      key: { id: "RIJAL-1", remoteJid: ROOM_JID, participant: USER_JID, fromMe: false },
      message: { conversation: "apa lo" }
    });
    assert.equal(detectViewOnce(voNoReply).originalQuote, null);

    // 2. stripViewOnceMessage strips both viewOnce and contextInfo without mutating source
    const stripped = stripViewOnceMessage(dReply.inner, dReply.kind);
    assert.equal(stripped.imageMessage.viewOnce, undefined);
    assert.equal(stripped.imageMessage.contextInfo, undefined);
    assert.equal(imgWithReply.viewOnce, true);
    assert.equal(imgWithReply.contextInfo.stanzaId, "RIJAL-1");

    // 3. capture -> reload from disk -> reveal quotes Rijal's message instead of .rvo
    await adapter.capture(voWithReply, sock);
    const reloaded = new ViewOnceAdapter({
      cacheDir,
      store: runtime.stores.viewOnce,
      stores: runtime.stores,
      config: runtime.config,
      downloader: async () => {
        throw new Error("should read from disk cache");
      }
    });
    await reloaded.init();

    const emptyQuote = {
      key: { id: "VO-REPLY-1", remoteJid: ROOM_JID, participant: OWNER_JID },
      message: { viewOnceMessageV2: { message: { imageMessage: { url: "x" } } } }
    };
    const res = await reloaded.reveal({
      sock,
      targetJid: ROOM_JID,
      rawMessage: emptyQuote,
      quoted: rvoCmdMsg
    });
    assert.equal(res.method, "buffer");
    const sentQuoted = sock.sent[sock.sent.length - 1].opts.quoted;
    assert.equal(sentQuoted.key.id, "RIJAL-1");
    assert.equal(sentQuoted.key.participant, USER_JID);
    assert.equal(sentQuoted.message.conversation, "apa lo");

    // Verify Baileys generateWAMessageFromContent builds a valid contextInfo from targetQuote
    const built = generateWAMessageFromContent(
      ROOM_JID,
      { extendedTextMessage: { text: "check" } },
      { userJid: sock.user.id, quoted: sentQuoted }
    );
    assert.equal(built.message.extendedTextMessage.contextInfo.stanzaId, "RIJAL-1");
    assert.equal(built.message.extendedTextMessage.contextInfo.participant, USER_JID);
    assert.equal(built.message.extendedTextMessage.contextInfo.quotedMessage.conversation, "apa lo");

    // 4. Relay fallback when download fails also quotes Rijal's message
    dlFail = true;
    const voRelayReply = {
      ...voWithReply,
      key: { ...voWithReply.key, id: "VO-REPLY-RELAY" }
    };
    await adapter.capture(voRelayReply, sock);
    const relayRes = await adapter.reveal({
      sock,
      targetJid: ROOM_JID,
      rawMessage: voRelayReply,
      quoted: rvoCmdMsg
    });
    assert.equal(relayRes.method, "relay");
    const relayCtx = sock.sent[sock.sent.length - 1].message.imageMessage.contextInfo;
    assert.equal(relayCtx.stanzaId, "RIJAL-1");
    assert.equal(relayCtx.participant, USER_JID);
    assert.equal(relayCtx.quotedMessage.conversation, "apa lo");

    // 5. View-once without original reply falls back to quoting .rvo
    dlFail = false;
    await adapter.capture(voNoReply, sock);
    await adapter.reveal({
      sock,
      targetJid: ROOM_JID,
      rawMessage: voNoReply,
      quoted: rvoCmdMsg
    });
    assert.equal(sock.sent[sock.sent.length - 1].opts.quoted.key.id, "RVO-CMD-1");
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
