import { exec } from "node:child_process";
import util from "node:util";

const MAX_OUTPUT = 3500;

function formatValue(val) {
  return typeof val === "string" ? val : util.inspect(val, { depth: 3, maxArrayLength: 30 });
}

function formatBlock(text) {
  return `\`\`\`\n${String(text || "(no output)").slice(0, MAX_OUTPUT)}\n\`\`\``;
}

function evalContext(frame) {
  return {
    frame,
    m: frame,
    jid: frame.jid,
    runtime: frame.runtime,
    sock: frame.sock,
    stores: frame.runtime.stores,
    config: frame.runtime.config,
    loader: frame.runtime.loader
  };
}

function runShell(command, cwd) {
  return new Promise((resolve) => {
    exec(
      command,
      {
        cwd,
        timeout: 60_000,
        maxBuffer: 2 * 1024 * 1024,
        shell: "/bin/bash"
      },
      (err, stdout, stderr) => {
        const out = String(stdout || "").trim();
        const errOut = String(stderr || "").trim();
        const code = typeof err?.code === "number" ? err.code : err ? 1 : 0;
        const parts = [];
        if (out) parts.push(out);
        if (errOut) parts.push(errOut);
        if (err && !parts.length) parts.push(err.message);
        if (code !== 0) parts.push(`[exit ${code}]`);
        resolve(parts.join("\n\n") || "(no output)");
      }
    );
  });
}

function runSyncEval(code, ctx) {
  const names = Object.keys(ctx);
  const values = Object.values(ctx);
  let fn;
  try {
    fn = new Function(...names, `return (${code});`);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    fn = new Function(...names, code);
  }
  return fn(...values);
}

async function runAsyncEval(code, ctx) {
  const names = Object.keys(ctx);
  const values = Object.values(ctx);
  let fn;
  if (/\breturn\b/.test(code)) {
    fn = new Function(...names, `return (async () => {\n${code}\n})();`);
  } else {
    try {
      fn = new Function(...names, `return (async () => { return (${code}); })();`);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      fn = new Function(...names, `return (async () => {\n${code}\n})();`);
    }
  }
  return await fn(...values);
}

const yuzuken = async (frame) => {
  if (frame.alias === "restart") {
    await frame.runtime.stores.rebootMark.mark(frame.jid);
    await frame.reply(`Restarting ${frame.runtime.config.botName}...`, { head: "System" });
    setTimeout(() => process.exit(0), 600).unref();
    return;
  }

  const code = frame.argText;

  if (frame.alias === "$") {
    if (!code) return frame.note("Provide a shell command.");
    const output = await runShell(code, frame.runtime.dirs.root);
    return frame.plain(formatBlock(output));
  }

  if (!code) return frame.note("Provide a JavaScript expression.");

  try {
    const ctx = evalContext(frame);
    const result =
      frame.alias === "!" ? runSyncEval(code, ctx) : await runAsyncEval(code, ctx);
    return frame.plain(formatBlock(formatValue(result)));
  } catch (err) {
    return frame.plain(formatBlock(err?.stack || String(err)));
  }
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.sys",
  name: "Sys",
  cmd: ["eval", "restart", "$", "!", "!!"],
  desc: "Owner shell exec, sync/async eval, and restart",
  category: "root",
  usage: "$ <shell> · ! <js> · !! <async js> · eval <js> · restart",
  examples: ["$ ls -la", "! 1 + 1", "!! await Promise.resolve(42)", "restart"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, hidden: true, locked: true, cooldownMs: 0 };

export default yuzuken;
