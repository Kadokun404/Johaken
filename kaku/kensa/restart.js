import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import restartCmd from "#waza/ne/saikido.js";
import sysCmd from "#waza/ne/taikaku.js";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { createFrame } from "#tsushin/waku.js";
import { bindEvents } from "#tsushin/kiki.js";

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      sent.push({ jid, content, opts });
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
    }
  };
}

test("restart sends 'wait...' quoting sender and sends 'im back, let's play together!' quoting sender after reboot", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-restart-"));
  const rootDir = path.resolve(import.meta.dirname, "..", "..");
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

  const origExit = process.exit;
  let exitCalled = false;
  process.exit = () => {
    exitCalled = true;
  };

  let runtime1;
  let runtime2;
  try {
    runtime1 = new YuzukenRuntime({
      rootDir,
      dirsOverride,
      env: {
        ...process.env,
        YUZUKEN_DRY_RUN: "1",
        OWNER_NUMBERS: "6280000000001",
        BOT_PHONE: "15550001234"
      }
    });
    await runtime1.init();

    const sock1 = makeSock();
    const rawMsg = {
      key: {
        id: "SENDER-MSG-42",
        remoteJid: "120363000000000999@g.us",
        participant: "6280000000001@s.whatsapp.net",
        fromMe: false
      },
      pushName: "Johaken",
      message: { conversation: "restart" }
    };
    const frame = createFrame({ rawMessage: rawMsg, sock: sock1, runtime: runtime1 });
    frame.alias = "restart";
    assert.ok(!sysCmd.meta.cmd.includes("restart"), "root.sys must not contain restart alias");
    assert.equal(restartCmd.meta.id, "root.restart");
    assert.equal(runtime1.loader.resolve("restart")?.id, "root.restart");
    await restartCmd(frame);

    assert.equal(sock1.sent.length, 1);
    assert.equal(sock1.sent[0].content.text, "wait...");
    assert.equal(sock1.sent[0].opts.quoted.key.id, "SENDER-MSG-42");

    // Simulate process restart with new runtime reading persisted saikido.json
    runtime2 = new YuzukenRuntime({
      rootDir,
      dirsOverride,
      env: {
        ...process.env,
        YUZUKEN_DRY_RUN: "1",
        OWNER_NUMBERS: "6280000000001",
        BOT_PHONE: "15550001234"
      }
    });
    await runtime2.init();

    const sock2 = makeSock();
    let handler;
    const mockClient = {
      onEvents(fn) {
        handler = fn;
      },
      async handleConnection() {
        return "open";
      }
    };
    bindEvents(runtime2, mockClient);
    await handler({ "connection.update": { connection: "open" } }, sock2);

    assert.equal(sock2.sent.length, 1);
    assert.equal(sock2.sent[0].jid, "120363000000000999@g.us");
    assert.equal(sock2.sent[0].content.text, "im back, let's play together!");
    assert.equal(sock2.sent[0].opts.quoted.key.id, "SENDER-MSG-42");

    // Subsequent open event must not duplicate the message
    await handler({ "connection.update": { connection: "open" } }, sock2);
    assert.equal(sock2.sent.length, 1);

    await new Promise((r) => setTimeout(r, 700));
    assert.equal(exitCalled, true);
  } finally {
    process.exit = origExit;
    if (runtime1?.stores) {
      await Promise.all([runtime1.stores.people.flush(), runtime1.stores.threads.flush()]);
    }
    if (runtime2?.stores) {
      await Promise.all([runtime2.stores.people.flush(), runtime2.stores.threads.flush()]);
    }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
