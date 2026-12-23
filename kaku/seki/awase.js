function tokenize(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!m) return { head: "", argText: "", args: [] };
  const argText = (m[2] || "").trim();
  return { head: m[1].toLowerCase(), argText, args: argText ? argText.split(/\s+/) : [] };
}

export async function matcherGuard(frame, next) {
  const input = (frame.action?.id || frame.text || "").trim();
  if (!input) {
    if (!frame.isGroup && frame.isOwner) {
      frame.runtime.log.info(`dm ignored (empty) · ${frame.digits || frame.jid} · kind=${frame.kind}`);
    }
    return;
  }

  const { stores, loader, config } = frame.runtime;

  if (frame.isOwner) {
    const sysCmd = loader.get("root.sys");
    if (sysCmd) {
      if (input.startsWith("!!")) {
        const argText = input.slice(2).trim();
        frame.prefix = "";
        frame.alias = "!!";
        frame.argText = argText;
        frame.args = argText ? argText.split(/\s+/) : [];
        frame.cmd = sysCmd;
        await next();
        return;
      }
      if (input.startsWith("$")) {
        const argText = input.slice(1).trim();
        frame.prefix = "";
        frame.alias = "$";
        frame.argText = argText;
        frame.args = argText ? argText.split(/\s+/) : [];
        frame.cmd = sysCmd;
        await next();
        return;
      }
      if (input.startsWith("!")) {
        const afterBang = input.slice(1);
        const trimmed = afterBang.trim();
        const firstToken = tokenize(trimmed).head;
        if (!afterBang || /^\s/.test(afterBang) || !loader.resolve(firstToken)) {
          frame.prefix = "";
          frame.alias = "!";
          frame.argText = trimmed;
          frame.args = trimmed ? trimmed.split(/\s+/) : [];
          frame.cmd = sysCmd;
          await next();
          return;
        }
      }
    }
  }

  const cfg = stores.prefixes.resolveFor(frame.jid, { isOwner: frame.isOwner });
  const symbols = [...cfg.symbols].sort((a, b) => b.length - a.length);

  let matched = "";
  let body = input;

  for (const sym of symbols) {
    if (sym && input.startsWith(sym)) {
      matched = sym;
      body = input.slice(sym.length).trim();
      break;
    }
  }

  if (!body) {
    if (!frame.isGroup && frame.isOwner) {
      frame.runtime.log.info(`dm no-match · ${frame.digits || frame.jid} · "${input.slice(0, 40)}"`);
    }
    return;
  }
  const { head, argText, args } = tokenize(body);
  if (!head) return;

  const cmd = loader.resolve(head);
  const isSysShortcut = head === "$" || head === "!" || head === "!!";
  if (!cmd || isSysShortcut || (cfg.enabled && !matched && !cmd.policy.bypassPrefix)) {
    if (!frame.isGroup && frame.isOwner) {
      frame.runtime.log.info(`dm no-match · ${frame.digits || frame.jid} · "${input.slice(0, 40)}"`);
    }
    return;
  }

  frame.prefix = matched || (cfg.custom ? symbols[0] : config.defaultPrefix) || symbols[0];
  frame.alias = head;
  frame.args = args;
  frame.argText = argText;
  frame.cmd = cmd;

  await next();
}
