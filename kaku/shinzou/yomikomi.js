import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { normalizeCommand, verifyCommand } from "#kaku/katachi.js";

const CMD_SUFFIX = ".js";

const CATEGORY_DIRS = Object.freeze({
  main: "kihon",
  base: "kihon",
  kihon: "kihon",
  ai: "chie",
  intel: "chie",
  chie: "chie",
  downloader: "baitai",
  dl: "baitai",
  media: "baitai",
  baitai: "baitai",
  tools: "baitai",
  group: "heya",
  room: "heya",
  heya: "heya",
  owner: "ne",
  root: "ne",
  ne: "ne"
});

const GROUP_ORDER = Object.freeze(["main", "ai", "downloader", "media", "tools", "group", "owner", "root"]);

const CORE_DIRS = new Set(["kihon", "chie", "baitai", "heya", "ne"]);

export function sanitizeSegment(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\.js$/i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function categoryToDir(category) {
  const key = String(category || "").trim().toLowerCase();
  return CATEGORY_DIRS[key] || sanitizeSegment(key) || "misc";
}

function stripWazaPrefix(raw) {
  return String(raw || "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+/, "")
    .replace(/^waza\/+/i, "");
}

export function resolvePluginPath(candidate, { nameOrPath = "", docFileName = "", existingRelPath = "" } = {}) {
  const raw = stripWazaPrefix(nameOrPath);
  if (raw.includes("/")) {
    const parts = raw.split("/").filter(Boolean);
    if (!parts.length || parts.some((p) => p === "." || p === "..")) {
      throw new Error("path traversal blocked");
    }
    const last = parts[parts.length - 1];
    parts[parts.length - 1] = last.toLowerCase().endsWith(CMD_SUFFIX) ? last : `${last}${CMD_SUFFIX}`;
    return parts.join("/");
  }

  const dir = categoryToDir(candidate?.meta?.category);

  if (raw) {
    if (raw === "." || raw === "..") throw new Error("path traversal blocked");
    const stem = sanitizeSegment(raw);
    if (!stem) throw new Error("invalid plugin name");
    return `${dir}/${stem}${CMD_SUFFIX}`;
  }

  if (docFileName) {
    const docStem = sanitizeSegment(path.basename(docFileName));
    const stem =
      docStem ||
      sanitizeSegment(candidate?.meta?.cmd?.[0] || candidate?.meta?.name || candidate?.id?.split(".").pop());
    if (!stem) throw new Error("invalid plugin filename");
    return `${dir}/${stem}${CMD_SUFFIX}`;
  }

  if (existingRelPath) {
    const cleanExisting = existingRelPath.replace(/\\/g, "/");
    if (path.posix.dirname(cleanExisting) === dir) return cleanExisting;
  }

  const fallbackStem = sanitizeSegment(
    candidate?.meta?.cmd?.[0] || candidate?.meta?.name || candidate?.id?.split(".").pop()
  );
  if (!fallbackStem) throw new Error("unable to derive plugin filename from meta");
  return `${dir}/${fallbackStem}${CMD_SUFFIX}`;
}

async function scanCommands(dir) {
  const found = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return found;
    throw err;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await scanCommands(full)));
    } else if (entry.isFile() && entry.name.endsWith(CMD_SUFFIX)) {
      found.push(full);
    }
  }
  return found.sort();
}

function safeTargetPath(baseDir, relPath) {
  const normalized = stripWazaPrefix(relPath);
  if (!normalized || !normalized.endsWith(CMD_SUFFIX)) {
    throw new Error(`command filename must end with '${CMD_SUFFIX}'`);
  }
  const parts = normalized.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error("path traversal blocked");
  }
  const base = path.resolve(baseDir);
  const target = path.resolve(base, normalized);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error("path traversal blocked");
  }
  return { target, relPath: path.relative(base, target).replace(/\\/g, "/") };
}

async function cleanupEmptyCustomDir(commandsDir, filePath) {
  const parent = path.dirname(filePath);
  const rel = path.relative(commandsDir, parent).replace(/\\/g, "/");
  if (!rel || rel.startsWith("..") || CORE_DIRS.has(rel)) return;
  await fs.rmdir(parent).catch(() => {});
}

export class CommandLoader {
  #commandsDir;
  #trashDir;
  #cmdState;
  #log;
  #byId = new Map();
  #byAlias = new Map();
  #byGroup = new Map();
  #meta = new Map();
  #errors = [];

  constructor({ commandsDir, trashDir, cmdState, log }) {
    this.#commandsDir = path.resolve(commandsDir);
    this.#trashDir = path.resolve(trashDir);
    this.#cmdState = cmdState;
    this.#log = log;
  }

