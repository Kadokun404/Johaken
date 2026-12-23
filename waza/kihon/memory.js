import os from "node:os";
import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const m = process.memoryUsage();
  const hostTotal = os.totalmem();
  const hostFree = os.freemem();
  const hostUsed = hostTotal - hostFree;
  const heapRatio = m.heapTotal > 0 ? m.heapUsed / m.heapTotal : 0;
  const hostRatio = hostTotal > 0 ? hostUsed / hostTotal : 0;
  const load = os.loadavg().map((n) => n.toFixed(2)).join(", ");

  const footer = tone.pairs(
    [
      ["RSS", tone.bytes(m.rss)],
      ["Heap", `${tone.bytes(m.heapUsed)} / ${tone.bytes(m.heapTotal)}`],
      ["Heap Bar", tone.bar(heapRatio, 8)],
      ["External", tone.bytes(m.external)],
      ["Buffers", tone.bytes(m.arrayBuffers)],
      ["Host RAM", `${tone.bytes(hostUsed)} / ${tone.bytes(hostTotal)}`],
      ["Host Bar", tone.bar(hostRatio, 8)],
      ["Free", tone.bytes(hostFree)],
      ["Load Avg", load]
    ],
    9
  );

  return frame.reply(footer, { head: `${frame.runtime.config.botName} · Memory` });
};

yuzuken.menu = true;
yuzuken.meta = {
  name: "Memory",
  cmd: ["memory", "ram"],
  desc: "Inspect Node.js heap, RSS, and host RAM usage",
  category: "base",
  usage: "{p}memory",
  examples: ["{p}memory", "{p}ram"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
