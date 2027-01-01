import test from "node:test";
import assert from "node:assert/strict";
import ucs, {
  isUcShareUrl,
  extractShareId,
  inferMime,
  mediaKindForMime
} from "../../scrape/ucshare.js";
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

function jsonResp(data) {
  return new Response(JSON.stringify({ status: 200, code: 0, message: "ok", data }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

test("ucshare helpers: isUcShareUrl, extractShareId, inferMime, mediaKindForMime", () => {
  assert.equal(isUcShareUrl("https://uc-share.com/s/b0250b8f88af4?la=id"), true);
  assert.equal(isUcShareUrl("https://ucshare.app/s/abc123456"), true);
  assert.equal(isUcShareUrl("https://ucshare.in/s/abc123456?pwd=9999"), true);
  assert.equal(isUcShareUrl("https://drive.ucweb.com/s/abc123456"), true);
  assert.equal(isUcShareUrl("https://example.com/s/b0250b8f88af4"), false);
  assert.equal(isUcShareUrl("b0250b8f88af4"), false);

  assert.deepEqual(extractShareId("https://uc-share.com/s/b0250b8f88af4?la=id&pwd=4321"), {
    pwdId: "b0250b8f88af4",
    passcode: "4321"
  });
  assert.deepEqual(extractShareId("https://ucshare.io/s/deadbeef12?passcode=abcd"), {
    pwdId: "deadbeef12",
    passcode: "abcd"
  });
  assert.deepEqual(extractShareId("b0250b8f88af4"), { pwdId: "b0250b8f88af4", passcode: "" });
  assert.equal(extractShareId("https://example.com/s/b0250b8f88af4"), null);

  assert.equal(inferMime("clip.mp4", ""), "video/mp4");
  assert.equal(inferMime("photo.bin", "image/jpeg"), "image/jpeg");
  assert.equal(inferMime("song.mp3", "application/octet-stream"), "audio/mpeg");
  assert.equal(inferMime("archive.zip", ""), "application/zip");
  assert.equal(inferMime("unknown.xyz", ""), "application/octet-stream");

  assert.equal(mediaKindForMime("video/mp4"), "video");
  assert.equal(mediaKindForMime("image/png"), "image");
  assert.equal(mediaKindForMime("image/svg+xml"), "document");
  assert.equal(mediaKindForMime("audio/mpeg"), "audio");
  assert.equal(mediaKindForMime("application/zip"), "document");
});

test("ucs() resolves v2/detail, subfolder detail, and video_preview", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes("/sharepage/v2/detail")) {
      const body = JSON.parse(init.body);
      assert.equal(body.pwd_id, "folder123456");
      return jsonResp({
        token_info: { stoken: "STOKEN123", title: "My Folder", author: { nick_name: "Bob", member_type: "VIP" } },
        detail_info: {
          share: { title: "My Folder", share_id: "sid1", file_num: 2, size: 300 },
          list: [{ fid: "dir1", file_name: "Sub", dir: true, file_type: 0 }]
        }
      });
    }
    if (s.includes("/sharepage/detail?") && s.includes("pdir_fid=dir1")) {
      return jsonResp({
        list: [
          {
            fid: "vid1",
            file_name: "movie.mp4",
            size: 200,
            format_type: "video/mp4",
            obj_category: "video",
            share_fid_token: "FT1"
          },
          {
            fid: "img1",
            file_name: "pic.jpg",
            size: 100,
            format_type: "image/jpeg",
            big_thumbnail: "https://cdn.example/pic.jpg"
          }
        ]
      });
    }
    if (s.includes("/sharepage/video_preview?")) {
      assert.equal(init.headers["x-clouddrive-st"], "STOKEN123");
      return jsonResp({
        duration: 45,
        preview_url: "https://cdn.example/thumb.webp",
        play_info: { url: "https://cdn.example/movie.mp4", size: 200, duration: 45, width: 1280, height: 720, codec: "h264", resolution: "raw" }
      });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const data = await ucs("https://uc-share.com/s/folder123456");
    assert.equal(data.title, "My Folder");
    assert.equal(data.media.length, 2);
    assert.equal(data.media[0].name, "movie.mp4");
    assert.equal(data.media[0].downloadUrl, "https://cdn.example/movie.mp4");
    assert.equal(data.media[0].duration, 45);
    assert.equal(data.media[1].name, "pic.jpg");
    assert.equal(data.media[1].downloadUrl, "https://cdn.example/pic.jpg");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("! ucs sends video, image, audio, doc by MIME, album for >1 media, and info dump for ucs.info", async () => {
  const origFetch = globalThis.fetch;
  let scenario = "video";

  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes("/sharepage/v2/detail")) {
      const lists = {
        video: [{ fid: "v1", file_name: "clip.mp4", size: 4, format_type: "video/mp4", obj_category: "video", duration: 62, share_fid_token: "FT" }],
        image: [{ fid: "i1", file_name: "photo.jpg", size: 4, format_type: "image/jpeg", big_thumbnail: "https://cdn.example/photo.jpg" }],
        audio: [{ fid: "a1", file_name: "track.mp3", size: 4, format_type: "audio/mpeg", download_url: "https://cdn.example/track.mp3", duration: 120 }],
        doc: [{ fid: "d1", file_name: "bundle.zip", size: 4, format_type: "application/zip", download_url: "https://cdn.example/bundle.zip" }],
        mixed: [
          { fid: "i1", file_name: "one.jpg", size: 4, format_type: "image/jpeg", big_thumbnail: "https://cdn.example/one.jpg" },
          { fid: "v1", file_name: "two.mp4", size: 4, format_type: "video/mp4", obj_category: "video", duration: 15, share_fid_token: "FT2" }
        ],
        twoImages: [
          { fid: "i1", file_name: "a.png", size: 4, format_type: "image/png", big_thumbnail: "https://cdn.example/a.png" },
          { fid: "i2", file_name: "b.jpg", size: 4, format_type: "image/jpeg", big_thumbnail: "https://cdn.example/b.jpg" }
        ]
      };
      return jsonResp({
        token_info: { stoken: "ST", title: `Share-${scenario}` },
        detail_info: { share: { title: `Share-${scenario}`, file_num: lists[scenario].length }, list: lists[scenario] }
      });
    }
    if (s.includes("/sharepage/video_preview?")) {
      return jsonResp({
        duration: scenario === "mixed" ? 15 : 62,
        play_info: { url: "https://cdn.example/video.mp4", size: 4, duration: scenario === "mixed" ? 15 : 62 }
      });
    }
    if (s.startsWith("https://cdn.example/")) {
      assert.equal((init.method || "GET").toUpperCase(), "GET");
      const ct = s.endsWith(".mp4")
        ? "video/mp4"
        : s.endsWith(".png")
          ? "image/png"
          : s.endsWith(".jpg")
            ? "image/jpeg"
            : s.endsWith(".mp3")
              ? "audio/mpeg"
              : "application/zip";
      return new Response(Buffer.from("DATA"), { status: 200, headers: { "content-type": ct, "content-length": "4" } });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  try {
    assert.equal(globalThis.ucs, ucs);

    // 1. Single video
    scenario = "video";
    const sVid = makeSock();
    const fVid = makeFrame("!", 'ucs("https://uc-share.com/s/b0250b8f88af4")', sVid);
    assert.equal(typeof evalContext(fVid).ucs, "function");
    await sysCmd(fVid);
    const vidMsg = sVid.sent.find((x) => x.content?.video);
    assert.ok(vidMsg);
    assert.equal(vidMsg.content.mimetype, "video/mp4");
    assert.equal(vidMsg.content.seconds, 62);
    assert.ok(!sVid.sent.some((x) => x.content?.text));
    assert.ok(sVid.sent.some((x) => x.content?.react?.text === "✅"));

    // 2. Single image
    scenario = "image";
    const sImg = makeSock();
    await sysCmd(makeFrame("!", 'ucs("https://uc-share.com/s/b0250b8f88af4")', sImg));
    const imgMsg = sImg.sent.find((x) => x.content?.image);
    assert.ok(imgMsg);
    assert.equal(imgMsg.content.mimetype, "image/jpeg");

    // 3. Single audio
    scenario = "audio";
    const sAud = makeSock();
    await sysCmd(makeFrame("!", 'ucs("https://uc-share.com/s/b0250b8f88af4")', sAud));
    const audMsg = sAud.sent.find((x) => x.content?.audio);
    assert.ok(audMsg);
    assert.equal(audMsg.content.mimetype, "audio/mpeg");
    assert.equal(audMsg.content.ptt, false);
    assert.equal(audMsg.content.fileName, "track.mp3");

    // 4. Single document
    scenario = "doc";
    const sDoc = makeSock();
    await sysCmd(makeFrame("!", 'ucs("https://uc-share.com/s/b0250b8f88af4")', sDoc));
    const docMsg = sDoc.sent.find((x) => x.content?.document);
    assert.ok(docMsg);
    assert.equal(docMsg.content.mimetype, "application/zip");
    assert.equal(docMsg.content.fileName, "bundle.zip");

    // 5. Mixed 1 image + 1 video -> album
    scenario = "mixed";
    const sMix = makeSock();
    await sysCmd(makeFrame("!", 'ucs("https://uc-share.com/s/b0250b8f88af4")', sMix));
    const mixParent = sMix.sent.find((x) => x.content?.album);
    assert.ok(mixParent);
    assert.deepEqual(mixParent.content.album, { expectedImageCount: 1, expectedVideoCount: 1 });
    const mixChildren = sMix.sent.filter((x) => x.content?.association?.type === "MEDIA_ALBUM");
    assert.equal(mixChildren.length, 2);
    assert.equal(mixChildren[0].content.association.parent, mixParent.msg);
    assert.ok(mixChildren.some((c) => c.content.image));
    assert.ok(mixChildren.some((c) => c.content.video));

    // 6. 2 images -> album
    scenario = "twoImages";
    const sTwo = makeSock();
    await sysCmd(makeFrame("!", 'ucs("https://uc-share.com/s/b0250b8f88af4")', sTwo));
    const twoParent = sTwo.sent.find((x) => x.content?.album);
    assert.ok(twoParent);
    assert.deepEqual(twoParent.content.album, { expectedImageCount: 2, expectedVideoCount: 0 });

    // 7. ucs.info -> prints metadata without sending media
    scenario = "video";
    const sInfo = makeSock();
    await sysCmd(makeFrame("!", 'ucs.info("https://uc-share.com/s/b0250b8f88af4")', sInfo));
    assert.ok(!sInfo.sent.some((x) => x.content?.video));
    assert.ok(sInfo.sent.some((x) => (x.content?.text || "").includes("clip.mp4")));
  } finally {
    globalThis.fetch = origFetch;
  }
});