  #reset() {
    this.#byId.clear();
    this.#byAlias.clear();
    this.#byGroup.clear();
    this.#meta.clear();
    this.#errors = [];
  }

  #register(cmd, filePath) {
    const relPath = path.relative(this.#commandsDir, filePath).replace(/\\/g, "/");
    if (this.#byId.has(cmd.id)) {
      throw new Error(`duplicate command id '${cmd.id}' in ${relPath}`);
    }
    const clashes = [];
    for (const alias of cmd.meta.cmd) {
      const taken = this.#byAlias.get(alias);
      if (taken) clashes.push(`${alias} (${taken.id})`);
    }
    if (clashes.length) {
      throw new Error(`alias conflict in ${cmd.id}: ${clashes.join(", ")}`);
    }

    this.#byId.set(cmd.id, cmd);
    this.#meta.set(cmd.id, { cmd, filePath, relPath });
    for (const alias of cmd.meta.cmd) this.#byAlias.set(alias, cmd);
    const group = cmd.meta.category;
    if (!this.#byGroup.has(group)) this.#byGroup.set(group, []);
    this.#byGroup.get(group).push(cmd);
  }

  #unregister(id) {
    const cmd = this.#byId.get(id);
    if (!cmd) return false;
    this.#byId.delete(id);
    this.#meta.delete(id);
    for (const alias of cmd.meta.cmd) {
      if (this.#byAlias.get(alias)?.id === id) this.#byAlias.delete(alias);
    }
    const group = cmd.meta.category;
    const bucket = this.#byGroup.get(group);
    if (bucket) {
      const kept = bucket.filter((item) => item.id !== id);
      if (kept.length) this.#byGroup.set(group, kept);
      else this.#byGroup.delete(group);
    }
    return true;
  }

  async #loadFile(filePath, { virtualPath = filePath } = {}) {
    const url = `${pathToFileURL(filePath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const mod = await import(url);
    const cmd = normalizeCommand(mod.default, virtualPath);
    const check = verifyCommand(cmd);
    if (!check.ok) {
      throw new Error(`invalid command (${path.basename(virtualPath || filePath)}): ${check.issues.join("; ")}`);
    }
    return cmd;
  }

  async loadAll() {
    this.#reset();
    const files = await scanCommands(this.#commandsDir);
    let loaded = 0;

    for (const filePath of files) {
      const rel = path.relative(this.#commandsDir, filePath).replace(/\\/g, "/");
      try {
        const cmd = await this.#loadFile(filePath);
        this.#register(cmd, filePath);
        loaded++;
      } catch (err) {
        this.#errors.push({ file: rel, error: err.message });
        this.#log?.warn(`skip ${rel}: ${err.message}`);
      }
    }

    for (const list of this.#byGroup.values()) {
      list.sort((a, b) => a.meta.name.localeCompare(b.meta.name));
    }

    this.#log?.info(`loaded ${loaded}/${files.length} commands · ${this.#byGroup.size} groups`);
    return { loaded, total: files.length, errors: [...this.#errors] };
  }

  get errors() {
    return [...this.#errors];
  }

  list() {
    return [...this.#byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  resolve(alias) {
    return this.#byAlias.get(String(alias || "").trim().toLowerCase()) || null;
  }

  get(idOrQuery) {
    const raw = String(idOrQuery || "").trim();
    if (!raw) return null;

    const exactId = this.#byId.get(raw);
    if (exactId) return exactId;

    const lower = raw.toLowerCase();
    const byAlias = this.#byAlias.get(lower);
    if (byAlias) return byAlias;

    const norm = stripWazaPrefix(raw).toLowerCase();
    const normWithExt = norm.endsWith(CMD_SUFFIX) ? norm : `${norm}${CMD_SUFFIX}`;
    for (const m of this.#meta.values()) {
      const relLower = m.relPath.toLowerCase();
      if (relLower === norm || relLower === normWithExt) return m.cmd;
    }

    if (!norm.includes("/")) {
      const matches = [];
      for (const m of this.#meta.values()) {
        const base = path.posix.basename(m.relPath).toLowerCase();
        const stem = base.replace(/\.js$/i, "");
        if (base === norm || stem === norm) matches.push(m.cmd);
      }
      if (matches.length === 1) return matches[0];
    }

    return null;
  }

  getMeta(idOrQuery) {
    const cmd = this.get(idOrQuery);
    if (!cmd) return null;
    const meta = this.#meta.get(cmd.id);
    return meta ? { cmd: meta.cmd, filePath: meta.filePath, relPath: meta.relPath } : null;
  }

  find(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return this.list();
    return this.list().filter((c) => {
      const relPath = this.#meta.get(c.id)?.relPath?.toLowerCase() || "";
      return (
        c.id.toLowerCase().includes(q) ||
        c.meta.name.toLowerCase().includes(q) ||
        c.meta.category.toLowerCase().includes(q) ||
        c.meta.desc.toLowerCase().includes(q) ||
        relPath.includes(q) ||
        c.meta.cmd.some((a) => a.includes(q))
      );
    });
  }

  groups({ includeHidden = false, includeRoot = false, menuOnly = false } = {}) {
    const result = [];
    for (const [name, list] of this.#byGroup.entries()) {
      if (menuOnly) {
        const visible = list.filter((c) => c.menu === true);
        if (!visible.length) continue;
        result.push({ name, count: visible.length, commands: [...visible] });
        continue;
      }
      if ((name === "root" || name === "owner") && !includeRoot) continue;
      const visible = list.filter((c) => includeHidden || (c.menu !== false && !c.policy.hidden));
      if (!visible.length) continue;
      result.push({ name, count: visible.length, commands: [...visible] });
    }
    return result.sort((a, b) => {
      const ia = GROUP_ORDER.indexOf(a.name);
      const ib = GROUP_ORDER.indexOf(b.name);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });
  }

  isDisabled(id) {
    return Boolean(this.#cmdState?.isDisabled(id));
  }

  async setEnabled(idOrAlias, enabled) {
    const cmd = this.get(idOrAlias);
    if (!cmd) return { ok: false, error: `command '${idOrAlias}' not found.` };
    if (!enabled && cmd.policy.locked) {
      return { ok: false, error: `command '${cmd.id}' is locked.` };
    }
    await this.#cmdState.setDisabled(cmd.id, !enabled);
    return { ok: true, command: cmd, enabled: Boolean(enabled) };
  }

  async reload(target = "all") {
    const key = String(target || "all").trim();
    if (key.toLowerCase() === "all") return this.loadAll();

    const current = this.get(key);
    if (!current) return { ok: false, error: `command '${key}' not found.` };
    const meta = this.#meta.get(current.id);
    if (!meta) return { ok: false, error: `missing file metadata for '${current.id}'.` };

    const fresh = await this.#loadFile(meta.filePath);
    for (const alias of fresh.meta.cmd) {
      const taken = this.#byAlias.get(alias);
      if (taken && taken.id !== current.id) {
        return { ok: false, error: `alias '${alias}' conflicts with '${taken.id}'.` };
      }
    }

    this.#unregister(current.id);
    this.#register(fresh, meta.filePath);
    this.#byGroup.get(fresh.meta.category)?.sort((a, b) => a.meta.name.localeCompare(b.meta.name));
    return { ok: true, command: fresh };
  }

  async install(nameOrPath, source, { force = false, replace = false, docFileName = "" } = {}) {
    const allowReplace = Boolean(force || replace);
    const code = String(source || "");
    if (!code.trim()) return { ok: false, error: "empty plugin source." };

    const rawHint = stripWazaPrefix(nameOrPath);
    if (rawHint && rawHint.split("/").some((s) => s === "..")) {
      return { ok: false, error: "path traversal blocked" };
    }

    const stageDir = path.join(this.#commandsDir, ".stage");
    const stageFile = path.join(stageDir, `${randomUUID()}.mjs`);
    await fs.mkdir(stageDir, { recursive: true });
    await fs.writeFile(stageFile, code, "utf8");

    let candidate;
    try {
      const virtualPath = rawHint.includes("/")
        ? path.join(this.#commandsDir, rawHint.toLowerCase().endsWith(CMD_SUFFIX) ? rawHint : `${rawHint}${CMD_SUFFIX}`)
        : "";
      candidate = await this.#loadFile(stageFile, { virtualPath });
    } catch (err) {
      return { ok: false, error: err.message, stageError: true };
    } finally {
      await fs.rm(stageFile, { force: true }).catch(() => {});
      await fs.rmdir(stageDir).catch(() => {});
    }

    const byId = this.#byId.get(candidate.id) || null;
    const aliasOwners = new Set();
    for (const alias of candidate.meta.cmd) {
      const taken = this.#byAlias.get(alias);
      if (taken) aliasOwners.add(taken);
    }

    const existingHint = byId
      ? this.#meta.get(byId.id)?.relPath || ""
      : allowReplace && aliasOwners.size === 1
        ? this.#meta.get([...aliasOwners][0].id)?.relPath || ""
        : "";

    let dest;
    try {
      const resolvedRel = resolvePluginPath(candidate, {
        nameOrPath,
        docFileName,
        existingRelPath: existingHint
      });
      dest = safeTargetPath(this.#commandsDir, resolvedRel);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    const byPath =
      [...this.#meta.values()].find((m) => m.relPath.toLowerCase() === dest.relPath.toLowerCase())?.cmd || null;

    if (byPath && byId && byPath.id !== byId.id) {
      return {
        ok: false,
        error: `conflict: path 'waza/${dest.relPath}' belongs to '${byPath.id}', not '${byId.id}'.`
      };
    }

    const replacing = byPath || byId || (allowReplace && aliasOwners.size === 1 ? [...aliasOwners][0] : null);

    if (replacing?.policy?.locked) {
      return { ok: false, error: `plugin '${replacing.id}' is locked.` };
    }
    if (replacing && !allowReplace) {
      const existingPath = this.#meta.get(replacing.id)?.relPath || dest.relPath;
      return {
        ok: false,
        needsForce: true,
        error: `'${replacing.id}' already exists at waza/${existingPath}. Add -r to replace.`
      };
    }

    for (const alias of candidate.meta.cmd) {
      const taken = this.#byAlias.get(alias);
      if (taken && (!replacing || taken.id !== replacing.id)) {
        return { ok: false, error: `alias '${alias}' conflicts with '${taken.id}'.` };
      }
    }

    const oldMeta = replacing ? this.#meta.get(replacing.id) : null;
    await fs.mkdir(path.dirname(dest.target), { recursive: true });
    await fs.writeFile(dest.target, code, "utf8");
    if (oldMeta && oldMeta.filePath !== dest.target) {
      await fs.rm(oldMeta.filePath, { force: true }).catch(() => {});
      await cleanupEmptyCustomDir(this.#commandsDir, oldMeta.filePath);
    }

    await this.loadAll();
    return {
      ok: true,
      replaced: Boolean(replacing),
      relPath: dest.relPath,
      prevRelPath: oldMeta?.relPath || null,
      command: this.#byId.get(candidate.id) || candidate
    };
  }

  async trash(idOrQuery, { purge = false } = {}) {
    const cmd = this.get(idOrQuery);
    if (!cmd) return { ok: false, error: `plugin '${idOrQuery}' not found.` };
    if (cmd.policy.locked) return { ok: false, error: `plugin '${cmd.id}' is locked.` };
    const meta = this.#meta.get(cmd.id);
    if (!meta) return { ok: false, error: `file missing for '${cmd.id}'.` };

    if (purge) {
      await fs.rm(meta.filePath, { force: true });
      await cleanupEmptyCustomDir(this.#commandsDir, meta.filePath);
      this.#unregister(cmd.id);
      return { ok: true, id: cmd.id, relPath: meta.relPath, purged: true };
    }

    await fs.mkdir(this.#trashDir, { recursive: true });
    const stamp = Date.now();
    const trashName = `${stamp}-${path.basename(meta.filePath)}`;
    await fs.rename(meta.filePath, path.join(this.#trashDir, trashName));
    await cleanupEmptyCustomDir(this.#commandsDir, meta.filePath);
    await this.#cmdState.addTrash({
      trashName,
      id: cmd.id,
      relPath: meta.relPath,
      removedAt: new Date(stamp).toISOString()
    });
    this.#unregister(cmd.id);
    return { ok: true, id: cmd.id, trashName, relPath: meta.relPath, purged: false };
  }

  trashList() {
    return this.#cmdState?.getTrash() || [];
  }

  async restore(token) {
    const items = this.trashList();
    if (!items.length) return { ok: false, error: "trash is empty." };

    let entry = null;
    if (/^\d+$/.test(String(token).trim())) {
      entry = items[Number(token) - 1] || null;
    } else {
      const q = String(token || "").trim().toLowerCase();
      entry =
        items.find(
          (i) =>
            i.trashName.toLowerCase() === q ||
            i.id.toLowerCase() === q ||
            i.relPath.toLowerCase().includes(q)
        ) || null;
    }
    if (!entry) return { ok: false, error: `trash item '${token}' not found.` };

    const { target } = safeTargetPath(this.#commandsDir, entry.relPath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(path.join(this.#trashDir, entry.trashName), target);
    await this.#cmdState.removeTrash(entry.trashName);
    await this.loadAll();
    return { ok: true, entry, command: this.#byId.get(entry.id) || null };
  }

  async emptyTrash() {
    const items = this.trashList();
    for (const item of items) {
      await fs.rm(path.join(this.#trashDir, item.trashName), { force: true }).catch(() => {});
    }
    await this.#cmdState.clearTrash();
    return { ok: true, removed: items.length };
  }
}
