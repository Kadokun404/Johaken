import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { FileManager } from "#hashi/shorui.js";
import { createFrame } from "#tsushin/waku.js";
import fileCmd from "#waza/ne/shorui.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const USER_JID = "6285555555555@s.whatsapp.net";
const ROOM_JID = "120363000000000666@g.us";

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
    },
    async groupMetadata() {
      return {
        subject: "File Lab",
        participants: [
          { id: OWNER_JID, admin: "superadmin" },
          { id: USER_JID, admin: null }
        ]
      };
    }
  };
}

function lastFooter(sock) {
  const r = sock.relayed.at(-1);
  if (r?.message?.interactiveMessage?.footer?.text) {
    return r.message.interactiveMessage.footer.text;
  }
  const s = sock.sent.at(-1);
  return s?.content?.text || s?.content?.caption || "";
}

function emit(runtime, sock, text, { jid = OWNER_JID, participant = undefined, quotedText = null } = {}) {
  const message = quotedText
    ? {
        extendedTextMessage: {
          text,
          contextInfo: {
            stanzaId: "Q-F",
            participant: OWNER_JID,
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    : { conversation: text };

  return runtime.ingest(
    {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
      pushName: jid === OWNER_JID || participant === OWNER_JID ? "Johaken" : "Guest",
      message
    },
    sock
  );
}

async function bootIsolatedRuntime(tmp) {
  await fs.copyFile(path.join(rootDir, "package.json"), path.join(tmp, "package.json"));
  await fs.symlink(path.join(rootDir, "kaku"), path.join(tmp, "kaku"));
  await fs.symlink(path.join(rootDir, "node_modules"), path.join(tmp, "node_modules"));
  const commandsDir = path.join(tmp, "waza");
  await fs.mkdir(path.join(commandsDir, "ne"), { recursive: true });
  await fs.copyFile(path.join(rootDir, "waza", "ne", "shorui.js"), path.join(commandsDir, "ne", "shorui.js"));
  await fs.writeFile(path.join(tmp, "sample.txt"), "hello world\nline 2", "utf8");

  const base = createDirs(tmp);
  const runtime = new YuzukenRuntime({
    rootDir: tmp,
    dirsOverride: {
      ...base,
      commands: commandsDir,
      defaultThumbFile: path.join(rootDir, "kaku", "hyomen", "mokuroku.jpg")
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
  return runtime;
}

async function stopRuntime(runtime) {
  runtime.stop();
  await Promise.all([
    runtime.stores.people.flush(),
    runtime.stores.threads.flush(),
    runtime.stores.rooms.store.flush(),
    runtime.stores.botMode.flush(),
    runtime.stores.botLock.flush()
  ]);
}

test("FileManager handles root jail, symlink escape, archive soft-delete, restore, and empty", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-fm-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-out-"));
  const fm = new FileManager({
    rootDir: tmp,
    archiveDir: path.join(tmp, "archive"),
    indexFile: path.join(tmp, "kiroku", "tana", "archive.json")
  });

  try {
    await fs.writeFile(path.join(outside, "secret.txt"), "nope", "utf8");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(tmp, "link.txt"));

    // Traversal and symlink escape blocked
    assert.equal((await fm.readText("../etc/passwd")).ok, false);
    assert.equal((await fm.readText("link.txt")).ok, false);
    assert.equal((await fm.remove(".")).ok, false);
    assert.equal((await fm.remove("archive")).ok, false);

    // Write, protect overwrite, replace
    assert.equal((await fm.write("docs/a.txt", "first")).ok, true);
    assert.equal((await fm.write("docs/a.txt", "second")).ok, false);
    assert.equal((await fm.write("docs/a.txt", "second", { replace: true })).replaced, true);

    // Move dir into self blocked
    assert.equal((await fm.move("docs", "docs/sub")).ok, false);

    // Soft-delete file -> archive/
    const delFile = await fm.remove("docs/a.txt");
    assert.equal(delFile.ok, true);
    assert.equal(delFile.purged, false);
    assert.match(delFile.archiveRel, /^archive\/.*\/docs\/a\.txt$/);
    assert.equal(await fs.access(path.join(tmp, "docs", "a.txt")).then(() => true, () => false), false);
    assert.equal(await fs.access(path.join(tmp, delFile.archiveRel)).then(() => true, () => false), true);

    // Soft-delete already archived path without purge rejected
    assert.equal((await fm.remove(delFile.archiveRel)).ok, false);

    // Soft-delete folder -> archive/
    await fs.writeFile(path.join(tmp, "docs", "b.txt"), "folder file", "utf8");
    const delDir = await fm.remove("docs");
    assert.equal(delDir.ok, true);
    assert.equal(delDir.isDir, true);

    const archived = await fm.listArchive();
    assert.equal(archived.length, 2);

    // Restore folder first, then file with conflict guard -> -r
    assert.equal((await fm.restore("2")).ok, true);
    assert.equal(await fs.readFile(path.join(tmp, "docs", "b.txt"), "utf8"), "folder file");

    await fs.writeFile(path.join(tmp, "docs", "a.txt"), "existing", "utf8");
    assert.equal((await fm.restore("1")).ok, false);
    assert.equal((await fm.restore("1", { replace: true })).ok, true);
    assert.equal(await fs.readFile(path.join(tmp, "docs", "a.txt"), "utf8"), "second");

    // Delete & empty archive
    await fm.remove("docs/a.txt");
    const emptied = await fm.emptyArchive();
    assert.equal(emptied.removed, 1);
    assert.equal((await fm.listArchive()).length, 0);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("file command handles ls, mkdir, add, replace, cat, get, mv, cp, del->archive, restore, and waza sync", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-fcmd-"));
  const runtime = await bootIsolatedRuntime(tmp);
  const sock = makeSock();

  try {
    await emit(runtime, sock, "file ls");
    assert.match(lastFooter(sock), /sample\.txt/);

    await emit(runtime, sock, "file mkdir notes");
    assert.match(lastFooter(sock), /Created/);

    // Add via quoted text (strips markdown fence)
    await emit(runtime, sock, "file -a notes/todo.txt", { quotedText: "```txt\nbuy milk\n```" });
    assert.match(lastFooter(sock), /File Added|Created/);
    assert.equal(await fs.readFile(path.join(tmp, "notes", "todo.txt"), "utf8"), "buy milk");

    // Overwrite blocked without -r, allowed with file replace
    await emit(runtime, sock, "file -a notes/todo.txt", { quotedText: "updated" });
    assert.match(lastFooter(sock), /Add -r to replace/);
    await emit(runtime, sock, "file replace notes/todo.txt", { quotedText: "updated" });
    assert.match(lastFooter(sock), /Replaced/);

    // Inline multi-line add
    await emit(runtime, sock, "file -a notes/inline.txt\nline one\nline two");
    assert.equal(await fs.readFile(path.join(tmp, "notes", "inline.txt"), "utf8"), "line one\nline two");

    // Cat, info, get
    await emit(runtime, sock, "file cat notes/todo.txt");
    assert.match(lastFooter(sock), /updated/);

    await emit(runtime, sock, "file info notes/inline.txt");
    assert.match(lastFooter(sock), /Lines/);

    await emit(runtime, sock, "file get notes/todo.txt");
    assert.equal(sock.sent.at(-1)?.content?.fileName, "todo.txt");

    // Copy & rename
    await emit(runtime, sock, "file cp notes/todo.txt notes/copy.txt");
    assert.match(lastFooter(sock), /Copied/);
    await emit(runtime, sock, "file rename notes/copy.txt notes/renamed.txt");
    assert.match(lastFooter(sock), /Moved/);

    // Del moves to archive/, list archive, restore
    await emit(runtime, sock, "file del notes/renamed.txt");
    assert.match(lastFooter(sock), /Moved to archive\//);
    assert.match(lastFooter(sock), /file restore 1/);

    await emit(runtime, sock, "file archive");
    assert.match(lastFooter(sock), /notes\/renamed\.txt/);

    await emit(runtime, sock, "file restore 1");
    assert.match(lastFooter(sock), /Restored/);
    assert.equal(await fs.readFile(path.join(tmp, "notes", "renamed.txt"), "utf8"), "updated");

    // Direct document attachment adds file with doc name when path omitted
    const rawDoc = {
      key: { id: `DOC-${Date.now()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message: {
        documentWithCaptionMessage: {
          message: {
            documentMessage: { caption: "file -a", fileName: "attached.txt", mimetype: "text/plain" }
          }
        }
      }
    };
    const frame = createFrame({ rawMessage: rawDoc, sock, runtime });
    frame.prefix = ".";
    frame.alias = "file";
    frame.argText = "-a";
    frame.args = ["-a"];
    frame.download = async () => Buffer.from("from doc", "utf8");
    await fileCmd(frame);
    assert.equal(await fs.readFile(path.join(tmp, "attached.txt"), "utf8"), "from doc");

    // Modifying waza/ auto-reloads plugins
    const newPlug = `
const yuzuken = async (f) => f.ok("yo");
yuzuken.menu = false;
yuzuken.meta = { name: "Ping2", cmd: ["ping2"], desc: "test", category: "base" };
export default yuzuken;
`;
    await emit(runtime, sock, "file -a waza/kihon/ping2.js", { quotedText: newPlug });
    assert.match(lastFooter(sock), /Reloaded/);
    assert.ok(runtime.loader.get("ping2"));

    await emit(runtime, sock, "file del waza/kihon/ping2.js");
    assert.equal(runtime.loader.get("ping2"), null);

    // Non-owner blocked
    await emit(runtime, sock, ".file ls", { jid: ROOM_JID, participant: USER_JID });
    assert.match(lastFooter(sock), /Owner access only/);
  } finally {
    await stopRuntime(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
