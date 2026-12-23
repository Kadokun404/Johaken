import path from "node:path";

export const DEFAULT_POLICY = Object.freeze({
  ownerOnly: false,
  groupOnly: false,
  privateOnly: false,
  adminOnly: false,
  botAdminOnly: false,
  bypassPrefix: false,
  hidden: false,
  locked: false,
  cooldownMs: 1500
});

function cleanAliases(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const val = String(raw || "").trim().toLowerCase();
    if (val && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function slug(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const DIR_TO_CATEGORY = Object.freeze({
  kihon: "base",
  chie: "intel",
  baitai: "media",
  heya: "room",
  ne: "root"
});

export function normalizeCommand(exported, filePath = "") {
  const isFn = typeof exported === "function";
  const isObj = Boolean(exported && typeof exported === "object");
  if (!isFn && !isObj) return null;

  const run = isFn ? exported : exported.run;
  const metaRaw = exported.meta && typeof exported.meta === "object" ? exported.meta : {};

  const rawCmds = Array.isArray(metaRaw.cmd)
    ? metaRaw.cmd
    : typeof metaRaw.cmd === "string"
      ? [metaRaw.cmd]
      : Array.isArray(exported.aliases)
        ? exported.aliases
        : typeof exported.aliases === "string"
          ? [exported.aliases]
          : [];
  const aliases = Object.freeze(cleanAliases(rawCmds));

  let dirHint = "";
  if (filePath) {
    const parent = path.basename(path.dirname(filePath)).trim().toLowerCase();
    if (
      parent &&
      !parent.startsWith(".") &&
      parent !== "waza" &&
      parent !== "commands" &&
      parent !== "." &&
      parent !== path.sep
    ) {
      dirHint = DIR_TO_CATEGORY[parent] || parent;
    }
  }

  const category = String(metaRaw.category || exported.group || dirHint || "misc").trim().toLowerCase();
  const name = String(metaRaw.name || exported.label || "").trim();
  const desc = String(metaRaw.desc || exported.note || "").trim();
  const idFallback = category && (name || aliases[0]) ? `${category}.${slug(name || aliases[0])}` : "";
  const id = String(metaRaw.id || exported.id || idFallback).trim();

  const policyRaw = {
    ...(metaRaw.policy && typeof metaRaw.policy === "object" ? metaRaw.policy : {}),
    ...(exported.policy && typeof exported.policy === "object" ? exported.policy : {})
  };

  const menu =
    typeof exported.menu === "boolean"
      ? exported.menu
      : typeof metaRaw.menu === "boolean"
        ? metaRaw.menu
        : !policyRaw.hidden && category !== "root";

  const policy = Object.freeze({
    ...DEFAULT_POLICY,
    ...policyRaw,
    hidden: !menu
  });

  const usage = String(metaRaw.usage ?? exported.usage ?? "").trim();
  const rawExamples = metaRaw.examples ?? exported.examples;
  const examples = Object.freeze(Array.isArray(rawExamples) ? rawExamples.map(String) : []);
  const version = String(metaRaw.version || exported.version || "1.0.0").trim();

  return Object.freeze({
    id,
    label: name,
    group: category,
    aliases,
    usage,
    note: desc,
    examples,
    version,
    menu,
    meta: Object.freeze({
      name,
      cmd: aliases,
      desc,
      category
    }),
    policy,
    run
  });
}

export function defineCommand(spec = {}) {
  return normalizeCommand(spec);
}

export function verifyCommand(cmd) {
  const issues = [];
  if (!cmd || typeof cmd !== "object") {
    return { ok: false, issues: ["command export must be a function or object"] };
  }
  const name = cmd.meta?.name ?? cmd.label;
  const category = cmd.meta?.category ?? cmd.group;
  const cmds = cmd.meta?.cmd ?? cmd.aliases;
  const desc = cmd.meta?.desc ?? cmd.note;

  if (typeof cmd.id !== "string" || !cmd.id.trim()) {
    issues.push("missing non-empty 'id'");
  }
  if (typeof name !== "string" || !name.trim()) {
    issues.push("missing non-empty 'meta.name' / 'label'");
  }
  if (typeof category !== "string" || !category.trim()) {
    issues.push("missing non-empty 'meta.category' / 'group'");
  }
  if (!Array.isArray(cmds) || cmds.length === 0) {
    issues.push("'meta.cmd' / 'aliases' must be a non-empty array");
  } else if (!cmds.every((a) => typeof a === "string" && a.trim().length > 0)) {
    issues.push("all command aliases must be non-empty strings");
  }
  if (typeof desc !== "string" || !desc.trim()) {
    issues.push("missing non-empty 'meta.desc' / 'note'");
  }
  if (typeof cmd.menu !== "boolean") {
    issues.push("'menu' must be a boolean");
  }
  if (typeof cmd.run !== "function") {
    issues.push("'run' must be a function");
  }
  return { ok: issues.length === 0, issues };
}
