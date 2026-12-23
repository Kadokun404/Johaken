import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-dry-"));
const base = createDirs(rootDir);
const dirsOverride = {
  ...base,
  data: tmp,
  auth: path.join(tmp, "ninsho"),
  db: path.join(tmp, "tana"),
  cache: path.join(tmp, "ichiji"),
  trash: path.join(tmp, "gomi"),
  archive: path.join(tmp, "archive"),
  archiveIndexFile: path.join(tmp, "tana", "archive.json"),
  pairingFile: path.join(tmp, "tsunagi.txt"),
  botModeFile: path.join(tmp, "jotai.json"),
  lockFile: path.join(tmp, "fuin.json"),
  customThumbFile: path.join(tmp, "monsho.jpg"),
  backups: path.join(tmp, "hokan")
};

function mockSock() {
  const out = [];
  return {
    out,
    user: { id: "15550001234@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      out.push({ kind: "send", jid, content, opts });
      return { key: { id: `M-${out.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      out.push({ kind: "relay", jid, message, opts });
      return { key: { id: `R-${out.length}`, remoteJid: jid, fromMe: true } };
    },
    async groupMetadata() {
      return { subject: "dry run room", participants: [] };
    }
  };
}

let runtime;
try {
  runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride,
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      BOT_PHONE: "15550001234",
      LOG_LEVEL: "info"
    }
  });

  await runtime.start();
  const list = runtime.loader.list();
  assert.equal(runtime.loader.errors.length, 0);
  assert.ok(list.length >= 20, `expected at least 20 commands, got ${list.length}`);

  const sock = mockSock();
  const emit = (text) =>
    runtime.ingest(
      {
        key: { id: `T-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
        pushName: "Johaken",
        message: { conversation: text }
      },
      sock
    );

  await emit(".menu");
  await emit(".ping");
  await emit(".info");

  const relays = sock.out.filter((x) => x.kind === "relay" && x.message?.interactiveMessage?.footer?.text);
  assert.equal(relays.length, 3, `expected 3 footer-first relays, got ${relays.length}`);
  console.log(`dry-run ok · ${list.length} commands · ${relays.length} footer relays verified`);
} finally {
  if (runtime?.stores) {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
  }
  await fs.rm(tmp, { recursive: true, force: true });
}
