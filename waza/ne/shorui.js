import path from "node:path";
import { FileManager } from "#hashi/shorui.js";
import { tone } from "#hyomen/hibiki.js";
import { unwrapMessage } from "#tsushin/kaidoku.js";

const MEDIA_KINDS = new Set(["documentMessage", "imageMessage", "videoMessage", "audioMessage"]);

const ACTION_MAP = new Map([
  ["ls", "ls"],
  ["list", "ls"],
  ["-l", "ls"],
  ["--list", "ls"],
  ["cat", "cat"],
  ["read", "cat"],
  ["view", "cat"],
  ["get", "get"],
  ["dl", "get"],
  ["-g", "get"],
  ["--get", "get"],
  ["add", "add"],
  ["write", "add"],
  ["set", "add"],
  ["-a", "add"],
  ["--add", "add"],
  ["replace", "replace"],
  ["del", "del"],
  ["delete", "del"],
  ["rm", "del"],
  ["remove", "del"],
  ["-d", "del"],
  ["--del", "del"],
  ["mv", "mv"],
  ["rename", "mv"],
  ["ren", "mv"],
  ["cp", "cp"],
  ["copy", "cp"],
  ["mkdir", "mkdir"],
  ["info", "info"],
  ["stat", "info"],
  ["archive", "archive"],
  ["trash", "archive"],
  ["restore", "restore"],
  ["empty", "empty"]
]);

function stripCodeFence(raw) {
  const s = String(raw || "").trim();
  const match = s.match(/^```[a-z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n```$/i);
  return match ? match[1] : s;
}

function defaultFileNameFor(kind, node) {
  if (node?.fileName) return String(node.fileName).trim();
  if (kind === "imageMessage") return `image-${Date.now()}.jpg`;
  if (kind === "videoMessage") return `video-${Date.now()}.mp4`;
  if (kind === "audioMessage") return `audio-${Date.now()}.mp3`;
  return `file-${Date.now()}`;
}

function isInsideWaza(relPath) {
  const clean = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  return clean === "waza" || clean.startsWith("waza/");
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function parseFileCommand(frame) {
  const full = String(frame.argText || "");
  const nl = full.indexOf("\n");
  const firstLine = (nl >= 0 ? full.slice(0, nl) : full).trim();
  const inlineText = nl >= 0 ? full.slice(nl + 1) : "";
  const tokens = firstLine ? firstLine.split(/\s+/) : [];

  let action = "";
  let replace = false;
  let purge = false;
  const args = [];

  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === "-ar" || low === "-ra") {
      if (!action) action = "add";
      replace = true;
      continue;
    }
    if (low === "-dp" || low === "-pd") {
      if (!action) action = "del";
      purge = true;
      continue;
    }
    if (low === "-r" || low === "--replace" || low === "-f" || low === "--force") {
      replace = true;
      continue;
    }
    if (low === "-p" || low === "--purge") {
      purge = true;
      continue;
    }
    if (!action && ACTION_MAP.has(low)) {
      const mapped = ACTION_MAP.get(low);
      if (mapped === "replace") {
        action = "add";
        replace = true;
      } else {
        action = mapped;
      }
      continue;
    }
    args.push(tok);
  }

  if (!action) {
    if (replace) action = "add";
    else if (frame.kind === "documentMessage") action = "add";
    else if (!args.length) action = "ls";
  }

  return { action, replace, purge, args, inlineText };
}

async function extractContent(frame, rawPath, inlineText) {
  const directMedia = MEDIA_KINDS.has(frame.kind);
  if (directMedia) {
    const inner = unwrapMessage(frame.rawMessage?.message);
    const node = inner?.[frame.kind] || null;
    const buf = await frame.download(frame.rawMessage);
    const fallbackName = defaultFileNameFor(frame.kind, node);
    const targetPath = !rawPath
      ? fallbackName
      : rawPath.endsWith("/")
        ? `${rawPath}${fallbackName}`
        : rawPath;
    return { ok: true, data: buf, targetPath, origin: `Media (${fallbackName})` };
  }

  const qKind = frame.quoted?.kind || "";
  if (MEDIA_KINDS.has(qKind)) {
    const inner = unwrapMessage(frame.quoted?.raw?.message || frame.quoted?.message);
    const node = inner?.[qKind] || null;
    const buf = await frame.download(frame.quoted);
    const fallbackName = defaultFileNameFor(qKind, node);
    const targetPath = !rawPath
      ? fallbackName
      : rawPath.endsWith("/")
        ? `${rawPath}${fallbackName}`
        : rawPath;
    return { ok: true, data: buf, targetPath, origin: `Reply Media (${fallbackName})` };
  }

  if (!rawPath) {
    return { ok: false, error: "Usage: file add <path> (attach media, reply to text, or paste content below line 1)." };
  }

  const quotedText = String(frame.quoted?.text || "");
  if (quotedText.trim()) {
    return { ok: true, data: stripCodeFence(quotedText), targetPath: rawPath, origin: "Reply Text" };
  }

  if (inlineText.length > 0) {
    return { ok: true, data: stripCodeFence(inlineText), targetPath: rawPath, origin: "Inline" };
  }

  return { ok: false, error: "No content provided. Attach a file, reply to text/media, or paste text on the next line." };
}

