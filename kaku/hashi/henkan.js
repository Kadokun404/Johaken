import { tone } from "#hyomen/hibiki.js";

const SYSTEM_PROMPT = [
  "You are a senior JavaScript engineer converting foreign WhatsApp Baileys plugins into Yuzuken's native Node.js 22+ ESM plugin format.",
  "Return ONLY one complete valid ```js ... ``` code block with zero commentary outside the code fence."
].join(" ");

const FENCE_RE = /```(?:js|javascript|mjs|ecmascript)?\s*\r?\n([\s\S]*?)```/gi;

export function extractJsCode(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";

  let longest = "";
  for (const match of text.matchAll(FENCE_RE)) {
    const body = String(match[1] || "").trim();
    if (body.length > longest.length) {
      longest = body;
    }
  }
  if (longest) return longest;
  return tone.stripFence(text).trim();
}

export function buildAdaptPrompt({
  source,
  error = "",
  nameHint = "",
  docFileName = "",
  existingAliases = [],
  replace = false,
  previousAttempt = ""
}) {
  const lines = [
    "Convert the WhatsApp bot plugin below so it runs natively inside Yuzuken (Node.js 22+ ESM, \"type\": \"module\").",
    "",
    "STRICT YUZUKEN RULES:",
    "1. ESM only (`import` / `export default`). Never use `require()` or `module.exports`.",
    "2. Use native global `fetch()` instead of `axios`, `node-fetch`, or `got`.",
    "3. Allowed external packages ONLY: `baileys`, `sharp`, `node-webpmux`, `file-type`, `yt-search`, `qrcode-terminal`, `pino`, `dotenv`, plus `node:*` built-ins.",
    "4. NEVER import foreign local or alias paths (such as `../helper/*`, `#helper/*`, `../../lib/*`, `./utils/*`). Inline small helpers or replace them with Yuzuken's built-in modules below.",
    "5. Available Yuzuken subpath imports:",
    "   - `#hyomen/hibiki.js`: `tone` (`title`, `pairs`, `bytes`, `uptime`, `bar`, `stamp`, `stripFence`)",
    "   - `#hyomen/todoke.js`: `NATIVE_FLOW_NODES`, `quoteInfo`, `sendSurface`",
    "   - `#hyomen/fuda.js`: `SheetBuilder`",
    "   - `#tsushin/kaidoku.js`: `formatMention`, `jidUser`, `phoneDigits`, `resolveGroupMentionJid`, `unwrapMessage`",
    "   - `#hashi/harigami.js`: `loadSharp`, `toSticker`, `toPng`",
    "   - `#hashi/oto.js`: `toOpus`, `toMp3`, `voicePayload`, `waveform`",
    "   - `#hashi/eizo.js`: `parseYoutubeId`, `scrapeYtAudio`",
    "   - `#hashi/chie.js`: `askGeminiWeb`, `formatWaMarkdown`, `buildRichAiPayload`",
    "   - `#hashi/koe.js`: `synthesizeVoiceNote`, `cleanTextForTts`",
    "6. Foreign interactive/button helpers (e.g. `interactive-message.js`, `sendInteractiveMessage`, custom button wrappers) MUST be replaced using `frame.sheet()` or direct `frame.sock.relayMessage(frame.jid, { interactiveMessage, messageContextInfo: { messageSecret: crypto.randomBytes(32) } }, { additionalNodes: NATIVE_FLOW_NODES })`.",
    "   `frame.sheet()` methods: `.title(str|mediaObj)`, `.body(str)`, `.footer(str)`, `.replyButton(label, id)`, `.urlButton(label, url)`, `.callButton(label, phone)`, `.copyButton(label, code)`, `.select(title, sections)`, `.send(fallback)`.",
    "7. Exact handler signature: `const yuzuken = async (frame) => { ... };`",
    "   Useful `frame` properties/methods:",
    "   - `jid`, `isGroup`, `sender`, `senderLid`, `senderPn`, `digits`, `pushName`, `isOwner`, `isAdmin`, `isBotAdmin`, `roomMeta`, `key`, `message`, `rawMessage`, `sock`, `runtime`, `prefix`, `alias`, `args`, `argText`, `text`, `kind`, `quoted`",
    "   - `pickMedia(kinds)` -> `{ kind, node, target, isQuoted } | null`",
    "   - `download(target)` -> `Promise<Buffer>`",
    "   - `reply(footer, opts)`, `ok(text)`, `err(text)`, `note(text)`, `plain(textOrPayload, opts)`",
    "   - `react(emoji)`, `edit(key, text)`, `drop(key)`",
    "   - `sendImage(buf, caption, opts)`, `sendVideo(buf, caption, opts)`, `sendAudio(buf, opts)`, `sendSticker(buf, opts)`, `sendDoc(buf, { fileName, mimetype, caption })`, `sheet()`",
    "8. Exact export metadata format:",
    "   ```js",
    "   yuzuken.menu = true; // false for owner/root/hidden utility commands",
    "   yuzuken.meta = {",
    "     name: \"ShortTitle\",",
    "     cmd: [\"primaryalias\"],",
    "     desc: \"Concise English description\",",
    "     category: \"main\", // one of: main, ai, downloader, media, tools, group, owner, fun",
    "     usage: \"{p}primaryalias\",",
    "     guide: [[\"{p}primaryalias\", \"Explain what this command does\"]],",
    "     examples: [\"{p}primaryalias\"]",
    "   };",
    "   // Optional: yuzuken.policy = { ownerOnly: false, groupOnly: false, adminOnly: false, botAdminOnly: false, cooldownMs: 1500 };",
    "   export default yuzuken;",
    "   ```",
    "9. Minimalist English UI copy only. Remove foreign bot branding or custom reply methods (e.g. `arashirep`, `Angelina`, `Arashi`). Use valid emoji for `frame.react()`. Do NOT put markdown `*bold*` or backticks inside `frame.reply()` footers.",
    "10. Preserve the plugin's actual feature behavior and logic accurately."
  ];

  if (nameHint) lines.push("", `Target name hint: ${nameHint}`);
  if (docFileName) lines.push(`Original filename: ${docFileName}`);
  if (existingAliases.length) {
    const modeNote = replace
      ? "Replace mode is ON — only keep an existing alias if intentionally replacing that command."
      : "Replace mode is OFF — avoid colliding with these taken aliases:";
    lines.push(`${modeNote} ${existingAliases.join(", ")}`);
  }
  if (error) {
    lines.push("", `Error to fix:\n${error}`);
  }
  if (previousAttempt) {
    lines.push("", "Previous conversion attempt that failed:", "```js", previousAttempt, "```");
  }
  lines.push("", "Original foreign plugin source:", "```js", String(source || "").trim(), "```");
  lines.push("", "Output ONLY one ```js ... ``` code block containing the complete adapted Yuzuken plugin.");
  return lines.join("\n");
}

export async function adaptPluginSource({
  llm,
  source,
  error = "",
  nameHint = "",
  docFileName = "",
  existingAliases = [],
  replace = false,
  previousAttempt = ""
}) {
  if (typeof llm?.complete !== "function") {
    throw new Error("AI adapter is unavailable.");
  }
  const prompt = buildAdaptPrompt({
    source,
    error,
    nameHint,
    docFileName,
    existingAliases,
    replace,
    previousAttempt
  });
  const res = await llm.complete(prompt, { systemPrompt: SYSTEM_PROMPT });
  const code = extractJsCode(res?.reply || "");
  if (!code || !/\bexport\s+default\b/.test(code)) {
    throw new Error("AI did not return a valid ESM plugin with 'export default'.");
  }
  return {
    code,
    provider: String(res?.provider || llm.provider || "ai")
  };
}
