import { tone } from "#hyomen/hibiki.js";

function formatUptime(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0 || d > 0) parts.push(`${m}m`);
  parts.push(`${rem}s`);
  return parts.join(" ");
}

const yuzuken = async (frame) => {
  const m = process.memoryUsage();

  const footer = tone.pairs(
    [
      ["RSS", tone.bytes(m.rss)],
      ["Heap Used", tone.bytes(m.heapUsed)],
      ["Heap Total", tone.bytes(m.heapTotal)],
      ["External", tone.bytes(m.external)],
      ["Buffers", tone.bytes(m.arrayBuffers)],
      ["Uptime", formatUptime(process.uptime())]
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
  category: "base",
  usage: "{p}rss",
  examples: ["{p}rss", "{p}memory", "{p}ram"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
