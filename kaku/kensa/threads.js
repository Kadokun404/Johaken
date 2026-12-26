import test from "node:test";
import assert from "node:assert/strict";
import {
  findThreadsUrl,
  extractIdentifier,
  isThreadsUrl,
  scrapeThreads
} from "#hashi/threads.js";
import threadsCmd from "#waza/baitai/threads.js";
import { createFrame } from "#tsushin/waku.js";

function wrapHtml(resultData) {
  const payload = JSON.stringify({ result: { data: resultData } });
  return `<!doctype html><html><body><script type="application/json">${payload}</script></body></html>`;
}

function makeSock() {
  const sent = [];
  const relayed = [];
  return {
    sent,
    relayed,
    user: { id: "15550001234:1@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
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
        get: () => ({
          mode: "footer",
          title: "Yuzuken",
          description: "test",
          url: "https://yuzuken.dev",
          thumbnail: false
        })
      }
    },
    log: { info() {}, warn() {}, error() {} }
  };
}

async function runThreads(args = [], { quotedText = null } = {}) {
  const sock = makeSock();
  const cmdText = [".threads", ...args].join(" ");
  const message = quotedText
    ? {
        extendedTextMessage: {
          text: cmdText,
          contextInfo: {
            stanzaId: "Q-TH",
            participant: "6280000000001@s.whatsapp.net",
            quotedMessage: { conversation: quotedText }
          }
        }
      }
    : { conversation: cmdText };
  const frame = createFrame({
    rawMessage: {
      key: { id: "M-TH", remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
      pushName: "Johaken",
      message
    },
    sock,
    runtime: makeRuntime()
  });
  frame.prefix = ".";
  frame.alias = "threads";
  frame.args = args;
  frame.argText = args.join(" ");
  await threadsCmd(frame);
  return sock;
}

test("threads URL helpers parse .com, .net, share, t, and quoted strings", () => {
  assert.equal(
    findThreadsUrl('check "https://www.threads.com/@johaken/post/ABC123xyz", nice!'),
    "https://www.threads.com/@johaken/post/ABC123xyz"
  );
  assert.deepEqual(extractIdentifier("https://www.threads.net/%40kado.dev/post/XYZ_99/"), {
    code: "XYZ_99",
    fetchUrl: "https://www.threads.com/@kado.dev/post/XYZ_99/"
  });
  assert.deepEqual(extractIdentifier("https://www.threads.net/t/SHORT1"), {
    code: "SHORT1",
    fetchUrl: "https://www.threads.com/share/SHORT1/"
  });
  assert.deepEqual(extractIdentifier("https://www.threads.com/share/SHARE2"), {
    code: "SHARE2",
    fetchUrl: "https://www.threads.com/share/SHARE2/"
  });
  assert.equal(isThreadsUrl("https://example.com/post/1"), false);
  assert.equal(isThreadsUrl("https://www.threads.com/@u/post/CODE1"), true);
});

test("scrapeThreads handles image, video (type 101), mixed carousel, deduplicated replies, and text-only", async () => {
  const origFetch = globalThis.fetch;
  try {
    // 1. Single image + direct_replies
    globalThis.fetch = async (url) =>
      new Response(
        wrapHtml({
          media: {
            pk: "1001",
            code: "IMG1",
            media_type: 1,
            user: { username: "alice", full_name: "Alice Doe" },
            caption: { text: "Sunset view" },
            like_count: 12,
            image_versions2: { candidates: [{ url: "https://cdn.example/img1.jpg" }] },
            text_post_app_info: {
              direct_reply_count: 2,
              direct_replies: {
                edges: [
                  {
                    node: {
                      posts: {
                        edges: [
                          { node: { id: "r1", user: { username: "bob" }, caption: { text: "Nice\nshot!" } } }
                        ]
                      }
                    }
                  }
                ]
              }
            }
          }
        }),
        { status: 200, headers: { "content-type": "text/html" } }
      );

    const imgData = await scrapeThreads("https://www.threads.com/@alice/post/IMG1");
    assert.equal(imgData.type, "image");
    assert.equal(imgData.image.length, 1);
    assert.equal(imgData.media.length, 1);
    assert.equal(imgData.previewComment[0].text, "Nice shot!");
    assert.equal(imgData.user.username, "alice");

    // 2. Single video preferring type === 101
    globalThis.fetch = async () =>
      new Response(
        wrapHtml({
          data: {
            edges: [
              {
                node: {
                  thread_items: [
                    {
                      post: {
                        pk: "2001",
                        code: "VID1",
                        media_type: 2,
                        user: { username: "kado", full_name: "Kado" },
                        caption: { text: "Clip" },
                        like_count: 99,
                        image_versions2: { candidates: [{ url: "https://cdn.example/thumb.jpg" }] },
                        video_versions: [
                          { type: 102, url: "https://cdn.example/v102.mp4" },
                          { type: 101, url: "https://cdn.example/v101.mp4" }
                        ],
                        text_post_app_info: { direct_reply_count: 0 }
                      }
                    }
                  ]
                }
              }
            ]
          }
        }),
        { status: 200 }
      );

    const vidData = await scrapeThreads("https://www.threads.net/@kado/post/VID1");
    assert.equal(vidData.type, "video");
    assert.equal(vidData.video[0].url, "https://cdn.example/v101.mp4");
    assert.equal(vidData.displayUri, "https://cdn.example/thumb.jpg");

    // 3. Mixed carousel (image, video, image) + reply deduplication
    globalThis.fetch = async () =>
      new Response(
        wrapHtml({
          data: {
            edges: [
              {
                node: {
                  thread_items: [
                    {
                      post: {
                        pk: "3001",
                        code: "MIX1",
                        media_type: 8,
                        user: { username: "mixuser", full_name: "Mix User" },
                        caption: { text: "Mixed album" },
                        like_count: 50,
                        carousel_media: [
                          {
                            media_type: 1,
                            image_versions2: { candidates: [{ url: "https://cdn.example/p1.jpg" }] }
                          },
                          {
                            media_type: 2,
                            image_versions2: { candidates: [{ url: "https://cdn.example/vt.jpg" }] },
                            video_versions: [{ type: 101, url: "https://cdn.example/v1.mp4" }]
                          },
                          {
                            media_type: 1,
                            image_versions2: { candidates: [{ url: "https://cdn.example/p2.jpg" }] }
                          }
                        ],
                        text_post_app_info: { direct_reply_count: 1 }
                      }
                    }
                  ]
                }
              },
              {
                node: {
                  thread_items: [
                    { post: { user: { username: "ruser" }, caption: { text: "cool" } } }
                  ]
                }
              },
              {
                node: {
                  thread_items: [
                    { post: { user: { username: "ruser" }, caption: { text: "cool" } } }
                  ]
                }
              }
            ]
          }
        }),
        { status: 200 }
      );

    const mixData = await scrapeThreads("https://www.threads.com/@mixuser/post/MIX1");
    assert.equal(mixData.type, "video");
    assert.equal(mixData.image.length, 2);
    assert.equal(mixData.video.length, 1);
    assert.deepEqual(
      mixData.media.map((m) => m.type),
      ["image", "video", "image"]
    );
    assert.equal(mixData.previewComment.length, 1);

    // 4. Text-only rejects
    globalThis.fetch = async () =>
      new Response(
        wrapHtml({
          media: { pk: "4001", code: "TXT1", media_type: 19, caption: { text: "just text" } }
        }),
        { status: 200 }
      );

    await assert.rejects(
      () => scrapeThreads("https://www.threads.com/@u/post/TXT1"),
      /no media/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("threads plugin sends single image, single video, mixed sendAlbum, info sheet, and reads replied URL", async () => {
  const origFetch = globalThis.fetch;
  try {
    const htmlMixed = wrapHtml({
      media: {
        pk: "5001",
        code: "ALB1",
        media_type: 8,
        user: { username: "creator", full_name: "Creator" },
        caption: { text: "Trip recap" },
        like_count: 77,
        carousel_media: [
          { media_type: 1, image_versions2: { candidates: [{ url: "https://cdn.example/a1.jpg" }] } },
          {
            media_type: 2,
            image_versions2: { candidates: [{ url: "https://cdn.example/av.jpg" }] },
            video_versions: [{ type: 101, url: "https://cdn.example/av.mp4" }]
          },
          { media_type: 1, image_versions2: { candidates: [{ url: "https://cdn.example/a2.jpg" }] } }
        ],
        text_post_app_info: { direct_reply_count: 0 }
      }
    });

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes("threads.com")) return new Response(htmlMixed, { status: 200 });
      if (s.endsWith(".mp4")) return new Response(Buffer.from("MP4DATA"), { status: 200 });
      return new Response(Buffer.from("JPGDATA"), { status: 200 });
    };

    // Mixed carousel via replied link -> sendAlbum with 2 images + 1 video in order
    const albumSock = await runThreads([], {
      quotedText: "look https://www.threads.com/@creator/post/ALB1"
    });
    const albumSent = albumSock.sent.filter((x) => !x.content?.react);
    assert.equal(albumSent.length, 4);
    assert.deepEqual(albumSent[0].content.album, { expectedImageCount: 2, expectedVideoCount: 1 });
    assert.ok(Buffer.isBuffer(albumSent[1].content.image));
    assert.match(albumSent[1].content.caption, /Trip recap/);
    assert.ok(Buffer.isBuffer(albumSent[2].content.video));
    assert.equal(albumSent[2].content.mimetype, "video/mp4");
    assert.ok(Buffer.isBuffer(albumSent[3].content.image));
    assert.equal(albumSent[1].content.association.type, "MEDIA_ALBUM");

    // Info sheet (-i)
    const infoSock = await runThreads(["https://www.threads.com/@creator/post/ALB1", "-i"]);
    const infoRelay = infoSock.relayed[0];
    assert.ok(infoRelay);
    const btns = infoRelay.message.interactiveMessage.nativeFlowMessage.buttons;
    assert.ok(btns.some((b) => b.name === "cta_url"));
    assert.ok(btns.some((b) => b.name === "cta_copy"));

    // Single video
    const htmlVid = wrapHtml({
      media: {
        pk: "6001",
        code: "ONEV",
        media_type: 2,
        user: { username: "vuser", full_name: "V User" },
        caption: { text: "Solo vid" },
        like_count: 5,
        image_versions2: { candidates: [{ url: "https://cdn.example/ov.jpg" }] },
        video_versions: [{ type: 101, url: "https://cdn.example/ov.mp4" }],
        text_post_app_info: { direct_reply_count: 0 }
      }
    });
    globalThis.fetch = async (url) =>
      String(url).includes("threads.com")
        ? new Response(htmlVid, { status: 200 })
        : new Response(Buffer.from("VIDBUF"), { status: 200 });

    const vidSock = await runThreads(["https://www.threads.com/@vuser/post/ONEV"]);
    const vidSent = vidSock.sent.filter((x) => !x.content?.react);
    assert.equal(vidSent.length, 1);
    assert.ok(Buffer.isBuffer(vidSent[0].content.video));
    assert.equal(vidSent[0].content.mimetype, "video/mp4");

    // Single photo
    const htmlImg = wrapHtml({
      media: {
        pk: "7001",
        code: "ONEI",
        media_type: 1,
        user: { username: "iuser", full_name: "I User" },
        caption: { text: "Solo pic" },
        like_count: 3,
        image_versions2: { candidates: [{ url: "https://cdn.example/oi.jpg" }] },
        text_post_app_info: { direct_reply_count: 0 }
      }
    });
    globalThis.fetch = async (url) =>
      String(url).includes("threads.com")
        ? new Response(htmlImg, { status: 200 })
        : new Response(Buffer.from("IMGBUF"), { status: 200 });

    const imgSock = await runThreads(["https://www.threads.com/@iuser/post/ONEI"]);
    const imgSent = imgSock.sent.filter((x) => !x.content?.react);
    assert.equal(imgSent.length, 1);
    assert.ok(Buffer.isBuffer(imgSent[0].content.image));
  } finally {
    globalThis.fetch = origFetch;
  }
});
