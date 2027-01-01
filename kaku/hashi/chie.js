import https from "node:https";
import zlib from "node:zlib";

const GEMINI_HOME = "https://gemini.google.com/";
const GEMINI_STREAM_API =
  "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=boq_assistant-bard-web-server_20260917.13_p0&f.sid=1147530711385426743&hl=en-US&_reqid=2011320&rt=c";
const RULE = "────────────────";

function httpsRequest(url, { method = "GET", headers = {}, body, timeoutMs = 25_000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method,
        headers: { "accept-encoding": "gzip, deflate, br", ...headers },
        maxHeaderSize: 262_144,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          let buf = Buffer.concat(chunks);
          try {
            const enc = String(res.headers["content-encoding"] || "").toLowerCase();
            if (enc === "gzip") buf = zlib.gunzipSync(buf);
            else if (enc === "br") buf = zlib.brotliDecompressSync(buf);
            else if (enc === "deflate") buf = zlib.inflateSync(buf);
          } catch {
            // Keep raw buffer if decompression fails
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, text: buf.toString("utf8") });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Gemini web request timed out.")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function fetchGeminiCookie() {
  const res = await httpsRequest(GEMINI_HOME, { method: "HEAD" });
  const cookie = res.headers["set-cookie"]?.[0]?.split("; ")?.[0] || "";
  if (!cookie) throw new Error("Failed to obtain Gemini web session cookie.");
  return cookie;
}

function parseStreamReply(text) {
  let last = null;
  for (const line of String(text || "").trim().split(/\r?\n/)) {
    try {
      const outer = JSON.parse(line);
      if (typeof outer?.[0]?.[2] !== "string") continue;
      const inner = JSON.parse(outer[0][2]);
      if (inner?.[4]?.[0]?.[1]?.[0]) last = inner;
    } catch {
      // Skip non-JSON framing lines
    }
  }
  if (!last) throw new Error("Unrecognized Gemini response format.");
  return last;
}

export function isValidWebSession(token) {
  if (typeof token !== "string" || !token.trim()) return false;
  try {
    const parsed = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
    return typeof parsed?.cookie === "string" && parsed.cookie.length > 0 && Array.isArray(parsed?.resumeArray);
  } catch {
    return false;
  }
}

export function formatWaMarkdown(input) {
  return String(input || "")
    .replace(/^\s*https?:\/\/(?:[\w-]+\.)?googleusercontent\.com\/\S*\s*$/gim, "")
    .replace(/https?:\/\/(?:[\w-]+\.)?googleusercontent\.com\/\S*/gi, "")
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, RULE)
    .replace(/^#{1,6}\s*(.+)$/gm, (_, h) => `*${h.replace(/\*/g, "").trim()}*`)
    .replace(/^( {4,}|\t+)[*-]\s+/gm, "    ◦ ")
    .replace(/^\s{0,3}[*-]\s+/gm, "• ")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1 ($2)")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractWebSources(text) {
  const urls = [];
  const regex = /https?:\/\/[^\s)\]]+/g;
  let match;
  while ((match = regex.exec(String(text || ""))) !== null) {
    const raw = match[0].replace(/[.,;:!?]+$/, "");
    try {
      const parsed = new URL(raw);
      const hostname = parsed.hostname.replace(/^www\./, "");
      if (/(?:^|\.)googleusercontent\.com$/i.test(hostname)) continue;
      if (!urls.some((u) => u.url === raw)) {
        urls.push({
          __typename: "GenAIStepWebLinkSource",
          url: raw,
          title: hostname.charAt(0).toUpperCase() + hostname.slice(1),
          favicon_url: `https://www.google.com/s2/favicons?domain=${hostname}&sz=64`
        });
      }
    } catch {
      // Ignore malformed URLs
    }
    if (urls.length >= 5) break;
  }
  return urls;
}

