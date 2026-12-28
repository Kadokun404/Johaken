import test from "node:test";
import assert from "node:assert/strict";
import pinCmd from "#waza/baitai/pinterest.js";
import { clearSession, parsePinterestUrl, downloadPin } from "#hashi/pinterest.js";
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

async function runPin(jid, args, { quotedText = "" } = {}) {
  const sock = makeSock();
  const cmdText = `.pin ${args.join(" ")}`.trim();
  const message = quotedText
    ? {
        extendedTextMessage: {
          text: cmdText,
          contextInfo: {
            stanzaId: "Q-1",
            participant: "6280000000002@s.whatsapp.net",
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    : { conversation: cmdText };

  const frame = createFrame({
    rawMessage: {
      key: { id: `REQ-${Date.now()}-${Math.random()}`, remoteJid: jid, fromMe: false },
      pushName: "Johaken",
      message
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

function homeResponse() {
  return new Response(null, {
    status: 200,
    headers: { "set-cookie": "csrftoken=mockcsrf; Path=/" }
  });
}

test("pin sends 20 photos as one WA album, skips seen photos across calls, paginates bookmarks, and resets when exhausted", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const page1 = Array.from({ length: 25 }, (_, i) => photoPin(i + 1));
  const page2 = Array.from({ length: 15 }, (_, i) => photoPin(i + 26));
  const jid = "120363000000000777@g.us";

  assert.deepEqual(pinCmd.meta.cmd, ["pin"]);
  const seenHeaders = [];

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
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
    clearSession();
  }
});

test("pin video sends video album with MEDIA_ALBUM association", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000778@g.us";

  const seenScopes = [];
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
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
    clearSession();
  }
});

test("pin URL downloads video pin via sendVideo and image pin via sendImage", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000779@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("PinResource")) {
      const data = JSON.parse(new URL(s).searchParams.get("data"));
      if (data.options.id === "1076290011609140671") {
        return Response.json({
          resource_response: {
            data: {
              id: "1076290011609140671",
              title: "Quick Recipe Video",
              description: "Easy snack recipe",
              repin_count: 12,
              videos: {
                seo_view_count: 574,
                video_list: {
                  V_720P: {
                    url: "https://v1.pinimg.com/videos/iht/expMp4/mock_720w.mp4",
                    width: 720,
                    height: 1280,
                    duration: 15000
                  }
                }
              },
              pinner: { username: "QuickiesRecipes", full_name: "Quickies" },
              board: { name: "Social", url: "/QuickiesRecipes/social/" }
            }
          }
        });
      }
      return Response.json({
        resource_response: {
          data: {
            id: "1234567890",
            title: "Cyberpunk Night",
            images: {
              orig: { url: "https://i.pinimg.com/originals/cyber.jpg", width: 1080, height: 1920 }
            },
            pinner: { username: "neonartist" },
            board: { name: "Wallpapers", url: "/neonartist/wallpapers/" }
          }
        }
      });
    }
    return new Response(Buffer.from(`media:${s}`, "utf8"), { status: 200 });
  };

  try {
    const sVid = await runPin(jid, ["https://www.pinterest.com/pin/1076290011609140671/"]);
    const vidMsg = sVid.sent.find((x) => x.content?.video);
    assert.ok(vidMsg, "expected sendVideo message");
    assert.equal(vidMsg.content.mimetype, "video/mp4");
    assert.match(vidMsg.content.caption, /Quick Recipe Video/);
    assert.match(vidMsg.content.caption, /@QuickiesRecipes/);
    assert.match(vidMsg.content.caption, /574 views/);

    const sImg = await runPin(jid, ["https://www.pinterest.com/pin/1234567890/"]);
    const imgMsg = sImg.sent.find((x) => x.content?.image);
    assert.ok(imgMsg, "expected sendImage message");
    assert.match(imgMsg.content.caption, /Cyberpunk Night/);
    assert.match(imgMsg.content.caption, /@neonartist/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("pin stalk and @user send avatar with followers and monthly views", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000780@g.us";
  const fieldSets = [];

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("UserResource")) {
      const data = JSON.parse(new URL(s).searchParams.get("data"));
      fieldSets.push(data.options.field_set_key);
      return Response.json({
        resource_response: {
          data: {
            id: "424605208526455283",
            username: "pinterest",
            full_name: "Pinterest",
            about: "Find your reason to go offline.",
            follower_count: 6278075,
            following_count: 395,
            pin_count: 99357,
            board_count: 178,
            profile_reach: 10000001,
            verified_identity: { verified: true },
            image_xlarge_url: "https://i.pinimg.com/280x280_RS/avatar.jpg"
          }
        }
      });
    }
    if (s.includes("BoardsResource")) {
      return Response.json({
        resource_response: {
          data: [{ id: "1", name: "Official news", url: "/pinterest/official-news/", pin_count: 50 }],
          bookmark: "-end-"
        }
      });
    }
    if (s.includes("UserPinsResource")) {
      return Response.json({
        resource_response: { data: [photoPin(1)], bookmark: "-end-" }
      });
    }
    return new Response(Buffer.from("avatar-bytes"), { status: 200 });
  };

  try {
    const s1 = await runPin(jid, ["stalk", "pinterest"]);
    const msg1 = s1.sent.find((x) => x.content?.image);
    assert.ok(msg1, "expected avatar sendImage for stalk");
    assert.equal(fieldSets[0], "profile");
    assert.match(msg1.content.caption, /6,278,075/);
    assert.match(msg1.content.caption, /10,000,001\/mo/);
    assert.match(msg1.content.caption, /Official news/);

    const s2 = await runPin(jid, ["@pinterest"]);
    const msg2 = s2.sent.find((x) => x.content?.image);
    assert.ok(msg2, "expected avatar sendImage for @pinterest");
    assert.match(msg2.content.caption, /@pinterest/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("pin board sends board pins as an album", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000781@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("BoardResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "424605139806979476",
            name: "Official news",
            url: "/pinterest/official-news/",
            description: "Pinterest official announcements",
            pin_count: 50,
            follower_count: 4263790,
            section_count: 0,
            owner: { username: "pinterest" }
          }
        }
      });
    }
    if (s.includes("BoardFeedResource")) {
      return Response.json({
        resource_response: {
          data: [
            { id: "101", type: "pin", ...photoPin(101) },
            { id: "102", type: "pin", ...photoPin(102) },
            { id: "103", type: "pin", ...photoPin(103) }
          ],
          bookmark: "-end-"
        }
      });
    }
    return new Response(Buffer.from(`board:${s}`), { status: 200 });
  };

  try {
    const sock = await runPin(jid, ["board", "https://www.pinterest.com/pinterest/official-news/"]);
    const album = sock.sent.find((x) => x.content?.album);
    const imgs = sock.sent.filter((x) => x.content?.image);
    assert.deepEqual(album?.content?.album, { expectedImageCount: 3, expectedVideoCount: 0 });
    assert.equal(imgs.length, 3);
    assert.match(imgs[0].content.caption || "", /Official news/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("pin users, boards, and suggest format results via sheet fallback", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000782@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("BaseSearchResource")) {
      const data = JSON.parse(new URL(s).searchParams.get("data"));
      if (data.options.scope === "users") {
        return Response.json({
          resource_response: {
            data: {
              results: [
                { id: "1", type: "user", username: "animecandy", full_name: "Anime Candy" },
                { id: "2", type: "user", username: "tipsanime", full_name: "Tips Anime" }
              ]
            },
            bookmark: "-end-"
          }
        });
      }
      if (data.options.scope === "boards") {
        return Response.json({
          resource_response: {
            data: {
              results: [
                {
                  id: "10",
                  type: "board",
                  name: "Aesthetic",
                  url: "/cici/aesthetic/",
                  pin_count: 2568,
                  owner: { username: "cici" }
                }
              ]
            },
            bookmark: "-end-"
          }
        });
      }
    }
    if (s.includes("AdvancedTypeaheadResource")) {
      return Response.json({
        resource_response: {
          data: {
            items: [
              { query: "anime drawing", label: "anime drawing", url: "/search/pins/?q=anime+drawing" },
              { query: "anime sketch", label: "anime sketch", url: "/search/pins/?q=anime+sketch" }
            ]
          }
        }
      });
    }
    return new Response(null, { status: 404 });
  };

  try {
    const su = await runPin(jid, ["users", "anime"]);
    const utext = su.sent.find((x) => x.content?.text)?.content?.text || "";
    assert.match(utext, /@animecandy/);
    assert.match(utext, /Anime Candy/);

    const sb = await runPin(jid, ["boards", "aesthetic"]);
    const btext = sb.sent.find((x) => x.content?.text)?.content?.text || "";
    assert.match(btext, /Aesthetic/);
    assert.match(btext, /@cici/);

    const sg = await runPin(jid, ["suggest", "anime"]);
    const gtext = sg.sent.find((x) => x.content?.text)?.content?.text || "";
    assert.match(gtext, /anime drawing/);
    assert.match(gtext, /anime sketch/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("pin resolves quoted pin.it redirect URL and downloads the pin", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000783@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s === "https://pin.it/abc123") {
      const res = new Response(null, { status: 200 });
      Object.defineProperty(res, "url", { value: "https://www.pinterest.com/pin/1234567890/" });
      return res;
    }
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "1234567890",
            title: "Short Link Pin",
            images: { orig: { url: "https://i.pinimg.com/originals/short.jpg" } }
          }
        }
      });
    }
    return new Response(Buffer.from("short-img-bytes"), { status: 200 });
  };

  try {
    const sock = await runPin(jid, [], { quotedText: "Check this out https://pin.it/abc123!" });
    const img = sock.sent.find((x) => x.content?.image);
    assert.ok(img, "expected downloaded image from quoted pin.it link");
    assert.match(img.content.caption, /Short Link Pin/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("pin handles /sent/ redirect for both pin download and pin-to-board fallback with Unicode slug", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000784@g.us";
  const encSlug = "%E1%85%A0%E1%85%A0ms2-lee-ye-bin";
  const decSlug = decodeURIComponent(encSlug);
  const boardHeaders = [];
  let boardSlugOption = null;

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s === "https://pin.it/6pMW8rqSQ") {
      const res = new Response(null, { status: 200 });
      Object.defineProperty(res, "url", {
        value:
          "https://www.pinterest.com/pin/1086563847649787351/sent/?invite_code=9d4106d89baa499f9c57ac8d44a698bd&sender=1117948444909477592&sfo=1"
      });
      return res;
    }
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "1086563847649787351",
            title: "Sent Pin",
            images: { orig: { url: "https://i.pinimg.com/originals/sent.jpg" } },
            board: {
              id: "1086563916288516523",
              name: "Lee Ye-Bin",
              url: `/be_er86/${encSlug}/`
            }
          }
        }
      });
    }
    if (s.includes("BoardResource")) {
      const hdr = new Headers(init.headers);
      boardHeaders.push(hdr.get("x-pinterest-source-url") || "");
      const data = JSON.parse(new URL(s).searchParams.get("data"));
      boardSlugOption = data.options.slug;
      return Response.json({
        resource_response: {
          data: {
            id: "1086563916288516523",
            name: "Lee Ye-Bin",
            url: `/be_er86/${encSlug}/`,
            pin_count: 65,
            follower_count: 10,
            section_count: 0,
            owner: { username: "be_er86" }
          }
        }
      });
    }
    if (s.includes("BoardFeedResource")) {
      const hdr = new Headers(init.headers);
      boardHeaders.push(hdr.get("x-pinterest-source-url") || "");
      return Response.json({
        resource_response: {
          data: [
            { id: "201", type: "pin", ...photoPin(201) },
            { id: "202", type: "pin", ...photoPin(202) }
          ],
          bookmark: "-end-"
        }
      });
    }
    return new Response(Buffer.from(`bytes:${s}`, "utf8"), { status: 200 });
  };

  try {
    const sPin = await runPin(jid, ["https://pin.it/6pMW8rqSQ"]);
    const img = sPin.sent.find((x) => x.content?.image);
    assert.ok(img, "expected pin image from /sent/ redirect");
    assert.match(img.content.caption, /Sent Pin/);

    const sBoard = await runPin(jid, ["board", "https://pin.it/6pMW8rqSQ"]);
    const album = sBoard.sent.find((x) => x.content?.album);
    const items = sBoard.sent.filter((x) => x.content?.image);
    assert.deepEqual(album?.content?.album, { expectedImageCount: 2, expectedVideoCount: 0 });
    assert.equal(items.length, 2);
    assert.match(items[0].content.caption || "", /Lee Ye-Bin/);
    assert.equal(boardSlugOption, decSlug);
    assert.ok(boardHeaders.length >= 2);
    for (const h of boardHeaders) {
      assert.match(h, /^[\x20-\x7E]*$/, `expected ASCII-only X-Pinterest-Source-Url header, got: ${h}`);
    }
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("parsePinterestUrl strips /sent/ suffixes and parses board section URLs", () => {
  assert.deepEqual(
    parsePinterestUrl("https://www.pinterest.com/pin/1086563847649787351/sent/?invite_code=abc&sfo=1"),
    {
      type: "pin",
      id: "1086563847649787351",
      url: "https://www.pinterest.com/pin/1086563847649787351/"
    }
  );
  assert.deepEqual(parsePinterestUrl("https://www.pinterest.com/alice/my-board/sent/"), {
    type: "board",
    username: "alice",
    slug: "my-board",
    url: "https://www.pinterest.com/alice/my-board/"
  });
  assert.deepEqual(parsePinterestUrl("https://www.pinterest.com/alice/sent/"), {
    type: "user",
    username: "alice",
    tab: "profile",
    url: "https://www.pinterest.com/alice/"
  });
  assert.deepEqual(parsePinterestUrl("https://www.pinterest.com/alice/my-board/my-section/"), {
    type: "board",
    username: "alice",
    slug: "my-board",
    section: "my-section",
    url: "https://www.pinterest.com/alice/my-board/"
  });
});

test("downloadPin and .pin dl send multi-image carousel pin as album", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000785@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "2000000001",
            title: "Carousel Set",
            carousel_data: {
              carousel_slots: [
                { images: { orig: { url: "https://i.pinimg.com/originals/c1.jpg", width: 1000, height: 1000 } } },
                { images: { orig: { url: "https://i.pinimg.com/originals/c2.jpg", width: 1000, height: 1000 } } },
                { images: { orig: { url: "https://i.pinimg.com/originals/c3.jpg", width: 1000, height: 1000 } } }
              ]
            }
          }
        }
      });
    }
    return new Response(Buffer.from(`img:${s}`), { status: 200 });
  };

  try {
    const meta = await downloadPin("https://www.pinterest.com/pin/2000000001/");
    assert.equal(meta.delivery, "album");
    assert.equal(meta.mediaCount, 3);
    assert.equal(meta.imageCount, 3);
    assert.equal(meta.videoCount, 0);
    assert.equal(meta.isAlbum, true);
    assert.equal(meta.isMixed, false);

    const sock = await runPin(jid, ["dl", "https://www.pinterest.com/pin/2000000001/"]);
    const album = sock.sent.find((x) => x.content?.album);
    const imgs = sock.sent.filter((x) => x.content?.image);
    assert.deepEqual(album?.content?.album, { expectedImageCount: 3, expectedVideoCount: 0 });
    assert.equal(imgs.length, 3);
    assert.match(imgs[0].content.caption || "", /3 photos/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("downloadPin and .pin dl send mixed video + image story pin as album and resolve HLS to MP4", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000786@g.us";
  const hlsUrl = "https://v1.pinimg.com/videos/iht/hls/aa/bb/cc/mixed1.m3u8";
  const expectedMp4 = "https://v1.pinimg.com/videos/iht/expMp4/aa/bb/cc/mixed1_720w.mp4";

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (init.method === "HEAD" && s === expectedMp4) {
      return new Response(null, {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": "12345" }
      });
    }
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "2000000002",
            title: "Mixed Story",
            story_pin_data: {
              pages: [
                {
                  blocks: [
                    {
                      type: "story_pin_video_block",
                      video: {
                        video_list: {
                          V_HLSV4: {
                            url: hlsUrl,
                            width: 720,
                            height: 1280,
                            duration: 12000,
                            thumbnail: "https://i.pinimg.com/originals/poster1.jpg"
                          }
                        }
                      }
                    }
                  ],
                  image: { images: { originals: { url: "https://i.pinimg.com/originals/poster1.jpg" } } }
                },
                {
                  blocks: [
                    {
                      type: "story_pin_image_block",
                      image: { images: { originals: { url: "https://i.pinimg.com/originals/m1.jpg", width: 1080, height: 1920 } } }
                    }
                  ]
                },
                {
                  blocks: [
                    {
                      type: "story_pin_image_block",
                      image: { images: { originals: { url: "https://i.pinimg.com/originals/m2.jpg", width: 1080, height: 1920 } } }
                    }
                  ]
                }
              ]
            }
          }
        }
      });
    }
    return new Response(Buffer.from(`media:${s}`), { status: 200 });
  };

  try {
    const meta = await downloadPin("2000000002");
    assert.equal(meta.delivery, "album");
    assert.equal(meta.mediaCount, 3);
    assert.equal(meta.imageCount, 2);
    assert.equal(meta.videoCount, 1);
    assert.equal(meta.isMixed, true);
    assert.equal(meta.mediaType, "mixed");
    assert.equal(meta.media[0].type, "video");
    assert.equal(meta.media[0].mp4Url, expectedMp4);

    const sock = await runPin(jid, ["dl", "https://www.pinterest.com/pin/2000000002/"]);
    const album = sock.sent.find((x) => x.content?.album);
    const items = sock.sent.filter((x) => x.content?.image || x.content?.video);
    assert.deepEqual(album?.content?.album, { expectedImageCount: 2, expectedVideoCount: 1 });
    assert.equal(items.length, 3);
    for (const item of items) {
      assert.equal(item.content.association?.type, "MEDIA_ALBUM");
      assert.equal(item.content.association?.parent?.key?.id, album.msg.key.id);
    }
    assert.match(items[0].content.caption || "", /2 photos, 1 video/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("downloadPin and .pin dl treat single-page video story pin with poster cover as single video", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000787@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "2000000003",
            title: "Single Video Story",
            images: { orig: { url: "https://i.pinimg.com/originals/cover.jpg" } },
            story_pin_data: {
              pages: [
                {
                  image: { images: { originals: { url: "https://i.pinimg.com/originals/cover.jpg" } } },
                  blocks: [
                    {
                      type: "story_pin_image_block",
                      image: { images: { originals: { url: "https://i.pinimg.com/originals/cover.jpg" } } }
                    },
                    {
                      type: "story_pin_video_block",
                      video: {
                        video_list: {
                          V_720P: {
                            url: "https://v1.pinimg.com/videos/iht/expMp4/single_720w.mp4",
                            width: 720,
                            height: 1280,
                            duration: 9400,
                            thumbnail: "https://i.pinimg.com/originals/cover.jpg"
                          }
                        }
                      }
                    }
                  ]
                }
              ]
            }
          }
        }
      });
    }
    return new Response(Buffer.from(`bytes:${s}`), { status: 200 });
  };

  try {
    const meta = await downloadPin("2000000003");
    assert.equal(meta.delivery, "video");
    assert.equal(meta.mediaCount, 1);
    assert.equal(meta.imageCount, 0);
    assert.equal(meta.videoCount, 1);
    assert.equal(meta.isAlbum, false);
    assert.equal(meta.isMixed, false);

    const sock = await runPin(jid, ["dl", "2000000003"]);
    assert.equal(sock.sent.some((x) => x.content?.album), false);
    const vid = sock.sent.find((x) => x.content?.video);
    assert.ok(vid, "expected single sendVideo");
    assert.equal(vid.content.mimetype, "video/mp4");
    assert.equal(vid.content.seconds, 9);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test("downloadPin and .pin dl send multi-video story pin as video album", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000788@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "2000000004",
            title: "Two Video Story",
            story_pin_data: {
              pages: [
                {
                  video: {
                    video_list: {
                      V_720P: { url: "https://v1.pinimg.com/videos/v1_720w.mp4", width: 720, height: 1280, duration: 5000 }
                    }
                  }
                },
                {
                  blocks: [
                    {
                      type: "story_pin_video_block",
                      video: {
                        video_list: {
                          V_720P: { url: "https://v1.pinimg.com/videos/v2_720w.mp4", width: 720, height: 1280, duration: 6000 }
                        }
                      }
                    }
                  ]
                }
              ]
            }
          }
        }
      });
    }
    return new Response(Buffer.from(`vid:${s}`), { status: 200 });
  };

  try {
    const meta = await downloadPin("2000000004");
    assert.equal(meta.delivery, "album");
    assert.equal(meta.mediaCount, 2);
    assert.equal(meta.videoCount, 2);

    const sock = await runPin(jid, ["dl", "2000000004"]);
    const album = sock.sent.find((x) => x.content?.album);
    const vids = sock.sent.filter((x) => x.content?.video);
    assert.deepEqual(album?.content?.album, { expectedImageCount: 0, expectedVideoCount: 2 });
    assert.equal(vids.length, 2);
    assert.match(vids[0].content.caption || "", /2 videos/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});

