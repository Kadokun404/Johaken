import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { proto } from "baileys";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { makeInMemoryStore } from "#kura/zo.js";
import { LruCache } from "#kura/kioku.js";
import { createFrame } from "#tsushin/waku.js";
import { handleReactionDelete } from "#tsushin/kiki.js";
import runCmd from "#waza/ne/ugoku.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const GUEST_JID = "6285555555555@s.whatsapp.net";
const ROOM_JID = "120363000000000777@g.us";

function mockSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
    async query(node) {
      return { tag: "iq", echoed: node };
    },
    async sendMessage(jid, content, opts) {
      sent.push({ kind: "send", jid, content, opts });
      return {
        key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true },
        message: content
      };
    },
    async relayMessage(jid, message, opts) {
      sent.push({ kind: "relay", jid, message, opts });
      return { key: { id: `R-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async groupMetadata(jid) {
      return { id: jid, subject: "dev room", participants: [{ id: OWNER_JID, admin: "superadmin" }] };
    }
  };
}

async function createTestRuntime(prefix = "yuzuken-store-") {
  const base = createDirs(rootDir);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  return { runtime, tmp };
}

function sendMsg(runtime, sock, message, { jid = OWNER_JID, participant = undefined, id } = {}) {
  return runtime.ingest(
    {
      key: { id: id || `M-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
      pushName: participant === GUEST_JID ? "Guest" : "Johaken",
      message
    },
    sock
  );
}

