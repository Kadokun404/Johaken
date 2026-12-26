import {
  extractQuotedMessage,
  relayAnyMessage,
  reviveRelayPayload,
  serializeCodeExport
} from "#tsushin/chukei.js";
import { sendOutput } from "#waza/ne/taikaku.js";

const JID_RE = /^[^@\s]+@(?:s\.whatsapp\.net|g\.us|lid|newsletter)$/;

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  if (!frame.quoted) {
    return frame.note(`Reply to a message first. Usage: ${p}gc -r | -f | -t | -h`);
  }

  let mode = "text";
  let targetJid = null;
  for (const raw of frame.args) {
    const arg = String(raw || "").trim();
    const low = arg.toLowerCase();
    if (low === "-r" || low === "--resend" || low === "resend") {
      mode = "resend";
    } else if (low === "-f" || low === "--file" || low === "file") {
      mode = "file";
    } else if (low === "-t" || low === "--text" || low === "text") {
      mode = "text";
    } else if (JID_RE.test(arg)) {
      targetJid = arg;
    }
  }

  const extracted = extractQuotedMessage(frame);
  const exported = serializeCodeExport(extracted);

  if (mode === "resend") {
    const dest = targetJid || frame.jid;
    const payload = reviveRelayPayload(exported, { targetJid: dest });
    await relayAnyMessage(frame.sock, dest, payload);
    if (dest !== frame.jid) {
      return frame.ok(`Relayed ${extracted.kind} to ${dest}`);
    }
    return;
  }

  const json = JSON.stringify(exported, null, 2);
  if (mode === "file") {
    const safeKind = String(extracted.kind || "msg").replace(/[^a-zA-Z0-9_-]/g, "");
    const shortId = String(extracted.key?.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, "").slice(-8);
    return frame.sendDoc(Buffer.from(json, "utf8"), {
      fileName: `${safeKind}-${shortId}.json`,
      mimetype: "application/json",
      caption: `GetCode · ${extracted.kind} (${extracted.source})\nReply this file with ${p}run to relay.`
    });
  }

  return sendOutput(frame, json);
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.code",
  name: "GetCode",
  cmd: ["gc", "getcode"],
  desc: "Inspect, export (.json / text), or relay-resend any replied message",
  category: "owner",
  usage: "{p}gc [-r [jid] | -f | -t | -h]",
  guide: [
    ["{p}gc -r [jid]", "Resend (relay) the replied message in any type as-is"],
    ["{p}gc -f", "Export replied message as a .json file ready for {p}run"],
    ["{p}gc -t", "Show replied message as raw JSON text (default when replying)"],
    ["{p}gc -h", "Show this help manual"]
  ],
  examples: ["{p}gc -r", "{p}gc -f", "{p}gc -t", "{p}gc -h"],
  tip: "Reply to any message (interactive, button, order, media, bot forwarded, poll, text). Uses makeInMemoryStore for full lossless capture."
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, locked: true, cooldownMs: 0 };

export default yuzuken;
