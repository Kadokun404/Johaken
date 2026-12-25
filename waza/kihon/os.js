import fs from "node:fs/promises";
import os from "node:os";
import { tone } from "#hyomen/hibiki.js";

async function readDistro() {
  try {
    const raw = await fs.readFile("/etc/os-release", "utf8");
    const match = raw.match(/^PRETTY_NAME=(?:"([^"]+)"|([^\n]+))/m);
    if (match) return (match[1] || match[2] || "").trim();
  } catch {
    // Fallback for non-Linux hosts
  }
  return `${os.type()} ${os.release()}`;
}

async function readDisk() {
  try {
    if (typeof fs.statfs !== "function") return null;
    const st = await fs.statfs("/");
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    const used = Math.max(0, total - free);
    return { used, free, total, ratio: total > 0 ? used / total : 0 };
  } catch {
    return null;
  }
}

const yuzuken = async (frame) => {
  const [distro, disk] = await Promise.all([readDistro(), readDisk()]);
  const cpus = os.cpus() || [];
  const cpuModel = (cpus[0]?.model || "Unknown").replace(/\s+/g, " ").trim();
  const cpuSpeed = cpus[0]?.speed ? `${cpus[0].speed} MHz` : "";
  const totalRam = os.totalmem();
  const usedRam = totalRam - os.freemem();
  const ramRatio = totalRam > 0 ? usedRam / totalRam : 0;
  const load = os.loadavg().map((n) => n.toFixed(2)).join(", ");

  const rows = [
    ["OS", distro],
    ["Kernel", `${os.platform()} ${os.release()} (${os.arch()})`],
    ["Host", os.hostname()],
    ["CPU", `${cpuModel}`],
    ["Cores", `${cpus.length || 1} core(s)${cpuSpeed ? ` · ${cpuSpeed}` : ""}`],
    ["Load", load],
    ["RAM", `${tone.bytes(usedRam)} / ${tone.bytes(totalRam)}`],
    ["RAM Bar", tone.bar(ramRatio, 8)]
  ];

  if (disk) {
    rows.push(["Disk", `${tone.bytes(disk.used)} / ${tone.bytes(disk.total)}`]);
    rows.push(["Disk Bar", tone.bar(disk.ratio, 8)]);
  }

  rows.push(["Uptime", tone.uptime(os.uptime())]);
  rows.push(["Node", process.version]);

  return frame.reply(tone.pairs(rows, 9), { head: `${frame.runtime.config.botName} · OS` });
};

yuzuken.menu = true;
yuzuken.meta = {
  name: "OS",
  cmd: ["os", "spec", "host"],
  desc: "Inspect host OS, CPU, memory, and disk specs",
  category: "main",
  usage: "{p}os",
  guide: [["{p}os", "Show host OS, CPU, RAM, disk usage, and Node version"]],
  examples: ["{p}os", "{p}spec"]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
