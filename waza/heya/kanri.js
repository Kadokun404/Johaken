import { formatMention, resolveGroupMentionJid } from "#tsushin/kaidoku.js";

function targetJids(frame) {
  const mentioned = frame.rawMessage?.message?.[frame.kind]?.contextInfo?.mentionedJid || [];
  if (mentioned.length) return mentioned.map((id) => resolveGroupMentionJid(id, frame.roomMeta));
  if (frame.quoted?.sender) return [resolveGroupMentionJid(frame.quoted.sender, frame.roomMeta)];
  return frame.args
    .map((a) => a.replace(/\D/g, ""))
    .filter((d) => d.length >= 8)
    .map((d) => resolveGroupMentionJid(`${d}@s.whatsapp.net`, frame.roomMeta));
}

const yuzuken = async (frame) => {
  const cmd = frame.alias;
  const members = (frame.roomMeta?.participants || [])
    .map((p) => resolveGroupMentionJid(p.id, frame.roomMeta))
    .filter(Boolean);

  if (cmd === "hidetag") {
    const text = frame.argText || frame.quoted?.text || "Notice.";
    return frame.plain({ text, mentions: members }, { quoted: false });
  }

  if (cmd === "tagall") {
    const lead = frame.argText ? `${frame.argText}\n\n` : "";
    const list = members.map((id) => formatMention(id)).join("\n") || "No members.";
    return frame.reply(`${lead}${list}`, { head: "Members", mentions: members });
  }

  if (!frame.isBotAdmin) return frame.note("Promote bot to admin first.");

  if (cmd === "room" || cmd === "group") {
    const sub = (frame.args[0] || "").toLowerCase();
    if (sub === "open") {
      await frame.sock.groupSettingUpdate(frame.jid, "not_announcement");
      return frame.ok("Room opened for all members.");
    }
    if (sub === "close") {
      await frame.sock.groupSettingUpdate(frame.jid, "announcement");
      return frame.ok("Room closed (admins only).");
    }
    return frame.note(`Usage: ${frame.prefix}${cmd} open | close`);
  }

  const targets = targetJids(frame);
  if (!targets.length) return frame.note(`Mention or reply to a user for ${frame.prefix}${cmd}.`);

  const op = { kick: "remove", promote: "promote", demote: "demote" }[cmd];
  await frame.sock.groupParticipantsUpdate(frame.jid, targets, op);
  return frame.ok(`${cmd}: ${targets.map((t) => formatMention(t)).join(", ")}`, { mentions: targets });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "room.manage",
  name: "Manage",
  cmd: ["room", "group", "hidetag", "tagall", "kick", "promote", "demote"],
  desc: "Open/close group, mention members, and manage roles",
  category: "group",
  usage: "{p}room open|close · {p}hidetag <text> · {p}tagall · {p}kick/promote/demote @user",
  guide: [
    ["{p}room open / close", "Allow everyone or only admins to send messages"],
    ["{p}hidetag <text>", "Mention all members silently without showing tags"],
    ["{p}tagall [text]", "List and mention every member in the group"],
    ["{p}kick @user", "Remove mentioned or replied member"],
    ["{p}promote / {p}demote @user", "Grant or remove admin role"]
  ],
  examples: ["{p}room close", "{p}hidetag update tonight", "{p}kick @user"],
  tip: "Bot must be a group admin for open, close, kick, promote, and demote."
};
yuzuken.policy = { groupOnly: true, adminOnly: true };

export default yuzuken;
