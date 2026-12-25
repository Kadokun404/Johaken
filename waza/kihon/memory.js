import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const m = process.memoryUsage();

  const footer = tone.pairs(
    [
      ["RSS", tone.bytes(m.rss)],
      ["Heap Used", tone.bytes(m.heapUsed)],
      ["Heap Total", tone.bytes(m.heapTotal)],
      ["External", tone.bytes(m.external)],
      ["Buffers", tone.bytes(m.arrayBuffers)],
      ["Uptime", tone.uptime(process.uptime(), { full: true })]
    ],
    11
  );

  return frame.reply(footer, { head: `${frame.runtime.config.botName} · Memory` });
};

yuzuken.menu = true;
yuzuken.meta = {
  name: "Memory",
  cmd: ["memory", "ram", "rss"],
  desc: "Inspect process RSS, heap, external memory, buffers, and uptime",
  category: "main",
  usage: "{p}rss",
  guide: [["{p}rss", "Show Node.js RSS, heap, external memory, buffers, and uptime"]],
  examples: ["{p}rss", "{p}memory", "{p}ram"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
