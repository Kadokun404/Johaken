import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const { botMode, botLock } = frame.runtime.stores;
  const cmd = frame.alias;
  const targetName = frame.argText.trim() || null;

  if (cmd === "self") {
    if (!botMode.isPublic()) {
      return frame.reply("Already self", { head: "Mode" });
    }
    await botMode.setPublic(false, frame.digits);
    return frame.reply("Switched to Self mode · only owner and fromMe are accepted.", {
      head: "Mode"
    });
  }

  if (cmd === "public") {
    if (botMode.isPublic()) {
      return frame.reply("Already public", { head: "Mode" });
    }
    await botMode.setPublic(true, frame.digits);
    return frame.reply("Switched to Public mode · all group members can use commands.", {
      head: "Mode"
    });
  }

  if (cmd === "lock") {
    await botLock.lock(targetName, frame.digits);
    const msg = targetName
      ? `Locked bot name '${targetName}' · send ${frame.prefix}unlock ${targetName} to reopen.`
      : `Bot is now locked globally · only ${frame.prefix}unlock from owner is accepted.`;
    return frame.reply(msg, { head: "Lock" });
  }

  if (cmd === "unlock") {
    await botLock.unlock(targetName, frame.digits);
    const msg = targetName
      ? `Unlocked bot name '${targetName}'.`
      : "Bot unlocked · normal responses restored.";
    return frame.reply(msg, { head: "Lock" });
  }

  const modeState = botMode.get();
  const lockState = botLock.get();
  const rows = [
    ["Access", modeState.isPublic ? "Public" : "Self"],
    ["Lock", lockState.isLocked ? "Locked" : "Unlocked"]
  ];
  if (lockState.lockedNames.length) {
    rows.push(["Names", lockState.lockedNames.join(", ")]);
  }
  return frame.reply(tone.pairs(rows, 8), { head: "Mode" });
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.mode",
  name: "Mode",
  cmd: ["self", "public", "lock", "unlock", "mode"],
  desc: "Switch Self/Public access and Lock/Unlock bot state",
  category: "owner",
  usage: "{p}self · {p}public · {p}lock [name] · {p}unlock [name] · {p}mode",
  examples: ["{p}self", "{p}public", "{p}lock", "{p}lock Yuzuken", "{p}unlock"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true, cooldownMs: 0 };

export default yuzuken;
