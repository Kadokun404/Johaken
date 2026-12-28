import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { loadEnvFileSafe } from "#settei/kankyoku.js";
import { createWaLogger } from "#kaku/mado.js";
import { injectWebpExif, readWebpExif, toPng, toSticker } from "#hashi/harigami.js";
import { detectFileType } from "#hashi/shurui.js";
import { encodeQrMatrix, renderQrTerminal } from "#hyomen/koshi.js";

test("loadEnvFileSafe loads missing keys without overriding preset env and returns false on ENOENT", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-env-"));
  const envFile = path.join(tmp, ".env");
  const missing = path.join(tmp, "missing.env");
  const keyA = "YZK_TEST_NATIVE_A";
  const keyB = "YZK_TEST_NATIVE_B";
  const prevA = process.env[keyA];
  const prevB = process.env[keyB];
  try {
    assert.equal(loadEnvFileSafe(missing), false);
    await fs.writeFile(envFile, `${keyA}=fromfile\n${keyB}=loaded\n`, "utf8");
    process.env[keyA] = "preset";
    delete process.env[keyB];

    assert.equal(loadEnvFileSafe(envFile), true);
    assert.equal(process.env[keyA], "preset");
    assert.equal(process.env[keyB], "loaded");
  } finally {
    if (prevA === undefined) delete process.env[keyA];
    else process.env[keyA] = prevA;
    if (prevB === undefined) delete process.env[keyB];
    else process.env[keyB] = prevB;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("createWaLogger satisfies Baileys ILogger interface and respects levels", () => {
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  const logs = [];
  const warns = [];
  const errs = [];
  console.log = (...a) => logs.push(a.join(" "));
  console.warn = (...a) => warns.push(a.join(" "));
  console.error = (...a) => errs.push(a.join(" "));

  try {
    const silent = createWaLogger("silent");
    assert.equal(silent.level, "silent");
    for (const m of ["trace", "debug", "info", "warn", "error", "fatal"]) {
      assert.equal(typeof silent[m], "function");
      silent[m]({ ok: true }, "ignored");
    }
    assert.equal(logs.length + warns.length + errs.length, 0);

    const warnLog = createWaLogger("warn");
    const child = warnLog.child({ mod: "wire" });
    child.info({ skip: 1 }, "nope");
    child.warn({ retry: 2 }, "reconnecting");
    child.error("boom");
    assert.equal(logs.length, 0);
    assert.equal(warns.length, 1);
    assert.match(warns[0], /wire/);
    assert.match(warns[0], /reconnecting/);
    assert.equal(errs.length, 1);
    assert.match(errs[0], /boom/);

    const dbgLog = createWaLogger("debug");
    dbgLog.trace("hidden");
    dbgLog.debug("visible");
    assert.equal(logs.length, 1);
    assert.match(logs[0], /visible/);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origErr;
  }
});

test("native WebP EXIF injector handles alpha VP8X and opaque simple VP8 buffers cleanly", async () => {
  // Alpha PNG -> 512x512 sticker roundtrip
  const rgbaPng = await sharp({
    create: { width: 64, height: 48, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 0.7 } }
  })
    .png()
    .toBuffer();

  const sticker = await toSticker(rgbaPng, { pack: "Yuzuken", author: "Johaken", emojis: ["⚡"] });
  const smeta = await sharp(sticker).metadata();
  assert.equal(smeta.format, "webp");
  assert.equal(smeta.width, 512);
  assert.equal(smeta.height, 512);
  const exif = readWebpExif(sticker);
  assert.equal(exif["sticker-pack-name"], "Yuzuken");
  assert.equal(exif["sticker-pack-publisher"], "Johaken");
  assert.deepEqual(exif.emojis, ["⚡"]);
  const roundPng = await toPng(sticker);
  assert.equal((await sharp(roundPng).metadata()).format, "png");

  // Opaque simple VP8 WebP (no VP8X chunk before injection)
  const opaqueWebp = await sharp({
    create: { width: 80, height: 80, channels: 3, background: { r: 200, g: 80, b: 40 } }
  })
    .webp({ quality: 80 })
    .toBuffer();
  const payload = Buffer.from(
    JSON.stringify({ "sticker-pack-name": "Simple", "sticker-pack-publisher": "Test", emojis: ["ok"] }),
    "utf8"
  );
  const tiff = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  tiff.writeUIntLE(payload.length, 14, 4);
  const withExif = injectWebpExif(opaqueWebp, Buffer.concat([tiff, payload]));
  const ometa = await sharp(withExif).metadata();
  assert.equal(ometa.format, "webp");
  assert.equal(ometa.width, 80);
  assert.equal(ometa.height, 80);
  assert.equal(readWebpExif(withExif)["sticker-pack-name"], "Simple");
  assert.equal(readWebpExif(withExif)["sticker-pack-publisher"], "Test");
});

test("detectFileType accurately sniffs common binary formats and returns null for plain text", () => {
  const cases = [
    ["png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])],
    ["jpg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])],
    ["gif", "image/gif", Buffer.from("GIF89a\x01\x00")],
    ["webp", "image/webp", Buffer.from("RIFF\x10\x00\x00\x00WEBP")],
    ["mp4", "video/mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom\x00\x00\x02\x00")])],
    ["webm", "video/webm", Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00]), Buffer.from("webm")])],
    ["mkv", "video/x-matroska", Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00]), Buffer.from("matroska")])],
    ["ogg", "audio/ogg", Buffer.from("OggS\x00\x02")],
    ["mp3", "audio/mpeg", Buffer.from("ID3\x04\x00\x00")],
    ["wav", "audio/wav", Buffer.from("RIFF\x24\x00\x00\x00WAVE")],
    ["flac", "audio/flac", Buffer.from("fLaC\x00\x00")],
    ["pdf", "application/pdf", Buffer.from("%PDF-1.7\n")],
    ["zip", "application/zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])],
    ["gz", "application/gzip", Buffer.from([0x1f, 0x8b, 0x08, 0x00])],
    ["7z", "application/x-7z-compressed", Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])]
  ];
  for (const [ext, mime, sample] of cases) {
    assert.deepEqual(detectFileType(sample), { ext, mime }, `failed for ${ext}`);
  }
  assert.equal(detectFileType(Buffer.from("just plain text\nhello world")), null);
  assert.equal(detectFileType(Buffer.alloc(0)), null);
});

function assertValidQr(payload, expectedMinVersion = 1) {
  const { version, size, modules } = encodeQrMatrix(payload);
  assert.ok(version >= expectedMinVersion);
  assert.equal(size, 17 + 4 * version);
  assert.equal(modules.length, size * size);

  const at = (r, c) => modules[r * size + c];
  const checkFinder = (top, left) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expected =
          r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4) ? 1 : 0;
        assert.equal(at(top + r, left + c), expected, `finder mismatch at (${top + r},${left + c})`);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, size - 7);
  checkFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    assert.equal(at(6, i), i % 2 === 0 ? 1 : 0);
    assert.equal(at(i, 6), i % 2 === 0 ? 1 : 0);
  }
  assert.equal(at(4 * version + 9, 8), 1);

  const rendered = renderQrTerminal(payload);
  const lines = rendered.split("\n");
  assert.ok(lines.length > 10);
  assert.match(rendered, /[█▀▄ ]/);
}

test("pure-JS QR encoder produces valid matrices and terminal output across V1, V4, and WA-sized V9/V10", () => {
  assertValidQr("HELLO", 1);
  assertValidQr("https://yuzuken.dev/docs/" + "x".repeat(40), 4);
  assertValidQr("2@" + "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/=".repeat(5) + ",pubkey,adv", 9);
});
