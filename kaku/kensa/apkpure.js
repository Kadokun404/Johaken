import test from "node:test";
import assert from "node:assert/strict";
import apk, { isApkUrl, extractPackageId } from "../../scrape/apkpure.js";
import sysCmd, { evalContext } from "#waza/ne/taikaku.js";
import { createFrame } from "#tsushin/waku.js";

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
    store: {},
    adapters: {},
    loader: {},
    gc: () => {},
    log: { info() {}, warn() {}, error() {} }
  };
}

function makeFrame(alias, argText, sock) {
  const frame = createFrame({
    rawMessage: {
      key: { id: `F-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message: { conversation: `${alias} ${argText}` }
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = "";
  frame.alias = alias;
  frame.argText = argText;
  frame.args = argText ? argText.split(/\s+/) : [];
  return frame;
}

function buildSearchHtml() {
  const featured = [];
  featured[2] = [];
  featured[2][0] = ["WhatsApp"];
  featured[2][13] = ["10,000,000,000+"];
  featured[2][41] = [[null, null, "/store/apps/details?id=com.whatsapp"]];
  featured[2][51] = [["4.6", 4.5959]];
  featured[2][68] = ["WhatsApp LLC"];
  featured[2][73] = [[null, "Simple. Reliable. Private."]];
  featured[2][95] = [[null, null, null, [null, null, "https://play-lh.googleusercontent.com/wa-icon"]]];

  const coreDup = [];
  coreDup[0] = ["com.whatsapp"];
  coreDup[3] = "WhatsApp Dup";

  const coreBiz = [];
  coreBiz[0] = ["com.whatsapp.w4b"];
  coreBiz[1] = [null, null, null, [null, null, "https://play-lh.googleusercontent.com/w4b-icon"]];
  coreBiz[3] = "WhatsApp Business";
  coreBiz[4] = ["4.6", 4.616];
  coreBiz[10] = [];
  coreBiz[10][4] = [null, null, "/store/apps/details?id=com.whatsapp.w4b"];
  coreBiz[13] = [null, "Business messaging app"];
  coreBiz[14] = "WhatsApp LLC";

  const sec0 = [];
  sec0[23] = [];
  sec0[23][16] = featured;

  const sec1 = [];
  sec1[22] = [[[coreDup], [coreBiz]]];

  const payload = [[null, [sec0, sec1]]];
  return `<html><script>AF_initDataCallback({key: 'ds:4', hash: '9', data:${JSON.stringify(payload)}, sideChannel: {}});</script></html>`;
}

function buildDetailHtml(pkg = "com.whatsapp", title = "WhatsApp") {
  const d = [];
  d[0] = [title];
  d[13] = ["10,000,000,000+", null, 10500000000];
  d[51] = [["4.6", 4.61], null, [null, 250000000]];
  d[68] = ["WhatsApp LLC"];
  d[73] = [[null, "Simple. Reliable. Private."]];
  d[79] = [[["Communication"]]];
  d[95] = [[null, null, null, [null, null, "https://play-lh.googleusercontent.com/wa-icon"]]];
  d[140] = [[["2.26.49.97"]], [null, [[["8.0", "8.0"]]]]];
  d[145] = [["Dec 30, 2026"]];
  const ds5 = [null, [null, null, d]];
  const ld = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: title,
    description: "Simple. Reliable. Private.",
    applicationCategory: "COMMUNICATION",
    author: { name: "WhatsApp LLC" },
    aggregateRating: { ratingValue: "4.6", ratingCount: "250000000" }
  };
  return `<html>
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<script>AF_initDataCallback({key: 'ds:5', hash: '2', data:${JSON.stringify(ds5)}, sideChannel: {}});</script>
</html>`;
}

test("apkpure helpers: isApkUrl and extractPackageId", () => {
  assert.equal(isApkUrl("https://play.google.com/store/apps/details?id=com.whatsapp"), true);
  assert.equal(isApkUrl("https://apkpure.com/whatsapp-messenger/com.whatsapp/download"), true);
  assert.equal(isApkUrl("https://d.apkpure.net/b/APK/com.whatsapp?version=latest"), true);
  assert.equal(isApkUrl("https://www.google.com/search?q=wa"), false);
  assert.equal(isApkUrl("wa"), false);

  assert.equal(extractPackageId("https://play.google.com/store/apps/details?id=com.whatsapp&hl=en"), "com.whatsapp");
  assert.equal(extractPackageId("https://apkpure.com/whatsapp-android/com.whatsapp/download"), "com.whatsapp");
  assert.equal(extractPackageId("https://d.apkpure.net/b/XAPK/com.mobile.legends?version=latest"), "com.mobile.legends");
  assert.equal(extractPackageId("com.whatsapp.w4b"), "com.whatsapp.w4b");
  assert.equal(extractPackageId({ packageId: "com.mobile.legends" }), "com.mobile.legends");
  assert.equal(extractPackageId("index.html"), null);
  assert.equal(extractPackageId("file.apk"), null);
});

test("apk(\"wa\") parses featured and list Play Store cards and deduplicates", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    assert.ok(s.startsWith("https://play.google.com/store/search?"));
    assert.ok(s.includes("gl=ID"));
    return new Response(buildSearchHtml(), { status: 200 });
  };
  try {
    const res = await apk("wa");
    assert.equal(res.query, "wa");
    assert.equal(res.country, "ID");
    assert.equal(res.results.length, 2);
    assert.equal(res.results[0].packageId, "com.whatsapp");
    assert.equal(res.results[0].title, "WhatsApp");
    assert.equal(res.results[0].apkpureUrl, "https://apkpure.com/app/com.whatsapp");
    assert.equal(res.results[0].url, "https://play.google.com/store/apps/details?id=com.whatsapp");
    assert.equal(res.results[1].packageId, "com.whatsapp.w4b");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("apk.dl resolves APK/XAPK variants, falls back to XAPK, and handles missing packages", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://d.apkpure.net/b/APK/com.whatsapp?version=latest") {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://data.winudf.com/APK/wa?filename=WhatsApp_2.26.49.97_APKPure.apk&full_size=1024"
        }
      });
    }
    if (s === "https://d.apkpure.net/b/XAPK/com.whatsapp?version=latest") {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://data.winudf.com/XAPK/wa?filename=WhatsApp_2.26.49.97_APKPure.xapk&full_size=2048"
        }
      });
    }
    if (s.startsWith("https://data.winudf.com/APK/wa")) {
      return new Response(null, {
        status: 200,
        headers: { "content-type": "application/vnd.android.package-archive", "content-length": "1024" }
      });
    }
    if (s.startsWith("https://data.winudf.com/XAPK/wa")) {
      return new Response(null, {
        status: 200,
        headers: { "content-type": "application/xapk-package-archive", "content-length": "2048" }
      });
    }
    if (s.startsWith("https://play.google.com/store/apps/details?id=com.whatsapp")) {
      return new Response(buildDetailHtml("com.whatsapp", "WhatsApp"), { status: 200 });
    }
    if (s === "https://d.apkpure.net/b/APK/com.xapk.only?version=latest") {
      return new Response(null, { status: 404 });
    }
    if (s === "https://d.apkpure.net/b/XAPK/com.xapk.only?version=latest") {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://data.winudf.com/XAPK/only?filename=Game_1.2.3_APKPure.xapk&full_size=4096"
        }
      });
    }
    if (s.startsWith("https://data.winudf.com/XAPK/only")) {
      return new Response(null, {
        status: 200,
        headers: { "content-type": "application/xapk-package-archive", "content-length": "4096" }
      });
    }
    if (s.startsWith("https://play.google.com/store/apps/details?id=com.xapk.only")) {
      return new Response("", { status: 404 });
    }
    if (s.startsWith("https://d.apkpure.net/b/") && s.includes("com.missing.app")) {
      return new Response(null, { status: 404 });
    }
    if (s.startsWith("https://play.google.com/store/apps/details?id=com.missing.app")) {
      return new Response("", { status: 404 });
    }
    throw new Error(`Unexpected fetch (${init.method || "GET"}): ${s}`);
  };
  try {
    const wa = await apk.dl("https://play.google.com/store/apps/details?id=com.whatsapp");
    assert.equal(wa.packageId, "com.whatsapp");
    assert.equal(wa.title, "WhatsApp");
    assert.equal(wa.version, "2.26.49.97");
    assert.equal(wa.format, "APK");
    assert.equal(wa.filename, "WhatsApp_2.26.49.97_APKPure.apk");
    assert.equal(wa.sizeBytes, 1024);
    assert.equal(wa.developer, "WhatsApp LLC");
    assert.equal(wa.category, "Communication");
    assert.ok(wa.variants.apk);
    assert.ok(wa.variants.xapk);

    const xapkOnly = await apk.dl("com.xapk.only");
    assert.equal(xapkOnly.format, "XAPK");
    assert.equal(xapkOnly.version, "1.2.3");
    assert.equal(xapkOnly.variants.apk, null);
    assert.ok(xapkOnly.variants.xapk);

    await assert.rejects(() => apk.dl("com.missing.app"), /not found/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("apk.buffer downloads bytes and enforces maxBytes", async () => {
  const origFetch = globalThis.fetch;
  const payload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22]);
  globalThis.fetch = async () =>
    new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
  try {
    const ok = await apk.buffer({ downloadUrl: "https://data.winudf.com/APK/test", filename: "test.apk" }, { maxBytes: 10 });
    assert.equal(ok.bytes, payload.length);
    assert.equal(Buffer.compare(ok.buffer, payload), 0);

    await assert.rejects(
      () => apk.buffer({ downloadUrl: "https://data.winudf.com/APK/test", filename: "test.apk" }, { maxBytes: 3 }),
      /maxBytes/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("globalThis.apk and ! eval search, auto-send APK/XAPK on apk.dl/url, support apk.info, and preserve sync eval", async () => {
  const origFetch = globalThis.fetch;
  const mockApk = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb]);
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    const method = (init.method || "GET").toUpperCase();
    if (s.startsWith("https://play.google.com/store/search?")) return new Response(buildSearchHtml(), { status: 200 });
    if (s.startsWith("https://play.google.com/store/apps/details?id=com.whatsapp")) {
      return new Response(buildDetailHtml("com.whatsapp", "WhatsApp"), { status: 200 });
    }
    if (s.startsWith("https://play.google.com/store/apps/details?id=com.missing.app")) {
      return new Response("", { status: 404 });
    }
    if (s === "https://d.apkpure.net/b/APK/com.whatsapp?version=latest") {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://data.winudf.com/APK/wa?filename=WhatsApp_2.26.49.97_APKPure.apk&full_size=6"
        }
      });
    }
    if (s === "https://d.apkpure.net/b/XAPK/com.whatsapp?version=latest") {
      return new Response(null, { status: 404 });
    }
    if (s.startsWith("https://d.apkpure.net/b/") && s.includes("com.missing.app")) {
      return new Response(null, { status: 404 });
    }
    if (s.startsWith("https://data.winudf.com/APK/wa")) {
      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/vnd.android.package-archive", "content-length": String(mockApk.length) }
        });
      }
      return new Response(mockApk, {
        status: 200,
        headers: { "content-type": "application/vnd.android.package-archive", "content-length": String(mockApk.length) }
      });
    }
    throw new Error(`Unexpected fetch (${method}): ${s}`);
  };
  try {
    assert.equal(globalThis.apk, apk);
    const sock1 = makeSock();
    const f1 = makeFrame("!", 'apk("wa")', sock1);
    assert.equal(typeof evalContext(f1).apk, "function");
    await sysCmd(f1);
    const out1 = sock1.sent[0]?.content?.text || "";
    assert.ok(!out1.includes("Promise { <pending> }"), `unexpected pending promise output: ${out1}`);
    assert.ok(out1.includes("com.whatsapp"));
    assert.ok(!sock1.sent.some((x) => x.content?.document));

    // apk.dl with Play Store URL sends APK document and reacts ⏳ -> ✅ without text spam
    const sock2 = makeSock();
    const f2 = makeFrame("!", 'apk.dl("https://play.google.com/store/apps/details?id=com.whatsapp")', sock2);
    await sysCmd(f2);
    const doc2 = sock2.sent.find((x) => x.content?.document);
    assert.ok(doc2);
    assert.equal(Buffer.compare(doc2.content.document, mockApk), 0);
    assert.equal(doc2.content.fileName, "WhatsApp_2.26.49.97_APKPure.apk");
    assert.equal(doc2.content.mimetype, "application/vnd.android.package-archive");
    assert.ok(doc2.content.caption.includes("WhatsApp"));
    assert.ok(doc2.content.caption.includes("v2.26.49.97"));
    assert.ok(doc2.content.caption.includes("APK"));
    assert.ok(sock2.sent.some((x) => x.content?.react?.text === "⏳"));
    assert.ok(sock2.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!sock2.sent.some((x) => x.content?.text));

    // apk.dl with package ID and apk(url) also send APK document
    const sock3 = makeSock();
    await sysCmd(makeFrame("!", 'apk.dl("com.whatsapp")', sock3));
    assert.ok(sock3.sent.some((x) => x.content?.document?.equals?.(mockApk)));
    assert.ok(sock3.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!sock3.sent.some((x) => x.content?.text));

    const sock4 = makeSock();
    await sysCmd(makeFrame("!", 'apk("https://play.google.com/store/apps/details?id=com.whatsapp")', sock4));
    assert.ok(sock4.sent.some((x) => x.content?.document?.equals?.(mockApk)));
    assert.ok(sock4.sent.some((x) => x.content?.react?.text === "✅"));
    assert.ok(!sock4.sent.some((x) => x.content?.text));

    // apk.info and apk.dl(..., { send: false }) return JSON metadata without sending a document
    const sock5 = makeSock();
    await sysCmd(makeFrame("!", 'apk.info("com.whatsapp")', sock5));
    const out5 = sock5.sent[0]?.content?.text || "";
    assert.ok(!sock5.sent.some((x) => x.content?.document));
    assert.ok(out5.includes("https://data.winudf.com/APK/wa"));

    const sock6 = makeSock();
    await sysCmd(makeFrame("!", 'apk.dl("com.whatsapp", { send: false })', sock6));
    const out6 = sock6.sent[0]?.content?.text || "";
    assert.ok(!sock6.sent.some((x) => x.content?.document));
    assert.ok(out6.includes("https://data.winudf.com/APK/wa"));

    // Missing app reacts ❌ and sends error text
    const sock7 = makeSock();
    await sysCmd(makeFrame("!", 'apk.dl("com.missing.app")', sock7));
    assert.ok(sock7.sent.some((x) => x.content?.react?.text === "❌"));
    assert.ok(sock7.sent.some((x) => /not found/i.test(x.content?.text || "")));

    // Sync eval preserved
    const sock8 = makeSock();
    await sysCmd(makeFrame("!", "1 + 1", sock8));
    assert.equal(sock8.sent[0]?.content?.text, "2");
  } finally {
    globalThis.fetch = origFetch;
  }
});
