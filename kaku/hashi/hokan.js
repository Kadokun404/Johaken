import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

const SKIP_CODE_DIRS = new Set(["node_modules", "kiroku", "data", "ichiji", "cache", ".git", "archive", ".stage"]);
const SKIP_CODE_FILES = new Set([".env"]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function calcCrc32(buf) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(dateInput) {
  const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime()) ? dateInput : new Date();
  const year = Math.max(1980, d.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { dosDate, dosTime };
}

export function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = String(entry.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanName) continue;

    const nameBuf = Buffer.from(cleanName, "utf8");
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || "");
    const deflated = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = calcCrc32(raw);
    const { dosDate, dosTime } = toDosDateTime(entry.mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralParts.length / 2, 8);
  eocd.writeUInt16LE(centralParts.length / 2, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function makeSlug(raw) {
  return String(raw || "yuzuken")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "yuzuken";
}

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

function isSkippedTemp(name) {
  return name.endsWith(".bak") || name.endsWith(".tmp") || name.includes(".corrupt.");
}

async function walkFiles(baseDir, { skipDirs = new Set(), shouldSkipFile = () => false } = {}) {
  const results = [];

  async function walk(dir) {
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT") return;
      throw err;
    }

    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (skipDirs.has(item.name)) continue;
        await walk(full);
      } else if (item.isFile()) {
        if (shouldSkipFile(item.name, full)) continue;
        results.push(full);
      }
    }
  }

  await walk(baseDir);
  return results;
}

export class BackupAdapter {
  #dirs;
  #slug;
  #stores;
  #backupsDir;
  #maxKeep;

  constructor({ dirs, config, stores = null, maxKeep = 5 }) {
    this.#dirs = dirs;
    this.#slug = makeSlug(config?.botName || "yuzuken");
    this.#stores = stores;
    this.#maxKeep = Math.max(1, Number(maxKeep) || 5);
    this.#backupsDir =
      dirs?.backups && dirs.backups.startsWith(dirs.data)
        ? dirs.backups
        : path.join(dirs.data, "hokan");
  }

  async #flushStores() {
    if (!this.#stores) return;
    const keys = [
      "people",
      "threads",
      "pendingJoins",
      "botMode",
      "botLock",
      "prefixes",
      "cmdState",
      "style",
      "rooms",
      "aiMemory",
      "rebootMark"
    ];
    const tasks = [];
    for (const key of keys) {
      const item = this.#stores[key];
      if (!item) continue;
      if (typeof item.flush === "function") tasks.push(item.flush());
      else if (typeof item.store?.flush === "function") tasks.push(item.store.flush());
    }
    await Promise.allSettled(tasks);
  }

