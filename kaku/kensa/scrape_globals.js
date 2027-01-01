import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import sysCmd, { evalContext } from "#waza/ne/taikaku.js";
import { createFrame } from "#tsushin/waku.js";

const EXPECTED_CALLABLE_GLOBALS = [
  "apk",
  "ucs",
  "xh",
  "xhamster",
  "pin",
  "pinterest",
  "xnxx",
  "ph",
  "pornhub",
  "phdl",
  "sfile",
  "threads",
  "lens",
  "deezer",
  "hd",
  "iloveimg",
  "y2mate",
];

const EXPECTED_NAMESPACE_KEYS = [
  "apk",
  "ucs",
  "xh",
  "pin",
  "xnxx",
  "ph",
  "sfile",
  "threads",
  "lens",
  "deezer",
  "hd",
  "y2mate",
];

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `S-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ jid, content, opts, msg });
      return msg;
    },
  };
}

function makeRuntime() {
  return {
    config: {
      botName: "Yuzuken",
      defaultPrefix: ".",
      displayMode: "plain",
      ownerNumbers: new Set(["6280000000001"]),
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" },
    },
    stores: { style: { get: () => ({ mode: "plain", thumbnail: false }) } },
    store: {},
    adapters: {},
    loader: {},
    gc: () => {},
    log: { info() {}, warn() {}, error() {} },
  };
}

function makeFrame(alias, argText, sock) {
  const frame = createFrame({
    rawMessage: {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `${alias} ${argText}` },
    },
    sock,
    runtime: makeRuntime(),
  });
  frame.prefix = "";
  frame.alias = alias;
  frame.argText = argText;
  frame.args = argText ? argText.split(/\s+/) : [];
  return frame;
}

test("all scrape/*.js modules have zero import/require statements", async () => {
  const scrapeDir = path.resolve(import.meta.dirname, "..", "..", "scrape");
  const files = (await fs.readdir(scrapeDir)).filter((f) => f.endsWith(".js")).sort();
  assert.equal(files.length, 12);
  for (const file of files) {
    const content = await fs.readFile(path.join(scrapeDir, file), "utf8");
    assert.doesNotMatch(content, /^\s*(?:import|require)\b/m, `${file} must have zero imports`);
  }
});

test("globalThis and evalContext expose all scrapers as callables plus scrape namespace", async () => {
  const sock = makeSock();
  const frame = makeFrame("!", "Object.keys(scrape)", sock);
  const ctx = evalContext(frame);

  for (const name of EXPECTED_CALLABLE_GLOBALS) {
    assert.equal(typeof globalThis[name], "function", `globalThis.${name} should be a function`);
    assert.equal(typeof ctx[name], "function", `evalContext.${name} should be a function`);
  }

  assert.equal(typeof globalThis.scrape, "object");
  assert.equal(typeof ctx.scrape, "object");
  assert.deepEqual(Object.keys(globalThis.scrape).sort(), [...EXPECTED_NAMESPACE_KEYS].sort());

  await sysCmd(frame);
  const text = sock.sent[0]?.content?.text || "";
  for (const key of EXPECTED_NAMESPACE_KEYS) {
    assert.ok(text.includes(`'${key}'`), `expected scrape key '${key}' in: ${text}`);
  }
});
