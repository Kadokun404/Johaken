import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const USER_JID = "6285555555555@s.whatsapp.net";
const ROOM_JID = "120363000000000888@g.us";

function readZipEntries(zipBuf) {
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "ZIP end-of-central-directory signature missing");

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  let ptr = zipBuf.readUInt32LE(eocdOffset + 16);
  const out = new Map();

  for (let i = 0; i < totalEntries; i++) {
    assert.equal(zipBuf.readUInt32LE(ptr), 0x02014b50, "ZIP central directory header missing");
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localOffset = zipBuf.readUInt32LE(ptr + 42);
    const name = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");

    assert.equal(zipBuf.readUInt32LE(localOffset), 0x04034b50, "ZIP local header missing");
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zipBuf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(rawSlice) : Buffer.from(rawSlice);
    out.set(name, data);

    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return out;
}

async function bootTempRuntime(tmp) {
  const base = createDirs(rootDir);
  const authDir = path.join(tmp, "ninsho");
  const dbDir = path.join(tmp, "tana");
  await fs.mkdir(authDir, { recursive: true });
  await fs.mkdir(dbDir, { recursive: true });
  await fs.writeFile(path.join(authDir, "creds.json"), JSON.stringify({ registered: true }), "utf8");
  await fs.writeFile(path.join(tmp, "shoko.txt"), "secret-cookie", "utf8");

  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: authDir,
      db: dbDir,
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg"),
      ytCookiesFile: path.join(tmp, "shoko.txt"),
      backups: path.join(tmp, "hokan")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  await runtime.stores.rooms.patchNolink(ROOM_JID, { enabled: true });
  return runtime;
}

