import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const antiDelete = frame.runtime.adapters?.antiDelete;
  const store = frame.runtime.stores?.antiDelete;
  if (!antiDelete || !store) {
    return frame.err("Anti-delete service is unavailable.");
  }

  const sub = (frame.args[0] || "").toLowerCase();
  const scope = (frame.args[1] || "").toLowerCase();

  if (sub === "on" || sub === "off") {
    const enabled = sub === "on";
    if (scope === "global") {
      if (!frame.isOwner) return frame.err("Owner access only.");
      await store.setGlobal(enabled);
      return frame.ok(`Global anti-delete ${enabled ? "enabled" : "disabled"}.`);
    }
    if (frame.isGroup && !frame.isAdmin && !frame.isOwner) {
      return frame.err("Group admins only.");
    }
    await store.setChat(frame.jid, enabled);
    return frame.ok(`Anti-delete ${enabled ? "enabled" : "disabled"} for this chat.`);
  }

  if (sub === "reset") {
    if (frame.isGroup && !frame.isAdmin && !frame.isOwner) {
      return frame.err("Group admins only.");
    }
    await store.setChat(frame.jid, null);
    return frame.ok("Anti-delete setting reset to inherit global.");
  }

  const cfg = store.get();
  const hasOverride = typeof cfg.chats[frame.jid] === "boolean";
  const chatState = hasOverride ? cfg.chats[frame.jid] : cfg.global;
  const stats = antiDelete.stats();
  const footer = [
    tone.pairs(
      [
        ["Chat", `${chatState ? "On" : "Off"} (${hasOverride ? "override" : "global"})`],
        ["Global", cfg.global ? "On" : "Off"],
        ["Recovered", `${stats.recovered} msg(s)`]
      ],
      9
    ),
    "",
    `${p}antidel on|off [global] · reset · status`
  ].join("\n");
  return frame.reply(footer, { head: "AntiDelete" });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "room.antidelete",
  name: "AntiDelete",
  cmd: ["antidel", "antidelete", "ad"],
  desc: "Recover and repost deleted text and media messages (per-chat or global)",
  category: "group",
  usage: "{p}antidel <on | off> [global] | {p}antidel reset | {p}antidel status",
  guide: [
    ["{p}antidel on / off", "Toggle anti-delete for this chat (admin in groups)"],
    ["{p}antidel on / off global", "Toggle global anti-delete default (owner only)"],
    ["{p}antidel reset", "Reset this chat to inherit the global setting"],
    ["{p}antidel status", "Show chat/global state and recovered message count"]
  ],
  examples: ["{p}antidel status", "{p}antidel on", "{p}ad off", "{p}antidel on global", "{p}antidel reset"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
