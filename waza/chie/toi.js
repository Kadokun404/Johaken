import path from "node:path";
import { buildRichAiPayload, formatWaMarkdown } from "#hashi/chie.js";
import { synthesizeVoiceNote } from "#hashi/koe.js";
import { tone } from "#hyomen/hibiki.js";

function cleanName(raw) {
  return String(raw || "")
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

const yuzuken = async (frame) => {
  const uid = frame.digits || frame.sender;
  const llm = frame.runtime.adapters.llm;
  const p = frame.prefix || ".";
  const alias = frame.alias || "g";
  const rawArg = String(frame.argText || "").trim();
  const first = (frame.args[0] || "").toLowerCase();
  const rest = frame.args.slice(1);

  if (first === "reset" || first === "clear") {
    const had = await llm.clear(uid);
    return had
      ? frame.ok("Session cleared. Starting a fresh conversation.")
      : frame.note("No active session.");
  }

  if (first === "-e" || first === "export") {
    const safeName = cleanName(rest.join("-")) || `yuzuken-${Date.now()}`;
    const exported = llm.exportSession(uid, safeName);
    if (!exported) {
      return frame.note(`No active session to export. Ask first: ${p}${alias} <prompt>`);
    }

    const fileName = `${safeName}-session.json`;
    const sent = await frame.sendDoc(Buffer.from(JSON.stringify(exported, null, 2), "utf8"), {
      fileName,
      mimetype: "application/json",
      caption: `AI Session · ${safeName}`
    });

    const info = tone.pairs(
      [
        ["Name", safeName],
        ["File", fileName],
        ["Import", `Reply with ${p}${alias} -r`]
      ],
      7
    );
    return frame.plain(`Session Exported\n\n${info}`, { quoted: sent || frame.rawMessage });
  }

  if (first === "-r" || first === "import") {
    if (!frame.quoted || frame.quoted.kind !== "documentMessage") {
      return frame.note(`Reply to an exported session JSON file with ${p}${alias} -r.`);
    }
    let parsed;
    try {
      const buf = await frame.download(frame.quoted);
      if (!buf || !buf.length) throw new Error("Empty downloaded file.");
      parsed = JSON.parse(buf.toString("utf8"));
    } catch (err) {
      return frame.err(`Could not read session file: ${err.message}`);
    }

    const res = await llm.importSession(uid, parsed);
    const rows =
      res.kind === "session"
        ? [
            ["Type", "Gemini Web Session"],
            ["Name", res.name],
            ["Next", `${p}${alias} <prompt>`]
          ]
        : [
            ["Type", "Message History"],
            ["Count", `${res.count} messages`],
            ["Next", `${p}${alias} <prompt>`]
          ];
    return frame.reply(tone.pairs(rows, 6), { head: "Session Imported" });
  }

  if (first === "vn" || first === "vnshy") {
    let query = rest.join(" ").trim() || String(frame.quoted?.text || "").trim();
    const slug = "anime-girl-shy";
    query = query.replace(/^(?:--?(?:tsundere|shy))\s+/i, "").trim();

    if (!query) {
      const usage = tone.pairs(
        [
          ["Voice", `${p}${alias} vn <prompt>`],
          ["Reply", `Reply text + ${p}${alias} vn`]
        ],
        7
      );
      return frame.reply(usage, { head: "AI Voice Note" });
    }

    await frame.react("🎙️");
    try {
      const { reply } = await llm.ask(uid, query);
      await frame.plain(formatWaMarkdown(reply));

      const cacheDir = path.join(frame.runtime.dirs.cache, "koe");
      const opus = await synthesizeVoiceNote(reply, { slug, cacheDir });
      await frame.sendAudio(opus, {
        mimetype: "audio/ogg; codecs=opus",
        ptt: true
      });
      await frame.react("✨");
    } catch (err) {
      await frame.react("❌");
      return frame.err(`Voice note failed: ${err.message}`);
    }
    return;
  }

  let rich = false;
  let body = rawArg;
  if (first === "--rich" || first === "-rich") {
    rich = true;
    body = rawArg.replace(/^--?rich\b\s*/i, "").trim();
  }

  const prompt = body || String(frame.quoted?.text || "").trim();
  if (!prompt) {
    const providerLabel =
      llm.provider === "gemini-web" ? "Gemini Web" : tone.title(llm.provider || "Unset");
    const active = llm.hasSession(uid) ? "Active" : "None";
    const footer = tone.pairs(
      [
        ["Provider", providerLabel],
        ["Session", active],
        ["Ask", `${p}${alias} <prompt>`],
        ["Voice", `${p}${alias} vn <prompt>`],
        ["Rich", `${p}${alias} --rich <prompt>`],
        ["Export", `${p}${alias} -e [name]`],
        ["Import", `Reply JSON + ${p}${alias} -r`],
        ["Reset", `${p}${alias} reset`]
      ],
      9
    );
    return frame.reply(footer, { head: "Gemini AI" });
  }

  await frame.react("⏳");
  const started = Date.now();
  try {
    const { reply } = await llm.ask(uid, prompt);
    const formatted = formatWaMarkdown(reply);
    const elapsedSec = Math.max(1, Math.round((Date.now() - started) / 1000));

    if (rich && typeof frame.sock?.relayMessage === "function") {
      try {
        await frame.sock.relayMessage(
          frame.jid,
          buildRichAiPayload({ prompt, response: reply, elapsedSec }),
          { quoted: frame.rawMessage }
        );
      } catch {
        await frame.plain(formatted);
      }
    } else {
      await frame.plain(formatted);
    }
    await frame.react("✅");
  } catch (err) {
    await frame.react("❌");
    return frame.err(`${err.message}\nTry again or run '${p}${alias} reset'.`);
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "intel.ask",
  name: "Ask",
  cmd: ["ai", "ask", "chat", "g", "gemini"],
  desc: "Multi-turn Gemini AI with voice note, session export/import, and rich view",
  category: "intel",
  usage: "{p}g <prompt | vn <prompt> | --rich <prompt> | -e [name] | -r | reset>",
  guide: [
    ["{p}g <question>", "Ask Gemini with multi-turn session memory"],
    ["{p}g vn <question>", "Reply with text plus an anime voice note"],
    ["{p}g --rich <question>", "Send answer using rich thoughts layout"],
    ["{p}g -e [name]", "Export your current session as a JSON file"],
    ["{p}g -r", "Reply to an exported session JSON file to import it"],
    ["{p}g reset", "Clear your session and start fresh"]
  ],
  examples: [
    "{p}g explain closures briefly",
    "{p}g vn hello there",
    "{p}g -e work",
    "{p}g reset"
  ],
  tip: "You can also reply to a text message with {p}g or {p}g vn."
};
yuzuken.policy = { cooldownMs: 2500 };

export default yuzuken;
