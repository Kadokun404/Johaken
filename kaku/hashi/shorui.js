import fs from "node:fs/promises";
import path from "node:path";
import { DiskJson } from "#kura/hako.js";

const ARCHIVE_DIR_NAME = "archive";
const DEFAULT_MAX_READ_CHARS = 3500;
const DEFAULT_MAX_BUFFER_BYTES = 50 * 1024 * 1024;

function makeStamp(date = new Date()) {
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

function normalizeRel(raw) {
  let clean = String(raw || "").replace(/\\/g, "/").trim();
  clean = clean.replace(/^\/+/, "");
  if (!clean || clean === ".") return "";
  const parts = clean.split("/").filter(Boolean);
  if (parts.some((p) => p === "..")) {
    throw new Error("path traversal blocked");
  }
  return path.posix.normalize(parts.join("/")).replace(/^\.\/?/, "");
}

async function moveEntry(src, dst) {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  try {
    await fs.rename(src, dst);
  } catch (err) {
    if (err.code !== "EXDEV") throw err;
    await fs.cp(src, dst, { recursive: true, force: true });
    await fs.rm(src, { recursive: true, force: true });
  }
}

async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

async function folderSize(target) {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const full = path.join(target, e.name);
    if (e.isDirectory()) total += await folderSize(full);
    else if (e.isFile()) {
      const st = await fs.stat(full).catch(() => null);
      if (st) total += st.size;
    }
  }
  return total;
}

async function pruneEmptyParents(stopDir, startDir) {
  const stop = path.resolve(stopDir);
  let cur = path.resolve(startDir);
  while (cur !== stop && cur.startsWith(stop + path.sep)) {
    try {
      await fs.rmdir(cur);
    } catch {
      break;
    }
    cur = path.dirname(cur);
  }
}

async function walkRelEntries(baseDir, currentDir = baseDir) {
  const found = [];
  let entries;
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return found;
    throw err;
  }
  for (const e of entries) {
    const full = path.join(currentDir, e.name);
    if (e.isDirectory()) {
      const sub = await walkRelEntries(baseDir, full);
      if (!sub.length) {
        found.push({ full, rel: path.relative(baseDir, full).replace(/\\/g, "/"), isDir: true });
      } else {
        found.push(...sub);
      }
    } else {
      found.push({ full, rel: path.relative(baseDir, full).replace(/\\/g, "/"), isDir: false });
    }
  }
  return found;
}

export class FileManager {
  #rootDir;
  #archiveDir;
  #index;
  #ready = false;

  constructor({ rootDir, archiveDir, indexFile }) {
    this.#rootDir = path.resolve(rootDir);
    this.#archiveDir = path.resolve(archiveDir || path.join(this.#rootDir, ARCHIVE_DIR_NAME));
    this.#index = indexFile ? new DiskJson(indexFile, { items: [] }) : null;
  }

