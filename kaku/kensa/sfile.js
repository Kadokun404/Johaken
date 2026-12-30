import test from "node:test";
import assert from "node:assert/strict";
import sfileCmd from "#waza/baitai/sfile.js";
import { createFrame } from "#tsushin/waku.js";

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async relayMessage(jid, content) {
      sent.push({ kind: "relay", jid, content });
      return {};
    },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `S-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ kind: "send", jid, content, opts, msg });
      return msg;
    }
  };
}

function makeRuntime() {
  return {
    config: {
      botName: "Yuzuken",
      defaultPrefix: ".",
      displayMode: "plain",
      ownerNumbers: new Set(["6280000000001"]),
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
    },
    stores: { style: { get: () => ({ mode: "plain", thumbnail: false }) } },
    log: { info() {}, warn() {}, error() {} }
  };
}

async function runSfile(args) {
  const sock = makeSock();
  const frame = createFrame({
    rawMessage: {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `.sfile ${args.join(" ")}` }
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "sfile";
  frame.args = args;
  frame.argText = args.join(" ");
  await sfileCmd(frame);
  return sock;
}

const SEARCH_HTML = `<h1>2 results for "x"</h1>
<a href="https://sfile.co/AbCdEf12345" class="search-result-link block truncate" data-file-url="x">
  pack.mcpack </a>
<p class="mt-1">  1.00 KB • 26 Dec 2026 </p>`;
const FILE_HTML = `<title>Download pack.mcpack (MCPACK, 1.00 KB) – sfile.co</title>
<meta property="og:description" content="desc" />
<h2>Download pack.mcpack, diunggah oleh Bob.</h2>
<a id="download" data-dw-url="https://sfile.co/download/AbCdEf12345?fid=abc"></a>`;
const DL_HTML = `x = "https:\\/\\/download1.sfile.co\\/downloadfile\\/1\\/2\\/abc\\/pack.mcpack?k=zz";`;

test("sfile: search -> quick-reply cards, link -> confirm, dl -> document", async () => {
  const origFetch = globalThis.fetch;
  const bytes = Buffer.from([0x50, 0x4b, 3, 4, 9]);
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith("https://sfile.co/search?q=")) return new Response(SEARCH_HTML, { status: 200 });
    if (s === "https://sfile.co/AbCdEf12345") return new Response(FILE_HTML, { status: 200 });
    if (s.startsWith("https://sfile.co/download/AbCdEf12345")) return new Response(DL_HTML, { status: 200 });
    if (s.startsWith("https://download1.sfile.co/downloadfile/1/2/abc/pack.mcpack")) {
      return new Response(bytes, { status: 200, headers: { "content-length": String(bytes.length) } });
    }
    throw new Error(`unexpected fetch: ${s}`);
  };
  try {
    assert.deepEqual(sfileCmd.meta.cmd, ["sfile", "sf"]);

    const s1 = await runSfile(["x"]);
    const relay = s1.sent.find((x) => x.kind === "relay");
    assert.ok(relay);
    const btn = relay.content.interactiveMessage.nativeFlowMessage.buttons[0];
    assert.equal(btn.name, "single_select");
    const params = JSON.parse(btn.buttonParamsJson);
    assert.equal(params.sections[0].rows[0].id, ".sfile dl AbCdEf12345");

    const s2 = await runSfile(["https://sfile.co/AbCdEf12345"]);
    assert.ok(s2.sent.some((x) => JSON.stringify(x.content).includes("Want to download this file?")));

    const s3 = await runSfile(["dl", "AbCdEf12345"]);
    const doc = s3.sent.find((x) => x.content?.document);
    assert.ok(doc);
    assert.equal(doc.content.fileName, "pack.mcpack");
    assert.equal(Buffer.compare(doc.content.document, bytes), 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("sfile: multi-word search filters out unrelated first-word-only results", async () => {
  const { searchSfile } = await import("#hashi/sfile.js");
  const origFetch = globalThis.fetch;
  const MULTI_HTML = `<h1>3 results for "hayabusa kakashi"</h1>
<a href="https://sfile.co/Haya111111" class="search-result-link block truncate">Hayabusa Epic Skin.zip</a><p>2.00 MB • 28 Dec 2026</p>
<a href="https://sfile.co/Haya222222" class="search-result-link block truncate">Hayabusa Kakashi Replace Special.zip</a><p>5.00 MB • 28 Dec 2026</p>
<a href="https://sfile.co/Haya333333" class="search-result-link block truncate">Hayabusa Normal.zip</a><p>1.00 MB • 28 Dec 2026</p>`;
  globalThis.fetch = async () => new Response(MULTI_HTML, { status: 200 });
  try {
    const res = await searchSfile("hayabusa kakashi", { limit: 5 });
    assert.equal(res.results.length, 1);
    assert.equal(res.results[0].id, "Haya222222");
    assert.equal(res.total, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});
