import { exec } from "node:child_process";
import util from "node:util";
import { proto } from "baileys";
import { NATIVE_FLOW_NODES, quoteInfo } from "#hyomen/todoke.js";
import apk from "../../scrape/apkpure.js";

globalThis.apk = apk;

const WA_CHUNK_SIZE = 60_000;

export function formatValue(val) {
  return typeof val === "string"
    ? val
    : util.inspect(val, { depth: null, maxArrayLength: null, maxStringLength: null });
}

export async function sendOutput(frame, text) {
  const body = String(text || "(no output)");
  if (body.length <= WA_CHUNK_SIZE) {
    return frame.plain(body);
  }
  let last;
  for (let i = 0; i < body.length; i += WA_CHUNK_SIZE) {
    const part = body.slice(i, i + WA_CHUNK_SIZE);
    last = await frame.plain(part, i === 0 ? {} : { quoted: false });
  }
  return last;
}

export function evalContext(frame) {
  return {
    frame,
    m: frame,
    jid: frame.jid,
    runtime: frame.runtime,
    sock: frame.sock,
    store: frame.runtime.store,
    stores: frame.runtime.stores,
    adapters: frame.runtime.adapters,
    config: frame.runtime.config,
    loader: frame.runtime.loader,
    apk,
    gc: (opts) => frame.runtime.gc(opts),
    collectGarbage: (opts) => frame.runtime.gc(opts),
    proto,
    NATIVE_FLOW_NODES,
    quoteInfo
  };
}

function runShell(command, cwd) {
  return new Promise((resolve) => {
    exec(
      command,
      {
        cwd,
        timeout: 60_000,
        maxBuffer: Infinity,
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

export function runSyncEval(code, ctx) {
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

export async function runAsyncEval(code, ctx) {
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
  const code = frame.argText;

  if (frame.alias === "$") {
    if (!code) return frame.note("Provide a shell command.");
    const output = await runShell(code, frame.runtime.dirs.root);
    return sendOutput(frame, output);
  }

  if (!code) return frame.note("Provide a JavaScript expression.");

  try {
    const ctx = evalContext(frame);
    const raw =
      frame.alias === "!" ? runSyncEval(code, ctx) : await runAsyncEval(code, ctx);
    const result = raw && typeof raw.then === "function" ? await raw : raw;
    return sendOutput(frame, formatValue(result));
  } catch (err) {
    return sendOutput(frame, err?.stack || String(err));
  }
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.sys",
  name: "Sys",
  cmd: ["eval", "$", "!", "!!"],
  desc: "Owner shell exec and sync/async eval",
  category: "owner",
  usage: "$ <shell> · ! <js> · !! <async js> · eval <js>",
  examples: ["$ ls -la", "! 1 + 1", "!! await Promise.resolve(42)"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, hidden: true, locked: true, cooldownMs: 0 };

export default yuzuken;
