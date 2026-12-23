import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const sub = (frame.args[0] || "status").toLowerCase();
  const rest = frame.args.slice(1).join(" ").trim();
  const rooms = frame.runtime.stores.rooms;

  if (sub === "on" || sub === "off") {
    const enabled = sub === "on";
    await rooms.patchGreet(frame.jid, { enabled });
    return frame.ok(`Greet ${enabled ? "enabled" : "disabled"}.`);
  }

  if (sub === "setjoin" || sub === "setleave") {
    if (!rest) return frame.note("Provide text. Vars: {user}, {room}, {count}, {bot}.");
    await rooms.patchGreet(frame.jid, { [sub === "setjoin" ? "join" : "leave"]: rest });
    return frame.ok(`${sub === "setjoin" ? "Join" : "Leave"} template saved.`);
  }

  const cfg = rooms.get(frame.jid).greet;
  const footer = tone.pairs(
    [
      ["State", cfg.enabled ? "On" : "Off"],
      ["Join", cfg.join],
      ["Leave", cfg.leave],
      ["Vars", "{user} {room} {count} {bot}"]
    ],
    7
  );
  return frame.reply(footer, { head: "Greet" });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "room.greet",
  name: "Greet",
  cmd: ["welcome", "greet"],
  desc: "Configure welcome and goodbye templates",
  category: "room",
  usage: "{p}greet <on | off | status | setjoin <text> | setleave <text>>",
  examples: ["{p}greet on", "{p}greet setjoin Welcome @{user} to {room}"]
};
yuzuken.policy = { groupOnly: true, adminOnly: true };

export default yuzuken;
