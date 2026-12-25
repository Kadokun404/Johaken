import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { proto } from "baileys";
import sharp from "sharp";
import { createDirs } from "#settei/michi.js";
import { readConfig } from "#settei/kankyoku.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { decodeAction, decodeSender, decodeText } from "#tsushin/kaidoku.js";
import { toPng, toSticker } from "#hashi/harigami.js";
import { renderManual } from "#hyomen/annai.js";
import { SheetBuilder } from "#hyomen/fuda.js";
import { tone } from "#hyomen/hibiki.js";
import { fillGreetTemplate } from "#hashi/heya.js";
import { composeWelcomeCard } from "#hyomen/monsho.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");

function mockSock() {
  const sent = [];
  const roomActions = [];
  return {
    sent,
    roomActions,
    user: { id: "15550001234@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      sent.push({ kind: "send", jid, content, opts });
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      sent.push({ kind: "relay", jid, message, opts });
      return { key: { id: `R-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async waUploadToServer() {
      return { mediaUrl: "https://mmg.whatsapp.net/mock", directPath: "/mock/thumb.jpg" };
    },
    async groupParticipantsUpdate(jid, participants, action) {
      roomActions.push({ jid, participants, action });
      return participants.map((p) => ({ jid: p, status: "200" }));
    },
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: "yuzuken room",
        participants: [
          { id: "15550001234@s.whatsapp.net", admin: "admin" },
          { id: "6280000000001@s.whatsapp.net", admin: "superadmin" },
          { id: "6285555555555@s.whatsapp.net", admin: null },
          { id: "192703086256253@lid", phoneNumber: "62883758573@s.whatsapp.net", admin: null }
        ]
      };
    }
  };
}

function lastFooter(sock) {
  const item = sock.sent[sock.sent.length - 1];
  if (!item) return "";
  if (item.kind === "relay") {
    return (
      item.message?.interactiveMessage?.footer?.text ||
      item.message?.extendedTextMessage?.text ||
      ""
    );
  }
  return item.content?.text || "";
}

test("decoders parse text, actions, and lid/pn pairs", () => {
  assert.equal(decodeText({ conversation: ".menu" }), ".menu");
  const act = decodeAction({
    interactiveResponseMessage: {
      body: { text: "media" },
      nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: ".menu media" }) }
    }
  });
  assert.equal(act.id, ".menu media");

  const sender = decodeSender(
    { key: { remoteJid: "1@g.us", participant: "9@lid", participantAlt: "6280000000001@s.whatsapp.net" } },
    null,
    null
  );
  assert.equal(sender.digits, "6280000000001");
});

test("webp adapter roundtrips png -> 512x512 webp -> png", async () => {
  const src = await sharp({
    create: { width: 80, height: 60, channels: 4, background: { r: 20, g: 20, b: 20, alpha: 1 } }
  })
    .png()
    .toBuffer();

  const sticker = await toSticker(src, { pack: "Yuzuken", author: "Johaken" });
  const smeta = await sharp(sticker).metadata();
  assert.equal(smeta.format, "webp");
  assert.equal(smeta.width, 512);
  assert.equal(smeta.height, 512);

  const out = await toPng(sticker);
  assert.equal((await sharp(out).metadata()).format, "png");
});

test("tone & manual output minimalist english", () => {
  assert.equal(tone.bytes(2048), "2.0 KB");
  assert.equal(tone.uptime(3665), "1h 1m 5s");
  assert.equal(tone.title("join approved"), "Join Approved");
  const m = renderManual(
    {
      id: "base.menu",
      meta: {
        name: "Menu",
        category: "base",
        cmd: ["menu", "help"],
        desc: "Show command groups"
      },
      usage: "{p}menu",
      examples: ["{p}menu all"],
      policy: { cooldownMs: 1500 }
    },
    "."
  );
  assert.equal(m.head, "Menu");
  assert.match(m.footer, /\.menu all/);

  const guided = renderManual(
    {
      id: "room.sample",
      meta: {
        name: "Sample",
        category: "room",
        cmd: ["sample", "smp"],
        desc: "Run sample action"
      },
      guide: [
        ["{p}sample on", "Turn on"],
        ["{p}sample off", "Turn off"]
      ],
      examples: ["{p}sample on"],
      tip: "Admins only.",
      policy: { groupOnly: true, adminOnly: true }
    },
    "."
  );
  assert.equal(guided.head, "Sample");
  assert.match(guided.footer, /How to use/);
  assert.match(guided.footer, /• \.sample on\n  Turn on/);
  assert.match(guided.footer, /Note: Admins only\./);
});

test("end-to-end footer-first runtime pipeline and Johaken owner rules", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-e2e-"));
  const base = createDirs(rootDir);
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      BOT_PHONE: "15550001234",
      OWNER_NAME: "Johaken",
      OWNER_NUMBERS: "6280000000001,6280000000002",
      LOG_LEVEL: "error"
    }
  });

  await runtime.init();
  const allCmds = runtime.loader.list();
  assert.ok(allCmds.length >= 20, `expected at least 20 commands, got ${allCmds.length}`);
  for (const c of allCmds) {
    assert.equal(typeof c.menu, "boolean", `${c.id} missing boolean menu`);
    assert.ok(c.meta?.name && c.meta?.desc && c.meta?.category && c.meta?.cmd?.length, `${c.id} invalid meta`);
  }
  assert.ok(allCmds.filter((c) => c.menu === true).length >= 13);
  assert.ok(allCmds.filter((c) => c.menu === false).length >= 7);

  const sock = mockSock();
  const send = (text, { jid = "6280000000001@s.whatsapp.net", participant = undefined } = {}) =>
    runtime.ingest(
      {
        key: { id: `M-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
        pushName: "Johaken",
        message: { conversation: text }
      },
      sock
    );

  try {
    // Footer-first menu check (banner thumbnail + root/hidden excluded)
    await send(".menu");
    const menuRelay = sock.sent[sock.sent.length - 1];
    assert.equal(menuRelay.kind, "relay");
    assert.ok(menuRelay.message.messageContextInfo?.messageSecret instanceof Buffer);
    assert.equal(menuRelay.message.interactiveMessage?.nativeFlowMessage?.messageVersion, 1);
    assert.equal(menuRelay.message.interactiveMessage?.header?.hasMediaAttachment, true);
    assert.ok(menuRelay.message.interactiveMessage?.header?.imageMessage);
    const menuFooter = menuRelay.message.interactiveMessage?.footer?.text || "";
    const publicCount = allCmds.filter((c) => c.menu === true).length;
    assert.ok(menuFooter.includes(`${publicCount} commands`));
    assert.doesNotMatch(menuFooter, /\b(Root|eval|prefix|style|self)\b|\$|!!/);
    assert.equal(menuRelay.message.interactiveMessage?.body?.text, "Yuzuken");
    assert.ok(
      menuRelay.message.interactiveMessage?.nativeFlowMessage?.buttons?.some((b) => b.name === "single_select")
    );

    await send(".menu all");
    const menuAllFooter = lastFooter(sock);
    assert.doesNotMatch(menuAllFooter, /\b(Root|eval|cmd|prefix|style|self|restart)\b|\$|!!/);

    // Toggle menu thumbnail off and back on
    await send("style thumb off");
    await send(".menu");
    const noThumbRelay = sock.sent[sock.sent.length - 1];
    assert.equal(noThumbRelay.message.interactiveMessage?.header?.imageMessage, undefined);
    await send("style thumb on");
    await send(".menu");
    const restoredThumbRelay = sock.sent[sock.sent.length - 1];
    assert.equal(restoredThumbRelay.message.interactiveMessage?.header?.hasMediaAttachment, true);
    assert.ok(restoredThumbRelay.message.interactiveMessage?.header?.imageMessage);

    // Ephemeral-wrapped owner DM check
    await runtime.ingest(
      {
        key: { id: `EPH-${Date.now()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
        pushName: "Johaken",
        message: { ephemeralMessage: { message: { extendedTextMessage: { text: ".ping" } } } }
      },
      sock
    );
    assert.match(lastFooter(sock), /Latency/);

    await send(".menu base");
    assert.match(lastFooter(sock), /ping/);

    await send(".menu -h");
    assert.match(lastFooter(sock), /Browse command groups/);

    await send(".menu -t");
    assert.equal(sock.sent[sock.sent.length - 1].kind, "send");

    await send(".ping");
    assert.match(lastFooter(sock), /Latency/);

    await send(".info");
    assert.match(lastFooter(sock), /Owner/);

    // Owner shell exec ($), sync eval (!), and async eval (!!)
    await send("$ echo yuzuken-sh-ok");
    assert.match(lastFooter(sock), /yuzuken-sh-ok/);
    await send("! 2 + 3");
    assert.match(lastFooter(sock), /5/);
    await send("! m.digits");
    assert.match(lastFooter(sock), /6280000000001/);
    await send("! jid");
    assert.match(lastFooter(sock), /6280000000001@s\.whatsapp\.net/);
    await send("! await Promise.resolve(1)");
    assert.match(lastFooter(sock), /SyntaxError/);
    await send("!! await Promise.resolve(42)");
    assert.match(lastFooter(sock), /42/);
    await send("!! const n = await Promise.resolve(6); return n * 7");
    assert.match(lastFooter(sock), /42/);
    await send('! "x".repeat(5000)');
    assert.ok(lastFooter(sock).length >= 5000, "long sync eval output must not be truncated");
    await send('! ({ a: { b: { c: { d: { e: "deep-ok" } } } } })');
    assert.match(lastFooter(sock), /deep-ok/);
    await send(`$ node -e 'process.stdout.write("z".repeat(4500))'`);
    assert.ok(lastFooter(sock).length >= 4500, "long shell output must not be truncated");

    // Owner bypassPrefix commands
    await send("prefix status");
    assert.match(lastFooter(sock), /Owner/);
    assert.match(lastFooter(sock), /Users/);

    // Owner can bypass prefix completely (no-prefix) and use multi-prefix symbols
    await send("ping");
    assert.match(lastFooter(sock), /Latency/);
    await send("info");
    assert.match(lastFooter(sock), /Owner/);
    await send("menu base");
    assert.match(lastFooter(sock), /ping/);
    await send("!ping");
    assert.match(lastFooter(sock), /Latency/);
    await send("/info");
    assert.match(lastFooter(sock), /Owner/);
    await send("#menu base");
    assert.match(lastFooter(sock), /ping/);
    await send("?status");
    assert.match(lastFooter(sock), /Latency/);

    // Second owner (6280000000002) can DM privately and bypass prefix
    const beforeOwner2 = sock.sent.length;
    await send("ping", { jid: "6280000000002@s.whatsapp.net" });
    assert.ok(sock.sent.length > beforeOwner2, "second owner DM must be allowed");
    assert.match(lastFooter(sock), /Latency/);
    await send("info", { jid: "6280000000002@s.whatsapp.net" });
    assert.match(lastFooter(sock), /Owner/);

    // Non-owner private DMs must be silently ignored
    const beforeDm = sock.sent.length;
    await send(".menu", { jid: "6285555555555@s.whatsapp.net" });
    await send(".info", { jid: "6285555555555@s.whatsapp.net" });
    await send("prefix status", { jid: "6285555555555@s.whatsapp.net" });
    assert.equal(sock.sent.length, beforeDm, "non-owner private chats must be silently ignored");

    await send("cmd list");
    assert.match(lastFooter(sock), /menu\s+\(kihon\/mokuroku\.js\)/);

    await send(".style mode plain");
    await send(".style show");
    assert.equal(sock.sent[sock.sent.length - 1].kind, "send");
    assert.match(lastFooter(sock), /Plain/);
    await send(".style mode footer");

    // Room commands
    const room = "120363000000000001@g.us";
    await send(".greet on", { jid: room, participant: "6280000000001@s.whatsapp.net" });
    assert.match(lastFooter(sock), /enabled/);

    await send(".nolink on", { jid: room, participant: "6280000000001@s.whatsapp.net" });
    assert.match(lastFooter(sock), /enabled \(Delete\)/);

    // English feature guide (.guide, .menu guide, group, command, all) excludes hidden/root commands
    await send(".menu guide");
    const guideRelay = sock.sent[sock.sent.length - 1];
    const guideText = lastFooter(sock);
    assert.ok(guideText.includes(`Feature guide (${publicCount} commands)`));
    const guideBtn = guideRelay.message?.interactiveMessage?.nativeFlowMessage?.buttons?.find(
      (b) => b.name === "single_select"
    );
    assert.ok(guideBtn, "expected Browse Guide single_select button");
    const guideBtnParams = JSON.parse(guideBtn.buttonParamsJson);
    assert.equal(guideBtnParams.title, "Browse Guide");
    assert.ok(guideBtnParams.sections.some((s) => s.title === "By Group"));
    assert.ok(guideBtnParams.sections.some((s) => s.title === "Command Details"));
    assert.doesNotMatch(
      guideText.replaceAll(".<command>", ""),
      /\b(Root|eval|cmd|prefix|style|self|restart)\b|\$|!!/
    );

    await send(".guide");
    assert.ok(lastFooter(sock).includes(`Feature guide (${publicCount} commands)`));

    await send(".menu guide room");
    const roomGuide = lastFooter(sock);
    assert.match(roomGuide, /antilink action strike/);
    assert.doesNotMatch(roomGuide, /media\.yt|lofi beats/);

    await send(".guide antilink");
    const antilinkRelay = sock.sent[sock.sent.length - 1];
    assert.equal(antilinkRelay.message?.interactiveMessage?.body?.text, "Yuzuken · Guide · NoLink");
    assert.match(lastFooter(sock), /How to use/);
    assert.match(lastFooter(sock), /antilink action strike/);
    assert.match(lastFooter(sock), /Note:/);

    await send(".guide .ai");
    const aiRelay = sock.sent[sock.sent.length - 1];
    assert.equal(aiRelay.message?.interactiveMessage?.body?.text, "Yuzuken · Guide · Ask");
    assert.match(lastFooter(sock), /g vn <question>/);

    await send(".guide all");
    const fullGuide = lastFooter(sock);
    assert.ok(fullGuide.includes(`Full feature guide (${publicCount} commands)`));
    assert.doesNotMatch(
      fullGuide.replaceAll(".<command>", ""),
      /\b(Root|eval|cmd|prefix|style|self|restart)\b|\$|!!/
    );

    await send(".guide eval");
    assert.match(lastFooter(sock), /Unknown group or command/);
    await send(".guide backup");
    assert.match(lastFooter(sock), /Unknown group or command/);

    // NoLink default delete + real LID @mention (must use extendedTextMessage, not @62... mismatch)
    const sendLidLink = (id) =>
      runtime.ingest(
        {
          key: {
            id,
            remoteJid: room,
            participant: "192703086256253@lid",
            participantAlt: "62883758573@s.whatsapp.net",
            fromMe: false
          },
          pushName: "hana",
          message: { conversation: "https://chat.whatsapp.com/KEmZx7YxUbw7IVNYmelfwj" }
        },
        sock
      );

    await sendLidLink("LINK-DEL-1");
    const delCall = sock.sent[sock.sent.length - 2];
    const warnCall = sock.sent[sock.sent.length - 1];
    assert.equal(delCall.kind, "send");
    assert.equal(delCall.content?.delete?.id, "LINK-DEL-1");
    assert.equal(warnCall.kind, "send");
    assert.deepEqual(warnCall.content?.mentions, ["192703086256253@lid"]);
    assert.match(warnCall.content?.text, /@192703086256253/);
    assert.doesNotMatch(warnCall.content?.text, /@62883758573/);
    assert.match(warnCall.content?.text, /removed/);

    // NoLink strike mode (3x auto-kick) via shorthand '3x'
    await send(".nolink action 3x", { jid: room, participant: "6280000000001@s.whatsapp.net" });
    assert.match(lastFooter(sock), /Strike \(delete \+ auto-kick at 3x\)/);

    await sendLidLink("LINK-STRIKE-1");
    assert.match(sock.sent[sock.sent.length - 1].content?.text, /warning 1\/3/);
    assert.equal(sock.roomActions.length, 0);

    await sendLidLink("LINK-STRIKE-2");
    assert.match(sock.sent[sock.sent.length - 1].content?.text, /warning 2\/3/);
    assert.equal(sock.roomActions.length, 0);

    await sendLidLink("LINK-STRIKE-3");
    assert.equal(sock.roomActions.length, 1);
    assert.deepEqual(sock.roomActions[0], {
      jid: room,
      participants: ["192703086256253@lid"],
      action: "remove"
    });
    assert.match(sock.sent[sock.sent.length - 1].content?.text, /3\/3 link violations/);
    assert.deepEqual(runtime.stores.rooms.get(room).nolink.strikes, {});

    // Max limit + reset
    await send(".nolink max 2", { jid: room, participant: "6280000000001@s.whatsapp.net" });
    assert.match(lastFooter(sock), /2x/);
    await sendLidLink("LINK-MAX-1");
    assert.match(sock.sent[sock.sent.length - 1].content?.text, /warning 1\/2/);
    await send(".nolink reset", { jid: room, participant: "6280000000001@s.whatsapp.net" });
    assert.match(lastFooter(sock), /Cleared 1 strike/);
    assert.deepEqual(runtime.stores.rooms.get(room).nolink.strikes, {});

    // Non-owner in group must strictly use default '.' and cannot trigger $, !, !!
    const beforeNonOwner = sock.sent.length;
    await send("!info", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("/info", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("#menu", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("info", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("ping", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("$ echo hi", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("! 1 + 1", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send("!! 1 + 1", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    assert.equal(sock.sent.length, beforeNonOwner, "non-owner non-default prefixes and shortcuts must be ignored");
    await send(".info", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    assert.equal(sock.sent.length, beforeNonOwner + 1);
    assert.match(lastFooter(sock), /Room|yuzuken room/);

    // Access control rejections
    await send("prefix status", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastFooter(sock), /Owner access only/);

    await send(".greet on", { jid: "6280000000001@s.whatsapp.net" });
    assert.match(lastFooter(sock), /Group chats only/);

    await send(".nolink off", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastFooter(sock), /Group admins only/);

    await runtime.loader.setEnabled("base.meta", false);
    await send(".info", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastFooter(sock), /disabled/);
    await runtime.loader.setEnabled("base.meta", true);

    await send(".ping", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    await send(".ping", { jid: room, participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastFooter(sock), /wait \d+s/);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("SheetBuilder relays cta_url and cta_call buttons with native_flow nodes", async () => {
  const sock = mockSock();
  await new SheetBuilder(sock, "6280000000001@s.whatsapp.net")
    .body("Your order has shipped")
    .urlButton("Track", "https://example.com/track/123")
    .callButton("Call us", "+15550100")
    .send();

  assert.equal(sock.sent.length, 1);
  const relay = sock.sent[0];
  assert.equal(relay.kind, "relay");
  assert.equal(relay.message.interactiveMessage.body.text, "Your order has shipped");
  const buttons = relay.message.interactiveMessage.nativeFlowMessage.buttons;
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].name, "cta_url");
  assert.deepEqual(JSON.parse(buttons[0].buttonParamsJson), {
    display_text: "Track",
    url: "https://example.com/track/123",
    merchant_url: "https://example.com/track/123"
  });
  assert.equal(buttons[1].name, "cta_call");
  assert.deepEqual(JSON.parse(buttons[1].buttonParamsJson), {
    display_text: "Call us",
    phone_number: "+15550100"
  });
  assert.equal(relay.opts?.additionalNodes?.[0]?.tag, "biz");
});

test("serialized Frame (m) and Quoted wrap nested protobuf objects cleanly for ! m eval inspect", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-wrap-"));
  const base = createDirs(rootDir);
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  const sock = mockSock();

  const sendExpr = async (expr) => {
    const raw = proto.WebMessageInfo.decode(
      proto.WebMessageInfo.encode({
        key: {
          remoteJid: "6280000000001@s.whatsapp.net",
          fromMe: false,
          id: `W-${Date.now()}-${Math.random()}`
        },
        pushName: "Johaken",
        messageTimestamp: 1798183800,
        message: {
          extendedTextMessage: {
            text: expr,
            contextInfo: {
              stanzaId: "3EB068D56EBEA557A4E1BC",
              participant: "6280000000002@s.whatsapp.net",
              quotedMessage: {
                audioMessage: {
                  url: "https://mmg.whatsapp.net/v/t62.7114-24/sample.enc",
                  mimetype: "audio/mp4",
                  seconds: 120,
                  ptt: false,
                  waveform: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
                }
              }
            }
          }
        }
      }).finish()
    );
    await runtime.ingest(raw, sock);
    return lastFooter(sock);
  };

  try {
    const mOut = await sendExpr("! m");
    assert.ok(mOut.startsWith("Frame {"), `expected Frame header, got: ${mOut.slice(0, 60)}`);
    assert.ok(!mOut.includes("```"), "expected output without triple-backtick fence");
    assert.match(mOut, /key: \[MessageKey\]/);
    assert.match(mOut, /message: \[Message\]/);
    assert.match(mOut, /quoted: \[Quoted\]/);
    assert.ok(mOut.length < 900, `expected compact ! m output (<900 chars), got ${mOut.length}`);
    assert.doesNotMatch(mOut, /\b(sock|runtime|rawMessage|roomMeta):|\[Function/);

    const msgOut = await sendExpr("! m.message");
    assert.match(msgOut, /extendedTextMessage: \[ExtendedTextMessage\]/);

    const extOut = await sendExpr("! m.message.extendedTextMessage");
    assert.match(extOut, /contextInfo: \[ContextInfo\]/);

    const qOut = await sendExpr("! m.quoted");
    assert.ok(qOut.startsWith("Quoted {"), `expected Quoted header, got: ${qOut.slice(0, 60)}`);
    assert.match(qOut, /message: \[Message\]/);
    assert.doesNotMatch(qOut, /\braw:/);

    const qMsgOut = await sendExpr("! m.quoted.message");
    assert.match(qMsgOut, /audioMessage: \[AudioMessage\]/);

    const qAudioOut = await sendExpr("! m.quoted.message.audioMessage");
    assert.match(qAudioOut, /waveform: \[(?:Buffer \[Uint8Array\]|Buffer|Uint8Array)\]/);

    const qWaveOut = await sendExpr("! m.quoted.message.audioMessage.waveform");
    assert.match(qWaveOut, /01 02 03 04|1, 2, 3, 4/);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("default ad display mode relays footer-first interactiveMessage with verified quoted orderMessage", async () => {
  assert.equal(readConfig({}).displayMode, "ad");

  const base = createDirs(rootDir);
  const sqMeta = await sharp(base.squareThumbFile).metadata();
  assert.equal(sqMeta.format, "jpeg");
  assert.equal(sqMeta.width, 1024);
  assert.equal(sqMeta.height, 1024);
  const ptMeta = await sharp(base.portraitThumbFile).metadata();
  assert.equal(ptMeta.format, "jpeg");
  assert.equal(ptMeta.width, 576);
  assert.equal(ptMeta.height, 1024);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-ad-"));
  const envCopy = { ...process.env };
  delete envCopy.DISPLAY_MODE;
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...envCopy,
      YUZUKEN_DRY_RUN: "1",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  const sock = mockSock();
  const send = (text) =>
    runtime.ingest(
      {
        key: { id: `AD-${Date.now()}-${Math.random()}`, remoteJid: "6280000000001@s.whatsapp.net", fromMe: false },
        pushName: "Johaken",
        message: { conversation: text }
      },
      sock
    );

  try {
    // 1. .ping relays footer-first interactiveMessage with quoted orderMessage (no externalAdReply)
    await send(".ping");
    const pingItem = sock.sent[sock.sent.length - 1];
    assert.equal(pingItem.kind, "relay");
    const im = pingItem.message?.interactiveMessage;
    assert.equal(im?.body?.text, "Yuzuken · Status");
    assert.match(im?.footer?.text || "", /Latency/);
    assert.equal(im?.nativeFlowMessage?.messageVersion, 1);
    assert.equal(pingItem.opts?.additionalNodes?.[0]?.tag, "biz");

    const ctx = im?.contextInfo;
    assert.equal(ctx?.externalAdReply, undefined);
    assert.equal(ctx?.participant, "0@s.whatsapp.net");
    assert.equal(ctx?.remoteJid, "status@broadcast");
    assert.equal(ctx?.quotedMessage?.orderMessage?.orderTitle, "Yuzuken");
    assert.equal(ctx?.quotedMessage?.orderMessage?.message, "Yuzuken · Status");
    assert.ok(Buffer.isBuffer(ctx?.quotedMessage?.orderMessage?.thumbnail));
    assert.ok(ctx.quotedMessage.orderMessage.thumbnail.length > 5_000 && ctx.quotedMessage.orderMessage.thumbnail.length < 30_000);

    // 2. .menu keeps interactiveMessage dropdown + 16:9 banner + orderMessage quote (no externalAdReply)
    await send(".menu");
    const menuItem = sock.sent[sock.sent.length - 1];
    assert.equal(menuItem.kind, "relay");
    assert.ok(menuItem.message?.interactiveMessage?.header?.imageMessage);
    assert.ok(
      menuItem.message?.interactiveMessage?.nativeFlowMessage?.buttons?.some((b) => b.name === "single_select")
    );
    assert.equal(menuItem.message?.interactiveMessage?.contextInfo?.remoteJid, "status@broadcast");
    assert.ok(menuItem.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage);
    assert.equal(menuItem.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);

    // 3. style thumb off omits thumbnail; thumb on restores it
    await send(".style thumb off");
    await send(".ping");
    const noThumbItem = sock.sent[sock.sent.length - 1];
    assert.equal(noThumbItem.kind, "relay");
    assert.equal(noThumbItem.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);
    assert.equal(noThumbItem.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage?.thumbnail, undefined);

    await send(".style thumb on");
    await send(".ping");
    const thumbRestored = sock.sent[sock.sent.length - 1];
    assert.equal(thumbRestored.kind, "relay");
    assert.equal(thumbRestored.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);
    assert.ok(Buffer.isBuffer(thumbRestored.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage?.thumbnail));

    // 4. switching to footer and back to ad works cleanly
    await send(".style mode footer");
    await send(".ping");
    const footerItem = sock.sent[sock.sent.length - 1];
    assert.equal(footerItem.kind, "relay");
    assert.equal(footerItem.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);
    assert.equal(footerItem.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage, undefined);

    await send(".style mode ad");
    await send(".ping");
    const adRestored = sock.sent[sock.sent.length - 1];
    assert.equal(adRestored.kind, "relay");
    assert.equal(adRestored.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);
    assert.ok(adRestored.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("clean category ordering, legacy aliases, and reply manager (custom -a/-d, default)", async () => {
  const base = createDirs(rootDir);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-reply-"));
  const envCopy = { ...process.env };
  delete envCopy.DISPLAY_MODE;
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...envCopy,
      YUZUKEN_DRY_RUN: "1",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  const sock = mockSock();
  const send = (text, { jid = "6280000000001@s.whatsapp.net", participant = undefined } = {}) =>
    runtime.ingest(
      {
        key: { id: `RM-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
        pushName: "Johaken",
        message: { conversation: text }
      },
      sock
    );

  try {
    // 1. Menu displays clean ordered categories, uppercase AI, hides Owner/reply
    await send(".menu");
    const menuFooter = lastFooter(sock);
    assert.match(menuFooter, /Main\s+/);
    assert.match(menuFooter, /AI\s+/);
    assert.doesNotMatch(menuFooter, /\bAi\b|\bOwner\b|\breply\b/);
    const order = ["Main", "AI", "Downloader", "Media", "Tools", "Group"].map((lbl) =>
      menuFooter.indexOf(lbl)
    );
    assert.ok(order.every((i) => i >= 0), `missing category in menu: ${menuFooter}`);
    for (let i = 1; i < order.length; i++) {
      assert.ok(order[i - 1] < order[i], `categories out of order: ${order}`);
    }

    // Both canonical and legacy category names resolve
    await send(".menu main");
    assert.match(lastFooter(sock), /ping/);
    await send(".menu base");
    assert.match(lastFooter(sock), /ping/);
    await send(".menu downloader");
    assert.match(lastFooter(sock), /play/);
    await send(".menu group");
    assert.match(lastFooter(sock), /antilink/);
    await send(".guide ai");
    assert.match(lastFooter(sock), /Guide|g <question>|gemini/i);
    await send(".menu guide room");
    assert.match(lastFooter(sock), /antilink action strike/);

    // 2. Reply status initially shows Custom (Ad) active
    await send(".reply");
    const statusText = lastFooter(sock);
    assert.match(statusText, /Custom \(Ad\)/);
    assert.match(statusText, /Custom\s+Active/);
    assert.match(statusText, /Order\s+On/);
    assert.match(statusText, /Thumb\s+On/);

    // 3. reply default -> plain text, standard user quote, no orderMessage, no thumbnail
    await send(".reply default");
    assert.equal(runtime.stores.style.get().mode, "plain");
    assert.equal(runtime.stores.style.get().thumbnail, false);

    await send(".ping");
    const plainPing = sock.sent[sock.sent.length - 1];
    assert.equal(plainPing.kind, "send");
    assert.equal(plainPing.content?.contextInfo?.externalAdReply, undefined);
    assert.equal(plainPing.opts?.quoted?.message?.orderMessage, undefined);
    assert.equal(plainPing.opts?.quoted?.key?.remoteJid, "6280000000001@s.whatsapp.net");

    await send(".menu");
    const plainMenu = sock.sent[sock.sent.length - 1];
    assert.equal(plainMenu.kind, "send");
    assert.equal(plainMenu.content?.contextInfo?.externalAdReply, undefined);
    assert.equal(plainMenu.opts?.quoted?.message?.orderMessage, undefined);
    assert.equal(plainMenu.content?.image, undefined);

    // 4. reply custom -a -> reactivates footer-first ad mode + orderMessage + thumbnail
    await send(".reply custom -a");
    assert.equal(runtime.stores.style.get().mode, "ad");
    assert.equal(runtime.stores.style.get().thumbnail, true);
    await send(".ping");
    const customPing = sock.sent[sock.sent.length - 1];
    assert.equal(customPing.kind, "relay");
    assert.match(customPing.message?.interactiveMessage?.footer?.text || "", /Latency/);
    assert.equal(customPing.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);
    assert.ok(customPing.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage);
    assert.ok(Buffer.isBuffer(customPing.message.interactiveMessage.contextInfo.quotedMessage.orderMessage.thumbnail));

    // 5. reply custom -d -> disables custom reply (footer mode, standard user quote)
    await send(".reply custom -d");
    assert.equal(runtime.stores.style.get().mode, "footer");
    await send(".ping");
    const footerPing = sock.sent[sock.sent.length - 1];
    assert.equal(footerPing.kind, "relay");
    assert.equal(footerPing.message?.interactiveMessage?.contextInfo?.externalAdReply, undefined);
    assert.equal(footerPing.message?.interactiveMessage?.contextInfo?.quotedMessage?.orderMessage, undefined);

    // 6. Non-owner is denied
    await send(".reply default", {
      jid: "120363000000000001@g.us",
      participant: "6285555555555@s.whatsapp.net"
    });
    assert.match(lastFooter(sock), /Owner access only/);
    assert.equal(runtime.stores.style.get().mode, "footer");
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("welcome supports @user/@/@group tags, profile-card thumbnail, Introduce you copy button, setintro, reset, and clear menu desc", async () => {
  // 1. Direct fillGreetTemplate unit checks
  assert.equal(
    fillGreetTemplate("Hi @user, welcome to @group (#@count) by @bot!", {
      user: "628123",
      room: "Cash $& Club",
      count: 42,
      bot: "Yuzuken"
    }),
    "Hi @628123, welcome to Cash $& Club (#42) by Yuzuken!"
  );
  assert.equal(
    fillGreetTemplate("Yo @, join @room! Contact admin@example.com", {
      user: "628123",
      room: "Dev Room",
      count: 5,
      bot: "Yuzuken"
    }),
    "Yo @628123, join Dev Room! Contact admin@example.com"
  );
  assert.equal(
    fillGreetTemplate("Legacy @{user} / {user} in {room} (#{count}) - {bot}", {
      user: "628123",
      room: "Old Room",
      count: 9,
      bot: "Yuzuken"
    }),
    "Legacy @628123 / 628123 in Old Room (#9) - Yuzuken"
  );

  // 2. composeWelcomeCard checks (with real buffers and null fallbacks)
  const base = createDirs(rootDir);
  const avatarBuf = await fs.readFile(base.squareThumbFile);
  const bgBuf = await fs.readFile(base.defaultThumbFile);

  const realCard = await composeWelcomeCard({ avatarBuffer: avatarBuf, backgroundBuffer: bgBuf, isLeave: false });
  const realMeta = await sharp(realCard).metadata();
  assert.equal(realMeta.format, "jpeg");
  assert.equal(realMeta.width, 960);
  assert.equal(realMeta.height, 540);

  const fallbackWelcome = await composeWelcomeCard({ avatarBuffer: null, backgroundBuffer: null, isLeave: false });
  const fwMeta = await sharp(fallbackWelcome).metadata();
  assert.equal(fwMeta.format, "jpeg");
  assert.equal(fwMeta.width, 960);
  assert.equal(fwMeta.height, 540);

  const fallbackLeave = await composeWelcomeCard({ avatarBuffer: Buffer.from("corrupt"), backgroundBuffer: Buffer.from("corrupt"), isLeave: true });
  const flMeta = await sharp(fallbackLeave).metadata();
  assert.equal(flMeta.format, "jpeg");
  assert.equal(flMeta.width, 960);
  assert.equal(flMeta.height, 540);

  // 3. Runtime .welcome flow in a group
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-greet-"));
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  const sock = mockSock();
  const room = "120363000000000099@g.us";
  const admin = "6280000000001@s.whatsapp.net";
  const send = (text) =>
    runtime.ingest(
      {
        key: { id: `GR-${Date.now()}-${Math.random()}`, remoteJid: room, participant: admin, fromMe: false },
        pushName: "Johaken",
        message: { conversation: text }
      },
      sock
    );

  try {
    await send(".welcome");
    const statusText = lastFooter(sock);
    assert.match(statusText, /@user/);
    assert.match(statusText, /Intro/);
    assert.doesNotMatch(statusText, /\{user\}/);

    await send(".welcome on");
    assert.equal(runtime.stores.rooms.get(room).greet.enabled, true);

    await send(".welcome setjoin Halo @user di @group (#@count)");
    await send(".welcome test");
    const joinPreview = sock.sent[sock.sent.length - 1];
    assert.equal(joinPreview.kind, "relay");
    assert.ok(joinPreview.message?.interactiveMessage?.header?.imageMessage);
    assert.match(joinPreview.message?.interactiveMessage?.footer?.text || "", /Halo @6280000000001 di yuzuken room \(#4\)/);
    assert.ok((joinPreview.message?.interactiveMessage?.contextInfo?.mentionedJid || []).includes(admin));
    const joinCopyBtn = joinPreview.message?.interactiveMessage?.nativeFlowMessage?.buttons?.find(
      (b) => b.name === "cta_copy"
    );
    assert.ok(joinCopyBtn, "expected cta_copy button on welcome card");
    const joinParams = JSON.parse(joinCopyBtn.buttonParamsJson);
    assert.equal(joinParams.display_text, "Introduce you");
    assert.equal(joinParams.copy_code, "Name :\nAge  :\nFrom :\nHobby:");

    await send(".welcome setintro Name: / Room: @group");
    await send(".welcome test");
    const customIntroPreview = sock.sent[sock.sent.length - 1];
    const customCopyParams = JSON.parse(
      customIntroPreview.message.interactiveMessage.nativeFlowMessage.buttons.find((b) => b.name === "cta_copy")
        .buttonParamsJson
    );
    assert.equal(customCopyParams.display_text, "Introduce you");
    assert.equal(customCopyParams.copy_code, "Name: / Room: yuzuken room");

    await send(".welcome setleave Bye @");
    await send(".welcome test leave");
    const leavePreview = sock.sent[sock.sent.length - 1];
    assert.equal(leavePreview.kind, "relay");
    assert.ok(leavePreview.message?.interactiveMessage?.header?.imageMessage);
    assert.match(leavePreview.message?.interactiveMessage?.footer?.text || "", /Bye @6280000000001/);
    assert.ok((leavePreview.message?.interactiveMessage?.contextInfo?.mentionedJid || []).includes(admin));
    const leaveBtns = leavePreview.message?.interactiveMessage?.nativeFlowMessage?.buttons || [];
    assert.equal(leaveBtns.length, 0);

    await send(".welcome reset");
    assert.equal(runtime.stores.rooms.get(room).greet.join, "Welcome @user to @group · member #@count");
    assert.equal(runtime.stores.rooms.get(room).greet.leave, "Goodbye @user from @group");
    assert.equal(runtime.stores.rooms.get(room).greet.intro, "Name :\nAge  :\nFrom :\nHobby:");

    // 4. Live participant join event sends welcome card + Introduce you button + mention
    await runtime.adapters.roomOps.onParticipantChange({ id: room, participants: [admin], action: "add" }, sock);
    const liveJoin = sock.sent[sock.sent.length - 1];
    assert.equal(liveJoin.kind, "relay");
    assert.ok(liveJoin.message?.interactiveMessage?.header?.imageMessage);
    assert.ok((liveJoin.message?.interactiveMessage?.contextInfo?.mentionedJid || []).includes(admin));
    const liveCopyBtn = liveJoin.message?.interactiveMessage?.nativeFlowMessage?.buttons?.find(
      (b) => b.name === "cta_copy"
    );
    assert.equal(JSON.parse(liveCopyBtn.buttonParamsJson).display_text, "Introduce you");

    await send(".menu all");
    const menuAll = lastFooter(sock);
    assert.match(
      menuAll,
      /\.welcome\s+Auto welcome & goodbye with profile card \+ "Introduce you" copy \(@user @group @count @bot\)/
    );
    assert.doesNotMatch(menuAll, /\{user\}/);
  } finally {
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
