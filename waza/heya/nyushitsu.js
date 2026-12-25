import { tone } from "#hyomen/hibiki.js";

const INVITE_RE = /(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{16,32})/i;

function extractInviteCode(text) {
  const match = String(text || "").match(INVITE_RE);
  return match ? match[1] : null;
}

function errorText(err) {
  const parts = [
    err?.message,
    err?.output?.payload?.message,
    err?.output?.payload?.error,
    err?.output?.statusCode,
    err?.data?.attrs?.text,
    err?.data?.attrs?.code
  ];
  return parts.filter(Boolean).join(" ").toLowerCase();
}

function isApprovalError(err) {
  const text = errorText(err);
  return (
    text.includes("not-authorized") ||
    text.includes("admin-approval") ||
    text.includes("approval") ||
    text.includes("pending") ||
    text.includes("membership_approval") ||
    text.includes("202") ||
    text.includes("401")
  );
}

function isAlreadyMemberError(err) {
  const text = errorText(err);
  return text.includes("409") || text.includes("already") || text.includes("conflict");
}

function remainingLabel(expiresAt) {
  const sec = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
  return tone.uptime(sec);
}

const yuzuken = async (frame) => {
  const tracker = frame.runtime.adapters.pendingJoin;
  const sub = (frame.args[0] || "").toLowerCase();

  if (sub === "pending" || sub === "list") {
    const items = await tracker.list();
    if (!items.length) return frame.note("No pending join requests.");
    const lines = items.map(
      (item, idx) =>
        `${idx + 1}. ${item.subject}\n   ${item.groupJid} · expires in ${remainingLabel(item.expiresAt)}`
    );
    return frame.reply(lines.join("\n"), { head: `Pending (${items.length})` });
  }

  if (sub === "clear") {
    const count = await tracker.clear();
    return frame.ok(`Cleared ${count} pending request(s).`);
  }

  const code = extractInviteCode(frame.argText) || extractInviteCode(frame.quoted?.text);
  if (!code) {
    return frame.note("Provide or reply to a valid WhatsApp group invite link.");
  }

  await frame.react("⏳");

  let info;
  try {
    info = await frame.sock.groupGetInviteInfo(code);
  } catch (err) {
    await frame.react("❌");
    return frame.err(`Invalid or expired invite link (${err.message || "unknown error"}).`);
  }

  const groupJid = info?.id || "";
  const subject = info?.subject || groupJid || "Group";
  const size = info?.size ?? info?.participants?.length ?? 0;
  const approvalMode = Boolean(info?.joinApprovalMode);

  const recordPending = async () => {
    await tracker.track({
      groupJid,
      code,
      subject,
      size,
      chatJid: frame.jid,
      requesterJid: frame.sender,
      rawMessage: frame.rawMessage
    });
    const footer = [
      "Request sent · waiting for admin approval.",
      "",
      tone.pairs(
        [
          ["Group", subject],
          ["JID", groupJid || "-"],
          ["Members", String(size)],
          ["Expires", "24h"]
        ],
        8
      )
    ].join("\n");
    await frame.react("⏳");
    return frame.reply(footer, { head: "Pending Approval" });
  };

  try {
    const acceptedJid = await frame.sock.groupAcceptInvite(code);
    const isPending =
      approvalMode || !acceptedJid || String(acceptedJid).toLowerCase() === "pending";

    if (isPending) {
      return await recordPending();
    }

    const footer = tone.pairs(
      [
        ["Group", subject],
        ["JID", acceptedJid || groupJid || "-"],
        ["Members", String(size)]
      ],
      8
    );
    await frame.react("✅");
    return frame.reply(footer, { head: "Joined" });
  } catch (err) {
    if (isAlreadyMemberError(err)) {
      await frame.react("ℹ️");
      return frame.note(`Already in ${subject}.`);
    }
    if (approvalMode || isApprovalError(err)) {
      return await recordPending();
    }
    await frame.react("❌");
    return frame.err(err.message || "Failed to join group.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "room.join",
  name: "Join",
  cmd: ["join"],
  desc: "Join WhatsApp group via invite link with approval tracking",
  category: "group",
  usage: "{p}join <invite-link> · reply link · {p}join pending | clear",
  guide: [
    ["{p}join <invite-link>", "Join a group directly or track pending approval (or reply to link)"],
    ["{p}join pending", "List groups waiting for admin approval"],
    ["{p}join clear", "Clear all pending join requests"]
  ],
  examples: [
    "{p}join https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv",
    "{p}join pending"
  ],
  tip: "Groups requiring admin approval are tracked for 24h and notify you once accepted."
};
yuzuken.policy = { ownerOnly: true, cooldownMs: 2000 };

export default yuzuken;
