import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const USER_JID = "6285555555555@s.whatsapp.net";
const ROOM_JID = "120363000000000777@g.us";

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
  runtime.stop();
  await Promise.all([
    runtime.stores.people.flush(),
    runtime.stores.threads.flush(),
    runtime.stores.botMode.flush(),
    runtime.stores.botLock.flush()
  ]);
}

function makeSock(botName = "Yuzuken") {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: botName },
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
        subject: "Mode Test Room",
        participants: [
          { id: "15550001234@s.whatsapp.net", admin: "admin" },
          { id: OWNER_JID, admin: "superadmin" },
          { id: USER_JID, admin: null }
        ]
      };
    }
  };
}

function lastText(sock) {
  const item = sock.sent[sock.sent.length - 1];
  if (!item) return "";
  return item.kind === "relay"
    ? item.message?.interactiveMessage?.footer?.text || ""
    : item.content?.text || "";
}

function emit(runtime, sock, text, { jid = OWNER_JID, participant = undefined, fromMe = false, id = null } = {}) {
  return runtime.ingest(
    {
      key: { id: id || `M-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe },
      pushName: fromMe ? "Yuzuken" : participant === USER_JID ? "Guest" : "Johaken",
      message: { conversation: text }
    },
    sock
  );
}

test("jotai.json and fuin.json persist across runtime restarts", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-mode-persist-"));
  try {
    const r1 = await bootTempRuntime(tmp);
    assert.equal(r1.stores.botMode.isPublic(), true);
    assert.equal(r1.stores.botLock.isLocked("Yuzuken"), false);

    const s1 = makeSock();
    await emit(r1, s1, ".self");
    await emit(r1, s1, ".lock");
    await emit(r1, s1, ".unlock");
    await emit(r1, s1, ".lock Yuzuken");
    await flushAndStop(r1);

    const modeRaw = JSON.parse(await fs.readFile(path.join(tmp, "jotai.json"), "utf8"));
    const lockRaw = JSON.parse(await fs.readFile(path.join(tmp, "fuin.json"), "utf8"));
    assert.equal(modeRaw.isPublic, false);
    assert.equal(lockRaw.isLocked, false);
    assert.deepEqual(lockRaw.lockedNames, ["yuzuken"]);

    const r2 = await bootTempRuntime(tmp);
    assert.equal(r2.stores.botMode.isPublic(), false);
    assert.equal(r2.stores.botLock.isLocked("Yuzuken"), true);
    assert.equal(r2.stores.botLock.isLocked("OtherBot"), false);
    await flushAndStop(r2);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test(".self ignores non-owners in groups while allowing owner and fromMe; .public restores access", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-self-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    await emit(runtime, sock, ".self");
    assert.match(lastText(sock), /Self mode/);

    const countBeforeGuest = sock.sent.length;
    await emit(runtime, sock, ".info", { jid: ROOM_JID, participant: USER_JID });
    assert.equal(sock.sent.length, countBeforeGuest, "non-owner must be ignored in self mode");

    await emit(runtime, sock, ".info", { jid: ROOM_JID, participant: OWNER_JID });
    assert.ok(sock.sent.length > countBeforeGuest, "owner must still work in self mode");

    const countBeforeSelf = sock.sent.length;
    await emit(runtime, sock, ".info", { jid: ROOM_JID, fromMe: true, id: "HUMAN-SELF-1" });
    assert.ok(sock.sent.length > countBeforeSelf, "fromMe non-bot-frame must work in self mode");

    // YZK- self frames must still be blocked to avoid infinite loops
    const countBeforeLoop = sock.sent.length;
    await emit(runtime, sock, ".info", { jid: ROOM_JID, fromMe: true, id: "YZK-LOOP-1" });
    assert.equal(sock.sent.length, countBeforeLoop);

    await emit(runtime, sock, ".public");
    assert.match(lastText(sock), /Public mode/);

    const countBeforePublicGuest = sock.sent.length;
    await emit(runtime, sock, ".info", { jid: ROOM_JID, participant: USER_JID });
    assert.equal(sock.sent.length, countBeforePublicGuest + 1);

    // Human fromMe commands from the bot phone work with owner access in Public mode
    const countBeforePublicSelf = sock.sent.length;
    await emit(runtime, sock, "! 2 + 2", { jid: ROOM_JID, fromMe: true, id: "HUMAN-PUBLIC-1" });
    assert.equal(sock.sent.length, countBeforePublicSelf + 1);
    assert.equal(lastText(sock), "4");

    // YZK- self frames must still be blocked in Public mode to avoid infinite loops
    const countBeforePublicLoop = sock.sent.length;
    await emit(runtime, sock, ".info", { jid: ROOM_JID, fromMe: true, id: "YZK-LOOP-2" });
    assert.equal(sock.sent.length, countBeforePublicLoop);

    // Messages from the bot's own PN are recognized as owner even without fromMe
    const botFrame = await emit(runtime, sock, "! 3 + 3", {
      jid: ROOM_JID,
      participant: "15550001234@s.whatsapp.net",
      fromMe: false,
      id: "BOT-PN-1"
    });
    assert.equal(botFrame.isOwner, true);
    assert.equal(lastText(sock), "6");
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test(".lock ignores everyone including owner commands except owner .unlock", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-lock-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    await emit(runtime, sock, ".lock");
    assert.match(lastText(sock), /locked globally/);

    const baseline = sock.sent.length;
    await emit(runtime, sock, ".info", { jid: ROOM_JID, participant: USER_JID });
    await emit(runtime, sock, ".menu", { jid: OWNER_JID });
    await emit(runtime, sock, ".ping", { jid: OWNER_JID });
    await emit(runtime, sock, ".self", { jid: OWNER_JID });
    assert.equal(sock.sent.length, baseline, "locked bot must ignore all commands except owner unlock");

    await emit(runtime, sock, ".unlock", { jid: ROOM_JID, participant: USER_JID });
    assert.equal(sock.sent.length, baseline, "non-owner cannot unlock");

    await emit(runtime, sock, "unlock", { jid: OWNER_JID });
    assert.equal(sock.sent.length, baseline + 1);
    assert.match(lastText(sock), /unlocked/);

    await emit(runtime, sock, ".ping", { jid: OWNER_JID });
    assert.match(lastText(sock), /Latency/);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("per-bot-name lock only blocks matching bot name and non-owner cannot toggle modes", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-namelock-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock("Yuzuken");

  try {
    // Non-owner rejected for mode commands in group
    for (const cmd of [".self", ".public", ".lock", ".unlock"]) {
      await emit(runtime, sock, cmd, { jid: ROOM_JID, participant: USER_JID });
      assert.match(lastText(sock), /Owner access only/);
    }

    await emit(runtime, sock, ".lock OtherBot", { jid: OWNER_JID });
    await emit(runtime, sock, ".ping", { jid: OWNER_JID });
    assert.match(lastText(sock), /Latency/);

    await emit(runtime, sock, ".lock Yuzuken", { jid: OWNER_JID });
    const count = sock.sent.length;
    await emit(runtime, sock, ".menu", { jid: OWNER_JID });
    assert.equal(sock.sent.length, count, "matching locked bot name must ignore commands");

    await emit(runtime, sock, ".unlock Yuzuken", { jid: OWNER_JID });
    assert.match(lastText(sock), /Unlocked bot name/);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("ping uses emoji reaction and no command uses tofu-box punctuation reactions", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-react-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    await emit(runtime, sock, ".ping", { jid: OWNER_JID });
    const reactCall = sock.sent.find((s) => s.content?.react);
    assert.equal(reactCall?.content?.react?.text, "⚡");

    const badReactRe = /\.react\(\s*["'](?:·|…|✓|✕|!)["']\s*\)/;
    async function walk(dir) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (e.name.endsWith(".js")) {
          const text = await fs.readFile(full, "utf8");
          assert.equal(badReactRe.test(text), false, `Found tofu-box reaction in ${e.name}`);
        }
      }
    }
    await walk(path.join(rootDir, "waza"));
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test(".self and .public reply with 'Already self' / 'Already public' without mutating updatedAt", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-already-mode-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    assert.equal(runtime.stores.botMode.isPublic(), true);
    assert.equal(runtime.stores.botMode.isSelf(), false);
    const initialUpdatedAt = runtime.stores.botMode.get().updatedAt;

    await emit(runtime, sock, ".public", { jid: OWNER_JID });
    assert.equal(lastText(sock), "Already public");
    assert.equal(runtime.stores.botMode.get().updatedAt, initialUpdatedAt);

    await emit(runtime, sock, ".self", { jid: OWNER_JID });
    assert.match(lastText(sock), /Self mode/);
    assert.equal(runtime.stores.botMode.isPublic(), false);
    assert.equal(runtime.stores.botMode.isSelf(), true);
    const selfUpdatedAt = runtime.stores.botMode.get().updatedAt;
    assert.ok(selfUpdatedAt);

    await emit(runtime, sock, ".self", { jid: OWNER_JID });
    assert.equal(lastText(sock), "Already self");
    assert.equal(runtime.stores.botMode.get().updatedAt, selfUpdatedAt);

    await emit(runtime, sock, ".public", { jid: OWNER_JID });
    assert.match(lastText(sock), /Public mode/);
    const pubUpdatedAt = runtime.stores.botMode.get().updatedAt;
    assert.ok(pubUpdatedAt);

    await emit(runtime, sock, ".public", { jid: OWNER_JID });
    assert.equal(lastText(sock), "Already public");
    assert.equal(runtime.stores.botMode.get().updatedAt, pubUpdatedAt);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("Self mode blocks non-owners, anti-link, and welcome cards while allowing owner LID via roomMeta and human fromMe", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-self-strict-"));
  const runtime = await bootTempRuntime(tmp);
  const ownerLid = "900000000000001@lid";
  const sock = makeSock();
  const baseGroupMetadata = sock.groupMetadata.bind(sock);
  sock.groupMetadata = async (jid) => {
    const meta = await baseGroupMetadata(jid);
    return {
      ...meta,
      participants: [
        ...meta.participants,
        { id: ownerLid, lid: ownerLid, phoneNumber: OWNER_JID, admin: "superadmin" }
      ]
    };
  };

  try {
    await runtime.stores.rooms.patchNolink(ROOM_JID, { enabled: true });
    await runtime.stores.rooms.patchGreet(ROOM_JID, { enabled: true });

    await emit(runtime, sock, ".self", { jid: OWNER_JID });
    assert.match(lastText(sock), /Self mode/);
    const baseline = sock.sent.length;

    // Non-owner regular cmd, owner-only cmd, DM, and anti-link violation are all silent
    await emit(runtime, sock, ".info", { jid: ROOM_JID, participant: USER_JID });
    await emit(runtime, sock, ".self", { jid: ROOM_JID, participant: USER_JID });
    await emit(runtime, sock, ".public", { jid: ROOM_JID, participant: USER_JID });
    await emit(runtime, sock, ".ping", { jid: USER_JID });
    await emit(runtime, sock, "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQr", {
      jid: ROOM_JID,
      participant: USER_JID
    });
    assert.equal(sock.sent.length, baseline, "non-owner traffic and anti-link must be silent in self mode");

    // Automatic welcome/goodbye cards are silent in Self mode
    await runtime.adapters.roomOps.onParticipantChange({ id: ROOM_JID, participants: [USER_JID], action: "add" }, sock);
    assert.equal(sock.sent.length, baseline, "welcome cards must be silent in self mode");

    // Owner in group via @lid resolved only through roomMeta.participants[].phoneNumber works
    const lidFrame = await emit(runtime, sock, ".mode", { jid: ROOM_JID, participant: ownerLid });
    assert.equal(lidFrame.isOwner, true);
    assert.equal(sock.sent.length, baseline + 1);
    assert.match(lastText(sock), /Self/);

    // Human fromMe works in both group and non-owner DM, while YZK- self frame stays blocked
    await emit(runtime, sock, ".ping", { jid: ROOM_JID, fromMe: true, id: "HUMAN-GRP-1" });
    assert.equal(sock.sent.length, baseline + 3); // react + reply
    const afterGrp = sock.sent.length;

    await emit(runtime, sock, ".mode", { jid: USER_JID, fromMe: true, id: "HUMAN-DM-1" });
    assert.equal(sock.sent.length, afterGrp + 1);
    assert.match(lastText(sock), /Self/);

    await emit(runtime, sock, ".mode", { jid: ROOM_JID, fromMe: true, id: "YZK-SELF-BLOCK" });
    assert.equal(sock.sent.length, afterGrp + 1, "YZK- self frame must remain blocked");

    // Restoring Public mode resumes automatic welcome cards
    await emit(runtime, sock, ".public", { jid: OWNER_JID });
    const afterPub = sock.sent.length;
    await runtime.adapters.roomOps.onParticipantChange({ id: ROOM_JID, participants: [USER_JID], action: "add" }, sock);
    assert.ok(sock.sent.length > afterPub, "welcome cards must resume in public mode");
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("SELF_MODE=1 boots fresh store into Self mode and blocks non-owners immediately", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-env-self-"));
  const runtime = await bootTempRuntime(tmp, { SELF_MODE: "1" });
  const sock = makeSock();

  try {
    assert.equal(runtime.stores.botMode.isPublic(), false);
    assert.equal(runtime.stores.botMode.isSelf(), true);

    await emit(runtime, sock, ".info", { jid: ROOM_JID, participant: USER_JID });
    assert.equal(sock.sent.length, 0, "non-owner must be blocked immediately when SELF_MODE=1");

    await emit(runtime, sock, ".self", { jid: OWNER_JID });
    assert.equal(lastText(sock), "Already self");
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

