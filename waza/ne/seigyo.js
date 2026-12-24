import fs from "node:fs/promises";
import path from "node:path";
import { tone } from "#hyomen/hibiki.js";
import { unwrapMessage } from "#tsushin/kaidoku.js";

const MAX_PLUGIN_BYTES = 512 * 1024;
const JS_MIME_RE = /(?:javascript|ecmascript)/i;

const ACTION_MAP = new Map([
  ["add", "add"],
  ["install", "add"],
  ["-a", "add"],
  ["--add", "add"],
  ["del", "del"],
  ["delete", "del"],
  ["rm", "del"],
  ["remove", "del"],
  ["-d", "del"],
  ["--del", "del"],
  ["get", "get"],
  ["cat", "get"],
  ["dl", "get"],
  ["-g", "get"],
  ["--get", "get"],
  ["info", "info"],
  ["show", "info"],
  ["-i", "info"],
  ["--info", "info"],
  ["list", "list"],
  ["ls", "list"],
  ["-l", "list"],
  ["--list", "list"],
  ["find", "find"],
  ["search", "find"],
  ["reload", "reload"],
  ["rl", "reload"],
  ["enable", "enable"],
  ["on", "enable"],
  ["disable", "disable"],
  ["off", "disable"],
  ["trash", "trash"],
  ["restore", "restore"],
  ["empty", "empty"]
]);