export function buildRichAiPayload({ prompt, response, elapsedSec = 1, modelLabel = "Gemini 2.5" }) {
  const responseId = `gemini_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const cleanPrompt = String(prompt || "").trim();
  const sources = extractWebSources(response);

  const stepEntries = [
    {
      __typename: "GenAIStepThoughtEntry",
      header: "Understanding Prompt",
      body: cleanPrompt.length > 200 ? `${cleanPrompt.slice(0, 200)}...` : cleanPrompt
    },
    {
      __typename: "GenAIStepThoughtEntry",
      header: "Reasoning & Context",
      body: "Analyzing intent, gathering relevant context, and structuring a concise answer."
    }
  ];

  if (sources.length > 0) {
    stepEntries.push({
      __typename: "GenAIStepThoughtEntry",
      header: "Web Sources",
      body: `Found ${sources.length} related reference link(s):`,
      sources
    });
  }

  stepEntries.push({
    __typename: "GenAIStepThoughtEntry",
    header: "Finalizing Response",
    body: "Formatting the final reply for clean WhatsApp readability."
  });

  const unifiedData = {
    __typename: "GenAIUnifiedResponse",
    response_id: responseId,
    sections: [
      {
        __typename: "GenAIUnifiedResponseSection",
        view_model: {
          __typename: "GenAISingleLayoutViewModel",
          primitive: {
            __typename: "GenAIMarkdownTextUXPrimitive",
            text: formatWaMarkdown(response)
          }
        }
      },
      {
        __typename: "GenAIUnifiedResponseSection",
        view_model: {
          __typename: "GenAISingleLayoutViewModel",
          primitive: {
            __typename: "GenAIMetadataTextPrimitive",
            text: `${modelLabel} • Thought for ${Math.max(1, Math.round(Number(elapsedSec) || 1))}s`
          }
        }
      }
    ],
    embedded_screens: [
      {
        __typename: "FOAUnifiedResponseEmbeddedScreen",
        title: "Thoughts",
        content: [
          {
            __typename: "FOAEmbeddedScreenContentTabbed",
            tabs: [
              {
                __typename: "FOAUnifiedResponseTab",
                id: "steps",
                tab_header: "Steps",
                sections: [],
                step_entries: stepEntries
              }
            ]
          }
        ]
      }
    ]
  };

  return {
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          messageType: 1,
          unifiedResponse: {
            data: Buffer.from(JSON.stringify(unifiedData), "utf8").toString("base64")
          },
          contextInfo: {
            forwardingScore: 3,
            isForwarded: true,
            forwardedAiBotMessageInfo: {
              botJid: "259786046210223@bot"
            },
            forwardOrigin: 4,
            botMessageSharingInfo: {
              botEntryPointOrigin: 1,
              forwardScore: 4
            }
          }
        }
      }
    }
  };
}

export async function askGeminiWeb(prompt, prevSession = "", { timeoutMs = 25_000 } = {}) {
  let resumeArray = [];
  let cookie = "";

  if (prevSession && isValidWebSession(prevSession)) {
    const parsed = JSON.parse(Buffer.from(prevSession, "base64").toString("utf8"));
    cookie = parsed.cookie;
    resumeArray = parsed.resumeArray;
  } else {
    cookie = await fetchGeminiCookie();
  }

  const body = new URLSearchParams({
    "f.req": JSON.stringify([null, JSON.stringify([[String(prompt || "")], ["en-US"], resumeArray])])
  }).toString();

  const res = await httpsRequest(GEMINI_STREAM_API, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "content-length": Buffer.byteLength(body),
      cookie
    },
    body,
    timeoutMs
  });

  if (res.status !== 200) {
    throw new Error(`Gemini web HTTP ${res.status}.`);
  }

  try {
    const parsed = parseStreamReply(res.text);
    const nextSession = Buffer.from(
      JSON.stringify({
        cookie,
        resumeArray: [parsed[1][0], parsed[1][1], parsed[4][0][0]]
      }),
      "utf8"
    ).toString("base64");
    return {
      response: String(parsed[4][0][1][0] || "").trim(),
      session: nextSession
    };
  } catch (err) {
    if (prevSession) {
      return askGeminiWeb(prompt, "", { timeoutMs });
    }
    throw err;
  }
}

const GEMINI_REFUSAL_PATTERNS = [
  /\bI(?:'m| am) having a hard time fulfilling your request\b/i,
  /\bI encountered an error doing what you asked\b/i,
  /\bSomething went wrong\b/i,
  /\bI(?:'m| am) unable to (?:help|assist|process|fulfill) (?:with )?that right now\b/i,
  /\bCould you try again\b/i
];

export function isGeminiWebRefusal(text) {
  const clean = String(text || "").trim();
  if (!clean || clean.length > 260) return false;
  return GEMINI_REFUSAL_PATTERNS.some((re) => re.test(clean));
}

export class LlmAdapter {
  #config;
  #memory;
  #webAsk;

  constructor({ config, aiMemory, webAsk = askGeminiWeb }) {
    this.#config = config;
    this.#memory = aiMemory;
    this.#webAsk = webAsk;
  }

  get provider() {
    if (this.#config.llm.geminiKey) return "gemini";
    if (this.#config.llm.openAiKey) return "openai";
    return "gemini-web";
  }

  hasSession(userId) {
    if (this.#memory.hasSession?.(userId)) return true;
    return this.#memory.history(userId).length > 0;
  }

  async #gemini(history, prompt, systemOverride = null, timeoutMs = 0) {
    const { geminiKey, geminiModel, systemPrompt } = this.#config.llm;
    const sys = systemOverride === null ? systemPrompt : systemOverride;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const contents = [
      ...history.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.text }]
      })),
      { role: "user", parts: [{ text: prompt }] }
    ];
    const body = sys ? { systemInstruction: { parts: [{ text: sys }] }, contents } : { contents };

    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `gemini http ${res.status}`);
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
    if (!text) throw new Error("empty response from gemini.");
    return text;
  }

  async #openai(history, prompt, systemOverride = null, timeoutMs = 0) {
    const { openAiUrl, openAiKey, openAiModel, systemPrompt } = this.#config.llm;
    const sys = systemOverride === null ? systemPrompt : systemOverride;
    const messages = [
      ...(sys ? [{ role: "system", content: sys }] : []),
      ...history.map((m) => ({ role: m.role, content: m.text })),
      { role: "user", content: prompt }
    ];
    const res = await fetch(`${openAiUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${openAiKey}`
      },
      body: JSON.stringify({
        model: openAiModel,
        messages
      }),
      ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `llm http ${res.status}`);
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("empty response from provider.");
    return text;
  }

  async complete(prompt, { systemPrompt = "", timeoutMs = 25_000 } = {}) {
    const clean = String(prompt || "").trim();
    if (!clean) throw new Error("Prompt cannot be empty.");

    const sys = String(systemPrompt || "").trim();
    const active = this.provider;
    if (active === "gemini-web") {
      const input = sys ? `${sys}\n\n${clean}` : clean;
      let { response } =
        timeoutMs !== 25_000
          ? await this.#webAsk(input, "", { timeoutMs })
          : await this.#webAsk(input, "");
      if (sys && isGeminiWebRefusal(response)) {
        try {
          const retried =
            timeoutMs !== 25_000
              ? await this.#webAsk(clean, "", { timeoutMs })
              : await this.#webAsk(clean, "");
          if (retried?.response && !isGeminiWebRefusal(retried.response)) {
            response = retried.response;
          }
        } catch {
          // Keep original response if retry errors
        }
      }
      return { provider: active, reply: response };
    }

    const reply =
      active === "gemini"
        ? await this.#gemini([], clean, sys, timeoutMs)
        : await this.#openai([], clean, sys, timeoutMs);
    return { provider: active, reply };
  }

  async ask(userId, prompt) {
    const clean = String(prompt || "").trim();
    if (!clean) throw new Error("Prompt cannot be empty.");

    const active = this.provider;
    if (active === "gemini-web") {
      const prev = this.#memory.getSession?.(userId) || "";
      const sys = String(this.#config.llm.systemPrompt || "").trim();
      const input = !prev && sys ? `${sys}\n\n${clean}` : clean;
      let { response, session } = await this.#webAsk(input, prev);
      if (isGeminiWebRefusal(response)) {
        try {
          const retried = await this.#webAsk(clean, "");
          if (retried?.response && !isGeminiWebRefusal(retried.response)) {
            response = retried.response;
            session = retried.session;
          }
        } catch {
          // Keep original response if retry errors
        }
      }
      if (session && !isGeminiWebRefusal(response)) {
        await this.#memory.setSession?.(userId, session);
      }
      return { provider: active, reply: response, session };
    }

    const hist = this.#memory.history(userId);
    const reply = active === "gemini" ? await this.#gemini(hist, clean) : await this.#openai(hist, clean);
    await this.#memory.append(userId, clean, reply, 20);
    return { provider: active, reply };
  }

  async clear(userId) {
    return this.#memory.clear(userId);
  }

  exportSession(userId, name = "") {
    const webSession = this.#memory.getSession?.(userId) || "";
    if (webSession) {
      return {
        type: "yuzuken-ai-session",
        version: 1,
        name: name || `yuzuken-${Date.now()}`,
        created: Date.now(),
        session: webSession
      };
    }
    const hist = this.#memory.history(userId);
    if (hist.length > 0) {
      return {
        ...this.#memory.exportData(userId),
        name: name || `yuzuken-${Date.now()}`
      };
    }
    return null;
  }

  async importSession(userId, payload) {
    if (
      (payload?.type === "yuzuken-ai-session" || payload?.type === "gemini-session") &&
      isValidWebSession(payload?.session)
    ) {
      await this.#memory.setSession?.(userId, payload.session);
      return { kind: "session", name: String(payload.name || "-") };
    }
    if (Array.isArray(payload?.messages)) {
      const count = await this.#memory.importData(userId, payload);
      return { kind: "history", count };
    }
    throw new Error("Invalid session export file.");
  }
}
