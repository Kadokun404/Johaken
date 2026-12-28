import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import {
  LlmAdapter,
  buildRichAiPayload,
  extractWebSources,
  formatWaMarkdown,
  isGeminiWebRefusal,
  isValidWebSession
} from "#hashi/chie.js";
import { cleanTextForTts, splitTextIntoChunks } from "#hashi/koe.js";
import { createStores } from "#kura/tana.js";
import { createFrame } from "#tsushin/waku.js";
import askCmd from "#waza/chie/toi.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";

function makeToken(cookie = "SID=abc123", resumeArray = ["c1", "r1", "rc1"]) {
  return Buffer.from(JSON.stringify({ cookie, resumeArray }), "utf8").toString("base64");
}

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
    }
  };
}

function emit(runtime, sock, text) {
  return runtime.ingest(
    {
      key: { id: `AI-${Date.now()}-${Math.random()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message: { conversation: text }
    },
    sock
  );
}

test("formatWaMarkdown, extractWebSources, buildRichAiPayload, and TTS helpers behave cleanly", () => {
  const raw = [
    "# Heading One",
    "This is **bold** with [Docs](https://example.com/guide).",
    "https://lh3.googleusercontent.com/abc123",
    "---",
    "- Item A",
    "    - Nested B",
    "",
    "",
    "",
    "Done."
  ].join("\n");

  const formatted = formatWaMarkdown(raw);
  assert.match(formatted, /\*Heading One\*/);
  assert.match(formatted, /\*bold\*/);
  assert.match(formatted, /Docs \(https:\/\/example\.com\/guide\)/);
  assert.doesNotMatch(formatted, /googleusercontent\.com/);
  assert.match(formatted, /────────────────/);
  assert.match(formatted, /• Item A/);
  assert.match(formatted, /    ◦ Nested B/);

  const sources = extractWebSources("See https://example.com/guide and https://lh3.googleusercontent.com/x");
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, "https://example.com/guide");

  const rich = buildRichAiPayload({ prompt: "explain ESM", response: formatted, elapsedSec: 2 });
  const dataB64 = rich?.botForwardedMessage?.message?.richResponseMessage?.unifiedResponse?.data;
  assert.ok(dataB64);
  const decoded = JSON.parse(Buffer.from(dataB64, "base64").toString("utf8"));
  assert.equal(decoded.__typename, "GenAIUnifiedResponse");
  assert.equal(decoded.embedded_screens[0].title, "Thoughts");
  assert.match(decoded.embedded_screens[0].content[0].tabs[0].step_entries[0].header, /Understanding Prompt/);
  assert.equal(decoded.embedded_screens[0].content[0].tabs[0].step_entries[2].header, "Web Sources");

  assert.equal(cleanTextForTts("*Hello* [world](https://example.com) #test"), "Hello world test");
  const chunks = splitTextIntoChunks("One. ".repeat(100), 80, 3);
  assert.equal(chunks.length, 3);
  assert.equal(isValidWebSession(makeToken()), true);
  assert.equal(isValidWebSession("bad-token"), false);
});

test("LlmAdapter keyless gemini-web manages session lifecycle and legacy import compatibility", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-ai-"));
  try {
    const stores = await createStores(createDirs(tmp), {
      displayMode: "footer",
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
    });
    const calls = [];
    const llm = new LlmAdapter({
      config: {
        llm: {
          geminiKey: "",
          openAiKey: "",
          systemPrompt: "Be concise and calm."
        }
      },
      aiMemory: stores.aiMemory,
      webAsk: async (prompt, prev) => {
        calls.push({ prompt, prev });
        return { response: `reply-${calls.length}`, session: makeToken("SID=ok", [`c${calls.length}`]) };
      }
    });

    assert.equal(llm.provider, "gemini-web");
    assert.equal(llm.hasSession("u1"), false);

    // First turn prepends system prompt cleanly without [System: ...] brackets
    const r1 = await llm.ask("u1", "hi");
    assert.equal(r1.reply, "reply-1");
    assert.equal(calls[0].prompt, "Be concise and calm.\n\nhi");
    assert.doesNotMatch(calls[0].prompt, /\[System:/);
    assert.equal(calls[0].prev, "");
    assert.equal(llm.hasSession("u1"), true);

    // Follow-up turn reuses session without re-prepending system prompt
    const r2 = await llm.ask("u1", "follow up");
    assert.equal(r2.reply, "reply-2");
    assert.equal(calls[1].prompt, "follow up");
    assert.ok(isValidWebSession(calls[1].prev));

    // Export and clear
    const exported = llm.exportSession("u1", "demo");
    assert.equal(exported.type, "yuzuken-ai-session");
    assert.equal(await llm.clear("u1"), true);
    assert.equal(await llm.clear("u1"), false);
    assert.equal(llm.hasSession("u1"), false);

    // Import legacy gemini-session format cleanly
    const legacy = { type: "gemini-session", name: "old", session: makeToken("SID=legacy", ["x"]) };
    const imp = await llm.importSession("u1", legacy);
    assert.deepEqual(imp, { kind: "session", name: "old" });
    assert.equal(llm.hasSession("u1"), true);

    // Stateless complete() does not read or mutate aiMemory
    const beforeSess = stores.aiMemory.getSession("u1");
    const comp = await llm.complete("convert code", { systemPrompt: "Output JS only." });
    assert.equal(comp.provider, "gemini-web");
    assert.equal(comp.reply, "reply-3");
    assert.equal(calls[2].prev, "");
    assert.match(calls[2].prompt, /^Output JS only\.\n\nconvert code$/);
    assert.equal(stores.aiMemory.getSession("u1"), beforeSess);
    assert.equal(llm.hasSession("u2"), false);

    await stores.aiMemory.store.flush();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("isGeminiWebRefusal detects canned refusals and LlmAdapter retries cleanly without poisoning sessions", async () => {
  assert.equal(isGeminiWebRefusal("I'm having a hard time fulfilling your request. Can I help with something else?"), true);
  assert.equal(isGeminiWebRefusal("I encountered an error doing what you asked. Could you try again?"), true);
  assert.equal(isGeminiWebRefusal("Something went wrong."), true);
  assert.equal(isGeminiWebRefusal("I'm unable to assist with that right now."), true);
  assert.equal(isGeminiWebRefusal(""), false);
  assert.equal(isGeminiWebRefusal("Here is the fix: Something went wrong. " + "details ".repeat(40)), false);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-ai-refusal-"));
  try {
    const stores = await createStores(createDirs(tmp), {
      displayMode: "footer",
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
    });
    const retryCalls = [];
    const cleanToken = makeToken("SID=clean", ["ok1"]);
    const llmRetry = new LlmAdapter({
      config: { llm: { geminiKey: "", openAiKey: "", systemPrompt: "Helpful assistant." } },
      aiMemory: stores.aiMemory,
      webAsk: async (prompt, prev) => {
        retryCalls.push({ prompt, prev });
        if (retryCalls.length === 1) {
          return { response: "I'm having a hard time fulfilling your request.", session: makeToken("SID=bad", ["b1"]) };
        }
        return { response: "Halo! Ada yang bisa dibantu?", session: cleanToken };
      }
    });
    const res = await llmRetry.ask("u-retry", "halo");
    assert.equal(res.reply, "Halo! Ada yang bisa dibantu?");
    assert.equal(retryCalls.length, 2);
    assert.equal(retryCalls[1].prompt, "halo");
    assert.equal(retryCalls[1].prev, "");
    assert.equal(stores.aiMemory.getSession("u-retry"), cleanToken);

    // Double refusal must not persist poisoned session
    const llmBad = new LlmAdapter({
      config: { llm: { geminiKey: "", openAiKey: "", systemPrompt: "Helpful assistant." } },
      aiMemory: stores.aiMemory,
      webAsk: async () => ({
        response: "I encountered an error doing what you asked.",
        session: makeToken("SID=poison", ["p1"])
      })
    });
    await llmBad.ask("u-bad", "test");
    assert.equal(stores.aiMemory.getSession("u-bad"), "");
    await stores.aiMemory.store.flush();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("waza/chie/toi.js handles g menu, ask, --rich, -e export, reset, and -r import", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-gcmd-"));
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
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg"),
      backups: path.join(tmp, "hokan")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      GEMINI_API_KEY: "",
      AI_API_KEY: "",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  const mockSession = makeToken("SID=test", ["t1"]);
  runtime.adapters.llm = new LlmAdapter({
    config: runtime.config,
    aiMemory: runtime.stores.aiMemory,
    webAsk: async (prompt) => ({ response: `**Answer**: ${prompt}\nhttps://example.com`, session: mockSession })
  });

  const sock = makeSock();
  try {
    // Menu
    await emit(runtime, sock, ".g");
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /Gemini Web/);

    // Plain ask
    await emit(runtime, sock, ".g hello world");
    const askText = sock.sent.filter((s) => s.content?.text).at(-1)?.content?.text || "";
    assert.match(askText, /\*Answer\*/);
    assert.match(askText, /hello world/);

    // Rich card ask
    await emit(runtime, sock, ".g --rich explain streams");
    const richMsg = sock.relayed.at(-1)?.message;
    assert.ok(richMsg?.botForwardedMessage?.message?.richResponseMessage?.unifiedResponse?.data);

    // Export session (single-dot filename + quoted follow-up)
    await emit(runtime, sock, ".g -e demo");
    const docEntry = sock.sent.find((s) => s.content?.document);
    assert.equal(docEntry?.content?.fileName, "demo-session.json");
    const exportedJson = docEntry.content.document.toString("utf8");
    const followUp = sock.sent.at(-1);
    assert.match(followUp?.content?.text || "", /Session Exported/);
    const docId = `S-${sock.sent.indexOf(docEntry) + 1}`;
    assert.equal(followUp?.opts?.quoted?.key?.id, docId);

    // Reset session
    await emit(runtime, sock, ".g reset");
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /Session cleared/);
    assert.equal(runtime.adapters.llm.hasSession("6280000000001"), false);

    // Import session via quoted document reply
    const rawImport = {
      key: { id: "IMP-1", remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message: {
        extendedTextMessage: {
          text: ".g -r",
          contextInfo: {
            stanzaId: "Q-IMP",
            participant: OWNER_JID,
            quotedMessage: {
              documentMessage: { fileName: "demo-session.json", mimetype: "application/json" }
            }
          }
        }
      }
    };
    const frame = createFrame({ rawMessage: rawImport, sock, runtime });
    frame.prefix = ".";
    frame.alias = "g";
    frame.argText = "-r";
    frame.args = ["-r"];
    frame.download = async () => Buffer.from(exportedJson, "utf8");
    await askCmd(frame);
    assert.match(sock.relayed.at(-1)?.message?.interactiveMessage?.footer?.text || "", /Gemini Web Session/);
    assert.equal(runtime.adapters.llm.hasSession("6280000000001"), true);
  } finally {
    runtime.stop();
    await Promise.all([
      runtime.stores.people.flush(),
      runtime.stores.threads.flush(),
      runtime.stores.rooms.store.flush(),
      runtime.stores.aiMemory.store.flush(),
      runtime.stores.botMode.flush(),
      runtime.stores.botLock.flush()
    ]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
