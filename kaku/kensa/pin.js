import test from "node:test";
import assert from "node:assert/strict";
import pinCmd from "#waza/baitai/pinterest.js";
import { createFrame } from "#tsushin/waku.js";

function makeSock() {
  const sent = [];
  return {
    sent,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      const msg = { key: { id: `P-${sent.length + 1}`, remoteJid: jid, fromMe: true } };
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
      displayMode: "footer",
      ownerNumbers: new Set(["6280000000001"]),
      link: { title: "Yuzuken", description: "test", url: "https://yuzuken.dev" }
    },
    stores: {
      style: {
        get: () => ({ mode: "footer", thumbnail: false })
      }
    },
    log: { info() {}, warn() {}, error() {} }
  };
}

async function runPin(jid, args) {
  const sock = makeSock();
  const frame = createFrame({
    rawMessage: {
      key: { id: `REQ-${Date.now()}-${Math.random()}`, remoteJid: jid, fromMe: false },
      pushName: "Johaken",
      message: { conversation: `.pin ${args.join(" ")}` }
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "pin";
  frame.args = args;
  frame.argText = args.join(" ");
  await pinCmd(frame);
  return sock;
}

function photoPin(n) {
  return { images: { orig: { url: `https://i.pinimg.com/originals/img-${n}.jpg` } } };
}

function videoPin(n) {
  return {
    videos: {
      video_list: {
        V_720P: { url: `https://v.pinimg.com/videos/vid-${n}.mp4`, width: 720 }
      }
    }
  };
}

test("pin sends 20 photos as one WA album, skips seen photos across calls, paginates bookmarks, and resets when exhausted", async () => {
  const origFetch = globalThis.fetch;
  const page1 = Array.from({ length: 25 }, (_, i) => photoPin(i + 1));
  const page2 = Array.from({ length: 15 }, (_, i) => photoPin(i + 26));
  const jid = "120363000000000777@g.us";

  assert.deepEqual(pinCmd.meta.cmd, ["pin"]);
  const seenHeaders = [];

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") {
      return new Response(null, {
        status: 200,
        headers: { "set-cookie": "csrftoken=mockcsrf; Path=/" }
      });
    }
    if (s.includes("BaseSearchResource")) {
      seenHeaders.push(new Headers(init.headers));
      const qs = new URL(s).searchParams.get("data");
      const parsed = JSON.parse(qs);
      const bm = parsed.options.bookmarks?.[0] || "";
      if (!bm) {
        return Response.json({ resource_response: { data: { results: page1 }, bookmark: "bm-2" } });
      }
      return Response.json({ resource_response: { data: { results: page2 }, bookmark: "-end-" } });
    }
    return new Response(Buffer.from(`bytes:${s}`, "utf8"), { status: 200 });
  };

  try {
    // Batch 1: 20 unique photos in a single album
    const s1 = await runPin(jid, ["anime"]);
    assert.ok(seenHeaders.length >= 1);
    assert.equal(seenHeaders[0].get("x-csrftoken"), "mockcsrf");
    assert.match(seenHeaders[0].get("cookie") || "", /csrftoken=mockcsrf/);
    assert.equal(seenHeaders[0].get("x-pinterest-pws-handler"), "www/search/[scope].js");
    const album1 = s1.sent.find((x) => x.content?.album);
    const items1 = s1.sent.filter((x) => x.content?.image);
    assert.deepEqual(album1?.content?.album, { expectedImageCount: 20, expectedVideoCount: 0 });
    assert.equal(items1.length, 20);
    for (const item of items1) {
      assert.equal(item.content.association?.type, "MEDIA_ALBUM");
      assert.equal(item.content.association?.parent?.key?.id, album1.msg.key.id);
    }
    const urls1 = new Set(items1.map((x) => x.content.image.toString("utf8")));
    assert.equal(urls1.size, 20);

    // Batch 2: next 20 unique photos (5 left from page1 + 15 from page2) with zero overlap
    const s2 = await runPin(jid, ["anime"]);
    const album2 = s2.sent.find((x) => x.content?.album);
    const items2 = s2.sent.filter((x) => x.content?.image);
    assert.deepEqual(album2?.content?.album, { expectedImageCount: 20, expectedVideoCount: 0 });
    assert.equal(items2.length, 20);
    const urls2 = new Set(items2.map((x) => x.content.image.toString("utf8")));
    assert.equal(urls2.size, 20);
    for (const u of urls2) {
      assert.equal(urls1.has(u), false, `duplicate image returned: ${u}`);
    }

    // Batch 3: exhausted -> notifies cleanly and resets state
    const s3 = await runPin(jid, ["anime"]);
    assert.equal(s3.sent.filter((x) => x.content?.image).length, 0);
    assert.match(s3.sent.find((x) => x.content?.text)?.content?.text || "", /No more new results/);

    // Batch 4: after reset, starts fresh from photo 1 again
    const s4 = await runPin(jid, ["anime"]);
    assert.equal(s4.sent.filter((x) => x.content?.image).length, 20);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("pin video sends video album with MEDIA_ALBUM association", async () => {
  const origFetch = globalThis.fetch;
  const jid = "120363000000000778@g.us";

  const seenScopes = [];
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") {
      return new Response(null, {
        status: 200,
        headers: { "set-cookie": "csrftoken=mockcsrf; Path=/" }
      });
    }
    if (s.includes("BaseSearchResource")) {
      const data = JSON.parse(new URL(s).searchParams.get("data"));
      seenScopes.push(data.options.scope);
      return Response.json({
        resource_response: { data: { results: [videoPin(1), videoPin(2), videoPin(3)] }, bookmark: "-end-" }
      });
    }
    return new Response(Buffer.from(`vid:${s}`, "utf8"), { status: 200 });
  };

  try {
    const sock = await runPin(jid, ["video", "edit"]);
    assert.deepEqual(seenScopes, ["videos"]);
    const album = sock.sent.find((x) => x.content?.album);
    const vids = sock.sent.filter((x) => x.content?.video);
    assert.deepEqual(album?.content?.album, { expectedImageCount: 0, expectedVideoCount: 3 });
    assert.equal(vids.length, 3);
    for (const v of vids) {
      assert.equal(v.content.association?.type, "MEDIA_ALBUM");
      assert.equal(v.content.association?.parent?.key?.id, album.msg.key.id);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});
