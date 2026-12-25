import { tone } from "#hyomen/hibiki.js";

const SCOPE_ALIASES = {
  "": "code",
  code: "code",
  sc: "code",
  src: "code",
  db: "db",
  data: "db",
  full: "full",
  all: "full",
  auth: "auth",
  session: "auth"
};

const SCOPE_NOTES = {
  code: "Source code (excludes .env, kiroku/, node_modules/)",
  db: "Database & settings (excludes auth & .env)",
  full: "Source + database (excludes auth & .env)",
  auth: "WhatsApp auth session (private only)"
};

const yuzuken = async (frame) => {
  const backup = frame.runtime.adapters.backup;
  const sub = (frame.args[0] || "").toLowerCase();
  const arg = frame.args[1] || "";

  if (sub === "list" || sub === "ls") {
    const items = await backup.list();
    if (!items.length) return frame.note("No saved backups.");
    const lines = items.map((item, idx) => `${idx + 1}. ${item.name} · ${tone.bytes(item.size)}`);
    return frame.reply(lines.join("\n"), { head: `Backups (${items.length})` });
  }

  if (sub === "get" || sub === "send") {
    if (!arg) return frame.note("Usage: backup get <index|name>");
    const item = await backup.read(arg);
    if (!item) return frame.note(`Backup '${arg}' not found.`);
    if (item.name.includes("-auth-") && frame.isGroup) {
      return frame.note("Auth backup is only allowed in private chat.");
    }
    const caption = [
      "Backup · Snapshot",
      tone.pairs(
        [
          ["File", item.name],
          ["Size", tone.bytes(item.size)]
        ],
        6
      )
    ].join("\n");
    await frame.react("⏳");
    await frame.sendDoc(item.buffer, {
      fileName: item.name,
      mimetype: "application/zip",
      caption
    });
    await frame.react("✅");
    return;
  }

  if (sub === "clean" || sub === "clear") {
    const res = await backup.clean();
    return frame.ok(`Removed ${res.removed} backup archive(s).`);
  }

  const scope = SCOPE_ALIASES[sub];
  if (!scope) {
    return frame.note("Unknown action. Run 'backup -h'.");
  }

  if (scope === "auth" && frame.isGroup) {
    return frame.note("Auth backup is only allowed in private chat.");
  }

  await frame.react("⏳");
  try {
    const res = await backup.create(scope);
    const caption = [
      `Backup · ${tone.title(res.scope)}`,
      tone.pairs(
        [
          ["Files", String(res.files)],
          ["Size", tone.bytes(res.size)]
        ],
        6
      ),
      "",
      SCOPE_NOTES[res.scope] || ""
    ]
      .join("\n")
      .trim();

    await frame.sendDoc(res.buffer, {
      fileName: res.fileName,
      mimetype: "application/zip",
      caption
    });
    await frame.react("✅");
  } catch (err) {
    await frame.react("❌");
    throw err;
  }
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.backup",
  name: "Backup",
  cmd: ["backup", "bk", "zip"],
  desc: "Create and send zip backups of source, database, or session",
  category: "owner",
  usage: "{p}backup [code | db | full | auth | list | get <n|name> | clean]",
  examples: ["{p}backup", "{p}backup full", "{p}backup db", "{p}backup list"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true, cooldownMs: 0 };

export default yuzuken;
