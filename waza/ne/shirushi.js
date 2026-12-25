import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const store = frame.runtime.stores.prefixes;
  const isGlobal = frame.args.includes("--global") || !frame.isGroup;
  const parts = frame.args.filter((a) => a !== "--global");
  const sub = (parts[0] || "status").toLowerCase();
  const val = parts[1] || "";

  if (sub === "status") {
    const g = store.global();
    const o = store.owner();
    const r = frame.isGroup ? store.room(frame.jid) : null;
    const rows = [
      ["Owner", `${o.multi ? "Multi" : "Single"} · ${o.symbols.join(" ")}${o.noPrefix ? " · noprefix" : ""}`],
      ["Users", `${g.enabled ? "On" : "Off"} · ${frame.runtime.config.defaultPrefix} (default)`],
      ...(frame.isGroup
        ? [["Room", r ? `${r.enabled ? "On" : "Off"} · ${r.symbol || "inherit"}` : "Inherit"]]
        : [])
    ];
    return frame.reply(tone.pairs(rows, 8), { head: "Prefix" });
  }

  if (sub === "owner") {
    const op = val.toLowerCase();
    const arg = parts[2] || "";
    if (op === "on" || op === "off") {
      const res = await store.setOwnerMulti(op === "on");
      return frame.ok(`Owner multi-prefix ${res.multi ? "On" : "Off"}.`);
    }
    if (op === "noprefix" && (arg.toLowerCase() === "on" || arg.toLowerCase() === "off")) {
      const res = await store.setOwnerNoPrefix(arg.toLowerCase() === "on");
      return frame.ok(`Owner noprefix ${res.noPrefix ? "On" : "Off"}.`);
    }
    if (op === "add" && arg) {
      const res = await store.addOwnerSymbol(arg);
      return frame.ok(`Owner prefixes: ${res.symbols.join(" ")}`);
    }
    if ((op === "del" || op === "remove") && arg) {
      const res = await store.removeOwnerSymbol(arg);
      return frame.ok(`Owner prefixes: ${res.symbols.join(" ")}`);
    }
    const o = store.owner();
    return frame.reply(
      tone.pairs(
        [
          ["Multi", o.multi ? "On" : "Off"],
          ["NoPrefix", o.noPrefix ? "On" : "Off"],
          ["Symbols", o.symbols.join(" ")]
        ],
        9
      ),
      { head: "Owner Prefix" }
    );
  }

  if (sub === "list") {
    const list = store.overrides();
    const footer = list.length
      ? list.map((r) => `${r.jid} · ${r.enabled ? "On" : "Off"} · ${r.symbol || "inherit"}`).join("\n")
      : "No room overrides.";
    return frame.reply(footer, { head: "Prefix Overrides" });
  }

  if (sub === "on" || sub === "off") {
    const flag = sub === "on";
    if (isGlobal) {
      await store.setGlobalEnabled(flag);
      return frame.ok(`Global prefix ${flag ? "On" : "Off"}.`);
    }
    await store.setRoom(frame.jid, { enabled: flag });
    return frame.ok(`Room prefix ${flag ? "On" : "Off"}.`);
  }

  if (sub === "add" && val) {
    const res = await store.addGlobal(val);
    return frame.ok(`Global prefixes: ${res.symbols.join(" ")}`);
  }

  if ((sub === "del" || sub === "remove") && val) {
    const res = await store.removeGlobal(val);
    return frame.ok(`Global prefixes: ${res.symbols.join(" ")}`);
  }

  if (sub === "set" && val) {
    if (frame.isGroup && !frame.args.includes("--global")) {
      await store.setRoom(frame.jid, { enabled: true, symbol: val });
      return frame.ok(`Room prefix set to '${val}'.`);
    }
    const res = await store.addGlobal(val);
    return frame.ok(`Global prefixes: ${res.symbols.join(" ")}`);
  }

  if (sub === "reset" && frame.isGroup) {
    await store.resetRoom(frame.jid);
    return frame.ok("Room prefix reset to global.");
  }

  return frame.note("Unknown action. Run 'prefix -h'.");
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.prefix",
  name: "Prefix",
  cmd: ["prefix"],
  desc: "Owner uses multi-prefix & bypass prefix; other users require default prefix",
  category: "owner",
  usage: "prefix <status|owner on|off|owner noprefix on|off|owner add|del <sym>|on|off|set <sym>|reset|list> [--global]",
  examples: ["prefix status", "prefix owner add @", "prefix owner noprefix on", "prefix set !"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true };

export default yuzuken;
