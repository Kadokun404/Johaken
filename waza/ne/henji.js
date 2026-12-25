import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const store = frame.runtime.stores.style;
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const sub = String(frame.args[0] || "status").toLowerCase();
  const flag = String(frame.args[1] || "").toLowerCase();

  const activateCustom = async () => {
    await store.patch({ mode: "ad", thumbnail: true });
    return frame.ok("Custom reply active (footer + externalAdReply + orderMessage + thumbnail).");
  };

  const disableCustom = async () => {
    await store.patch({ mode: "footer" });
    return frame.ok("Custom reply disabled (Footer mode, standard user quote).");
  };

  if (sub === "custom") {
    if (flag === "-a" || flag === "active" || flag === "on" || flag === "enable") {
      return activateCustom();
    }
    if (flag === "-d" || flag === "disable" || flag === "off") {
      return disableCustom();
    }
    return frame.note(`Usage: ${p}reply custom -a | ${p}reply custom -d | ${p}reply default`);
  }

  if (sub === "-a") return activateCustom();
  if (sub === "-d") return disableCustom();

  if (sub === "default" || sub === "def" || sub === "plain") {
    await store.patch({ mode: "plain", thumbnail: false });
    return frame.ok("Reply set to Default (plain text, no orderMessage, no thumbnail).");
  }

  if (sub === "status" || sub === "show") {
    const curr = store.get();
    const isCustom = curr.mode === "ad";
    const isDefault = curr.mode === "plain" && curr.thumbnail === false;
    const modeLabel = isCustom ? "Custom (Ad)" : isDefault ? "Default (Plain)" : tone.title(curr.mode);
    const thumbOn = curr.thumbnail !== false;

    const body = [
      tone.pairs(
        [
          ["Mode", modeLabel],
          ["Custom", isCustom ? "Active" : "Disabled"],
          ["Order", isCustom ? "On" : "Off"],
          ["Thumb", thumbOn ? "On" : "Off"]
        ],
        8
      ),
      "",
      `${p}reply custom -a · ${p}reply custom -d · ${p}reply default`
    ].join("\n");
    return frame.reply(body, { head: "Reply" });
  }

  return frame.note(`Usage: ${p}reply [status | custom -a | custom -d | default]`);
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.reply",
  name: "Reply",
  cmd: ["reply", "rep"],
  desc: "Manage custom reply (footer + externalAdReply + orderMessage) or plain default reply",
  category: "owner",
  usage: "{p}reply [status | custom -a | custom -d | default]",
  guide: [
    ["{p}reply", "Show current reply mode status"],
    ["{p}reply custom -a", "Activate custom reply (footer + externalAdReply + orderMessage + thumbnail)"],
    ["{p}reply custom -d", "Disable custom reply (Footer mode, standard quote)"],
    ["{p}reply default", "Use plain default reply (no orderMessage, no thumbnail)"]
  ],
  examples: ["{p}reply", "{p}reply custom -a", "{p}reply custom -d", "{p}reply default"]
};
yuzuken.policy = { ownerOnly: true };

export default yuzuken;
