import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { PendingJoinTracker } from "#hashi/machi.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");

async function createTestRuntime(overrides = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-join-"));
  const base = createDirs(rootDir);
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
      lockFile: path.join(tmp, "fuin.json")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error",
      ...overrides
    }
  });
  await runtime.init();
  return { runtime, tmp };
}

async function cleanupRuntime(runtime, tmp) {
  runtime.stop();
  await Promise.all([
    runtime.stores.people.flush(),
    runtime.stores.threads.flush(),
    runtime.stores.pendingJoins.flush()
  ]);
  await fs.rm(tmp, { recursive: true, force: true });
}

function makeSock(handlers = {}) {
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
    async groupGetInviteInfo(code) {
      if (handlers.groupGetInviteInfo) return handlers.groupGetInviteInfo(code);
      return { id: "120363000000000100@g.us", subject: "open room", size: 42, joinApprovalMode: false };
    },
    async groupAcceptInvite(code) {
      if (handlers.groupAcceptInvite) return handlers.groupAcceptInvite(code);
      return "120363000000000100@g.us";
    },
    async groupMetadata(jid) {
      if (handlers.groupMetadata) return handlers.groupMetadata(jid);
      return { id: jid, subject: "approved room", size: 55, participants: [] };
    }
  };
}

function lastRelay(sock) {
  for (let i = sock.sent.length - 1; i >= 0; i--) {
    if (sock.sent[i].kind === "relay") return sock.sent[i];
  }
  return null;
}

function lastText(sock) {
  const item = sock.sent[sock.sent.length - 1];
  if (!item) return "";
  return item.kind === "relay"
    ? item.message?.interactiveMessage?.footer?.text || ""
    : item.content?.text || "";
}

