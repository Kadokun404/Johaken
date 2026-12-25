const yuzuken = async (frame) => {
  await frame.runtime.stores.rebootMark.mark(frame.jid, frame.rawMessage);
  await frame.plain("wait...");
  setTimeout(() => process.exit(0), 600).unref();
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.restart",
  name: "Restart",
  cmd: ["restart", "reboot"],
  desc: "Restart bot process and reply once back online",
  category: "owner",
  usage: "{p}restart",
  guide: [["{p}restart", "Send 'wait...', restart bot, and reply 'im back, let's play together!'"]],
  examples: ["{p}restart", "restart"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, hidden: true, locked: true, cooldownMs: 0 };

export default yuzuken;