test(".pin dl supports quoted pin.it reply and .pin download alias", async () => {
  const origFetch = globalThis.fetch;
  clearSession();
  const jid = "120363000000000789@g.us";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s === "https://www.pinterest.com/") return homeResponse();
    if (s === "https://pin.it/dlreply") {
      const res = new Response(null, { status: 200 });
      Object.defineProperty(res, "url", { value: "https://www.pinterest.com/pin/2000000005/sent/" });
      return res;
    }
    if (s.includes("PinResource")) {
      return Response.json({
        resource_response: {
          data: {
            id: "2000000005",
            title: "Reply DL Pin",
            images: { orig: { url: "https://i.pinimg.com/originals/reply.jpg" } }
          }
        }
      });
    }
    return new Response(Buffer.from("reply-bytes"), { status: 200 });
  };

  try {
    const s1 = await runPin(jid, ["dl"], { quotedText: "download this https://pin.it/dlreply please" });
    const img1 = s1.sent.find((x) => x.content?.image);
    assert.ok(img1, "expected image for .pin dl reply");
    assert.match(img1.content.caption, /Reply DL Pin/);

    const s2 = await runPin(jid, ["download", "https://pin.it/dlreply"]);
    const img2 = s2.sent.find((x) => x.content?.image);
    assert.ok(img2, "expected image for .pin download alias");
    assert.match(img2.content.caption, /Reply DL Pin/);
  } finally {
    globalThis.fetch = origFetch;
    clearSession();
  }
});


