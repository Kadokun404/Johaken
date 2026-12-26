import { tone } from "#hyomen/hibiki.js";

function formatDelta(bytes) {
  if (bytes > 0) return `-${tone.bytes(bytes)}`;
  if (bytes < 0) return `+${tone.bytes(-bytes)}`;
  return "0 B";
}

const yuzuken = async (frame) => {
  const sub = String(frame.args[0] || "").toLowerCase();
  if (sub === "gc" || sub === "clean" || sub === "trim") {
    if (!frame.isOwner) return frame.err("Owner access only.");
    const flag = String(frame.args[1] || "").toLowerCase();
    const aggressive = flag === "-a" || flag === "deep" || flag === "hard" || flag === "--aggressive";
    const res = await frame.runtime.gc({ aggressive });

    const footer = tone.pairs(
      [
        ["Mode", res.aggressive ? "Aggressive" : "Light"],
        ["RSS", `${tone.bytes(res.before.rss)} -> ${tone.bytes(res.after.rss)} (${formatDelta(res.freed.rss)})`],
        ["Heap Used", `${tone.bytes(res.before.heapUsed)} -> ${tone.bytes(res.after.heapUsed)}`],
        ["External", `${tone.bytes(res.before.external)} -> ${tone.bytes(res.after.external)}`],
        ["Buffers", `${tone.bytes(res.before.arrayBuffers)} -> ${tone.bytes(res.after.arrayBuffers)}`],
        ["GC", res.gcAvailable ? `Available (${res.passes}x)` : "No --expose-gc"],
        ["Time", `${res.elapsedMs}ms`]
      ],
      10
    );
    return frame.reply(footer, { head: `${frame.runtime.config.botName} · GC` });
  }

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
  desc: "Inspect process RSS, heap, external memory, buffers, and run GC (owner)",
  category: "main",
  usage: "{p}rss [gc [-a]]",
  guide: [
    ["{p}rss", "Show Node.js RSS, heap, external memory, buffers, and uptime"],
    ["{p}rss gc", "Owner only: prune expired caches and trigger major GC"],
    ["{p}rss gc -a", "Owner only: clear caches, trim store, and run aggressive GC"]
  ],
  examples: ["{p}rss", "{p}rss gc", "{p}rss gc -a"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