function msg(id, text, { jid = "6280000000001@s.whatsapp.net", quotedText = null } = {}) {
  if (quotedText) {
    return {
      key: { id, remoteJid: jid, fromMe: false },
      pushName: "Johaken",
      message: {
        extendedTextMessage: {
          text,
          contextInfo: {
            stanzaId: `Q-${id}`,
            participant: jid,
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    };
  }
  return {
    key: { id, remoteJid: jid, fromMe: false },
    pushName: "Johaken",
    message: { conversation: text }
  };
}

test("join validates invite link from arg or reply and rejects invalid input", async () => {
  const { runtime, tmp } = await createTestRuntime();
  const seenCodes = [];
  const sock = makeSock({
    groupGetInviteInfo: async (code) => {
      seenCodes.push(code);
      return { id: "120363000000000101@g.us", subject: "dev room", size: 12, joinApprovalMode: false };
    },
    groupAcceptInvite: async () => "120363000000000101@g.us"
  });

  try {
    await runtime.ingest(msg("INV-BAD", ".join not-a-link"), sock);
    assert.match(lastText(sock), /valid WhatsApp group invite link/);
    assert.equal(seenCodes.length, 0);

    await runtime.ingest(
      msg("INV-REPLY", ".join", { quotedText: "join here https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv" }),
      sock
    );
    assert.deepEqual(seenCodes, ["AbCdEfGhIjKlMnOpQrStUv"]);
    assert.match(lastText(sock), /dev room/);
  } finally {
    await cleanupRuntime(runtime, tmp);
  }
});

test("join enters open group immediately without adding pending record", async () => {
  const { runtime, tmp } = await createTestRuntime();
  const sock = makeSock({
    groupGetInviteInfo: async () => ({
      id: "120363000000000200@g.us",
      subject: "open room",
      size: 42,
      joinApprovalMode: false
    }),
    groupAcceptInvite: async () => "120363000000000200@g.us"
  });

  try {
    await runtime.ingest(msg("OPEN-1", ".join https://chat.whatsapp.com/OpenInviteCode12345678"), sock);
    const relay = lastRelay(sock);
    assert.equal(relay.message.interactiveMessage.body.text, "Joined");
    assert.match(relay.message.interactiveMessage.footer.text, /open room/);
    assert.match(relay.message.interactiveMessage.footer.text, /120363000000000200@g\.us/);
    assert.match(relay.message.interactiveMessage.footer.text, /42/);
    assert.equal((await runtime.adapters.pendingJoin.list()).length, 0);
  } finally {
    await cleanupRuntime(runtime, tmp);
  }
});

test("join tracks approval-required group and auto-replies to original m on approval (deduped)", async () => {
  const { runtime, tmp } = await createTestRuntime();
  const groupJid = "120363000000000300@g.us";
  const sock = makeSock({
    groupGetInviteInfo: async () => ({
      id: groupJid,
      subject: "gated room",
      size: 19,
      joinApprovalMode: true
    }),
    groupAcceptInvite: async () => {
      throw Object.assign(new Error("not-authorized"), { data: { attrs: { text: "not-authorized" } } });
    }
  });

  try {
    const reqMsg = msg("REQ-GATE-1", ".join https://chat.whatsapp.com/GatedInviteCode1234567");
    await runtime.ingest(reqMsg, sock);

    const pendingRelay = lastRelay(sock);
    assert.equal(pendingRelay.message.interactiveMessage.body.text, "Pending Approval");
    assert.match(pendingRelay.message.interactiveMessage.footer.text, /waiting for admin approval/);

    await runtime.ingest(msg("LIST-1", ".join pending"), sock);
    assert.match(lastText(sock), /gated room/);

    const sentBefore = sock.sent.length;
    // Trigger group-participants.update with bot LID
    await runtime.adapters.pendingJoin.handleParticipantsUpdate(
      { id: groupJid, action: "add", participants: ["100000000000001@lid"] },
      sock,
      runtime
    );
    // Firing groups.upsert right after must NOT double-notify
    await runtime.adapters.pendingJoin.handleGroupsUpsert(
      [{ id: groupJid, subject: "gated room", size: 20 }],
      sock,
      runtime
    );

    assert.equal(sock.sent.length, sentBefore + 1);
    const notif = sock.sent[sock.sent.length - 1];
    assert.equal(notif.jid, "6280000000001@s.whatsapp.net");
    assert.equal(notif.message.interactiveMessage.body.text, "Join Approved");
    assert.equal(notif.message.interactiveMessage.contextInfo.stanzaId, "REQ-GATE-1");
    assert.match(notif.message.interactiveMessage.footer.text, /approved/);
    assert.equal((await runtime.adapters.pendingJoin.list()).length, 0);
  } finally {
    await cleanupRuntime(runtime, tmp);
  }
});

test("join detects approval via groups.upsert and handles admin-approval error when flag absent", async () => {
  const { runtime, tmp } = await createTestRuntime();
  const groupJid = "120363000000000400@g.us";
  const sock = makeSock({
    groupGetInviteInfo: async () => ({
      id: groupJid,
      subject: "stealth gate",
      size: 8,
      joinApprovalMode: false
    }),
    groupAcceptInvite: async () => {
      throw new Error("admin-approval required");
    }
  });

  try {
    const reqMsg = msg("REQ-STEALTH", ".join https://chat.whatsapp.com/StealthInviteCode12345");
    await runtime.ingest(reqMsg, sock);
    assert.equal((await runtime.adapters.pendingJoin.list()).length, 1);

    await runtime.adapters.pendingJoin.handleGroupsUpsert(
      [{ id: groupJid, subject: "stealth gate", size: 9 }],
      sock,
      runtime
    );

    const notif = lastRelay(sock);
    assert.equal(notif.message.interactiveMessage.body.text, "Join Approved");
    assert.equal(notif.message.interactiveMessage.contextInfo.stanzaId, "REQ-STEALTH");
    assert.match(notif.message.interactiveMessage.footer.text, /9/);
  } finally {
    await cleanupRuntime(runtime, tmp);
  }
});

test("PendingJoinTracker expires stale entries past TTL without notifying", async () => {
  const { runtime, tmp } = await createTestRuntime();
  const sock = makeSock();
  const tracker = new PendingJoinTracker({
    store: runtime.stores.pendingJoins,
    config: runtime.config,
    ttlMs: 500
  });

  try {
    const groupJid = "120363000000000500@g.us";
    await tracker.track({
      groupJid,
      code: "ExpiredInviteCode123456",
      subject: "old room",
      size: 5,
      chatJid: "6280000000001@s.whatsapp.net",
      requesterJid: "6280000000001@s.whatsapp.net",
      rawMessage: msg("OLD-1", ".join https://chat.whatsapp.com/ExpiredInviteCode123456")
    });
    assert.equal((await tracker.list()).length, 1);

    await new Promise((r) => setTimeout(r, 550));
    const notified = await tracker.notifyApproved(groupJid, null, sock, runtime);
    assert.equal(notified, false);
    assert.equal(sock.sent.length, 0);
    assert.equal((await tracker.list()).length, 0);
  } finally {
    tracker.stop();
    await cleanupRuntime(runtime, tmp);
  }
});
