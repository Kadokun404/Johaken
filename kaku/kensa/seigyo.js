import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { CommandLoader, categoryToDir, resolvePluginPath, sanitizeSegment } from "#kaku/yomikomi.js";
import pluginCmd from "#waza/ne/seigyo.js";
import { createFrame } from "#tsushin/waku.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";
const USER_JID = "6285555555555@s.whatsapp.net";
const ROOM_JID = "120363000000000999@g.us";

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
        subject: "Plugin Lab",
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
            stanzaId: "Q-1",
            participant: OWNER_JID,
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    : { conversation: text };

  return runtime.ingest(
    {
      key: { id: `T-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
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
  await fs.mkdir(path.join(commandsDir, "kihon"), { recursive: true });
  await fs.mkdir(path.join(commandsDir, "ne"), { recursive: true });
  await fs.copyFile(path.join(rootDir, "waza", "kihon", "mokuroku.js"), path.join(commandsDir, "kihon", "mokuroku.js"));
  await fs.copyFile(path.join(rootDir, "waza", "ne", "seigyo.js"), path.join(commandsDir, "ne", "seigyo.js"));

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

const dicePlugin = ({ id = "", name = "Dice", cmd = ["dice", "roll"], category = "fun", menu = true, tag = "v1" } = {}) => `
const yuzuken = async (frame) => {
  return frame.reply("rolled:${tag}", { head: "${name}" });
};
yuzuken.menu = ${menu};
yuzuken.meta = {
  ${id ? `id: "${id}",` : ""}
  name: "${name}",
  cmd: ${JSON.stringify(cmd)},
  desc: "Roll a die (${tag})",
  category: "${category}"
};
export default yuzuken;
`;

test("resolvePluginPath maps canonical categories to Romaji dirs and sanitizes names", () => {
  assert.equal(sanitizeSegment("My Cool.Plugin.JS"), "my-cool-plugin");
  assert.equal(categoryToDir("base"), "kihon");
  assert.equal(categoryToDir("intel"), "chie");
  assert.equal(categoryToDir("media"), "baitai");
  assert.equal(categoryToDir("room"), "heya");
  assert.equal(categoryToDir("root"), "ne");
  assert.equal(categoryToDir("Fun"), "fun");

  assert.equal(
    resolvePluginPath({ meta: { category: "media", cmd: ["clip"], name: "Clip" } }),
    "baitai/clip.js"
  );
  assert.equal(
    resolvePluginPath({ meta: { category: "base", cmd: ["greet2"], name: "Greet2" } }, { nameOrPath: "Hello World" }),
    "kihon/hello-world.js"
  );
  assert.equal(
    resolvePluginPath({ meta: { category: "intel", cmd: ["ask2"], name: "Ask2" } }, { docFileName: "MyBrain.js" }),
    "chie/mybrain.js"
  );
  assert.equal(
    resolvePluginPath({ meta: { category: "fun", cmd: ["dice"], name: "Dice" } }, { existingRelPath: "fun/saikoro.js" }),
    "fun/saikoro.js"
  );
  assert.equal(
    resolvePluginPath({ meta: { category: "media", cmd: ["dice"], name: "Dice" } }, { existingRelPath: "fun/saikoro.js" }),
    "baitai/dice.js"
  );
  assert.equal(
    resolvePluginPath({ meta: { category: "fun", cmd: ["dice"] } }, { nameOrPath: "custom/my.js" }),
    "custom/my.js"
  );
  assert.throws(() => resolvePluginPath({ meta: { category: "fun" } }, { nameOrPath: "../escape" }), /traversal/);
});

test("in-tree waza/.stage staging resolves #hyomen/* subpath imports cleanly", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-stage-"));
  const commandsDir = path.join(tmp, "waza");
  await fs.mkdir(commandsDir, { recursive: true });
  await fs.copyFile(path.join(rootDir, "package.json"), path.join(tmp, "package.json"));
  await fs.symlink(path.join(rootDir, "kaku"), path.join(tmp, "kaku"));
  await fs.symlink(path.join(rootDir, "node_modules"), path.join(tmp, "node_modules"));

  const store = {
    isDisabled: () => false,
    setDisabled: async () => {},
    addTrash: async () => {},
    getTrash: () => [],
    removeTrash: async () => {},
    clearTrash: async () => {}
  };
  const loader = new CommandLoader({
    commandsDir,
    trashDir: path.join(tmp, "gomi"),
    cmdState: store
  });
  await loader.loadAll();

  const src = `
import { tone } from "#hyomen/hibiki.js";
const yuzuken = async (frame) => frame.reply(tone.title("staged ok"), { head: "Stage" });
yuzuken.menu = false;
yuzuken.meta = {
  id: "test.subpathstage",
  name: "SubpathStage",
  cmd: ["subpathstagecmd"],
  desc: "Temp test for in-tree staging",
  category: "fun"
};
export default yuzuken;
`;

  try {
    const res = await loader.install("", src);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.relPath, "fun/subpathstagecmd.js");

    const replies = [];
    await res.command.run({
      reply(text) {
        replies.push(text);
      }
    });
    assert.equal(replies[0], "Staged Ok");
    const stageExists = await fs.access(path.join(commandsDir, ".stage")).then(() => true, () => false);
    assert.equal(stageExists, false, ".stage dir should be cleaned up");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("plugin manager handles add/meta-path, menu visibility, replace, del, purge, lock, info, get, and auth", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-plmgr-"));
  const runtime = await bootIsolatedRuntime(tmp);
  const sock = makeSock();

  try {
    // 1. Add via quoted fenced code without filename -> auto-path waza/fun/dice.js
    const fenced = "```js\n" + dicePlugin({ tag: "v1" }) + "\n```";
    await emit(runtime, sock, "plugin -a", { quotedText: fenced });
    assert.match(lastFooter(sock), /Installed/);
    assert.match(lastFooter(sock), /waza\/fun\/dice\.js/);
    assert.ok(runtime.loader.get("fun.dice"));

    // Appears in .menu all and executes live
    await emit(runtime, sock, ".menu all");
    assert.match(lastFooter(sock), /\.dice/);
    await emit(runtime, sock, ".dice");
    assert.match(lastFooter(sock), /rolled:v1/);

    // 2. Duplicate without -r rejected with -r hint
    await emit(runtime, sock, "plugin -a", { quotedText: dicePlugin({ tag: "v2" }) });
    assert.match(lastFooter(sock), /Add -r to replace/);

    // 3. Replace with -a -r keeps existing path
    await emit(runtime, sock, "plugin -a -r", { quotedText: dicePlugin({ tag: "v2" }) });
    assert.match(lastFooter(sock), /Replaced/);
    await emit(runtime, sock, ".dice");
    assert.match(lastFooter(sock), /rolled:v2/);

    // 4. Add with custom name -> waza/fun/saikoro.js; replace with -ar moving category -> waza/baitai/saikoro.js
    await emit(runtime, sock, "plugin -a saikoro", {
      quotedText: dicePlugin({ id: "fun.saikoro", name: "Saikoro", cmd: ["koro"], category: "fun", tag: "s1" })
    });
    assert.match(lastFooter(sock), /waza\/fun\/saikoro\.js/);

    await emit(runtime, sock, "plugin -ar saikoro", {
      quotedText: dicePlugin({ id: "fun.saikoro", name: "Saikoro", cmd: ["koro"], category: "media", tag: "s2" })
    });
    assert.match(lastFooter(sock), /waza\/baitai\/saikoro\.js/);
    const oldExists = await fs.access(path.join(tmp, "waza", "fun", "saikoro.js")).then(() => true, () => false);
    assert.equal(oldExists, false);
    await emit(runtime, sock, ".koro");
    assert.match(lastFooter(sock), /rolled:s2/);

    // 5. Info, list, get
    await emit(runtime, sock, "plugin list");
    assert.match(lastFooter(sock), /dice/);
    assert.match(lastFooter(sock), /fun\/dice\.js/);

    await emit(runtime, sock, "plugin info saikoro");
    assert.match(lastFooter(sock), /waza\/baitai\/saikoro\.js/);
    assert.match(lastFooter(sock), /Visible/);

    await emit(runtime, sock, "plugin -g saikoro");
    const docEntry = sock.sent.at(-1);
    const docReply = sock.relayed.at(-1)?.message?.interactiveMessage;
    assert.equal(docEntry?.content?.fileName, "saikoro.js");
    assert.equal(docEntry?.content?.mimetype, "application/javascript");
    assert.match(docEntry?.content?.document?.toString("utf8"), /rolled:s2/);
    assert.ok(docEntry?.opts?.quoted?.key?.id, "document must quote sender m");
    assert.equal(docReply?.contextInfo?.stanzaId, docEntry.opts.quoted.key.id);
    assert.equal(docReply?.body?.text, "Plugin Sent");
    assert.match(docReply?.footer?.text || "", /Document \(saikoro\.js\)/);
    assert.match(docReply?.footer?.text || "", /waza\/baitai\/saikoro\.js/);

    await emit(runtime, sock, "plugin -g saikoro -t");
    const txtEntry = sock.sent.at(-1);
    const txtReply = sock.relayed.at(-1)?.message?.interactiveMessage;
    assert.match(txtEntry?.content?.text || "", /rolled:s2/);
    assert.ok(txtEntry?.opts?.quoted?.key?.id, "text source must quote sender m");
    assert.equal(txtReply?.contextInfo?.stanzaId, txtEntry.opts.quoted.key.id);
    assert.equal(txtReply?.body?.text, "Plugin Sent");
    assert.match(txtReply?.footer?.text || "", /Text/);

    await emit(runtime, sock, "plugin -gt saikoro");
    const gtEntry = sock.sent.at(-1);
    const gtReply = sock.relayed.at(-1)?.message?.interactiveMessage;
    assert.match(gtEntry?.content?.text || "", /rolled:s2/);
    assert.equal(gtReply?.contextInfo?.stanzaId, gtEntry?.opts?.quoted?.key?.id);
    assert.match(gtReply?.footer?.text || "", /Text/);

    // 6. Locked plugin cannot be deleted
    await emit(runtime, sock, "plugin -d plugin");
    assert.match(lastFooter(sock), /locked/);

    // 7. Delete by filename stem -> trash -> restore 1 -> delete by alias -> purge
    await emit(runtime, sock, "plugin -d saikoro");
    assert.match(lastFooter(sock), /Moved to trash/);
    assert.equal(runtime.loader.get("fun.saikoro"), null);

    await emit(runtime, sock, "plugin trash");
    assert.match(lastFooter(sock), /saikoro\.js/);

    await emit(runtime, sock, "plugin restore 1");
    assert.match(lastFooter(sock), /Restored fun\.saikoro/);
    assert.ok(runtime.loader.get("fun.saikoro"));

    await emit(runtime, sock, "plugin del -p dice");
    assert.match(lastFooter(sock), /Deleted permanently/);
    assert.equal(runtime.loader.get("fun.dice"), null);

    // 8. Non-owner rejected in group
    await emit(runtime, sock, ".plugin list", { jid: ROOM_JID, participant: USER_JID });
    assert.match(lastFooter(sock), /Owner access only/);
  } finally {
    await stopRuntime(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("plugin manager handles direct .js docs, quoted .js docs, and rejects non-.js uploads", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-pldoc-"));
  const runtime = await bootIsolatedRuntime(tmp);
  const sock = makeSock();

  const callDirect = async ({ caption, fileName, mimetype, payload, quotedDoc = null }) => {
    const docMessage = quotedDoc
      ? {
          extendedTextMessage: {
            text: caption,
            contextInfo: {
              stanzaId: "Q-DOC",
              participant: OWNER_JID,
              quotedMessage: {
                documentMessage: {
                  fileName: quotedDoc.fileName,
                  mimetype: quotedDoc.mimetype
                }
              }
            }
          }
        }
      : {
          documentWithCaptionMessage: {
            message: {
              documentMessage: { caption, fileName, mimetype }
            }
          }
        };

    const raw = {
      key: { id: `D-${Date.now()}-${Math.random()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message: docMessage
    };
    const frame = createFrame({ rawMessage: raw, sock, runtime });
    frame.prefix = ".";
    frame.alias = "plugin";
    const argText = caption.replace(/^\.?plugin\s*/i, "");
    frame.argText = argText;
    frame.args = argText ? argText.split(/\s+/) : [];
    frame.download = async () => Buffer.from(quotedDoc ? quotedDoc.payload : payload, "utf8");
    await pluginCmd(frame);
  };

  try {
    // Direct .js upload with caption "plugin" (auto add)
    await callDirect({
      caption: "plugin",
      fileName: "HelloDoc.js",
      mimetype: "application/javascript",
      payload: dicePlugin({ id: "base.hellodoc", name: "HelloDoc", cmd: ["hdoc"], category: "base", tag: "doc1" })
    });
    assert.match(lastFooter(sock), /Installed/);
    assert.match(lastFooter(sock), /waza\/kihon\/hellodoc\.js/);

    // Direct .js upload with caption "plugin -a -r" (replace)
    await callDirect({
      caption: "plugin -a -r",
      fileName: "HelloDoc.js",
      mimetype: "application/javascript",
      payload: dicePlugin({ id: "base.hellodoc", name: "HelloDoc", cmd: ["hdoc"], category: "base", tag: "doc2" })
    });
    assert.match(lastFooter(sock), /Replaced/);
    const saved = await fs.readFile(path.join(tmp, "waza", "kihon", "hellodoc.js"), "utf8");
    assert.match(saved, /doc2/);

    // Quoted .js doc reply
    await callDirect({
      caption: "plugin -a fromreply",
      quotedDoc: {
        fileName: "Ignored.js",
        mimetype: "text/javascript",
        payload: dicePlugin({ id: "room.qdoc", name: "QDoc", cmd: ["qdoc"], category: "room", tag: "q1" })
      }
    });
    assert.match(lastFooter(sock), /waza\/heya\/fromreply\.js/);

    // Non-.js doc rejected
    await callDirect({
      caption: "plugin -a",
      fileName: "note.txt",
      mimetype: "text/plain",
      payload: "not a plugin"
    });
    assert.match(lastFooter(sock), /Only \.js documents are allowed/);
  } finally {
    await stopRuntime(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("plugin manager auto-adapts foreign plugins, self-heals on retry, and honors --raw / --adapt", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-pladapt-"));
  const runtime = await bootIsolatedRuntime(tmp);
  const sock = makeSock();

  const foreignPath = "../helper/" + "interactive-message.js";
  const foreignSrc = [
    `import { sendInteractive } from "${foreignPath}";`,
    "export default {",
    '  name: "test button",',
    '  commands: ["tbtn"],',
    "  async run(ctx) {",
    '    return sendInteractive(ctx.sock, ctx.jid, { body: "hello" });',
    "  }",
    "};"
  ].join("\n");

  const adaptedBtn = `
const yuzuken = async (frame) => {
  return frame.reply("adapted-ok", { head: "Test Button" });
};
yuzuken.menu = true;
yuzuken.meta = {
  name: "Test Button",
  cmd: ["tbtn"],
  desc: "Adapted interactive button test",
  category: "base"
};
export default yuzuken;
`;

  let llmCalls = [];
  let responder = async () => ({ provider: "mock-ai", reply: "```js\n" + adaptedBtn + "\n```" });
  runtime.adapters.llm = {
    provider: "mock-ai",
    async complete(prompt, opts) {
      llmCalls.push({ prompt, opts });
      return responder(prompt, opts, llmCalls.length);
    }
  };

  try {
    // 1. Foreign plugin auto-adapts on plugin -a and runs live
    await emit(runtime, sock, "plugin -a", { quotedText: foreignSrc });
    assert.equal(llmCalls.length, 1);
    assert.match(llmCalls[0].prompt, /interactive-message\.js/);
    assert.match(lastFooter(sock), /Adapted & Installed/);
    assert.match(lastFooter(sock), /mock-ai/);
    assert.match(lastFooter(sock), /plugin -g tbtn -t/);
    await emit(runtime, sock, ".tbtn");
    assert.match(lastFooter(sock), /adapted-ok/);

    // 2. Self-healing retry when attempt 1 fails staging syntax check
    llmCalls = [];
    responder = async (_prompt, _opts, n) => {
      if (n === 1) {
        return { provider: "mock-ai", reply: "```js\nexport default {\n```" };
      }
      return {
        provider: "mock-ai",
        reply: "```js\n" + dicePlugin({ id: "base.healed", name: "Healed", cmd: ["healed"], category: "base", tag: "heal2" }) + "\n```"
      };
    };
    await emit(runtime, sock, "plugin -a healed", { quotedText: foreignSrc });
    assert.equal(llmCalls.length, 2);
    assert.match(llmCalls[1].prompt, /Previous conversion attempt/);
    assert.match(lastFooter(sock), /Adapted & Installed/);
    await emit(runtime, sock, ".healed");
    assert.match(lastFooter(sock), /rolled:heal2/);

    // 3. --raw skips AI and surfaces original staging error
    llmCalls = [];
    await emit(runtime, sock, "plugin -a --raw", { quotedText: foreignSrc });
    assert.equal(llmCalls.length, 0);
    assert.match(lastFooter(sock), /interactive-message\.js/);

    // 4. -c / --adapt forces adaptation even for a valid native plugin
    llmCalls = [];
    responder = async () => ({
      provider: "mock-ai",
      reply: "```js\n" + dicePlugin({ id: "base.forced", name: "Forced", cmd: ["forced"], category: "base", tag: "f1" }) + "\n```"
    });
    await emit(runtime, sock, "plugin -a -c forced", {
      quotedText: dicePlugin({ id: "base.forced", name: "Forced", cmd: ["forced"], category: "base", tag: "orig" })
    });
    assert.equal(llmCalls.length, 1);
    assert.match(lastFooter(sock), /Adapted & Installed/);
    await emit(runtime, sock, ".forced");
    assert.match(lastFooter(sock), /rolled:f1/);

    // 5. Duplicate native plugin without -r does NOT call AI
    llmCalls = [];
    await emit(runtime, sock, "plugin -a forced", {
      quotedText: dicePlugin({ id: "base.forced", name: "Forced", cmd: ["forced"], category: "base", tag: "dup" })
    });
    assert.equal(llmCalls.length, 0);
    assert.match(lastFooter(sock), /Add -r to replace/);
  } finally {
    await stopRuntime(runtime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
