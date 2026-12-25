import { tone } from "#hyomen/hibiki.js";
import { formatMention, jidUser, phoneDigits, resolveGroupMentionJid } from "#tsushin/kaidoku.js";

const ACTION_ALIASES = {
  delete: "delete",
  strike: "strike",
  "3x": "strike",
  kick3: "strike",
  auto: "strike",
  kick: "kick",
  warn: "warn"
};

function actionLabel(cfg) {
  if (cfg.action === "strike") return `Strike (Kick at ${cfg.maxStrikes}x)`;
  return tone.title(cfg.action);
}

const yuzuken = async (frame) => {
  const sub = (frame.args[0] || "status").toLowerCase();
  const val = (frame.args[1] || "").toLowerCase();
  const rooms = frame.runtime.stores.rooms;

  if (sub === "on" || sub === "off") {
    const enabled = sub === "on";
    await rooms.patchNolink(frame.jid, { enabled });
    const cfg = rooms.get(frame.jid).nolink;
    if (enabled && !frame.isBotAdmin) {
      return frame.ok(`NoLink enabled (${actionLabel(cfg)}). Promote bot to admin to delete or kick.`);
    }
    return frame.ok(`NoLink ${enabled ? `enabled (${actionLabel(cfg)})` : "disabled"}.`);
  }

  if (sub === "action") {
    const mapped = ACTION_ALIASES[val];
    if (!mapped) return frame.note("Valid actions: delete, strike (3x), kick, warn.");
    const cfg = await rooms.patchNolink(frame.jid, { action: mapped });
    if (mapped === "strike") {
      return frame.ok(`NoLink action set to Strike (delete + auto-kick at ${cfg.maxStrikes}x).`);
    }
    return frame.ok(`NoLink action set to ${tone.title(mapped)}.`);
  }

  if (sub === "max") {
    const n = Number.parseInt(val, 10);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      return frame.note("Provide a strike limit between 1 and 10.");
    }
    await rooms.patchNolink(frame.jid, { maxStrikes: n });
    return frame.ok(`NoLink strike limit set to ${n}x (auto-kick in Strike mode).`);
  }

  if (sub === "reset") {
    const mentioned = frame.rawMessage?.message?.[frame.kind]?.contextInfo?.mentionedJid || [];
    const rawTarget = mentioned[0] || frame.quoted?.sender || null;
    if (rawTarget) {
      const mentionJid = resolveGroupMentionJid(rawTarget, frame.roomMeta);
      const key =
        phoneDigits(mentionJid) ||
        frame.runtime.stores.people.digitsOf(mentionJid) ||
        jidUser(mentionJid) ||
        mentionJid;
      const cleared = await rooms.resetStrike(frame.jid, key);
      const tag = formatMention(mentionJid);
      if (!cleared) {
        return frame.note(`No strikes recorded for ${tag}.`, { mentions: [mentionJid] });
      }
      return frame.ok(`Cleared strike warnings for ${tag}.`, { mentions: [mentionJid] });
    }
    const cleared = await rooms.resetStrike(frame.jid, null);
    return frame.ok(`Cleared ${cleared} strike record(s) in this group.`);
  }

  if (sub === "scope") {
    if (val !== "wa" && val !== "all") return frame.note("Valid scopes: wa, all.");
    await rooms.patchNolink(frame.jid, { waOnly: val === "wa" });
    return frame.ok(`NoLink scope set to ${val === "wa" ? "WhatsApp invites" : "All URLs"}.`);
  }

  const cfg = rooms.get(frame.jid).nolink;
  const warnings = Object.values(cfg.strikes || {}).filter((n) => Number(n) > 0).length;
  const footer = tone.pairs(
    [
      ["State", cfg.enabled ? "On" : "Off"],
      ["Action", actionLabel(cfg)],
      ["Scope", cfg.waOnly ? "WA invites" : "All URLs"],
      ["Warnings", String(warnings)]
    ],
    9
  );
  return frame.reply(footer, { head: "NoLink" });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "room.nolink",
  name: "NoLink",
  cmd: ["antilink", "nolink"],
  desc: "Auto-delete group links with optional 3-strike auto-kick",
  category: "group",
  usage: "{p}antilink <on|off|status|action delete|strike|kick|warn|max <1-10>|reset [@user]|scope wa|all>",
  guide: [
    ["{p}antilink status", "Check current state, action, scope, and warnings"],
    ["{p}antilink on / off", "Turn link protection on or off"],
    ["{p}antilink action delete", "Delete the link message only"],
    ["{p}antilink action strike", "Delete link and auto-kick after max strikes (default 3x)"],
    ["{p}antilink action kick", "Delete link and kick sender immediately"],
    ["{p}antilink action warn", "Keep message and send warning only"],
    ["{p}antilink max <1-10>", "Set strike limit for strike mode"],
    ["{p}antilink scope wa / all", "Block WhatsApp invites only (wa) or all URLs (all)"],
    ["{p}antilink reset [@user]", "Clear strikes for one member or everyone"]
  ],
  examples: [
    "{p}antilink on",
    "{p}antilink action strike",
    "{p}antilink max 3",
    "{p}antilink scope all",
    "{p}antilink reset"
  ],
  tip: "Bot must be a group admin to delete messages or kick members."
};
yuzuken.policy = { groupOnly: true, adminOnly: true };

export default yuzuken;