test("makeInMemoryStore handles events, bounds, lookup, JSON round-trip, and file persistence", async () => {
  const store = makeInMemoryStore({
    maxChats: 2,
    maxContacts: 2,
    maxMessagesPerJid: 2,
    maxMessageJids: 2,
    maxGroups: 2,
    maxPresences: 2
  });
  const ev = new EventEmitter();
  store.bind(ev);

  ev.emit("connection.update", { connection: "open" });
  assert.equal(store.state.connection, "open");

  ev.emit("chats.upsert", [
    { id: "c1@s.whatsapp.net", name: "One" },
    { id: "c2@s.whatsapp.net", name: "Two" },
    { id: "c3@s.whatsapp.net", name: "Three" }
  ]);
  assert.equal(store.chats.size, 2);
  assert.equal(store.chats.has("c1@s.whatsapp.net"), false);
  assert.equal(store.chats.get("c3@s.whatsapp.net").name, "Three");

  ev.emit("contacts.upsert", [
    { id: "u1@s.whatsapp.net", name: "A" },
    { id: "u2@s.whatsapp.net", name: "B" },
    { id: "u3@s.whatsapp.net", name: "C" }
  ]);
  assert.equal(store.contacts["u1@s.whatsapp.net"], undefined);
  assert.equal(store.contacts["u3@s.whatsapp.net"].name, "C");

  ev.emit("groups.upsert", [{ id: ROOM_JID, subject: "Old", participants: [{ id: OWNER_JID, admin: null }] }]);
  ev.emit("groups.update", [{ id: ROOM_JID, subject: "New" }]);
  ev.emit("group-participants.update", { id: ROOM_JID, participants: [OWNER_JID], action: "promote" });
  assert.equal(store.groupMetadata[ROOM_JID].subject, "New");
  assert.equal(store.groupMetadata[ROOM_JID].participants[0].admin, "admin");

  ev.emit("presence.update", { id: ROOM_JID, presences: { [OWNER_JID]: { lastKnownPresence: "composing" } } });
  assert.equal(store.presences[ROOM_JID][OWNER_JID].lastKnownPresence, "composing");

  ev.emit("messages.upsert", {
    messages: [
      { key: { remoteJid: "j1@s.whatsapp.net", id: "m1" }, message: { conversation: "one" } },
      { key: { remoteJid: "j1@s.whatsapp.net", id: "m2" }, message: { conversation: "two" } },
      { key: { remoteJid: "j1@s.whatsapp.net", id: "m3" }, message: { conversation: "three" } }
    ]
  });
  assert.equal(store.messages["j1@s.whatsapp.net"].length, 2);
  assert.equal(store.loadMessage("j1@s.whatsapp.net", "m1"), undefined);
  assert.equal(store.mostRecentMessage("j1@s.whatsapp.net").key.id, "m3");
  assert.equal(store.loadMessages("j1@s.whatsapp.net", 1, { before: { id: "m3" } })[0].key.id, "m2");

  ev.emit("messages.reaction", [
    { key: { remoteJid: "j1@s.whatsapp.net", id: "m3" }, reaction: { key: { participant: OWNER_JID }, text: "👍" } }
  ]);
  assert.equal(store.loadMessage("j1@s.whatsapp.net", "m3").reactions[0].text, "👍");

  // Evict oldest JID bucket when exceeding maxMessageJids = 2
  store.upsertMessage({ key: { remoteJid: "j2@s.whatsapp.net", id: "x1" }, message: { conversation: "x" } });
  store.upsertMessage({ key: { remoteJid: "j3@s.whatsapp.net", id: "y1" }, message: { conversation: "y" } });
  assert.equal(store.messages["j1@s.whatsapp.net"], undefined);
  assert.equal(store.loadMessage(undefined, "y1").key.id, "y1");

  // Persistence round-trip
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-zo-"));
  const file = path.join(tmp, "store.json");
  try {
    await store.writeToFile(file);
    const restored = makeInMemoryStore();
    assert.equal(await restored.readFromFile(file), true);
    assert.equal(restored.loadMessage("j3@s.whatsapp.net", "y1").message.conversation, "y");
    assert.equal(restored.chats.get("c3@s.whatsapp.net").name, "Three");
    assert.equal(restored.contacts["u3@s.whatsapp.net"].name, "C");
    assert.equal(restored.stats().messages, 2);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("gc (-t, -f, -r, -h) captures full store message cleanly and enforces owner access", async () => {
  const { runtime, tmp } = await createTestRuntime("yuzuken-gc-");
  const sock = mockSock();

  const origId = "ORIG-INTERACTIVE-01";
  const interactiveFull = {
    senderKeyDistributionMessage: { groupId: ROOM_JID, axolotlSenderKeyDistributionMessage: Buffer.from([1, 2, 3]) },
    messageContextInfo: { messageSecret: Buffer.alloc(32, 9) },
    interactiveMessage: {
      body: { text: "Yuzuken · Test" },
      footer: { text: "Footer payload" },
      nativeFlowMessage: {
        buttons: [
          {
            name: "cta_copy",
            buttonParamsJson: JSON.stringify({ display_text: "Copy", copy_code: "HELLO" })
          }
        ],
        messageVersion: 1
      },
      contextInfo: {
        stanzaId: "YUZUKEN-ORDER",
        participant: "0@s.whatsapp.net",
        remoteJid: "status@broadcast",
        quotedMessage: {
          orderMessage: {
            orderId: "YUZUKEN",
            orderTitle: "Yuzuken",
            message: "Verified",
            thumbnail: Buffer.alloc(16, 4)
          }
        }
      }
    }
  };
  runtime.store.upsertMessage({
    key: { id: origId, remoteJid: OWNER_JID, fromMe: true },
    message: interactiveFull
  });

  const replyToOrig = (text, extra = {}) =>
    sendMsg(
      runtime,
      sock,
      {
        extendedTextMessage: {
          text,
          contextInfo: {
            stanzaId: origId,
            participant: OWNER_JID,
            quotedMessage: { conversation: "fallback preview" }
          }
        }
      },
      extra
    );

  try {
    // 1. gc -t exports raw JSON text without senderKeyDistributionMessage
    await replyToOrig("gc -t");
    const textOut = sock.sent[sock.sent.length - 1];
    assert.equal(textOut.kind, "send");
    assert.doesNotMatch(textOut.content.text, /```/);
    const parsedText = JSON.parse(textOut.content.text);
    assert.equal(parsedText.type, "yuzuken-code");
    assert.equal(parsedText.kind, "interactiveMessage");
    assert.equal(parsedText.message.senderKeyDistributionMessage, undefined);
    assert.ok(parsedText.additionalNodes?.some((n) => n.tag === "biz"));
    assert.equal(parsedText.message.interactiveMessage.body.text, "Yuzuken · Test");

    // 2. gc -f sends .json document ready for run
    await replyToOrig("gc -f");
    const docOut = sock.sent[sock.sent.length - 1];
    assert.equal(docOut.kind, "send");
    assert.equal(docOut.content.mimetype, "application/json");
    assert.match(docOut.content.fileName, /\.json$/);
    const parsedDoc = JSON.parse(docOut.content.document.toString("utf8"));
    assert.equal(parsedDoc.type, "yuzuken-code");
    assert.equal(parsedDoc.message.senderKeyDistributionMessage, undefined);

    // 3. gc -r relays exact interactiveMessage with biz node
    await replyToOrig("gc -r");
    const relayOut = sock.sent[sock.sent.length - 1];
    assert.equal(relayOut.kind, "relay");
    assert.ok(relayOut.message instanceof proto.Message);
    assert.equal(relayOut.message.interactiveMessage.footer.text, "Footer payload");
    assert.equal(relayOut.opts?.additionalNodes?.[0]?.tag, "biz");
    assert.equal(Buffer.isBuffer(relayOut.message.messageContextInfo.messageSecret), true);
    assert.equal(relayOut.message.messageContextInfo.messageSecret.length, 32);

    // 4. gc -h renders manual
    await sendMsg(runtime, sock, { conversation: ".gc -h" });
    const helpOut = sock.sent[sock.sent.length - 1];
    assert.match(
      helpOut.message?.interactiveMessage?.footer?.text || helpOut.content?.text || "",
      /GetCode|gc -r/i
    );

    // 5. gc works on conversation and imageMessage
    const imgId = "IMG-01";
    runtime.store.upsertMessage({
      key: { id: imgId, remoteJid: OWNER_JID, fromMe: false },
      message: { imageMessage: { caption: "pic", mimetype: "image/jpeg" } }
    });
    await sendMsg(runtime, sock, {
      extendedTextMessage: {
        text: "gc -t",
        contextInfo: { stanzaId: imgId, participant: OWNER_JID, quotedMessage: { conversation: "" } }
      }
    });
    assert.equal(JSON.parse(sock.sent[sock.sent.length - 1].content.text).kind, "imageMessage");

    // 6. Non-owner is denied
    await replyToOrig("gc -t", { jid: ROOM_JID, participant: GUEST_JID });
    const denyOut = sock.sent[sock.sent.length - 1];
    assert.match(denyOut.message?.interactiveMessage?.footer?.text || denyOut.content?.text || "", /Owner access only/);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("run executes JSON relay files/text, sendMessage JSON, replied JS like sock.query, .js docs, and eval store access", async () => {
  const { runtime, tmp } = await createTestRuntime("yuzuken-run-");
  const sock = mockSock();

  const exportedJson = JSON.stringify({
    type: "yuzuken-code",
    kind: "interactiveMessage",
    additionalNodes: [
      {
        tag: "biz",
        attrs: {},
        content: [
          {
            tag: "interactive",
            attrs: { type: "native_flow", v: "1" },
            content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }]
          }
        ]
      }
    ],
    message: {
      interactiveMessage: {
        body: { text: "Relayed" },
        footer: { text: "Via run" },
        nativeFlowMessage: { messageVersion: 1 }
      }
    }
  });

  const runDirectDoc = async (fileName, mimetype, buf, args = []) => {
    const rawMessage = {
      key: { id: `DOC-${Date.now()}-${Math.random()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message: {
        extendedTextMessage: {
          text: ["run", ...args].join(" "),
          contextInfo: {
            stanzaId: "Q-DOC",
            participant: OWNER_JID,
            quotedMessage: { documentMessage: { fileName, mimetype } }
          }
        }
      }
    };
    const frame = createFrame({ rawMessage, sock, runtime });
    frame.alias = "run";
    frame.prefix = ".";
    frame.args = args;
    frame.argText = args.join(" ");
    frame.download = async () => buf;
    await runCmd(frame);
  };

  try {
    // 1. Reply to .json document -> relays interactiveMessage with biz node
    await runDirectDoc("interactive.json", "application/json", Buffer.from(exportedJson, "utf8"));
    const relayDoc = sock.sent[sock.sent.length - 1];
    assert.equal(relayDoc.kind, "relay");
    assert.equal(relayDoc.message.interactiveMessage.footer.text, "Via run");
    assert.equal(relayDoc.opts?.additionalNodes?.[0]?.tag, "biz");

    // 2. Reply to JSON text -> relays interactiveMessage
    await sendMsg(runtime, sock, {
      extendedTextMessage: {
        text: "run",
        contextInfo: { stanzaId: "Q1", participant: OWNER_JID, quotedMessage: { conversation: exportedJson } }
      }
    });
    assert.equal(sock.sent[sock.sent.length - 1].kind, "relay");
    assert.equal(sock.sent[sock.sent.length - 1].message.interactiveMessage.body.text, "Relayed");

    // 3. Reply to Baileys sendMessage shorthand JSON -> sock.sendMessage
    await sendMsg(runtime, sock, {
      extendedTextMessage: {
        text: "run",
        contextInfo: {
          stanzaId: "Q2",
          participant: OWNER_JID,
          quotedMessage: { conversation: JSON.stringify({ text: "hi from json" }) }
        }
      }
    });
    const sendShort = sock.sent[sock.sent.length - 1];
    assert.equal(sendShort.kind, "send");
    assert.equal(sendShort.content.text, "hi from json");

    // 4. Reply to "sock.query" with "run" -> evaluates and returns [AsyncFunction: query]
    await sendMsg(runtime, sock, {
      extendedTextMessage: {
        text: "run",
        contextInfo: { stanzaId: "Q3", participant: OWNER_JID, quotedMessage: { conversation: "sock.query" } }
      }
    });
    assert.match(sock.sent[sock.sent.length - 1].content.text, /\[AsyncFunction: query\]/);

    // 5. Reply to sock.query({ tag: "iq" }) -> awaits resolved object
    await sendMsg(runtime, sock, {
      extendedTextMessage: {
        text: "run",
        contextInfo: {
          stanzaId: "Q4",
          participant: OWNER_JID,
          quotedMessage: { conversation: 'sock.query({ tag: "iq" })' }
        }
      }
    });
    assert.match(sock.sent[sock.sent.length - 1].content.text, /echoed: \{ tag: 'iq' \}/);

    // 6. Reply to .js document with multi-line async JS
    await runDirectDoc(
      "calc.js",
      "text/javascript",
      Buffer.from("const x = await Promise.resolve(20);\nreturn x + 22;", "utf8")
    );
    assert.equal(sock.sent[sock.sent.length - 1].content.text, "42");

    // 7. Inline run and ! eval both expose live store
    await sendMsg(runtime, sock, { conversation: "run typeof store.loadMessage" });
    assert.equal(sock.sent[sock.sent.length - 1].content.text, "function");
    await sendMsg(runtime, sock, { conversation: "! store.stats()" });
    assert.match(sock.sent[sock.sent.length - 1].content.text, /messages:/);

    // 8. Non-owner denied
    await sendMsg(runtime, sock, { conversation: "run 1 + 1" }, { jid: ROOM_JID, participant: GUEST_JID });
    const denyOut = sock.sent[sock.sent.length - 1];
    assert.match(denyOut.message?.interactiveMessage?.footer?.text || denyOut.content?.text || "", /Owner access only/);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("handleReactionDelete deletes any message on owner ❌, ignores non-owners and bot self-reactions, and dedupes", async () => {
  const { runtime, tmp } = await createTestRuntime("yuzuken-rxdel-");
  const sock = mockSock();
  const recent = new LruCache(64, 10_000);
  const ownerLid = "192703086256253@lid";
  runtime.stores.people.upsert({ lid: ownerLid, pn: OWNER_JID, name: "Johaken" });

  try {
    // 1. Owner reacts ❌ to bot's own interactive/YZK message in group & DM
    const botMsgId = "YZK-INTERACTIVE-01";
    const okGroupBot = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: ROOM_JID, id: botMsgId, fromMe: true },
        reaction: { key: { remoteJid: ROOM_JID, participant: OWNER_JID, id: "RX1", fromMe: false }, text: "❌" }
      },
      sock,
      recent
    );
    assert.equal(okGroupBot, true);
    assert.deepEqual(sock.sent[sock.sent.length - 1].content, {
      delete: { remoteJid: ROOM_JID, id: botMsgId, fromMe: true }
    });

    const dmBotId = "YZK-DM-01";
    const okDmBot = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: OWNER_JID, id: dmBotId, fromMe: true },
        reaction: { key: { remoteJid: OWNER_JID, id: "RX2", fromMe: false }, text: "❌\uFE0F" }
      },
      sock,
      recent
    );
    assert.equal(okDmBot, true);
    assert.deepEqual(sock.sent[sock.sent.length - 1].content, {
      delete: { remoteJid: OWNER_JID, id: dmBotId, fromMe: true }
    });

    // 2. Owner reacts ❌ via @lid to another member's message in a group (uses stored participant)
    const memberMsgId = "MEM-MSG-01";
    runtime.store.upsertMessage({
      key: { remoteJid: ROOM_JID, id: memberMsgId, fromMe: false, participant: GUEST_JID },
      message: { conversation: "spam" }
    });
    const okLidAdmin = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: ROOM_JID, id: memberMsgId, fromMe: false },
        reaction: { key: { remoteJid: ROOM_JID, participant: ownerLid, id: "RX3", fromMe: false }, text: "❌" }
      },
      sock,
      recent
    );
    assert.equal(okLidAdmin, true);
    assert.deepEqual(sock.sent[sock.sent.length - 1].content, {
      delete: { remoteJid: ROOM_JID, id: memberMsgId, fromMe: false, participant: GUEST_JID }
    });

    // 3. Bot's own programmatic ❌ error reaction (fromMe: true, YZK-...) is ignored
    const countBeforeSelf = sock.sent.length;
    const ignoredSelf = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: ROOM_JID, id: "USER-ERR-01", fromMe: false, participant: GUEST_JID },
        reaction: { key: { remoteJid: ROOM_JID, id: "YZK-ERR-99", fromMe: true }, text: "❌" }
      },
      sock,
      recent
    );
    assert.equal(ignoredSelf, false);
    assert.equal(sock.sent.length, countBeforeSelf);

    // 4. Human reacting ❌ from the bot's own phone (fromMe: true, non-YZK id) deletes target
    const phoneTargetId = "PHONE-DEL-01";
    const okPhone = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: ROOM_JID, id: phoneTargetId, fromMe: false, participant: GUEST_JID },
        reaction: { key: { remoteJid: ROOM_JID, id: "3EB012345678", fromMe: true }, text: "❌" }
      },
      sock,
      recent
    );
    assert.equal(okPhone, true);
    assert.deepEqual(sock.sent[sock.sent.length - 1].content, {
      delete: { remoteJid: ROOM_JID, id: phoneTargetId, fromMe: false, participant: GUEST_JID }
    });

    // 5. Non-owner reacting ❌ is ignored
    const countBeforeGuest = sock.sent.length;
    const ignoredGuest = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: ROOM_JID, id: "SAFE-01", fromMe: true },
        reaction: { key: { remoteJid: ROOM_JID, participant: GUEST_JID, id: "RX5", fromMe: false }, text: "❌" }
      },
      sock,
      recent
    );
    assert.equal(ignoredGuest, false);
    assert.equal(sock.sent.length, countBeforeGuest);

    // 6. Non-❌ emoji and empty un-react are ignored
    assert.equal(
      await handleReactionDelete(
        runtime,
        {
          key: { remoteJid: ROOM_JID, id: "SAFE-02", fromMe: true },
          reaction: { key: { remoteJid: ROOM_JID, participant: OWNER_JID, id: "RX6", fromMe: false }, text: "👍" }
        },
        sock,
        recent
      ),
      false
    );
    assert.equal(
      await handleReactionDelete(
        runtime,
        {
          key: { remoteJid: ROOM_JID, id: "SAFE-02", fromMe: true },
          reaction: { key: { remoteJid: ROOM_JID, participant: OWNER_JID, id: "RX7", fromMe: false }, text: "" }
        },
        sock,
        recent
      ),
      false
    );

    // 7. Dedupe cache prevents double-delete for the same target
    const countBeforeDup = sock.sent.length;
    const dup = await handleReactionDelete(
      runtime,
      {
        key: { remoteJid: ROOM_JID, id: botMsgId, fromMe: true },
        reaction: { key: { remoteJid: ROOM_JID, participant: OWNER_JID, id: "RX8", fromMe: false }, text: "❌" }
      },
      sock,
      recent
    );
    assert.equal(dup, false);
    assert.equal(sock.sent.length, countBeforeDup);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
