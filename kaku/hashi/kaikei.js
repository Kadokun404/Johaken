import { renderQrPng } from "#hyomen/koshi.js";
import { sendSurface } from "#hyomen/todoke.js";
import { LruCache } from "#kura/kioku.js";

const DIV = "──────────────────────";

function resolvePrivateJid(frame) {
  if (!frame?.isGroup) return frame?.jid || "";
  if (frame.senderPn) return frame.senderPn;
  if (frame.digits) return `${frame.digits}@s.whatsapp.net`;
  return frame.sender || frame.jid || "";
}

export const DEFAULT_CATALOG = Object.freeze([
  Object.freeze({
    id: "nokos_wa",
    name: "Nokos WhatsApp",
    price: 5000,
    followUpId: "nokos_pkg",
    followUpLabel: "Pilih Negara / Paket",
    variants: Object.freeze([
      Object.freeze({ id: "nokos_id", name: "Indonesia", price: 5000 }),
      Object.freeze({ id: "nokos_my", name: "Malaysia", price: 8000 }),
      Object.freeze({ id: "nokos_ru", name: "Russia", price: 10000 })
    ])
  }),
  Object.freeze({
    id: "service_wa",
    name: "Service WhatsApp",
    price: 15000,
    followUpId: "service_pkg",
    followUpLabel: "Pilih Layanan",
    variants: Object.freeze([
      Object.freeze({ id: "srv_fix", name: "Fix / Update", price: 15000 }),
      Object.freeze({ id: "srv_plugin", name: "Custom Plugin", price: 25000 }),
      Object.freeze({ id: "srv_setup", name: "Full Setup", price: 50000 })
    ])
  }),
  Object.freeze({ id: "custom", name: "Custom Nominal", price: 0 })
]);

export function rupiah(amount) {
  const n = Math.trunc(Number(amount) || 0);
  return `Rp${n.toLocaleString("id-ID")}`;
}

