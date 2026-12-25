import { tone } from "#hyomen/hibiki.js";
import { fillGreetTemplate } from "#hashi/heya.js";
import { jidUser, resolveGroupMentionJid } from "#tsushin/kaidoku.js";

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const sub = (frame.args[0] || "status").toLowerCase();
  const rest = frame.args.slice(1).join(" ").trim();
  const rooms = frame.runtime.stores.rooms;

  if (sub === "on" || sub === "off") {
    const enabled = sub === "on";
    await rooms.patchGreet(frame.jid, { enabled });
    return frame.ok(`Greet ${enabled ? "enabled" : "disabled"}.`);
  }

  if (sub === "setjoin" || sub === "join" || sub === "setleave" || sub === "leave") {
    if (!rest) return frame.note("Provide text. Tags: @user (or @), @group, @count, @bot.");
    const isJoin = sub === "setjoin" || sub === "join";
    await rooms.patchGreet(frame.jid, { [isJoin ? "join" : "leave"]: rest });
    return frame.ok(`${isJoin ? "Join" : "Leave"} template saved.`);
  }

  if (sub === "reset") {
    await rooms.resetGreet(frame.jid);
    return frame.ok("Welcome and goodbye templates reset to defaults.");
  }

  if (sub === "test" || sub === "preview") {
    const cfg = rooms.get(frame.jid).greet;
    const isLeave = rest.toLowerCase() === "leave";
    const mentionJid = resolveGroupMentionJid(
      frame.key?.participant || frame.senderLid || frame.senderPn || frame.sender,
      frame.roomMeta
    );
    const body = fillGreetTemplate(isLeave ? cfg.leave : cfg.join, {
      user: jidUser(mentionJid) || "member",
      room: frame.roomMeta?.subject || "Group",
      count: frame.roomMeta?.participants?.length || 0,
      bot: frame.runtime.config.botName
    });
    return frame.reply(body, {
      head: isLeave ? "Goodbye" : "Welcome",
      mentions: mentionJid ? [mentionJid] : [],
      quoted: false
    });
  }

  const cfg = rooms.get(frame.jid).greet;
  const footer = [
    tone.pairs(
      [
        ["State", cfg.enabled ? "On" : "Off"],
        ["Join", cfg.join],
        ["Leave", cfg.leave],
        ["Tags", "@user (or @) · @group · @count · @bot"]
      ],
      7
    ),
    "",
    `${p}welcome on|off · setjoin <text> · setleave <text> · test · reset`
  ].join("\n");
  return frame.reply(footer, { head: "Greet" });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "room.greet",
  name: "Greet",
  cmd: ["welcome", "greet"],
  desc: "Auto welcome & goodbye (on/off, setjoin/setleave with @user @group @count @bot)",
  category: "group",
  usage: "{p}welcome <on | off | status | setjoin <text> | setleave <text> | test | reset>",
  guide: [
    ["{p}welcome", "Check current status, templates, and @ tags"],
    ["{p}welcome on / off", "Enable or disable welcome and goodbye messages"],
    ["{p}welcome setjoin <text>", "Set custom welcome message (alias: {p}welcome join <text>)"],
    ["{p}welcome setleave <text>", "Set custom goodbye message (alias: {p}welcome leave <text>)"],
    ["{p}welcome test [leave]", "Preview current welcome or goodbye message in this group"],
    ["{p}welcome reset", "Reset welcome and goodbye templates to defaults"]
  ],
  examples: [
    "{p}welcome on",
    "{p}welcome setjoin Welcome @user to @group",
    "{p}welcome setleave Bye @user",
    "{p}welcome test"
  ],
  tip: "Tags: @user (or @) to mention member, @group (group name), @count (members), @bot (bot name)."
};
yuzuken.policy = { groupOnly: true, adminOnly: true };

export default yuzuken;