async function flushAndStop(runtime) {
  runtime.stop();
  await Promise.all([
    runtime.stores.people.flush(),
    runtime.stores.threads.flush(),
    runtime.stores.rooms.store.flush(),
    runtime.stores.botMode.flush(),
    runtime.stores.botLock.flush()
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
        subject: "Backup Test Room",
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
    : item.content?.text || item.content?.caption || "";
}

function lastDoc(sock) {
  for (let i = sock.sent.length - 1; i >= 0; i--) {
    if (sock.sent[i].content?.document) return sock.sent[i].content;
  }
  return null;
}

function emit(runtime, sock, text, { jid = OWNER_JID, participant = undefined } = {}) {
  return runtime.ingest(
    {
      key: { id: `BK-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
      pushName: participant === USER_JID ? "Guest" : "Johaken",
      message: { conversation: text }
    },
    sock
  );
}

test("backup creates clean code, db, full, and DM-only auth archives without leaks", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-backup-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    // 1. Default (code)
    await emit(runtime, sock, "backup");
    const codeDoc = lastDoc(sock);
    assert.ok(codeDoc, "code backup document must be sent");
    assert.equal(codeDoc.mimetype, "application/zip");
    assert.match(codeDoc.fileName, /^yuzuken-code-.*\.zip$/);
    const codeEntries = [...readZipEntries(codeDoc.document).keys()];
    assert.ok(codeEntries.includes("yuzuken/package.json"));
    assert.ok(codeEntries.includes("yuzuken/kaku/hyomen/mokuroku.jpg"));
    assert.equal(codeEntries.some((n) => n.endsWith("/.env")), false);
    assert.equal(codeEntries.some((n) => n.includes("/kiroku/")), false);
    assert.equal(codeEntries.some((n) => n.includes("/archive/")), false);
    assert.equal(codeEntries.some((n) => n.includes("/node_modules/")), false);

    // 2. Database scope
    await emit(runtime, sock, "backup db");
    const dbDoc = lastDoc(sock);
    assert.match(dbDoc.fileName, /^yuzuken-db-.*\.zip$/);
    const dbEntries = readZipEntries(dbDoc.document);
    assert.ok(dbEntries.has("yuzuken/kiroku/jotai.json"));
    assert.ok(dbEntries.has("yuzuken/kiroku/fuin.json"));
    assert.ok(dbEntries.has("yuzuken/kiroku/tana/heya.json"));
    assert.equal([...dbEntries.keys()].some((n) => n.includes("/ninsho/")), false);
    assert.equal([...dbEntries.keys()].some((n) => n.includes("shoko.txt")), false);
    assert.equal([...dbEntries.keys()].some((n) => n.endsWith("/.env")), false);

    // 3. Full scope (code + db, excluding auth/.env/backups/node_modules)
    await emit(runtime, sock, "backup full");
    const fullDoc = lastDoc(sock);
    assert.match(fullDoc.fileName, /^yuzuken-full-.*\.zip$/);
    const fullEntries = [...readZipEntries(fullDoc.document).keys()];
    assert.ok(fullEntries.includes("yuzuken/package.json"));
    assert.ok(fullEntries.includes("yuzuken/kiroku/jotai.json"));
    assert.equal(fullEntries.some((n) => n.includes("/ninsho/")), false);
    assert.equal(fullEntries.some((n) => n.includes("/hokan/")), false);
    assert.equal(fullEntries.some((n) => n.includes("shoko.txt")), false);
    assert.equal(fullEntries.some((n) => n.endsWith("/.env")), false);
    assert.equal(fullEntries.some((n) => n.includes("/node_modules/")), false);

    // 4. Auth refused in group, allowed in private DM
    const beforeGroupAuth = sock.sent.length;
    await emit(runtime, sock, "backup auth", { jid: ROOM_JID, participant: OWNER_JID });
    assert.match(lastText(sock), /private chat/i);
    assert.equal(sock.sent.slice(beforeGroupAuth).some((s) => s.content?.document), false);

    await emit(runtime, sock, "backup auth");
    const authDoc = lastDoc(sock);
    assert.match(authDoc.fileName, /^yuzuken-auth-.*\.zip$/);
    const authEntries = [...readZipEntries(authDoc.document).keys()];
    assert.ok(authEntries.includes("yuzuken/kiroku/ninsho/creds.json"));

    // Getting an auth snapshot inside a group must also be refused
    const beforeGetAuth = sock.sent.length;
    await emit(runtime, sock, `backup get ${authDoc.fileName}`, { jid: ROOM_JID, participant: OWNER_JID });
    assert.match(lastText(sock), /private chat/i);
    assert.equal(sock.sent.slice(beforeGetAuth).some((s) => s.content?.document), false);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("backup list, get, clean, retention cap, owner guard, and menu hiding work", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-bk-ops-"));
  const runtime = await bootTempRuntime(tmp);
  const sock = makeSock();

  try {
    // Non-owner rejected
    const beforeGuest = sock.sent.length;
    await emit(runtime, sock, ".backup", { jid: ROOM_JID, participant: USER_JID });
    assert.match(lastText(sock), /Owner access only/);
    assert.equal(sock.sent.slice(beforeGuest).some((s) => s.content?.document), false);

    // Retention cap: creating 6 keeps only 5
    for (let i = 0; i < 6; i++) {
      await runtime.adapters.backup.create("db");
    }
    const saved = await runtime.adapters.backup.list();
    assert.equal(saved.length, 5);

    await emit(runtime, sock, "backup list");
    assert.match(lastText(sock), /Backups|yuzuken-db-/);

    const beforeGet = sock.sent.length;
    await emit(runtime, sock, "backup get 1");
    assert.equal(sock.sent.slice(beforeGet).filter((s) => s.content?.document).length, 1);

    await emit(runtime, sock, "backup clean");
    assert.match(lastText(sock), /Removed 5 backup archive/);
    assert.equal((await runtime.adapters.backup.list()).length, 0);

    // Hidden from .menu and .menu guide
    const publicCount = runtime.loader.list().filter((c) => c.menu === true).length;
    await emit(runtime, sock, ".menu");
    assert.ok(lastText(sock).includes(`${publicCount} commands`));
    assert.doesNotMatch(lastText(sock), /\bbackup\b/i);

    await emit(runtime, sock, ".menu guide");
    assert.ok(lastText(sock).includes(`Complete feature guide (${publicCount} commands)`));
    assert.doesNotMatch(lastText(sock), /\bbackup\b/i);
  } finally {
    await flushAndStop(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
