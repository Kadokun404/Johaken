import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createDirs } from "#settei/michi.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { attachSocketWrappers } from "#tsushin/sen.js";
import { isFormInteractiveMessage } from "#tsushin/yoshiki.js";
import { renderQrPng } from "#hyomen/koshi.js";
import { PaymentAdapter, buildOrderForm, parseItems } from "#hashi/kaikei.js";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const OWNER_JID = "6280000000001@s.whatsapp.net";

test("renderQrPng generates a crisp 512x512 PNG from QRIS payload without external qrcode package", async () => {
  const png = await renderQrPng("00020101021226590014ID.CO.GOPAY.WWW01189360091430000000005204549953033605405500005802ID5907KADOKUN6007JAKARTA6304ABCD");
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 512);
  assert.equal(meta.height, 512);
});

test("parseItems and buildOrderForm handle itemized inputs and interactive form structure", () => {
  assert.deepEqual(parseItems("2 Nokos WhatsApp 5000, 1 Service 15.000"), [
    { qty: 2, nama: "Nokos WhatsApp", harga: 5000 },
    { qty: 1, nama: "Service", harga: 15000 }
  ]);
  assert.equal(parseItems(""), null);

  const formPayload = buildOrderForm();
  assert.equal(formPayload.interactive.form.steps.length, 2);
  assert.equal(formPayload.interactive.form.steps[0].type, "pills");
  assert.ok(formPayload.interactive.form.steps[0].options[0].followUps?.length);
  assert.equal(formPayload.interactive.form.steps[1].type, "text");
  assert.doesNotMatch(formPayload.interactive.footer, /Yuzuken/i);
  assert.match(formPayload.interactive.footer, /Pilih barang/i);
});

test("pay plugin sends interactive order form, handles form submission, sends footer-first guide, polls QRIS status, and sends receipt", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-pay-"));
  const base = createDirs(rootDir);
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      viewOnceCache: path.join(tmp, "ichiji", "viewonce"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg"),
      backups: path.join(tmp, "hokan")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      SELF_MODE: "0",
      OWNER_NUMBERS: "6280000000001",
      QRIS_API_BASE: "https://pay.mock.local",
      QRIS_API_TOKEN: "secret-tok",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();

  const apiCalls = [];
  let statusCalls = 0;
  runtime.adapters.payment = new PaymentAdapter({
    config: runtime.config,
    stores: runtime.stores,
    sleepFn: async () => {},
    fetcher: async (url, init = {}) => {
      apiCalls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
      if (String(url).endsWith("/api/gopay/create")) {
        const parsed = JSON.parse(init.body);
        return Response.json({
          ref_no: "GP-123456ABCDEF",
          amount: parsed.amount,
          qr_content: "00020101021226590014ID.CO.GOPAY.WWW53033605802ID63041234",
          created_at: new Date().toISOString()
        });
      }
      if (String(url).includes("/api/gopay/status")) {
        statusCalls += 1;
        return Response.json({ paid: statusCalls >= 2, status: statusCalls >= 2 ? "PAID" : "PENDING" });
      }
      if (String(url).endsWith("/api/maker/struk")) {
        return Response.json({
          ok: true,
          mime: "image/png",
          filename: "struk.png",
          base64: Buffer.from("fake-struk-png").toString("base64")
        });
      }
      return Response.json({ ok: true });
    }
  });

  const sent = [];
  const relayed = [];
  const sock = attachSocketWrappers(
    {
      user: { id: "15550001234:1@s.whatsapp.net", lid: "100000000000001:1@lid", name: "Yuzuken" },
      async sendMessage(jid, content, opts) {
        const rec = { jid, content, opts };
        sent.push(rec);
        return { key: { id: opts.messageId || `S-${sent.length}`, remoteJid: jid, fromMe: true } };
      },
      async relayMessage(jid, message, opts) {
        relayed.push({ jid, message, opts });
        return opts.messageId || `R-${relayed.length}`;
      }
    },
    { store: runtime.store, caches: runtime.stores.caches }
  );

  try {
    // 1. .pay in group sends interactive order form
    const GROUP_JID = "120363000000000123@g.us";
    await runtime.ingest(
      {
        key: { id: "PAY-1", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        pushName: "Johaken",
        message: { conversation: ".pay" }
      },
      sock
    );
    const formRelay = relayed.at(-1);
    assert.equal(isFormInteractiveMessage(formRelay?.message), true);
    const formMsgId = formRelay.opts.messageId;

    // 2. User submits form_message from group -> QRIS & footer-first guide delivered to private DM (OWNER_JID)
    await runtime.ingest(
      {
        key: { id: "PAY-RESP-1", remoteJid: GROUP_JID, participant: OWNER_JID, fromMe: false },
        pushName: "Johaken",
        message: {
          interactiveResponseMessage: {
            body: { text: "Submitted" },
            contextInfo: { stanzaId: formMsgId },
            nativeFlowResponseMessage: {
              name: "form_message",
              paramsJson: JSON.stringify({ item: "nokos_wa", nokos_pkg: "nokos_my", qty: "2", amount: "" })
            }
          }
        }
      },
      sock
    );

    // Wait briefly for background pollUntilDone to complete
    await new Promise((r) => setTimeout(r, 40));

    const qrMsg = sent.find((s) => Buffer.isBuffer(s.content?.image) && /GoPay QRIS/.test(s.content?.caption || ""));
    assert.ok(qrMsg, "QRIS image card should be sent");
    assert.equal(qrMsg.jid, OWNER_JID, "QRIS card must go to private DM");
    assert.match(qrMsg.content.caption, /16\.001/);

    const guideRelay = relayed.find(
      (r) => r.jid === OWNER_JID && r.message?.interactiveMessage?.body?.text === "Panduan Scan QRIS"
    );
    assert.ok(guideRelay, "Footer-first scan guide must be sent to private DM");
    assert.match(guideRelay.message.interactiveMessage.footer.text, /2× Nokos WhatsApp \(Malaysia\)/);
    assert.match(guideRelay.message.interactiveMessage.footer.text, /Panduan Bayar QRIS:/);

    const groupNotice = relayed.find(
      (r) => r.jid === GROUP_JID && /private chat/i.test(r.message?.interactiveMessage?.footer?.text || "")
    );
    assert.ok(groupNotice, "Group should receive short footer notice about DM delivery");

    const createCall = apiCalls.find((c) => c.url.endsWith("/api/gopay/create"));
    assert.equal(createCall.headers["x-internal-token"], "secret-tok");
    assert.equal(JSON.parse(createCall.body).amount, 16001);

    const delCall = sent.find((s) => s.content?.delete && s.jid === OWNER_JID);
    assert.ok(delCall, "QRIS card should be deleted from DM after paid");

    const strukMsg = sent.find((s) => Buffer.isBuffer(s.content?.image) && /PEMBAYARAN BERHASIL/.test(s.content?.caption || ""));
    assert.ok(strukMsg, "Receipt PNG with PEMBAYARAN BERHASIL caption should be sent");
    assert.equal(strukMsg.jid, OWNER_JID);
  } finally {
    runtime.stop();
    await Promise.all([
      runtime.stores.people.flush(),
      runtime.stores.threads.flush(),
      runtime.stores.rooms.store.flush(),
      runtime.stores.aiMemory.store.flush(),
      runtime.stores.viewOnce.flush(),
      runtime.stores.antiDelete.flush(),
      runtime.stores.botMode.flush(),
      runtime.stores.botLock.flush()
    ]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