  async #ensureInit() {
    if (this.#ready) return;
    if (this.#index) await this.#index.init();
    this.#ready = true;
  }

  isInsideArchive(relPath) {
    const clean = String(relPath || "").replace(/\\/g, "/");
    return clean === ARCHIVE_DIR_NAME || clean.startsWith(`${ARCHIVE_DIR_NAME}/`);
  }

  async resolveSafe(rawPath, { allowRoot = false } = {}) {
    const rel = normalizeRel(rawPath);
    if (!rel) {
      if (!allowRoot) throw new Error("path is required");
      return { abs: this.#rootDir, rel: "" };
    }

    const abs = path.resolve(this.#rootDir, rel);
    if (abs !== this.#rootDir && !abs.startsWith(this.#rootDir + path.sep)) {
      throw new Error("path traversal blocked");
    }

    const realRoot = await fs.realpath(this.#rootDir).catch(() => this.#rootDir);
    let probe = abs;
    while (probe !== this.#rootDir && probe.startsWith(this.#rootDir + path.sep)) {
      const ok = await exists(probe);
      if (ok) {
        const st = await fs.lstat(probe);
        if (st.isSymbolicLink() || probe === abs) {
          const real = await fs.realpath(probe).catch(() => null);
          if (real && real !== realRoot && !real.startsWith(realRoot + path.sep)) {
            throw new Error("symlink escape blocked");
          }
        }
        break;
      }
      probe = path.dirname(probe);
    }

    return { abs, rel: path.relative(this.#rootDir, abs).replace(/\\/g, "/") };
  }

  async list(rawDir = "") {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawDir, { allowRoot: true });
    } catch (err) {
      return { ok: false, error: err.message };
    }

    let st;
    try {
      st = await fs.stat(target.abs);
    } catch (err) {
      return { ok: false, error: err.code === "ENOENT" ? `'${target.rel || "."}' not found.` : err.message };
    }
    if (!st.isDirectory()) {
      return { ok: false, error: `'${target.rel}' is not a directory.` };
    }

    const dirents = await fs.readdir(target.abs, { withFileTypes: true });
    const entries = [];
    for (const d of dirents) {
      const full = path.join(target.abs, d.name);
      const info = await fs.lstat(full).catch(() => null);
      const relPath = target.rel ? `${target.rel}/${d.name}` : d.name;
      entries.push({
        name: d.name,
        relPath,
        isDir: d.isDirectory(),
        size: info && !d.isDirectory() ? info.size : 0,
        mtime: info ? info.mtime : null
      });
    }

    entries.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return { ok: true, relPath: target.rel, entries };
  }

  async stat(rawPath) {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawPath, { allowRoot: true });
    } catch (err) {
      return { ok: false, error: err.message };
    }

    let st;
    try {
      st = await fs.lstat(target.abs);
    } catch (err) {
      return { ok: false, error: err.code === "ENOENT" ? `'${target.rel || "."}' not found.` : err.message };
    }

    const isDir = st.isDirectory();
    const size = isDir ? await folderSize(target.abs) : st.size;
    let lines = null;
    if (!isDir && st.size <= 256 * 1024) {
      const buf = await fs.readFile(target.abs);
      if (!buf.subarray(0, 8192).includes(0)) {
        lines = buf.toString("utf8").split(/\r?\n/).length;
      }
    }

    return { ok: true, relPath: target.rel || ".", isDir, size, mtime: st.mtime, lines };
  }

  async readText(rawPath, { maxChars = DEFAULT_MAX_READ_CHARS } = {}) {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    let st;
    try {
      st = await fs.stat(target.abs);
    } catch (err) {
      return { ok: false, error: err.code === "ENOENT" ? `'${target.rel}' not found.` : err.message };
    }
    if (st.isDirectory()) return { ok: false, error: `'${target.rel}' is a directory.` };

    const buf = await fs.readFile(target.abs);
    if (buf.subarray(0, 8192).includes(0)) {
      return { ok: false, binary: true, error: `'${target.rel}' is binary. Use 'file get ${target.rel}'.` };
    }

    const text = buf.toString("utf8");
    const truncated = text.length > maxChars;
    return {
      ok: true,
      relPath: target.rel,
      text: truncated ? text.slice(0, maxChars) : text,
      truncated,
      totalBytes: st.size
    };
  }

  async readBuffer(rawPath, { maxBytes = DEFAULT_MAX_BUFFER_BYTES } = {}) {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    let st;
    try {
      st = await fs.stat(target.abs);
    } catch (err) {
      return { ok: false, error: err.code === "ENOENT" ? `'${target.rel}' not found.` : err.message };
    }
    if (st.isDirectory()) return { ok: false, error: `'${target.rel}' is a directory.` };
    if (st.size > maxBytes) {
      return { ok: false, error: `'${target.rel}' exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit.` };
    }

    const buffer = await fs.readFile(target.abs);
    return {
      ok: true,
      relPath: target.rel,
      fileName: path.basename(target.abs),
      size: st.size,
      buffer
    };
  }

  async write(rawPath, content, { replace = false } = {}) {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    const existed = await exists(target.abs);
    if (existed) {
      const st = await fs.lstat(target.abs);
      if (st.isDirectory()) {
        return { ok: false, error: `'${target.rel}' is a directory.` };
      }
      if (!replace) {
        return { ok: false, exists: true, error: `'${target.rel}' already exists. Add -r to replace.` };
      }
    }

    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ""), "utf8");
    await fs.mkdir(path.dirname(target.abs), { recursive: true });
    await fs.writeFile(target.abs, data);
    return { ok: true, relPath: target.rel, replaced: existed, size: data.length };
  }

  async mkdir(rawPath) {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    if (await exists(target.abs)) {
      const st = await fs.lstat(target.abs);
      if (!st.isDirectory()) return { ok: false, error: `'${target.rel}' exists and is a file.` };
      return { ok: true, relPath: target.rel, created: false };
    }

    await fs.mkdir(target.abs, { recursive: true });
    return { ok: true, relPath: target.rel, created: true };
  }