  async #collectCodeEntries() {
    const files = await walkFiles(this.#dirs.root, {
      skipDirs: SKIP_CODE_DIRS,
      shouldSkipFile: (name) =>
        SKIP_CODE_FILES.has(name) ||
        name.endsWith(".zip") ||
        name.endsWith(".log") ||
        name.endsWith(".bak")
    });

    const entries = [];
    for (const full of files) {
      const rel = path.relative(this.#dirs.root, full).replace(/\\/g, "/");
      const [data, stat] = await Promise.all([fs.readFile(full), fs.stat(full)]);
      entries.push({ name: `${this.#slug}/${rel}`, data, mtime: stat.mtime });
    }
    return entries;
  }

  async #collectDbEntries() {
    await this.#flushStores();
    const entries = [];
    const seen = new Set();

    const addFile = async (full, archiveRel) => {
      if (!full || seen.has(full)) return;
      try {
        const stat = await fs.stat(full);
        if (!stat.isFile()) return;
        seen.add(full);
        const data = await fs.readFile(full);
        entries.push({ name: `${this.#slug}/${archiveRel}`, data, mtime: stat.mtime });
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    };

    const topFiles = [
      this.#dirs.botModeFile || path.join(this.#dirs.data, "jotai.json"),
      this.#dirs.lockFile || path.join(this.#dirs.data, "fuin.json"),
      this.#dirs.customThumbFile || path.join(this.#dirs.data, "monsho.jpg")
    ];
    for (const full of topFiles) {
      await addFile(full, `kiroku/${path.basename(full)}`);
    }

    const dbFiles = await walkFiles(this.#dirs.db, {
      shouldSkipFile: (name) => isSkippedTemp(name)
    });
    for (const full of dbFiles) {
      const rel = path.relative(this.#dirs.db, full).replace(/\\/g, "/");
      await addFile(full, `kiroku/tana/${rel}`);
    }

    return entries;
  }

  async #collectAuthEntries() {
    const authFiles = await walkFiles(this.#dirs.auth, {
      shouldSkipFile: (name) => name.endsWith(".tmp")
    });
    const entries = [];
    for (const full of authFiles) {
      const rel = path.relative(this.#dirs.auth, full).replace(/\\/g, "/");
      const [data, stat] = await Promise.all([fs.readFile(full), fs.stat(full)]);
      entries.push({ name: `${this.#slug}/kiroku/ninsho/${rel}`, data, mtime: stat.mtime });
    }
    return entries;
  }

  async #prune() {
    const items = await this.list();
    if (items.length <= this.#maxKeep) return;
    const stale = items.slice(this.#maxKeep);
    await Promise.all(stale.map((item) => fs.rm(item.filePath, { force: true }).catch(() => {})));
  }

  async create(scope = "code") {
    const normalized = String(scope || "code").trim().toLowerCase();
    let entries = [];
    if (normalized === "code") {
      entries = await this.#collectCodeEntries();
    } else if (normalized === "db") {
      entries = await this.#collectDbEntries();
    } else if (normalized === "full") {
      const [codeEntries, dbEntries] = await Promise.all([
        this.#collectCodeEntries(),
        this.#collectDbEntries()
      ]);
      entries = [...codeEntries, ...dbEntries];
    } else if (normalized === "auth") {
      entries = await this.#collectAuthEntries();
    } else {
      throw new Error(`Unknown backup scope '${scope}'.`);
    }

    if (!entries.length) {
      throw new Error(`No files found for '${normalized}' backup.`);
    }

    const buffer = buildZipBuffer(entries);
    await fs.mkdir(this.#backupsDir, { recursive: true });
    const stamp = makeStamp();
    let fileName = `${this.#slug}-${normalized}-${stamp}.zip`;
    let filePath = path.join(this.#backupsDir, fileName);
    let seq = 1;
    while (true) {
      try {
        await fs.access(filePath);
        seq += 1;
        fileName = `${this.#slug}-${normalized}-${stamp}-${seq}.zip`;
        filePath = path.join(this.#backupsDir, fileName);
      } catch {
        break;
      }
    }

    await fs.writeFile(filePath, buffer);
    await this.#prune();

    return {
      scope: normalized,
      fileName,
      filePath,
      files: entries.length,
      size: buffer.length,
      buffer
    };
  }

  async list() {
    let dirEntries;
    try {
      dirEntries = await fs.readdir(this.#backupsDir, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }

    const items = [];
    for (const entry of dirEntries) {
      if (!entry.isFile() || !entry.name.endsWith(".zip")) continue;
      const filePath = path.join(this.#backupsDir, entry.name);
      try {
        const stat = await fs.stat(filePath);
        items.push({ name: entry.name, filePath, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore files deleted concurrently
      }
    }

    return items.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  }

  async read(token) {
    const raw = String(token || "").trim();
    if (!raw || raw.includes("/") || raw.includes("\\") || raw.includes("..")) {
      return null;
    }

    const items = await this.list();
    if (!items.length) return null;

    let match = null;
    if (/^\d+$/.test(raw)) {
      const idx = Number.parseInt(raw, 10) - 1;
      match = items[idx] || null;
    } else {
      const q = raw.toLowerCase();
      match =
        items.find((item) => item.name.toLowerCase() === q) ||
        items.find((item) => item.name.toLowerCase().includes(q)) ||
        null;
    }

    if (!match) return null;
    const buffer = await fs.readFile(match.filePath);
    return { name: match.name, size: buffer.length, buffer };
  }

  async clean() {
    const items = await this.list();
    await Promise.all(items.map((item) => fs.rm(item.filePath, { force: true }).catch(() => {})));
    return { removed: items.length };
  }
}
