import os from "node:os";
import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const booted = new Date(frame.runtime.bootedAt || Date.now());
  const mode = frame.runtime.stores?.style?.get?.()?.mode || "footer";
  const cpus = os.cpus();

  const footer = tone.pairs(
    [
      ["Bot", tone.uptime(process.uptime())],
      ["Host", tone.uptime(os.uptime())],
      ["Started", booted.toISOString().slice(0, 19).replace("T", " ") + " UTC"],
      ["Node", process.version],
      ["System", `${os.platform()} ${os.arch()} (${cpus.length}c)`],
      ["PID", String(process.pid)],
      ["Mode", tone.title(mode)],
      ["Plugins", String(frame.runtime.loader.list().length)]
    ],
    9
  );

  return frame.reply(footer, { head: `${frame.runtime.config.botName} · Runtime` });
};

yuzuken.menu = true;
yuzuken.meta = {
  name: "Runtime",
  cmd: ["runtime", "uptime", "rt"],
  desc: "Show bot uptime, host uptime, and runtime environment",
  category: "base",
  usage: "{p}runtime",
  guide: [["{p}runtime", "Show bot uptime, host uptime, PID, mode, and plugin count"]],
  examples: ["{p}runtime", "{p}uptime"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