export function nowLocal(ts = Date.now()) {
  try {
    return new Intl.DateTimeFormat("id-ID", {
      dateStyle: "medium",
      timeStyle: "medium",
      timeZone: "Asia/Jakarta"
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString();
  }
}

export function parseItems(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const parts = text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  const items = [];
  for (const part of parts) {
    // Support "<qty> <name> <price>" or "<name> <price>"
    const mQty = part.match(/^(\d+)\s+(.+?)\s+(\d[\d.]*)$/);
    if (mQty) {
      const qty = Math.max(1, parseInt(mQty[1], 10));
      const nama = mQty[2].trim();
      const harga = parseInt(mQty[3].replace(/\./g, ""), 10);
      if (!nama || !Number.isFinite(harga) || harga < 1) return null;
      items.push({ qty, nama, harga });
      continue;
    }
    const mNoQty = part.match(/^(.+?)\s+(\d[\d.]*)$/);
    if (mNoQty) {
      const nama = mNoQty[1].trim();
      const harga = parseInt(mNoQty[2].replace(/\./g, ""), 10);
      if (!nama || !Number.isFinite(harga) || harga < 1) return null;
      items.push({ qty: 1, nama, harga });
      continue;
    }
    return null;
  }
  return items;
}

export function buildOrderForm(catalog = DEFAULT_CATALOG) {
  const items = Array.isArray(catalog) && catalog.length ? catalog : DEFAULT_CATALOG;
  const options = items.map((item) => {
    const opt = {
      id: item.id,
      title: item.name
    };
    if (Array.isArray(item.variants) && item.variants.length && item.followUpId) {
      opt.followUps = [
        {
          type: "choice",
          id: item.followUpId,
          label: item.followUpLabel || "Pilih Paket",
          options: item.variants.map((v) => ({
            id: v.id,
            title: v.price > 0 ? `${v.name} · ${rupiah(v.price)}` : v.name
          }))
        }
      ];
    }
    return opt;
  });

  return {
    interactive: {
      header: { title: "Order & QRIS Payment" },
      body: "GoPay QRIS",
      footer: "Pilih barang & paket, lalu isi jumlah atau nominal pembayaran.",
      form: {
        button: "Order",
        steps: [
          {
            type: "pills",
            id: "item",
            label: "Pilih Barang",
            options
          },
          {
            type: "text",
            label: "Jumlah & Nominal",
            button: "Buat QRIS",
            fields: [
              { id: "qty", label: "Qty", default: "1" },
              { id: "amount", label: "Nominal Custom (Rp, opsional)" }
            ]
          }
        ]
      }
    }
  };
}

export class PaymentAdapter {
  #config;
  #stores;
  #log;
  #fetcher;
  #qrRenderer;
  #sleep;
  #now;
  #pendingForms = new LruCache(100, 15 * 60 * 1000);
  #activePayments = new Map();
  #usedTotals = new Set();

  constructor({
    config,
    stores = null,
    log = null,
    fetcher = globalThis.fetch,
    qrRenderer = renderQrPng,
    sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
    nowFn = () => Date.now()
  } = {}) {
    this.#config = config;
    this.#stores = stores;
    this.#log = log;
    this.#fetcher = fetcher;
    this.#qrRenderer = qrRenderer;
    this.#sleep = sleepFn;
    this.#now = nowFn;
  }

  get qrisConfig() {
    return this.#config?.qris || {};
  }

  isConfigured() {
    const { apiBase, apiToken } = this.qrisConfig;
    return Boolean(apiBase && apiToken);
  }

  #isSilentMode(sock = null) {
    const isPublic = this.#stores?.botMode?.isPublic?.() ?? true;
    if (!isPublic) return true;
    const activeBotName = sock?.user?.name || this.#config?.botName || "";
    return Boolean(this.#stores?.botLock?.isLocked?.(activeBotName));
  }

  prune() {
    return this.#pendingForms.prune();
  }

  activeCount() {
    return this.#activePayments.size;
  }

  pickTotal(baseAmount) {
    const base = Math.trunc(Number(baseAmount));
    if (!Number.isFinite(base) || base < 1) return null;
    for (let code = 1; code <= 99; code++) {
      const total = base + code;
      if (!this.#usedTotals.has(total)) {
        this.#usedTotals.add(total);
        return { total, code };
      }
    }
    if (!this.#usedTotals.has(base)) {
      this.#usedTotals.add(base);
      return { total: base, code: 0 };
    }
    return null;
  }

  releaseTotal(total) {
    this.#usedTotals.delete(Math.trunc(Number(total)));
  }

  registerPendingForm(msgId, meta = {}) {
    if (!msgId) return;
    this.#pendingForms.set(String(msgId), {
      catalog: meta.catalog || DEFAULT_CATALOG,
      jid: meta.jid || "",
      sender: meta.sender || "",
      createdAt: this.#now()
    });
  }

  async #apiPost(pathname, body = {}) {
    const { apiBase, apiToken } = this.qrisConfig;
    const res = await this.#fetcher(`${apiBase}${pathname}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": apiToken
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async #apiGet(pathname, params = {}) {
    const { apiBase, apiToken } = this.qrisConfig;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    const res = await this.#fetcher(`${apiBase}${pathname}?${qs.toString()}`, {
      method: "GET",
      headers: { "x-internal-token": apiToken },
      signal: AbortSignal.timeout(15_000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async #gopayCancel(refNo, amount) {
    if (!this.isConfigured()) return;
    try {
      await this.#apiPost("/api/gopay/cancel", { ref: refNo, amount });
    } catch {
      // Non-fatal
    }
  }

  async #deleteCard(sock, jid, cardKey) {
    if (!cardKey) return;
    try {
      await sock.sendMessage(jid, { delete: cardKey });
    } catch {
      // Non-fatal
    }
  }

  async #buildStruk({ items, paidAmt, uniqueCode, refNo, kasir, pelanggan }) {
    if (!this.isConfigured() || !Array.isArray(items) || !items.length) return null;
    try {
      const data = await this.#apiPost("/api/maker/struk", {
        toko: this.qrisConfig.storeName || "Kadokun Store",
        nomorStruk: refNo,
        items: items.map((i) => ({ nama: i.nama, qty: i.qty, harga: i.harga })),
        kodeUnik: uniqueCode,
        bayar: paidAmt,
        kasir: kasir || undefined,
        pelanggan: pelanggan || undefined
      });
      if (data?.ok && data?.base64) {
        return Buffer.from(data.base64, "base64");
      }
    } catch (err) {
      this.#log?.warn?.(`qris struk failed: ${err.message}`);
    }
    return null;
  }

  async handleFormResponse(frame) {
    if (frame?.action?.name !== "form_message" || !frame?.action?.answers) return false;
    const stanzaId = frame.rawMessage?.message?.interactiveResponseMessage?.contextInfo?.stanzaId;
    if (!stanzaId) return false;

    const pending = this.#pendingForms.get(String(stanzaId));
    if (!pending) return false;

    if (this.#isSilentMode(frame.sock) && !frame.isOwner && !frame.fromMe) {
      return false;
    }

    this.#pendingForms.delete(String(stanzaId));

    const answers = frame.action.answers;
    const rawItem = Array.isArray(answers.item) ? answers.item[0] : answers.item;
    const selected = String(rawItem || "").trim();
    const qty = Math.max(1, parseInt(String(answers.qty || "1").replace(/[^\d]/g, ""), 10) || 1);
    const typedAmount = parseInt(String(answers.amount || "").replace(/[^\d]/g, ""), 10) || 0;

    const catalog = pending.catalog || DEFAULT_CATALOG;
    const matched = catalog.find(
      (c) => c.id === selected || c.name.toLowerCase() === selected.toLowerCase()
    );

    let variant = null;
    if (matched?.followUpId && Array.isArray(matched.variants)) {
      const rawVar = Array.isArray(answers[matched.followUpId])
        ? answers[matched.followUpId][0]
        : answers[matched.followUpId];
      const varKey = String(rawVar || "").trim();
      if (varKey) {
        variant =
          matched.variants.find(
            (v) => v.id === varKey || v.name.toLowerCase() === varKey.toLowerCase()
          ) || null;
      }
    }

    let items = null;
    let baseAmount = 0;

    if (matched && (variant?.price > 0 || matched.price > 0)) {
      const unitPrice = typedAmount > 0 ? typedAmount : variant?.price || matched.price;
      const label = variant ? `${matched.name} (${variant.name})` : matched.name;
      baseAmount = qty * unitPrice;
      items = [{ qty, nama: label, harga: unitPrice }];
    } else {
      const label = matched?.name || selected || "Order";
      if (typedAmount > 0) {
        baseAmount = qty * typedAmount;
        items = [{ qty, nama: label, harga: typedAmount }];
      }
    }

    if (!baseAmount) {
      await frame.err("Nominal belum diisi. Isi field Nominal / Harga atau pilih barang dengan harga.");
      return true;
    }

    await this.startPayment(frame, {
      amount: baseAmount,
      items,
      wantPrint: true,
      wantCap: true
    });
    return true;
  }

  async startPayment(
    frame,
    { amount, items = null, wantPrint = false, wantCap = false, wantDoc = false, awaitPoll = false } = {}
  ) {
    const { sock, jid } = frame;
    const minAmount = this.qrisConfig.minAmount || 1000;
    const maxAmount = this.qrisConfig.maxAmount || 10_000_000;

    const baseAmount = Math.trunc(Number(amount));
    if (!Number.isFinite(baseAmount) || baseAmount < minAmount) {
      await frame.err(`Nominal minimal ${rupiah(minAmount)}.`);
      return null;
    }
    if (baseAmount > maxAmount) {
      await frame.err(`Nominal maksimal ${rupiah(maxAmount)}.`);
      return null;
    }
    if (!this.isConfigured()) {
      await frame.err("QRIS_API_BASE / QRIS_API_TOKEN belum diisi di .env.");
      return null;
    }

    const picked = this.pickTotal(baseAmount);
    if (!picked) {
      await frame.err("Lagi banyak pembayaran dengan nominal ini, coba lagi sebentar.");
      return null;
    }
    const { total, code } = picked;

    let refNo;
    let qrContent;
    let amt;
    let createdAtIso;
    try {
      const created = await this.#apiPost("/api/gopay/create", { amount: total });
      refNo = String(created?.ref_no || "");
      qrContent = String(created?.qr_content || "");
      amt = Number(created?.amount) || total;
      createdAtIso = String(created?.created_at || new Date(this.#now()).toISOString());
      if (!refNo || !qrContent) {
        throw new Error("respon create tidak valid");
      }
    } catch (err) {
      this.releaseTotal(total);
      this.#log?.warn?.(`qris create failed: ${err.message}`);
      await frame.err(`Gagal membuat QRIS: ${err.message || err}`);
      return null;
    }

    const refShort = refNo.replace(/[^a-zA-Z0-9]/g, "").slice(-6).toUpperCase();
    const targetJid = resolvePrivateJid(frame) || jid;
    const isDmDelivery = targetJid !== jid;
    const session = {
      refNo,
      refShort,
      amount: amt,
      base: baseAmount,
      code,
      jid: targetJid,
      originJid: jid,
      sender: frame.sender || jid,
      cancelled: false,
      cardKey: null
    };
    this.#activePayments.set(refNo, session);

    const uniqueLine = code > 0 ? [`Kode unik : ${rupiah(code)}`] : [];
    const guideLines = items
      ? [
          ...items.map((i) => `• ${i.qty}× ${i.nama} — ${rupiah(i.qty * i.harga)}`),
          "",
          ...(code > 0 ? [`Subtotal  : ${rupiah(baseAmount)}`] : []),
          ...uniqueLine,
          `Total     : *${rupiah(amt)}*`,
          `Ref ID    : ${refShort}`,
          "",
          "Panduan Bayar QRIS:",
          "1. Buka GoPay, DANA, OVO, ShopeePay, atau m-banking → menu Scan/QRIS.",
          `2. Scan QR di atas & bayar PERSIS *${rupiah(amt)}*.`,
          "3. Berlaku 5 menit — status & struk dikirim otomatis setelah bayar.",
          "4. Ketik .pay cancel untuk membatalkan."
        ]
      : [
          ...(code > 0 ? [`Nominal    : ${rupiah(baseAmount)}`] : []),
          ...uniqueLine,
          `Total bayar: *${rupiah(amt)}*`,
          `Ref ID     : ${refShort}`,
          "",
          "Panduan Bayar QRIS:",
          "1. Buka GoPay, DANA, OVO, ShopeePay, atau m-banking → menu Scan/QRIS.",
          `2. Scan QR di atas & bayar PERSIS *${rupiah(amt)}*.`,
          "3. Berlaku 5 menit — status dicek otomatis.",
          "4. Ketik .pay cancel untuk membatalkan."
        ];

    const qrBuffer = await this.#qrRenderer(qrContent, { width: 512, margin: 2 });
    const sendToTarget = async (destJid, quoteRaw) => {
      const card = await sock.sendMessage(
        destJid,
        { image: qrBuffer, caption: `*GoPay QRIS* · ${rupiah(amt)} · Ref \`${refShort}\`` },
        quoteRaw ? { quoted: quoteRaw } : {}
      );
      await sendSurface(
        {
          sock,
          runtime: frame.runtime,
          jid: destJid,
          rawMessage: card || quoteRaw || frame.rawMessage
        },
        {
          head: "Panduan Scan QRIS",
          footer: guideLines.join("\n"),
          quoted: card ? undefined : false
        }
      );
      return card;
    };

    try {
      let cardMsg = null;
      try {
        cardMsg = await sendToTarget(targetJid, isDmDelivery ? null : frame.rawMessage);
      } catch (dmErr) {
        if (!isDmDelivery) throw dmErr;
        this.#log?.warn?.(`qris DM send failed (${targetJid}), falling back to group: ${dmErr.message}`);
        session.jid = jid;
        cardMsg = await sendToTarget(jid, frame.rawMessage);
      }
      session.cardKey = cardMsg?.key || null;

      if (session.jid !== jid) {
        await sendSurface(frame, {
          head: "GoPay QRIS",
          footer: `QRIS & panduan scan sudah dikirim ke private chat (${rupiah(amt)} · Ref ${refShort}).`
        });
      }
    } catch (err) {
      this.#activePayments.delete(refNo);
      this.releaseTotal(amt);
      await this.#gopayCancel(refNo, amt);
      await frame.err(`Gagal mengirim kartu QRIS: ${err.message || err}`);
      return null;
    }

    const pollTask = this.#pollUntilDone({
      frame,
      session,
      items,
      createdAtIso,
      wantPrint,
      wantCap,
      wantDoc
    });
    if (awaitPoll) {
      await pollTask;
    } else {
      pollTask.catch((err) => this.#log?.warn?.(`qris poll error: ${err.message}`));
    }
    return session;
  }

  async #pollUntilDone({ frame, session, items, createdAtIso, wantPrint, wantCap, wantDoc }) {
    const { sock } = frame;
    const targetJid = session.jid;
    const targetFrame = {
      sock,
      runtime: frame.runtime,
      jid: targetJid,
      rawMessage: targetJid === frame.jid ? frame.rawMessage : null
    };
    const { refNo, refShort, amount: amt, base: baseAmount, code } = session;
    const expireMs = this.qrisConfig.expireMs || 5 * 60 * 1000;
    const pollMs = this.qrisConfig.pollMs || 4000;
    const deadline = this.#now() + expireMs;
    let paid = false;

    while (this.#now() < deadline) {
      await this.#sleep(pollMs);
      if (session.cancelled) {
        this.#activePayments.delete(refNo);
        this.releaseTotal(amt);
        return;
      }
      try {
        const status = await this.#apiGet("/api/gopay/status", {
          ref: refNo,
          amount: amt,
          created_at: createdAtIso
        });
        if (status?.paid === true) {
          paid = true;
          break;
        }
      } catch {
        // Retry next interval
      }
    }

    this.#activePayments.delete(refNo);
    this.releaseTotal(amt);
    await this.#deleteCard(sock, targetJid, session.cardKey);

    if (!paid) {
      await this.#gopayCancel(refNo, amt);
      await sendSurface(targetFrame, {
        head: "Pembayaran Kedaluwarsa",
        footer: [
          `Total   : *${rupiah(amt)}*`,
          `Ref ID  : ${refShort}`,
          "",
          "Tidak ada pembayaran masuk dalam 5 menit. Ketik .pay untuk mengulang."
        ].join("\n"),
        ...(targetJid !== frame.jid ? { quoted: false } : {})
      });
      return;
    }

    const caption = [
      `Total   : *${rupiah(amt)}*${code > 0 ? `\n(nominal ${rupiah(baseAmount)} + kode unik ${rupiah(code)})` : ""}`,
      `Ref ID  : ${refShort}`,
      `Dibayar : ${nowLocal(this.#now())}`,
      "",
      "Terima kasih, pembayaran sudah dikonfirmasi!"
    ].join("\n");

    let strukBuffer = null;
    if (wantPrint && items) {
      strukBuffer = await this.#buildStruk({
        items,
        paidAmt: amt,
        uniqueCode: code,
        refNo: refShort,
        kasir: this.#config?.botName || "Yuzuken",
        pelanggan: frame.pushName || (frame.digits ? `+${frame.digits}` : undefined)
      });
    }

    if (strukBuffer) {
      try {
        const media = wantDoc
          ? { document: strukBuffer, mimetype: "image/png", fileName: `Struk-${refShort}.png` }
          : { image: strukBuffer, mimetype: "image/png" };
        await sock.sendMessage(
          targetJid,
          { ...media, ...(wantCap ? { caption: `*PEMBAYARAN BERHASIL*\n${DIV}\n${caption}` } : {}) },
          targetJid === frame.jid ? { quoted: frame.rawMessage } : {}
        );
        return;
      } catch (err) {
        this.#log?.warn?.(`qris send struk failed: ${err.message}`);
      }
    }

    await sendSurface(targetFrame, {
      head: "Pembayaran Berhasil",
      footer: caption,
      ...(targetJid !== frame.jid ? { quoted: false } : {})
    });
  }

  async cancelPayment(token = "", { sock = null, jid = "" } = {}) {
    const clean = String(token || "").trim();
    const candidates = [...this.#activePayments.values()].filter(
      (s) => !jid || s.jid === jid || s.originJid === jid
    );
    if (!candidates.length) {
      return { ok: false, message: "Tidak ada pembayaran QRIS aktif di chat ini." };
    }

    let target = null;
    if (!clean) {
      target = candidates[candidates.length - 1];
    } else {
      const upper = clean.toUpperCase();
      const num = parseInt(clean.replace(/[^\d]/g, ""), 10);
      target =
        candidates.find(
          (s) =>
            s.refShort === upper ||
            s.refNo.toUpperCase() === upper ||
            (Number.isFinite(num) && (s.amount === num || s.base === num))
        ) || null;
    }

    if (!target) {
      return { ok: false, message: `Pembayaran "${clean}" tidak ditemukan.` };
    }

    target.cancelled = true;
    this.#activePayments.delete(target.refNo);
    this.releaseTotal(target.amount);
    if (sock) await this.#deleteCard(sock, target.jid, target.cardKey);
    await this.#gopayCancel(target.refNo, target.amount);
    return {
      ok: true,
      message: `Pembayaran *${rupiah(target.amount)}* (Ref \`${target.refShort}\`) dibatalkan.`
    };
  }
}
