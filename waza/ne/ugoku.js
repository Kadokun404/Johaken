import { tone } from "#hyomen/hibiki.js";
import {
  isRelayOrSendJson,
  relayAnyMessage,
  reviveRelayPayload
} from "#tsushin/chukei.js";
import { EVAL_HANDLED, evalContext, formatValue, runAsyncEval, sendOutput } from "#waza/ne/taikaku.js";

const JID_RE = /^[^@\s]+@(?:s\.whatsapp\.net|g\.us|lid|newsletter)$/;

function parseLeadingFlag(argText) {
  let force = null;
  let rest = String(argText || "").trim();
  const match = rest.match(/^(-j|--json|-e|--eval)(?:\s+([\s\S]*))?$/i);
  if (match) {
    const flag = match[1].toLowerCase();
    force = flag === "-j" || flag === "--json" ? "json" : "eval";
    rest = (match[2] || "").trim();
  }
  return { force, rest };
}

function stripEvalPrefix(code) {
  const s = String(code || "").trim();
  if (/^!!\s*/.test(s)) return s.replace(/^!!\s*/, "").trim();
  if (/^!\s+/.test(s)) return s.replace(/^!\s+/, "").trim();
  return s;
}

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const { force, rest } = parseLeadingFlag(frame.argText);
  const targetOnly = JID_RE.test(rest) ? rest : null;

  let rawText = "";
  let fileName = "";
  let mimetype = "";
  let targetJid = null;

  const doc = frame.pickMedia(["documentMessage"]);
  if (doc) {
    const buf = await frame.download(doc.target);
    if (!Buffer.isBuffer(buf) || !buf.length) {
      return frame.err("Downloaded file is empty.");
    }
    rawText = buf.toString("utf8");
    fileName = String(doc.node?.fileName || "").toLowerCase();
    mimetype = String(doc.node?.mimetype || "").toLowerCase();
    if (targetOnly) targetJid = targetOnly;
  } else if (frame.quoted?.text && (!rest || targetOnly)) {
    rawText = frame.quoted.text;
    if (targetOnly) targetJid = targetOnly;
  } else if (rest) {
    rawText = rest;
  }

  if (!rawText.trim()) {
    return frame.note(`Reply to a .json/.js file or code message, or pass code inline. Usage: ${p}run -h`);
  }

  const clean = tone.stripFence(rawText).trim();
  const isJsonHint = fileName.endsWith(".json") || mimetype.includes("json");
  let parsedJson = null;
  let validJson = false;

  if (force !== "eval" && (force === "json" || isJsonHint || clean.startsWith("{"))) {
    try {
      parsedJson = JSON.parse(clean);
      validJson = true;
    } catch (err) {
      if (force === "json" || isJsonHint) {
        return frame.err(`Invalid JSON: ${err.message}`);
      }
    }
  }

  const runAsJson =
    force === "json" ||
    (force !== "eval" && validJson && (isJsonHint || isRelayOrSendJson(parsedJson)));

  if (runAsJson) {
    const dest = targetJid || frame.jid;
    const payload = reviveRelayPayload(parsedJson, { targetJid: dest });
    await relayAnyMessage(frame.sock, dest, payload, { quoted: null });
    if (dest !== frame.jid) {
      return frame.ok(`Relayed ${payload.mode === "relay" ? payload.kind : "message"} to ${dest}`);
    }
    return;
  }

  const code = stripEvalPrefix(clean);
  if (!code) return frame.note("Provide JavaScript code or a JSON payload.");

  try {
    const result = await runAsyncEval(code, evalContext(frame));
    if (result === EVAL_HANDLED) return;
    return sendOutput(frame, formatValue(result));
  } catch (err) {
    return sendOutput(frame, err?.stack || String(err));
  }
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.run",
  name: "Run",
  cmd: ["run"],
  category: "owner",
  desc: "Run JSON relay payloads or JS/eval code from a reply, file, or inline input",
  usage: "{p}run [-j | -e] [code | json | jid]",
  guide: [
    ["{p}run (reply .json file or JSON text)", "Relay a Baileys message JSON (e.g. from {p}gc -f / -t)"],
    ["{p}run (reply JS text or .js file)", "Evaluate JavaScript just like ! / !! (e.g. reply 'sock.query' with run)"],
    ["{p}run <code>", "Evaluate inline JS or relay inline JSON"],
    ["{p}run -j / -e", "Force JSON relay mode (-j) or JS eval mode (-e)"]
  ],
  examples: ["{p}run", "{p}run 1 + 1", "{p}run -j", "{p}run -e"],
  tip: "Reply to any code snippet (like sock.query) or .json/.js file and type run (no prefix needed for owner)."
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true, cooldownMs: 0 };

export default yuzuken;
