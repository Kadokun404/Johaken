import { tone } from "#hyomen/hibiki.js";
import { detectViewOnce } from "#hashi/ichido.js";

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const viewOnce = frame.runtime.adapters?.viewOnce;
  const store = frame.runtime.stores?.viewOnce;
  if (!viewOnce || !store) {
    return frame.err("View-once service is unavailable.");
  }

  const sub = (frame.args[0] || "").toLowerCase();
  const scope = (frame.args[1] || "").toLowerCase();

  if (sub === "on" || sub === "off") {
    const enabled = sub === "on";
    if (scope === "global") {
      if (!frame.isOwner) return frame.err("Owner access only.");
      await store.setGlobal(enabled);
      return frame.ok(`Global auto-reveal ${enabled ? "enabled" : "disabled"}.`);
    }
    if (frame.isGroup && !frame.isAdmin && !frame.isOwner) {
      return frame.err("Group admins only.");
    }
    await store.setChat(frame.jid, enabled);
    return frame.ok(`Auto-reveal ${enabled ? "enabled" : "disabled"} for this chat.`);
  }

  if (sub === "reset") {
    if (frame.isGroup && !frame.isAdmin && !frame.isOwner) {
      return frame.err("Group admins only.");
    }
    await store.setChat(frame.jid, null);
    return frame.ok("View-once setting reset to inherit global.");
  }

  if (sub === "status" || (!sub && !frame.quoted)) {
    const cfg = store.get();
    const hasOverride = typeof cfg.chats[frame.jid] === "boolean";
    const chatState = hasOverride ? cfg.chats[frame.jid] : cfg.global;
    const stats = viewOnce.stats();
    const socketMode = frame.runtime.client?.getBrowserMode?.() || "Web";
    const footer = [
      tone.pairs(
        [
          ["Chat", `${chatState ? "On" : "Off"} (${hasOverride ? "override" : "global"})`],
          ["Global", cfg.global ? "On" : "Off"],
          ["Cached", `${stats.cached} file(s)`],
          ["Socket", socketMode]
        ],
        7
      ),
      "",
      `${p}rvo (reply) · ${p}avo on|off [global] · reset · status`
    ].join("\n");
    return frame.reply(footer, { head: "ViewOnce" });
  }

  if (!frame.quoted) {
    return frame.note("Reply to a view-once photo, video, or voice note.");
  }

  const qId = frame.quoted.key?.id || "";
  const entry = qId ? viewOnce.lookup(frame.jid, qId) : null;
  const storedMsg = qId
    ? frame.runtime.store?.loadMessage?.(frame.jid, qId) ||
      frame.runtime.stores?.caches?.messages?.get?.(`${frame.jid}:${qId}`) ||
      null
    : null;
  const quotedRaw = {
    key: frame.quoted.key,
    message: frame.quoted.raw?.fullMessage || frame.quoted.raw?.message || frame.quoted.message
  };
  const bestRaw = storedMsg && detectViewOnce(storedMsg) ? storedMsg : quotedRaw;
  const detected = detectViewOnce(bestRaw);

  if (!entry && !detected) {
    return frame.note("Reply to a view-once photo, video, or voice note.");
  }

  await frame.react("⏳");
  try {
    await viewOnce.reveal({
      sock: frame.sock,
      targetJid: frame.jid,
      rawMessage: bestRaw,
      entry,
      quoted: frame.rawMessage
    });
    await frame.react("✅");
  } catch (err) {
    await frame.react("❌");
    return frame.err(err.message || "Failed to reveal view-once media.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.viewonce",
  name: "ViewOnce",
  cmd: ["rvo", "avo", "antiviewonce", "vv"],
  desc: "Cache and reveal view-once photos, videos, and voice notes (manual reply or auto-reveal)",
  category: "media",
  usage: "{p}rvo (reply) | {p}avo <on | off> [global] | {p}avo reset | {p}avo status",
  guide: [
    ["{p}rvo / {p}vv (reply)", "Reveal a replied view-once photo, video, or voice note"],
    ["{p}avo on / off", "Toggle auto-reveal for this chat (admin in groups)"],
    ["{p}avo on / off global", "Toggle global auto-reveal default (owner only)"],
    ["{p}avo reset", "Reset this chat to inherit the global setting"],
    ["{p}avo status", "Show chat/global state, cached count, and socket mode"]
  ],
  examples: ["{p}rvo", "{p}avo status", "{p}avo on", "{p}avo on global", "{p}avo reset"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