function getManager(frame) {
  const dirs = frame.runtime.dirs;
  return new FileManager({
    rootDir: dirs.root,
    archiveDir: dirs.archive,
    indexFile: dirs.archiveIndexFile
  });
}

async function syncLoaderIfNeeded(frame, ...paths) {
  if (paths.some((p) => isInsideWaza(p))) {
    await frame.runtime.loader.loadAll();
    return true;
  }
  return false;
}

const yuzuken = async (frame) => {
  const fm = getManager(frame);
  const { action, replace, purge, args, inlineText } = parseFileCommand(frame);
  const a = args[0] || "";
  const b = args[1] || "";

  if (action === "ls") {
    const res = await fm.list(a);
    if (!res.ok) return frame.err(res.error);
    if (!res.entries.length) {
      return frame.reply("Empty directory.", { head: `Files · ${res.relPath || "/"}` });
    }
    const lines = res.entries.map((e) =>
      e.isDir ? `[D] ${e.name}/` : `[F] ${e.name}  (${formatSize(e.size)})`
    );
    return frame.reply(lines.join("\n"), {
      head: `Files · ${res.relPath || "/"} (${res.entries.length})`
    });
  }

  if (action === "info") {
    const res = await fm.stat(a);
    if (!res.ok) return frame.err(res.error);
    const rows = [
      ["Path", res.relPath],
      ["Type", res.isDir ? "Directory" : "File"],
      ["Size", formatSize(res.size)]
    ];
    if (res.lines !== null) rows.push(["Lines", String(res.lines)]);
    if (res.mtime) rows.push(["Updated", res.mtime.toISOString().slice(0, 19).replace("T", " ")]);
    return frame.reply(tone.pairs(rows, 8), { head: "File Info" });
  }

  if (action === "cat") {
    if (!a) return frame.note("Usage: file cat <path>");
    const res = await fm.readText(a);
    if (!res.ok) return frame.err(res.error);
    const head = res.truncated
      ? `File · ${res.relPath} (truncated · ${formatSize(res.totalBytes)})`
      : `File · ${res.relPath}`;
    return frame.reply(res.text || "(empty file)", { head });
  }

  if (action === "get") {
    if (!a) return frame.note("Usage: file get <path>");
    const res = await fm.readBuffer(a);
    if (!res.ok) return frame.err(res.error);
    const ext = path.extname(res.fileName).toLowerCase();
    const mimetype =
      ext === ".js" || ext === ".mjs" || ext === ".cjs"
        ? "application/javascript"
        : ext === ".json"
          ? "application/json"
          : ext === ".md" || ext === ".txt"
            ? "text/plain"
            : ext === ".zip"
              ? "application/zip"
              : "application/octet-stream";
    return frame.sendDoc(res.buffer, {
      fileName: res.fileName,
      mimetype,
      caption: `${res.relPath} · ${formatSize(res.size)}`
    });
  }

  if (action === "add") {
    const src = await extractContent(frame, a, inlineText);
    if (!src.ok) return frame.note(src.error);
    const res = await fm.write(src.targetPath, src.data, { replace });
    if (!res.ok) return frame.err(res.error);
    const reloaded = await syncLoaderIfNeeded(frame, res.relPath);
    const rows = [
      ["Status", res.replaced ? "Replaced" : "Created"],
      ["Path", res.relPath],
      ["Size", formatSize(res.size)],
      ["Source", src.origin]
    ];
    if (reloaded) rows.push(["Plugins", "Reloaded"]);
    return frame.reply(tone.pairs(rows, 8), { head: res.replaced ? "File Replaced" : "File Added" });
  }

  if (action === "mkdir") {
    if (!a) return frame.note("Usage: file mkdir <path>");
    const res = await fm.mkdir(a);
    if (!res.ok) return frame.err(res.error);
    return frame.reply(
      tone.pairs(
        [
          ["Status", res.created ? "Created" : "Already exists"],
          ["Path", res.relPath]
        ],
        8
      ),
      { head: "Directory" }
    );
  }

  if (action === "mv") {
    if (!a || !b) return frame.note("Usage: file mv <src> <dst> [-r]");
    const res = await fm.move(a, b, { replace });
    if (!res.ok) return frame.err(res.error);
    const reloaded = await syncLoaderIfNeeded(frame, res.srcRel, res.dstRel);
    const rows = [
      ["Status", res.replaced ? "Moved (replaced target)" : "Moved"],
      ["From", res.srcRel],
      ["To", res.dstRel]
    ];
    if (reloaded) rows.push(["Plugins", "Reloaded"]);
    return frame.reply(tone.pairs(rows, 8), { head: "File Moved" });
  }

  if (action === "cp") {
    if (!a || !b) return frame.note("Usage: file cp <src> <dst> [-r]");
    const res = await fm.copy(a, b, { replace });
    if (!res.ok) return frame.err(res.error);
    const reloaded = await syncLoaderIfNeeded(frame, res.dstRel);
    const rows = [
      ["Status", res.replaced ? "Copied (replaced target)" : "Copied"],
      ["From", res.srcRel],
      ["To", res.dstRel]
    ];
    if (reloaded) rows.push(["Plugins", "Reloaded"]);
    return frame.reply(tone.pairs(rows, 8), { head: "File Copied" });
  }

  if (action === "del") {
    if (!a) return frame.note("Usage: file del <path> [-p]");
    const res = await fm.remove(a, { purge });
    if (!res.ok) return frame.err(res.error);
    const reloaded = await syncLoaderIfNeeded(frame, res.origPath);
    const rows = [
      ["Status", res.purged ? "Deleted permanently" : "Moved to archive/"],
      ["Path", res.origPath],
      ["Size", formatSize(res.size)]
    ];
    if (!res.purged) {
      rows.push(["Archive", res.archiveRel]);
      rows.push(["Restore", `file restore ${res.index}`]);
    }
    if (reloaded) rows.push(["Plugins", "Reloaded"]);
    return frame.reply(tone.pairs(rows, 8), { head: res.purged ? "File Purged" : "File Archived" });
  }

  if (action === "archive") {
    const items = await fm.listArchive();
    if (!items.length) return frame.note("archive/ is empty.");
    const lines = items.map(
      (i, idx) => `${idx + 1}. ${i.isDir ? "[D]" : "[F]"} ${i.origPath} (${formatSize(i.size)}) · ${i.id}`
    );
    return frame.reply(lines.join("\n"), { head: `Archive (${items.length})` });
  }

  if (action === "restore") {
    if (!a) return frame.note("Usage: file restore <index|id|path> [-r]");
    const res = await fm.restore(a, { replace });
    if (!res.ok) return frame.err(res.error);
    const reloaded = await syncLoaderIfNeeded(frame, res.origPath);
    const rows = [
      ["Status", res.replaced ? "Restored (replaced existing)" : "Restored"],
      ["Path", res.origPath],
      ["From", res.archiveRel]
    ];
    if (reloaded) rows.push(["Plugins", "Reloaded"]);
    return frame.reply(tone.pairs(rows, 8), { head: "File Restored" });
  }

  if (action === "empty") {
    const res = await fm.emptyArchive();
    return frame.ok(`Cleared ${res.removed} item(s) from archive/.`);
  }

  return frame.note("Unknown action. Run 'file -h'.");
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.file",
  name: "File",
  cmd: ["file", "files", "fs", "fm"],
  desc: "Manage files across project root with archive/ recovery",
  category: "root",
  usage: "file <ls|cat|get|add|replace|del|mv|cp|mkdir|info|archive|restore|empty> [path] [-r|-p]",
  examples: [
    "file ls",
    "file cat package.json",
    "file -a notes.txt",
    "file -a notes.txt -r",
    "file mv a.txt b.txt",
    "file del notes.txt",
    "file archive",
    "file restore 1"
  ]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true, cooldownMs: 0 };

export default yuzuken;
