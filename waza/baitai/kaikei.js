import { buildOrderForm, parseItems } from "#hashi/kaikei.js";

const yuzuken = async (frame) => {
  const payment = frame.runtime.adapters?.payment;
  if (!payment) {
    return frame.err("Payment service is unavailable.");
  }

  const raw = String(frame.argText || "").trim();
  const cmd = String(frame.alias || "").toLowerCase();

  if (cmd === "paycancel" || cmd === "batal" || /^cancel\b/i.test(raw)) {
    const token = cmd === "paycancel" || cmd === "batal" ? raw : raw.replace(/^cancel\b/i, "").trim();
    const res = await payment.cancelPayment(token, { sock: frame.sock, jid: frame.jid });
    return res.ok ? frame.ok(res.message) : frame.note(res.message);
  }

  if (!raw) {
    const formPayload = buildOrderForm();
    const sent = await frame.sock.sendMessage(frame.jid, formPayload, { quoted: frame.rawMessage });
    if (sent?.key?.id) {
      payment.registerPendingForm(sent.key.id, {
        jid: frame.jid,
        sender: frame.sender
      });
    }
    return;
  }

  const wantCap = /--print-c\b/i.test(raw);
  const wantPrint = wantCap || /--print\b/i.test(raw);
  const wantDoc = /--doc\b/i.test(raw);
  const body = raw
    .replace(/--print-c\b/gi, "")
    .replace(/--print\b/gi, "")
    .replace(/--doc\b/gi, "")
    .trim();

  let items = null;
  let amount = 0;
  if (wantPrint) {
    items = parseItems(body);
    if (!items) {
      return frame.note("Format item: .pay <qty> <barang> <harga>, ... --print");
    }
    amount = items.reduce((t, i) => t + i.qty * i.harga, 0);
  } else {
    amount = parseInt(body.replace(/[^\d]/g, ""), 10) || 0;
  }

  await payment.startPayment(frame, { amount, items, wantPrint, wantCap, wantDoc });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "tools.pay",
  name: "Pay",
  cmd: ["pay", "paycancel", "batal"],
  desc: "Interactive order form & GoPay QRIS payment with auto status polling and receipt",
  category: "tools",
  usage: "{p}pay | {p}pay <nominal> | {p}pay <qty> <item> <price> --print | {p}pay cancel [ref]",
  guide: [
    ["{p}pay", "Send interactive order form (pick item + qty/amount -> auto QRIS)"],
    ["{p}pay <nominal>", "Create GoPay QRIS directly for an amount (auto unique code)"],
    ["{p}pay <qty> <item> <price> --print", "Create QRIS and send receipt image after payment (--print-c, --doc)"],
    ["{p}pay cancel [ref|nominal]", "Cancel an active QRIS payment in this chat"]
  ],
  examples: [
    "{p}pay",
    "{p}pay 5000",
    "{p}pay 2 Nokos 5000, 1 Service 15000 --print-c",
    "{p}pay cancel"
  ]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
