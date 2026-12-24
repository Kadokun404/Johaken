import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { YoutubeAdapter, parseYoutubeCookies } from "#hashi/eizo.js";
import playCmd from "#waza/baitai/eizo.js";
import { createFrame } from "#tsushin/waku.js";

const OWNER_JID = "6280000000001@s.whatsapp.net";

function makeSock() {
  const sent = [];
  const relayed = [];
  let uploads = 0;
  return {
    sent,
    relayed,
    get uploads() {
      return uploads;
    },
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
    async waUploadToServer() {
      uploads++;
      return {
        mediaUrl: `https://mmg.whatsapp.net/audio-${uploads}`,
        directPath: `/v/audio-${uploads}.m4a`
      };
    },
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

function makeRuntime(youtube) {
  return {
    adapters: { youtube },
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

async function runPlay(sock, youtube, query, alias = "play") {
  const frame = createFrame({
    rawMessage: {
      key: { id: `Q-${Date.now()}-${Math.random()}`, remoteJid: OWNER_JID, fromMe: false },
      pushName: "Johaken",
      message: { conversation: `.${alias} ${query}` }
    },
    sock,
    runtime: makeRuntime(youtube)
  });
  frame.prefix = ".";
  frame.alias = alias;
  frame.argText = query;
  frame.args = query.split(/\s+/);
  await playCmd(frame);
}

test("YoutubeAdapter searches strictly via youtube.com, uses oembed for URLs, and caches queries in RAM", async () => {
  const origFetch = globalThis.fetch;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yzk-yt-s-"));
  const calls = [];

  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.hostname, "www.youtube.com");
    calls.push(parsed.pathname);
    if (parsed.pathname.includes("/youtubei/v1/search")) {
      return Response.json({
        contents: {
          twoColumnSearchResultsRenderer: {
            primaryContents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        {
                          videoRenderer: {
                            videoId: "y_2m46DdKMs",
                            title: { runs: [{ text: "Shape Of My Heart" }] },
                            ownerText: { runs: [{ text: "3starz" }] },
                            lengthText: { simpleText: "3:50" },
                            thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/y_2m46DdKMs/hq720.jpg" }] }
                          }
                        }
                      ]
                    }
                  }
                ]
              }
            }
          }
        }
      });
    }
    if (parsed.pathname === "/oembed") {
      return Response.json({
        title: "Shape Of My Heart",
        author_name: "3starz",
        thumbnail_url: "https://i.ytimg.com/vi/y_2m46DdKMs/hqdefault.jpg"
      });
    }
    throw new Error(`unexpected path: ${parsed.pathname}`);
  };

  try {
    const yt = new YoutubeAdapter({
      cacheDir: tmp,
      config: { media: { cacheTtlMs: 60_000, maxVideoBytes: 64 * 1024 * 1024 } }
    });

    const r1 = await yt.search("Shape Of My Heart", 1);
    assert.equal(r1.length, 1);
    assert.equal(r1[0].id, "y_2m46DdKMs");
    assert.equal(r1[0].seconds, 230);
    assert.equal(calls.length, 1);

    // Repeat same query hits RAM cache with 0 fetch calls
    const peek = yt.peekSearch("shape of my heart");
    assert.equal(peek?.[0]?.id, "y_2m46DdKMs");
    const r2 = await yt.search("  SHAPE   of my heart ", 1);
    assert.equal(r2[0].id, "y_2m46DdKMs");
    assert.equal(calls.length, 1);

    // Direct URL uses youtube.com/oembed
    const r3 = await yt.search("https://youtu.be/y_2m46DdKMs", 1);
    assert.equal(r3[0].title, "Shape Of My Heart");
    assert.equal(calls[1], "/oembed");
  } finally {
    globalThis.fetch = origFetch;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("parseYoutubeCookies builds Cookie and SAPISIDHASH headers from Netscape cookies.txt", () => {
  const netscape = [
    "# Netscape HTTP Cookie File",
    ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\tabc123xyz",
    ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSID\tsidval"
  ].join("\n");
  const headers = parseYoutubeCookies(netscape);
  assert.match(headers.Cookie, /SAPISID=abc123xyz/);
  assert.match(headers.Cookie, /SID=sidval/);
  assert.match(headers.Authorization, /^SAPISIDHASH \d+_[0-9a-f]{40}$/);
  assert.equal(headers.Origin, "https://www.youtube.com");
});

test("play uses 3-layer cache (cold youtube.com -> instant WA relay -> disk after restart) and reports LOGIN_REQUIRED cleanly", async () => {
  const origFetch = globalThis.fetch;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yzk-yt-e2e-"));
  const cookiesPath = path.join(tmp, "cookies.txt");
  await fs.writeFile(cookiesPath, ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\tsecret123\n", "utf8");

  let fetchCalls = 0;
  let playerAuth = "";
  let blockPlayer = false;
  const audioBytes = Buffer.from("m4a-audio-payload");

  globalThis.fetch = async (url, init = {}) => {
    fetchCalls++;
    const s = String(url);
    if (s.includes("youtube.com/youtubei/v1/search")) {
      return Response.json({
        contents: {
          twoColumnSearchResultsRenderer: {
            primaryContents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        {
                          videoRenderer: {
                            videoId: "y_2m46DdKMs",
                            title: { runs: [{ text: "Shape Of My Heart" }] },
                            ownerText: { runs: [{ text: "3starz" }] },
                            lengthText: { simpleText: "3:50" }
                          }
                        }
                      ]
                    }
                  }
                ]
              }
            }
          }
        }
      });
    }
    if (s.includes("youtube.com/youtubei/v1/player")) {
      playerAuth = new Headers(init.headers).get("authorization") || "";
      if (blockPlayer) {
        return Response.json({
          playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you're not a bot" }
        });
      }
      return Response.json({
        playabilityStatus: { status: "OK" },
        videoDetails: { title: "Shape Of My Heart", lengthSeconds: "230" },
        streamingData: {
          adaptiveFormats: [
            {
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              bitrate: 128000,
              url: "https://rr1---sn-test.googlevideo.com/videoplayback?id=1"
            }
          ]
        }
      });
    }
    if (s.includes("googlevideo.com/videoplayback")) {
      return new Response(audioBytes, { status: 200 });
    }
    throw new Error(`unexpected third-party fetch: ${s}`);
  };

  try {
    const yt = new YoutubeAdapter({
      cacheDir: tmp,
      cookiesFile: cookiesPath,
      config: { media: { cacheTtlMs: 60_000, maxVideoBytes: 64 * 1024 * 1024 } }
    });

    // 1. Cold run: searches youtube.com, fetches player with SAPISIDHASH, downloads, uploads once, relays audio
    const sock1 = makeSock();
    await runPlay(sock1, yt, "shape of my heart");
    assert.equal(fetchCalls, 3);
    assert.match(playerAuth, /^SAPISIDHASH /);
    assert.equal(sock1.uploads, 1);
    const firstAudioRelay = sock1.relayed.find((r) => r.message?.audioMessage);
    assert.ok(firstAudioRelay);

    // 2. Hot repeat on same sock: 0 fetch, 0 upload, Instant footer cache tag
    fetchCalls = 0;
    await runPlay(sock1, yt, "shape of my heart");
    assert.equal(fetchCalls, 0);
    assert.equal(sock1.uploads, 1);
    const hotFooter = sock1.relayed
      .filter((r) => r.message?.interactiveMessage)
      .at(-1)?.message?.interactiveMessage?.footer?.text || "";
    assert.match(hotFooter, /Instant/);
    assert.equal(sock1.relayed.filter((r) => r.message?.audioMessage).length, 2);

    // Wait briefly for async disk write
    await new Promise((r) => setTimeout(r, 40));

    // 3. Simulated restart (new sock, empty WeakMap, same disk cache): 0 fetch, re-uploads once
    const sock2 = makeSock();
    fetchCalls = 0;
    await runPlay(sock2, yt, "shape of my heart");
    assert.equal(fetchCalls, 0);
    assert.equal(sock2.uploads, 1);
    const diskFooter = sock2.relayed
      .filter((r) => r.message?.interactiveMessage)
      .at(-1)?.message?.interactiveMessage?.footer?.text || "";
    assert.match(diskFooter, /Disk/);

    // 4. LOGIN_REQUIRED error surfaces cleanly without calling third-party hosts
    blockPlayer = true;
    await assert.rejects(
      () => yt.audio("dQw4w9WgXcQ", "blocked"),
      /youtube\.com blocked stream.*LOGIN_REQUIRED/
    );
  } finally {
    globalThis.fetch = origFetch;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