  async move(srcRaw, dstRaw, { replace = false } = {}) {
    await this.#ensureInit();
    let src;
    let dst;
    try {
      src = await this.resolveSafe(srcRaw);
      dst = await this.resolveSafe(dstRaw);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    if (src.rel === ARCHIVE_DIR_NAME) return { ok: false, error: "Cannot move archive/ root." };
    if (src.rel === dst.rel) return { ok: false, error: "Source and destination are identical." };
    if (dst.rel.startsWith(`${src.rel}/`)) {
      return { ok: false, error: "Cannot move a directory into itself." };
    }
    if (!(await exists(src.abs))) return { ok: false, error: `'${src.rel}' not found.` };

    const srcStat = await fs.lstat(src.abs);
    let replaced = false;
    if (await exists(dst.abs)) {
      const dstStat = await fs.lstat(dst.abs);
      if (dstStat.isDirectory() && !srcStat.isDirectory()) {
        return { ok: false, error: `Destination '${dst.rel}' is a directory.` };
      }
      if (!replace) {
        return { ok: false, exists: true, error: `'${dst.rel}' already exists. Add -r to replace.` };
      }
      await fs.rm(dst.abs, { recursive: true, force: true });
      replaced = true;
    }

    await moveEntry(src.abs, dst.abs);
    return { ok: true, srcRel: src.rel, dstRel: dst.rel, replaced, isDir: srcStat.isDirectory() };
  }

  async copy(srcRaw, dstRaw, { replace = false } = {}) {
    await this.#ensureInit();
    let src;
    let dst;
    try {
      src = await this.resolveSafe(srcRaw);
      dst = await this.resolveSafe(dstRaw);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    if (src.rel === dst.rel) return { ok: false, error: "Source and destination are identical." };
    if (dst.rel.startsWith(`${src.rel}/`)) {
      return { ok: false, error: "Cannot copy a directory into itself." };
    }
    if (!(await exists(src.abs))) return { ok: false, error: `'${src.rel}' not found.` };

    const srcStat = await fs.lstat(src.abs);
    let replaced = false;
    if (await exists(dst.abs)) {
      const dstStat = await fs.lstat(dst.abs);
      if (dstStat.isDirectory() && !srcStat.isDirectory()) {
        return { ok: false, error: `Destination '${dst.rel}' is a directory.` };
      }
      if (!replace) {
        return { ok: false, exists: true, error: `'${dst.rel}' already exists. Add -r to replace.` };
      }
      await fs.rm(dst.abs, { recursive: true, force: true });
      replaced = true;
    }

    await fs.mkdir(path.dirname(dst.abs), { recursive: true });
    await fs.cp(src.abs, dst.abs, { recursive: true, force: replace });
    return { ok: true, srcRel: src.rel, dstRel: dst.rel, replaced, isDir: srcStat.isDirectory() };
  }

  async remove(rawPath, { purge = false } = {}) {
    await this.#ensureInit();
    let target;
    try {
      target = await this.resolveSafe(rawPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    if (target.rel === ARCHIVE_DIR_NAME) {
      return { ok: false, error: "Cannot delete archive/ root. Use 'file empty'." };
    }
    if (!(await exists(target.abs))) {
      return { ok: false, error: `'${target.rel}' not found.` };
    }

    const st = await fs.lstat(target.abs);
    const isDir = st.isDirectory();
    const size = isDir ? await folderSize(target.abs) : st.size;

    if (this.isInsideArchive(target.rel) && !purge) {
      return {
        ok: false,
        error: "File is already in archive/. Use -p to delete permanently or 'file empty'."
      };
    }

    if (purge) {
      await fs.rm(target.abs, { recursive: true, force: true });
      if (this.#index && this.isInsideArchive(target.rel)) {
        await this.#index.update((d) => {
          d.items = (d.items || []).filter((i) => i.archiveRel !== target.rel);
        });
      }
      return { ok: true, purged: true, origPath: target.rel, isDir, size };
    }

    const baseStamp = makeStamp();
    let stamp = baseStamp;
    let seq = 2;
    let archiveRel = `${ARCHIVE_DIR_NAME}/${stamp}/${target.rel}`;
    let destAbs = path.join(this.#archiveDir, stamp, target.rel);
    while (await exists(destAbs)) {
      stamp = `${baseStamp}-${seq++}`;
      archiveRel = `${ARCHIVE_DIR_NAME}/${stamp}/${target.rel}`;
      destAbs = path.join(this.#archiveDir, stamp, target.rel);
    }

    await moveEntry(target.abs, destAbs);
    const record = {
      id: stamp,
      origPath: target.rel,
      archiveRel,
      isDir,
      size,
      deletedAt: new Date().toISOString()
    };

    let index = 1;
    if (this.#index) {
      await this.#index.update((d) => {
        if (!Array.isArray(d.items)) d.items = [];
        d.items.push(record);
        index = d.items.length;
      });
    }

    return { ok: true, purged: false, ...record, index };
  }

  async listArchive() {
    await this.#ensureInit();
    const tracked = Array.isArray(this.#index?.get()?.items) ? this.#index.get().items : [];
    const alive = [];
    const seen = new Set();

    for (const item of tracked) {
      const abs = path.resolve(this.#rootDir, item.archiveRel);
      if (await exists(abs)) {
        alive.push(item);
        seen.add(item.archiveRel);
      }
    }

    if (this.#index && alive.length !== tracked.length) {
      await this.#index.update((d) => {
        d.items = alive;
      });
    }

    // Discover untracked stamp directories/files placed directly inside archive/
    const stampDirs = await fs.readdir(this.#archiveDir, { withFileTypes: true }).catch(() => []);
    for (const d of stampDirs) {
      if (!d.isDirectory()) continue;
      const stampAbs = path.join(this.#archiveDir, d.name);
      const nested = await walkRelEntries(stampAbs);
      for (const n of nested) {
        const archiveRel = `${ARCHIVE_DIR_NAME}/${d.name}/${n.rel}`;
        if (seen.has(archiveRel)) continue;
        // Skip entries contained under a tracked archived folder
        if ([...seen].some((s) => archiveRel.startsWith(`${s}/`))) continue;
        const st = await fs.lstat(n.full).catch(() => null);
        alive.push({
          id: d.name,
          origPath: n.rel,
          archiveRel,
          isDir: n.isDir,
          size: n.isDir ? await folderSize(n.full) : st?.size || 0,
          deletedAt: st?.mtime ? st.mtime.toISOString() : new Date().toISOString()
        });
        seen.add(archiveRel);
      }
    }

    return alive;
  }

  async restore(token, { replace = false } = {}) {
    await this.#ensureInit();
    const items = await this.listArchive();
    if (!items.length) return { ok: false, error: "archive/ is empty." };

    const raw = String(token || "").trim();
    let entry = null;
    if (/^\d+$/.test(raw)) {
      entry = items[Number(raw) - 1] || null;
    } else {
      const q = raw.toLowerCase();
      entry =
        items.find((i) => i.id.toLowerCase() === q) ||
        items.find((i) => i.origPath.toLowerCase() === q) ||
        items.find((i) => i.archiveRel.toLowerCase() === q) ||
        items.find((i) => i.origPath.toLowerCase().includes(q) || i.archiveRel.toLowerCase().includes(q)) ||
        null;
    }
    if (!entry) return { ok: false, error: `archive item '${token}' not found.` };

    let src;
    let dst;
    try {
      src = await this.resolveSafe(entry.archiveRel);
      dst = await this.resolveSafe(entry.origPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    if (!(await exists(src.abs))) return { ok: false, error: `'${entry.archiveRel}' missing on disk.` };

    let replaced = false;
    if (await exists(dst.abs)) {
      if (!replace) {
        return {
          ok: false,
          exists: true,
          error: `'${entry.origPath}' already exists. Add -r to replace.`
        };
      }
      await fs.rm(dst.abs, { recursive: true, force: true });
      replaced = true;
    }

    await moveEntry(src.abs, dst.abs);
    await pruneEmptyParents(this.#archiveDir, path.dirname(src.abs));

    if (this.#index) {
      await this.#index.update((d) => {
        d.items = (d.items || []).filter((i) => i.archiveRel !== entry.archiveRel);
      });
    }

    return { ok: true, origPath: entry.origPath, archiveRel: entry.archiveRel, isDir: entry.isDir, replaced };
  }

  async emptyArchive() {
    await this.#ensureInit();
    const items = await this.listArchive();
    const removed = items.length;
    await fs.rm(this.#archiveDir, { recursive: true, force: true }).catch(() => {});
    if (this.#index) {
      await this.#index.update((d) => {
        d.items = [];
      });
    }
    return { ok: true, removed };
  }
}
