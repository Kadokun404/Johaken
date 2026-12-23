function title(str) {
  return String(str || "").replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function pairs(entries = [], width = 9) {
  return entries
    .map(([k, v]) => `${String(k).padEnd(width, " ")} ${v}`)
    .join("\n");
}

function list(items = [], sep = " · ") {
  return items.filter(Boolean).join(sep);
}

function block(lines = []) {
  return lines.filter((line) => line !== null && line !== undefined).join("\n");
}

function state(label, on) {
  return `${on ? "On" : "Off"}${label ? ` · ${label}` : ""}`;
}

function bytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function uptime(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function bar(ratio, width = 8) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const fill = Math.round(clamped * width);
  return `${"■".repeat(fill)}${"□".repeat(width - fill)} ${Math.round(clamped * 100)}%`;
}

function cleanMd(input) {
  return String(input || "")
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "_$1_")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const tone = {
  title,
  pairs,
  list,
  block,
  state,
  bytes,
  uptime,
  bar,
  cleanMd
};
