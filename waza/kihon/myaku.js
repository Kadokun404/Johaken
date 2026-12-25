import os from "node:os";
import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const start = performance.now();
  await frame.react("⚡");
  const ms = Math.max(1, Math.round(performance.now() - start));

  const mem = process.memoryUsage();
  const hostTotal = os.totalmem();
  const hostUsed = hostTotal - os.freemem();
  const ratio = mem.heapTotal > 0 ? mem.heapUsed / mem.heapTotal : 0;

  const footer = tone.pairs(
    [
      ["Latency", `${ms} ms`],
      ["Uptime", tone.uptime(process.uptime())],
      ["Heap", `${tone.bytes(mem.heapUsed)} / ${tone.bytes(mem.heapTotal)}`],
      ["Load", tone.bar(ratio, 8)],
      ["RSS", tone.bytes(mem.rss)],
      ["Host", `${tone.bytes(hostUsed)} / ${tone.bytes(hostTotal)}`],
      ["Node", process.version],
      ["Commands", String(frame.runtime.loader.list().length)]
    ],
    9
  );

  return frame.reply(footer, { head: `${frame.runtime.config.botName} · Status` });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "base.ping",
  name: "Ping",
  cmd: ["ping", "status", "sys", "mem"],
  desc: "Check latency, uptime, and host memory",
  category: "main",
  usage: "{p}ping",
  guide: [["{p}ping", "Check bot latency, uptime, and host RAM usage"]],
  examples: ["{p}ping", "{p}status"]
};
yuzuken.policy = { cooldownMs: 1000 };

export default yuzuken;