function stripCodeFence(raw) {
  const s = String(raw || "").trim();
  const match = s.match(/^```(?:js|javascript|mjs|cjs)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  return match ? match[1] : s;
}

function getDocNode(rawMsg) {
  const inner = unwrapMessage(rawMsg?.message);
  return inner?.documentMessage || null;
}

function isAllowedJsDoc(doc) {
  const name = String(doc?.fileName || "").trim();
  const mime = String(doc?.mimetype || "").trim();
  if (name) {
    return /\.js$/i.test(name);
  }
  return JS_MIME_RE.test(mime);
}

function parsePluginCommand(frame) {
  const full = String(frame.argText || "");
  const nl = full.indexOf("\n");
  const firstLine = (nl >= 0 ? full.slice(0, nl) : full).trim();
  const inlineCode = nl >= 0 ? full.slice(nl + 1) : "";
  const tokens = firstLine ? firstLine.split(/\s+/) : [];

  let action = "";
  let replace = false;
  let purge = false;
  let asText = false;
  const positional = [];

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
    if (low === "-gt" || low === "-tg") {
      if (!action) action = "get";
      asText = true;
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
    if (low === "-t" || low === "--text") {
      asText = true;
      continue;
    }
    if (!action && ACTION_MAP.has(low)) {
      if (low === "cat") {
        action = "get";
        asText = true;
      } else {
        action = ACTION_MAP.get(low);
      }
      continue;
    }
    positional.push(tok);
  }

  if (!action) {
    if (replace) action = "add";
    else if (frame.kind === "documentMessage") action = "add";
    else if (!positional.length) action = "list";
  }

  return { action, replace, purge, asText, args: positional, inlineCode };
}

async function extractPluginSource(frame, inlineCode) {
  const directDoc = frame.kind === "documentMessage" ? getDocNode(frame.rawMessage) : null;
  if (directDoc) {
    if (!isAllowedJsDoc(directDoc)) {
      return { ok: false, error: `Unsupported file '${directDoc.fileName || "unknown"}'. Only .js documents are allowed.` };
    }
    const buf = await frame.download(frame.rawMessage);
    if (buf.length > MAX_PLUGIN_BYTES) {
      return { ok: false, error: `Plugin exceeds ${Math.round(MAX_PLUGIN_BYTES / 1024)} KB limit.` };
    }
    return {
      ok: true,
      code: buf.toString("utf8"),
      docFileName: String(directDoc.fileName || "").trim(),
      origin: `Document (${directDoc.fileName || "upload.js"})`
    };
  }

  const quotedDoc = frame.quoted?.kind === "documentMessage" ? getDocNode(frame.quoted.raw || frame.quoted) : null;
  if (quotedDoc) {
    if (!isAllowedJsDoc(quotedDoc)) {
      return { ok: false, error: `Unsupported file '${quotedDoc.fileName || "unknown"}'. Only .js documents are allowed.` };
    }
    const buf = await frame.download(frame.quoted);
    if (buf.length > MAX_PLUGIN_BYTES) {
      return { ok: false, error: `Plugin exceeds ${Math.round(MAX_PLUGIN_BYTES / 1024)} KB limit.` };
    }
    return {
      ok: true,
      code: buf.toString("utf8"),
      docFileName: String(quotedDoc.fileName || "").trim(),
      origin: `Document (${quotedDoc.fileName || "reply.js"})`
    };
  }

  const quotedText = String(frame.quoted?.text || "").trim();
  if (quotedText) {
    const code = stripCodeFence(quotedText);
    if (Buffer.byteLength(code, "utf8") > MAX_PLUGIN_BYTES) {
      return { ok: false, error: `Plugin exceeds ${Math.round(MAX_PLUGIN_BYTES / 1024)} KB limit.` };
    }
    return { ok: true, code, docFileName: "", origin: "Reply" };
  }

  const inline = String(inlineCode || "").trim();
  if (inline) {
    const code = stripCodeFence(inline);
    if (Buffer.byteLength(code, "utf8") > MAX_PLUGIN_BYTES) {
      return { ok: false, error: `Plugin exceeds ${Math.round(MAX_PLUGIN_BYTES / 1024)} KB limit.` };
    }
    return { ok: true, code, docFileName: "", origin: "Inline" };
  }

  return { ok: false, error: "Attach a .js document, reply to plugin code, or paste code on the next line." };
}

const yuzuken = async (frame) => {
  const loader = frame.runtime.loader;
  const { action, replace, purge, asText, args, inlineCode } = parsePluginCommand(frame);
  const arg = args[0] || "";
  const p = frame.prefix || ".";

  if (action === "list") {
    const all = loader.list();
    const lines = all.map((c) => {
      const off = loader.isDisabled(c.id);
      const rel = loader.getMeta(c.id)?.relPath || "";
      const tags = [];
      if (c.menu === false) tags.push("hidden");
      if (c.policy.locked) tags.push("locked");
      if (off) tags.push("off");
      const suffix = tags.length ? ` · ${tags.join(", ")}` : "";
      return `${off ? "○" : "●"} ${c.aliases[0]}  (${rel})${suffix}`;
    });
    return frame.reply(lines.join("\n"), { head: `Plugins (${all.length})` });
  }

  if (action === "find") {
    const hits = loader.find(args.join(" "));
    if (!hits.length) return frame.note("No matching plugins.");
    const lines = hits.map((c) => {
      const rel = loader.getMeta(c.id)?.relPath || "";
      return `${c.id} · ${c.aliases.join(", ")} (${rel})`;
    });
    return frame.reply(lines.join("\n"), { head: `Matches (${hits.length})` });
  }

  if (action === "info") {
    if (!arg) return frame.note("Usage: plugin info <id|alias|name|path>");
    const meta = loader.getMeta(arg);
    if (!meta) return frame.err(`Plugin '${arg}' not found.`);
    const { cmd, relPath } = meta;
    const statusParts = [loader.isDisabled(cmd.id) ? "Disabled" : "Enabled"];
    if (cmd.policy.locked) statusParts.push("Locked");
    if (cmd.policy.ownerOnly) statusParts.push("Owner");

    const rows = tone.pairs(
      [
        ["ID", cmd.id],
        ["Name", cmd.meta?.name || cmd.label],
        ["Path", `waza/${relPath}`],
        ["Group", tone.title(cmd.meta?.category || cmd.group)],
        ["Menu", cmd.menu ? "Visible" : "Hidden"],
        ["Aliases", cmd.aliases.map((a) => `${p}${a}`).join(", ")],
        ["Desc", cmd.meta?.desc || cmd.note],
        ["Status", statusParts.join(" · ")]
      ],
      9
    );
    return frame.reply(rows, { head: `Plugin · ${cmd.meta?.name || cmd.label}` });
  }

  if (action === "get") {
    if (!arg) return frame.note("Usage: plugin -g <id|alias|name|path> [-t]");
    const meta = loader.getMeta(arg);
    if (!meta) return frame.err(`Plugin '${arg}' not found.`);
    const buf = await fs.readFile(meta.filePath);
    const text = buf.toString("utf8");
    const fileName = path.basename(meta.filePath);
    const lines = text.split(/\r?\n/).length;

    if (asText) {
      if (text.length > 60000) {
        return frame.note("Plugin source is too large for text. Run without -t to download as .js.");
      }
      await frame.plain(text, { quoted: frame.rawMessage });
    } else {
      await frame.sendDoc(buf, {
        fileName,
        mimetype: "application/javascript",
        caption: `${meta.cmd.id} · waza/${meta.relPath}`
      });
    }

    return frame.reply(
      tone.pairs(
        [
          ["Plugin", `${meta.cmd.id} (${meta.cmd.meta?.name || meta.cmd.label})`],
          ["Path", `waza/${meta.relPath}`],
          ["Size", `${tone.bytes(buf.length)} · ${lines} lines`],
          ["Format", asText ? "Text" : `Document (${fileName})`]
        ],
        8
      ),
      { head: "Plugin Sent" }
    );
  }

  if (action === "add") {
    const src = await extractPluginSource(frame, inlineCode);
    if (!src.ok) return frame.note(src.error);

    const res = await loader.install(arg, src.code, {
      replace,
      docFileName: src.docFileName
    });
    if (!res.ok) return frame.err(res.error);

    const cmd = res.command;
    const pairs = [
      ["Status", res.replaced ? "Replaced" : "Installed"],
      ["Plugin", `${cmd.id} (${cmd.meta?.name || cmd.label})`],
      ["Path", `waza/${res.relPath}`],
      ["Group", tone.title(cmd.meta?.category || cmd.group)],
      ["Menu", cmd.menu ? "Visible" : "Hidden"],
      ["Cmd", cmd.aliases.map((a) => `${p}${a}`).join(", ")],
      ["Source", src.origin]
    ];
    if (res.prevRelPath && res.prevRelPath !== res.relPath) {
      pairs.splice(3, 0, ["Moved", `waza/${res.prevRelPath}`]);
    }
    return frame.reply(tone.pairs(pairs, 8), { head: res.replaced ? "Plugin Updated" : "Plugin Added" });
  }

  if (action === "del") {
    if (!arg) return frame.note("Usage: plugin del <id|alias|name|path> [-p]");
    const res = await loader.trash(arg, { purge });
    if (!res.ok) return frame.err(res.error);

    const pairs = [
      ["Status", res.purged ? "Deleted permanently" : "Moved to trash"],
      ["Plugin", res.id],
      ["Path", `waza/${res.relPath}`]
    ];
    if (!res.purged) {
      const idx = loader.trashList().findIndex((i) => i.trashName === res.trashName) + 1;
      pairs.push(["Restore", `plugin restore ${idx || 1}`]);
    }
    return frame.reply(tone.pairs(pairs, 8), { head: res.purged ? "Plugin Purged" : "Plugin Removed" });
  }

  if (action === "reload") {
    const target = arg || "all";
    const res = await loader.reload(target);
    if (target.toLowerCase() === "all") {
      return frame.ok(`Reloaded ${res.loaded}/${res.total} (${res.errors.length} errors).`);
    }
    if (!res.ok) return frame.err(res.error);
    return frame.ok(`Reloaded ${res.command.id}.`);
  }

  if (action === "enable" || action === "disable") {
    if (!arg) return frame.note(`Usage: plugin ${action} <id|alias|name|path>`);
    const res = await loader.setEnabled(arg, action === "enable");
    if (!res.ok) return frame.err(res.error);
    return frame.ok(`${res.command.id} is now ${res.enabled ? "enabled" : "disabled"}.`);
  }

  if (action === "trash") {
    const items = loader.trashList();
    if (!items.length) return frame.note("Plugin trash is empty.");
    return frame.reply(
      items.map((i, idx) => `${idx + 1}. ${i.id} (waza/${i.relPath})`).join("\n"),
      { head: `Trash (${items.length})` }
    );
  }

  if (action === "restore") {
    if (!arg) return frame.note("Usage: plugin restore <index|id>");
    const res = await loader.restore(arg);
    if (!res.ok) return frame.err(res.error);
    return frame.ok(`Restored ${res.entry.id} to waza/${res.entry.relPath}.`);
  }

  if (action === "empty") {
    const res = await loader.emptyTrash();
    return frame.ok(`Deleted ${res.removed} item(s) from plugin trash.`);
  }

  return frame.note("Unknown action. Run 'plugin -h'.");
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.cmdctl",
  name: "Plugin",
  cmd: ["plugin", "plugins", "pl", "cmd", "cmds", "mod"],
  desc: "Add, replace, delete, inspect, reload, and manage plugins",
  category: "root",
  usage: "plugin <add|-a|del|-d|get|-g|list|info|reload|enable|disable|trash|restore|empty> [name] [-r|-p|-t]",
  examples: [
    "plugin -a",
    "plugin -a dice",
    "plugin -a dice -r",
    "plugin -d dice",
    "plugin -g play",
    "plugin -g play -t",
    "plugin list",
    "plugin info play"
  ]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true };

export default yuzuken;
