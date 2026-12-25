import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  if (frame.alias === "roominfo" || (frame.isGroup && frame.alias === "info")) {
    if (!frame.isGroup) return frame.note("Group chats only.");
    const meta = frame.roomMeta || {};
    const members = meta.participants || [];
    const admins = members.filter((m) => m.admin === "admin" || m.admin === "superadmin").length;
    const cfg = frame.runtime.stores.rooms.get(frame.jid);

    const footer = tone.pairs(
      [
        ["Room", meta.subject || "Unknown"],
        ["ID", frame.jid],
        ["Members", `${members.length} (${admins} admin)`],
        ["Greet", cfg.greet.enabled ? "On" : "Off"],
        ["NoLink", cfg.nolink.enabled ? tone.title(cfg.nolink.action) : "Off"],
        ["Bot", frame.isBotAdmin ? "Admin" : "Member"]
      ],
      9
    );
    return frame.reply(footer, { head: "Room Info" });
  }

  const role = frame.isOwner ? "Owner" : frame.isAdmin ? "Admin" : "Member";
  const footer = tone.pairs(
    [
      ["Name", frame.pushName],
      ["Number", frame.digits || "-"],
      ["LID", frame.senderLid || "-"],
      ["Role", role],
      ["Chat", frame.isGroup ? "Group" : "Private"],
      ["Prefix", frame.prefix]
    ],
    8
  );
  return frame.reply(footer, { head: "User Info" });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "base.meta",
  name: "Meta",
  cmd: ["info", "whoami", "roominfo"],
  desc: "Inspect sender or current group details",
  category: "main",
  usage: "{p}info",
  guide: [
    ["{p}info", "Show group details in groups, or your profile in DM"],
    ["{p}whoami", "Always show your own sender details"],
    ["{p}roominfo", "Show current group info, member count, and settings"]
  ],
  examples: ["{p}info", "{p}whoami", "{p}roominfo"]
};

export default yuzuken;
