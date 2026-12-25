function title(str) {
  return String(str || "").replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function pairs(entries = [], width = 9) {
  return entries.map(([k, v]) => `${String(k).padEnd(width, " ")} ${v}`).join("\n");
}

function bytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function uptime(totalSec, { full = false } = {}) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (d > 0) return full ? `${d}d ${h}h ${m}m ${rem}s` : `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function bar(ratio, width = 8) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const fill = Math.round(clamped * width);
  return `${"■".repeat(fill)}${"□".repeat(width - fill)} ${Math.round(clamped * 100)}%`;
}

function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join("");
}

function stripFence(raw) {
  const s = String(raw || "").trim();
  const match = s.match(/^```[a-z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n```$/i);
  return match ? match[1] : s;
}

const GROUP_LABELS = Object.freeze({
  main: "Main",
  ai: "AI",
  downloader: "Downloader",
  media: "Media",
  tools: "Tools",
  group: "Group",
  owner: "Owner",
  base: "Main",
  intel: "AI",
  room: "Group",
  root: "Owner"
});

function group(name) {
  const key = String(name || "").trim().toLowerCase();
  return GROUP_LABELS[key] || title(key);
}

export const tone = { title, group, pairs, bytes, uptime, bar, stamp, stripFence };
