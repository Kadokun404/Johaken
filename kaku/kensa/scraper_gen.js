import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assertSafePublicUrl,
  detectProtection,
  extractJsCode,
  generateScraper,
  parseScraperInput,
  probeTargetSite,
  readLocalScraper,
  validateScraperCode
} from "#hashi/scraper_gen.js";
import scraperCmd from "#waza/chie/scraper.js";
import { createFrame } from "#tsushin/waku.js";

const VALID_SCRAPER_JS = `// Pure fetch test scraper
const ORIGIN = "https://example.com";

async function searchItems(query) {
  const res = await fetch(\`\${ORIGIN}/search?q=\${encodeURIComponent(query)}\`);
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.text();
}

async function getDetail(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.text();
}

export { ORIGIN, searchItems, getDetail };
export default { searchItems, getDetail };
`;

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `S-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
      sent.push({ jid, content, opts, msg });
      return msg;
    }
  };
}

function makeFrame(argText, sock, { rootDir, llm, quotedText = "" } = {}) {
  const frame = createFrame({
    rawMessage: {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: quotedText
        ? {
            extendedTextMessage: {
              text: `scraper ${argText}`,
              contextInfo: {
                stanzaId: "Q-1",
                participant: "6280000000001@s.whatsapp.net",
                quotedMessage: { conversation: quotedText }
              }
            }
          }
        : { conversation: `scraper ${argText}` }
    },
    sock,
    runtime: {
      config: {
        botName: "Yuzuken",
        defaultPrefix: ".",
        displayMode: "plain",
        ownerNumbers: new Set(["6280000000001"]),
        link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
      },
      dirs: { root: rootDir || process.cwd() },
      stores: { style: { get: () => ({ mode: "plain", thumbnail: false }) } },
      store: {},
      adapters: { llm },
      loader: {},
      gc: () => {},
      log: { info() {}, warn() {}, error() {} }
    }
  });
  frame.prefix = "";
  frame.alias = "scraper";
  frame.argText = argText;
  frame.args = argText ? argText.split(/\s+/) : [];
  return frame;
}

test("parseScraperInput handles pipes, flags, bare domains, and quoted URLs", () => {
  const p1 = parseScraperInput(
    "https://xnxx.com | search by query, download 720p 1080p, stalk by username, search by kategori"
  );
  assert.equal(p1.url, "https://xnxx.com");
  assert.equal(p1.slug, "xnxx");
  assert.equal(
    p1.requirements,
    "search by query, download 720p 1080p, stalk by username, search by kategori"
  );
  assert.equal(p1.save, false);
  assert.equal(p1.reconOnly, false);

  const p2 = parseScraperInput("--save --name my_site example.co.id | search, detail");
  assert.equal(p2.url, "https://example.co.id");
  assert.equal(p2.slug, "my_site");
  assert.equal(p2.save, true);
  assert.equal(p2.requirements, "search, detail");

  const p3 = parseScraperInput("--recon https://xhamster.com");
  assert.equal(p3.reconOnly, true);
  assert.equal(p3.slug, "xhamster");

  const p4 = parseScraperInput("| search only", "cek https://example.org/home dong");
  assert.equal(p4.url, "https://example.org/home");
  assert.equal(p4.requirements, "search only");
});

test("assertSafePublicUrl blocks private/local targets and detectProtection catches Cloudflare", async () => {
  for (const bad of [
    "http://localhost/admin",
    "http://127.0.0.1:8080/",
    "http://10.0.0.5/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "file:///etc/passwd"
  ]) {
    await assert.rejects(() => assertSafePublicUrl(bad, { checkDns: false }));
  }

  assert.equal(await assertSafePublicUrl("https://example.com/a", { checkDns: false }), "https://example.com/a");

  assert.equal(
    detectProtection({ status: 403, headers: new Headers({ "cf-mitigated": "challenge" }) }, "").blocked,
    true
  );
  assert.equal(
    detectProtection({ status: 403, headers: new Headers() }, "<html><title>Just a moment...</title></html>").blocked,
    true
  );
  assert.equal(
    detectProtection({ status: 200, headers: new Headers() }, "<html><title>OK</title></html>").blocked,
    false
  );
});

test("probeTargetSite extracts hydration, forms, routes, sub-probes, and small SPA script", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://demo.example/") {
      return new Response(
        `<html>
          <head><title>Demo</title><script src="/js/app.js"></script></head>
          <body>
            <form action="/search" method="GET"><input name="q" /></form>
            <a href="/categories/music">Music</a>
            <a href="/videos/123">Vid</a>
            <a href="/users/alice">Alice</a>
            <script>window.initials = {"ok":true,"items":[1,2]};</script>
          </body>
        </html>`,
        { status: 200 }
      );
    }
    if (s === "https://demo.example/js/app.js") {
      return new Response('fetch("/api/v1/search?q=" + q);', { status: 200 });
    }
    if (s.startsWith("https://demo.example/search")) {
      return new Response("<html><title>Search</title><main><div>Card 1</div></main></html>", { status: 200 });
    }
    if (s === "https://demo.example/categories/music") {
      return new Response("<html><title>Music</title><main><div>Track</div></main></html>", { status: 200 });
    }
    if (s === "https://demo.example/videos/123") {
      return new Response("<html><title>Vid</title><script>var src='https://cdn.example/720p.mp4';</script></html>", { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const recon = await probeTargetSite(
      "https://demo.example/",
      "search by query, search by kategori, download 720p",
      { checkDns: false }
    );
    assert.equal(recon.blocked, false);
    assert.equal(recon.main.hydration[0].name, "window.initials");
    assert.equal(recon.main.forms[0].inputs[0], "q");
    assert.equal(recon.subProbes.length, 3);
    assert.ok(recon.spaScript?.sample.includes("/api/v1/search"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("validateScraperCode enforces zero-import, safety bans, and real node --check", async () => {
  const ok = await validateScraperCode(VALID_SCRAPER_JS);
  assert.equal(ok.ok, true);
  assert.ok(ok.exports.includes("searchItems"));
  assert.ok(ok.exports.includes("default"));

  const withImport = await validateScraperCode(`import fs from "node:fs";\n${VALID_SCRAPER_JS}`);
  assert.equal(withImport.ok, false);
  assert.ok(withImport.errors.some((e) => /import/i.test(e)));

  const withReq = await validateScraperCode(`const x = require("http");\n${VALID_SCRAPER_JS}`);
  assert.equal(withReq.ok, false);

  const withChild = await validateScraperCode(`const r = child_process;\n${VALID_SCRAPER_JS}`);
  assert.equal(withChild.ok, false);

  const withEval = await validateScraperCode(`eval("1");\n${VALID_SCRAPER_JS}`);
  assert.equal(withEval.ok, false);

  const withEnv = await validateScraperCode(`const k = process.env.SECRET;\n${VALID_SCRAPER_JS}`);
  assert.equal(withEnv.ok, false);

  const badSyntax = await validateScraperCode(`export function broken( {\n${" ".repeat(160)}`);
  assert.equal(badSyntax.ok, false);
  assert.ok(badSyntax.errors.some((e) => /syntax/i.test(e)));
});

test("generateScraper auto-repairs forbidden imports and surfaces gemini-web refusal", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("<html><title>Demo</title><body><a href='/search?q=a'>s</a></body></html>", { status: 200 });
  try {
    let calls = 0;
    const mockLlm = {
      provider: "gemini",
      async complete() {
        calls++;
        if (calls === 1) {
          const badImport = ["imp", "ort axios from 'axios';"].join("");
          return {
            provider: "gemini",
            reply: "```js\n" + badImport + "\n" + VALID_SCRAPER_JS + "\n```"
          };
        }
        return { provider: "gemini", reply: "```js\n" + VALID_SCRAPER_JS + "\n```" };
      }
    };
    const res = await generateScraper({
      url: "https://example.com",
      requirements: "search, detail",
      llm: mockLlm,
      checkDns: false
    });
    assert.equal(calls, 2);
    assert.equal(res.attempts, 2);
    assert.equal(res.validation.ok, true);
    assert.equal(extractJsCode("```js\n" + VALID_SCRAPER_JS + "\n```").includes("searchItems"), true);

    const refusalLlm = {
      provider: "gemini-web",
      async complete() {
        return { provider: "gemini-web", reply: "I'm having a hard time fulfilling your request." };
      }
    };
    await assert.rejects(
      () =>
        generateScraper({
          url: "https://example.com",
          requirements: "search",
          llm: refusalLlm,
          checkDns: false
        }),
      /GEMINI_API_KEY/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("waza/chie/scraper.js supports generate+sendDoc, --save, --recon, list, get, and blocks traversal", async () => {
  const origFetch = globalThis.fetch;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yzk-scraper-cmd-"));
  const scrapeDir = path.join(tmp, "scrape");
  await fs.mkdir(scrapeDir, { recursive: true });
  await fs.writeFile(path.join(scrapeDir, "existing.js"), VALID_SCRAPER_JS, "utf8");

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("93.184.216.34") || s.includes("example.com")) {
      return new Response("<html><title>Example</title><body><main><p>Hello</p></main></body></html>", {
        status: 200
      });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  try {
    let llmCalls = 0;
    const llm = {
      provider: "openai",
      async complete() {
        llmCalls++;
        return { provider: "openai", reply: "```js\n" + VALID_SCRAPER_JS + "\n```" };
      }
    };

    // 1. list
    const sList = makeSock();
    await scraperCmd(makeFrame("list", sList, { rootDir: tmp, llm }));
    assert.ok(JSON.stringify(sList.sent).includes("existing.js"));

    // 2. get existing
    const sGet = makeSock();
    await scraperCmd(makeFrame("get existing", sGet, { rootDir: tmp, llm }));
    const docGet = sGet.sent.find((x) => x.content?.document);
    assert.ok(docGet);
    assert.equal(docGet.content.fileName, "existing.js");
    assert.equal(docGet.content.mimetype, "application/javascript");

    // 3. traversal blocked
    await assert.rejects(() => readLocalScraper(scrapeDir, "../package"), /Invalid scraper name/i);
    const sTrav = makeSock();
    await scraperCmd(makeFrame("get ../package", sTrav, { rootDir: tmp, llm }));
    assert.ok(sTrav.sent.some((x) => x.content?.react?.text === "❌"));

    // 4. --recon skips LLM
    const sRec = makeSock();
    await scraperCmd(makeFrame("--recon https://93.184.216.34", sRec, { rootDir: tmp, llm }));
    assert.equal(llmCalls, 0);
    assert.ok(JSON.stringify(sRec.sent).includes("Hydration"));

    // 5. generate + --save sends .js doc and writes scrape/custom_demo.js
    const sGen = makeSock();
    await scraperCmd(
      makeFrame("--save --name custom_demo https://93.184.216.34 | search, detail", sGen, {
        rootDir: tmp,
        llm
      })
    );
    assert.equal(llmCalls, 1);
    const docGen = sGen.sent.find((x) => x.content?.document);
    assert.ok(docGen);
    assert.equal(docGen.content.fileName, "custom_demo.js");
    assert.equal(docGen.content.mimetype, "application/javascript");
    assert.ok(docGen.content.caption.includes("node --check OK"));
    assert.ok(docGen.content.caption.includes("scrape/custom_demo.js"));
    assert.ok(sGen.sent.some((x) => x.content?.react?.text === "✅"));
    const saved = await fs.readFile(path.join(scrapeDir, "custom_demo.js"), "utf8");
    assert.ok(saved.includes("searchItems"));
  } finally {
    globalThis.fetch = origFetch;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
