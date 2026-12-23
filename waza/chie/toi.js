import { tone } from "#hyomen/hibiki.js";

const yuzuken = async (frame) => {
  const uid = frame.digits || frame.sender;
  const sub = (frame.args[0] || "").toLowerCase();
  const llm = frame.runtime.adapters.llm;

  if (!frame.argText) {
    const footer = tone.pairs(
      [
        ["Provider", llm.provider ? tone.title(llm.provider) : "Unset"],
        ["Ask", `${frame.prefix}ask <prompt>`],
        ["Reset", `${frame.prefix}ask reset`],
        ["Export", `${frame.prefix}ask export`],
        ["Import", `Reply JSON + ${frame.prefix}ask import`]
      ],
      9
    );
    return frame.reply(footer, { head: "AI" });
  }

  if (sub === "reset") {
    await llm.clear(uid);
    return frame.ok("Session cleared.");
  }

  if (sub === "export") {
    const data = llm.exportData(uid);
    return frame.sendDoc(Buffer.from(JSON.stringify(data, null, 2), "utf8"), {
      fileName: `yuzuken-ai-${uid}.json`,
      mimetype: "application/json",
      caption: `Exported ${data.messages.length} messages.`
    });
  }

  if (sub === "import") {
    if (!frame.quoted || frame.quoted.kind !== "documentMessage") {
      return frame.note(`Reply to an exported JSON file with ${frame.prefix}ask import.`);
    }
    const raw = await frame.download(frame.quoted);
    const count = await llm.importData(uid, JSON.parse(raw.toString("utf8")));
    return frame.ok(`Imported ${count} messages.`);
  }

  await frame.react("⏳");
  try {
    const { provider, reply } = await llm.ask(uid, frame.argText);
    await frame.reply(tone.cleanMd(reply), { head: tone.title(provider) });
    await frame.react("✅");
  } catch (err) {
    await frame.react("❌");
    throw err;
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "intel.ask",
  name: "Ask",
  cmd: ["ai", "ask", "chat"],
  desc: "Multi-turn AI via Gemini or OpenAI-compatible API",
  category: "intel",
  usage: "{p}ask <prompt | reset | export | import>",
  examples: ["{p}ask explain closures briefly", "{p}ask reset", "{p}ask export"]
};
yuzuken.policy = { cooldownMs: 2500 };

export default yuzuken;
