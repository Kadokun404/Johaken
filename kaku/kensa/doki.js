import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { bindEvents } from "#tsushin/kiki.js";

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      sent.push({ kind: "send", jid, content, opts });
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      sent.push({ kind: "relay", jid, message, opts });
      return { key: { id: `R-${sent.length}`, remoteJid: jid, fromMe: true } };
    }
  };
}

function lastText(sock) {
  const item = sock.sent[sock.sent.length - 1];
  if (!item) return "";
  if (item.kind === "relay") {
    return item.message?.interactiveMessage?.footer?.text || "";
  }
  return item.content?.text || "";
}

test("git manager supports status, fetch, pull with auto PM2 restart reply, pull -n, and owner guard", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-git-"));
  const remoteDir = path.join(tmp, "origin.git");
  const authorDir = path.join(tmp, "author");
  const botDir = path.join(tmp, "bot");
  const stateDir = path.join(tmp, "kiroku");
  const rootDir = path.resolve(import.meta.dirname, "..", "..");
  const base = createDirs(rootDir);

  const dirsOverride = {
    ...base,
    root: botDir,
    data: stateDir,
    auth: path.join(stateDir, "ninsho"),
    db: path.join(stateDir, "tana"),
    cache: path.join(stateDir, "ichiji"),
    trash: path.join(stateDir, "gomi"),
    archive: path.join(tmp, "archive"),
    archiveIndexFile: path.join(stateDir, "tana", "archive.json"),
    pairingFile: path.join(stateDir, "tsunagi.txt"),
    botModeFile: path.join(stateDir, "jotai.json"),
    lockFile: path.join(stateDir, "fuin.json"),
    customThumbFile: path.join(stateDir, "monsho.jpg"),
    backups: path.join(stateDir, "hokan")
  };

  const origExit = process.exit;
  let exitCount = 0;
  process.exit = () => {
    exitCount++;
  };

  let runtime1;
  let runtime2;
  try {
    await git(tmp, ["init", "--bare", "-b", "main", remoteDir]);
    await git(tmp, ["clone", remoteDir, authorDir]);
    await git(authorDir, ["config", "user.email", "test@yuzuken.dev"]);
    await git(authorDir, ["config", "user.name", "Johaken"]);
    await git(authorDir, ["checkout", "-B", "main"]);
    await fs.writeFile(path.join(authorDir, "README.md"), "initial\n", "utf8");
    await git(authorDir, ["add", "README.md"]);
    await git(authorDir, ["commit", "-m", "chore: initial commit"]);
    await git(authorDir, ["push", "-u", "origin", "main"]);
    await git(tmp, ["clone", remoteDir, botDir]);

    const makeRuntime = () =>
      new YuzukenRuntime({
        rootDir,
        dirsOverride,
        env: {
          ...process.env,
          YUZUKEN_DRY_RUN: "1",
          DISPLAY_MODE: "footer",
          OWNER_NUMBERS: "6280000000001",
          BOT_PHONE: "15550001234",
          LOG_LEVEL: "error"
        }
      });

    runtime1 = makeRuntime();
    await runtime1.init();
    const sock1 = makeSock();
    const send = (text, opts = {}) =>
      runtime1.ingest(
        {
          key: {
            id: opts.id || `GIT-${Date.now()}-${Math.random()}`,
            remoteJid: opts.jid || "120363000000000999@g.us",
            participant: opts.participant || "6280000000001@s.whatsapp.net",
            fromMe: false
          },
          pushName: "Johaken",
          message: { conversation: text }
        },
        sock1
      );

    // 1. status reports branch, HEAD commit, and clean tree
    await send(".git status");
    assert.match(lastText(sock1), /main/);
    assert.match(lastText(sock1), /initial commit/);
    assert.match(lastText(sock1), /Working tree clean/);

    // 2. pull when already up to date does not restart
    await send(".git pull");
    assert.match(lastText(sock1), /Already up to date/);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(exitCount, 0);

    // 3. push new commit from author, verify fetch sees it
    await fs.writeFile(path.join(authorDir, "feature.txt"), "hello\n", "utf8");
    await git(authorDir, ["add", "feature.txt"]);
    await git(authorDir, ["commit", "-m", "feat: add sample feature"]);
    await git(authorDir, ["push", "origin", "main"]);

    await send(".git fetch");
    assert.match(lastText(sock1), /1 incoming commit/);
    assert.match(lastText(sock1), /add sample feature/);

    // 4. git pull updates bot clone, sends pre-restart reply quoting sender, persists custom rebootMark, exits
    await send(".git pull", { id: "PULL-REQ-1" });
    assert.match(lastText(sock1), /Pulled 1 commit.*Restarting\.\.\./);
    assert.equal(sock1.sent[sock1.sent.length - 1].opts.quoted.key.id, "PULL-REQ-1");
    const pulledFile = await fs.readFile(path.join(botDir, "feature.txt"), "utf8");
    assert.equal(pulledFile, "hello\n");

    await new Promise((r) => setTimeout(r, 700));
    assert.equal(exitCount, 1);

    // 5. Simulate PM2 restart -> auto post-restart reply quotes original PULL-REQ-1 with commit summary & count
    runtime2 = makeRuntime();
    await runtime2.init();
    const sock2 = makeSock();
    let handler;
    bindEvents(runtime2, {
      onEvents(fn) {
        handler = fn;
      },
      async handleConnection() {
        return "open";
      }
    });
    await handler({ "connection.update": { connection: "open" } }, sock2);

    assert.equal(sock2.sent.length, 1);
    assert.equal(sock2.sent[0].jid, "120363000000000999@g.us");
    assert.equal(sock2.sent[0].opts.quoted.key.id, "PULL-REQ-1");
    assert.match(sock2.sent[0].content.text, /Git Pull · Online/);
    assert.match(sock2.sent[0].content.text, /add sample feature/);
    assert.match(sock2.sent[0].content.text, new RegExp(`${runtime2.loader.list().length} loaded`));

    // Second open event does not duplicate
    await handler({ "connection.update": { connection: "open" } }, sock2);
    assert.equal(sock2.sent.length, 1);

    // 6. git pull -n pulls without restarting
    await fs.writeFile(path.join(authorDir, "feature2.txt"), "world\n", "utf8");
    await git(authorDir, ["add", "feature2.txt"]);
    await git(authorDir, ["commit", "-m", "feat: add second feature"]);
    await git(authorDir, ["push", "origin", "main"]);

    await send(".git pull -n");
    assert.match(lastText(sock1), /add second feature/);
    assert.match(lastText(sock1), /Skipped \(-n\)/);
    assert.equal(await fs.readFile(path.join(botDir, "feature2.txt"), "utf8"), "world\n");
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(exitCount, 1);

    // 7. Non-owner denied
    await send(".git pull", { participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastText(sock1), /Owner access only/);
  } finally {
    process.exit = origExit;
    for (const rt of [runtime1, runtime2]) {
      if (rt?.stores) {
        await Promise.all([rt.stores.people.flush(), rt.stores.threads.flush()]);
      }
    }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
