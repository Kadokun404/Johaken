import path from "node:path";

export function loadEnvFileSafe(filePath) {
  try {
    process.loadEnvFile(filePath);
    return true;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

loadEnvFileSafe(path.resolve(import.meta.dirname, "..", "..", ".env"));

function parseDigits(raw) {
  return String(raw || "")
    .split(",")
    .map((part) => part.replace(/\D/g, ""))
    .filter(Boolean);
}

const VALID_MODES = new Set(["ad", "footer", "card", "plain"]);
const VALID_WA_BROWSERS = new Set(["auto", "android", "chrome", "web"]);

export function readConfig(env = process.env) {
  const botName = env.BOT_NAME?.trim() || "Yuzuken";
  const tagline = env.BOT_TAGLINE?.trim() || "minimal whatsapp engine";
  const rawMode = (env.DISPLAY_MODE || "ad").trim().toLowerCase();
  const displayMode = VALID_MODES.has(rawMode) ? rawMode : "ad";
  const rawBrowser = (env.WA_BROWSER || "auto").trim().toLowerCase();
  const waBrowser = VALID_WA_BROWSERS.has(rawBrowser) ? rawBrowser : "auto";
  const rawPair = (env.PAIRING_CODE || "").trim().toUpperCase();

  return {
    botName,
    tagline,
    botPhone: (env.BOT_PHONE || "").replace(/\D/g, ""),
    pairingCode: rawPair.length === 8 ? rawPair : "",
    ownerName: env.OWNER_NAME?.trim() || "Johaken",
    ownerNumbers: new Set(parseDigits(env.OWNER_NUMBERS)),
    defaultPrefix: env.DEFAULT_PREFIX?.trim() || ".",
    timezone: env.TIMEZONE?.trim() || "Asia/Jakarta",
    displayMode,
    waBrowser,
    dryRun: env.YUZUKEN_DRY_RUN === "1",
    selfMode: env.SELF_MODE === "1",
    logLevel: (env.LOG_LEVEL || "info").toLowerCase(),
    waLogLevel: (env.WA_LOG_LEVEL || "silent").toLowerCase(),
    link: {
      title: env.LINK_TITLE?.trim() || botName,
      description: env.LINK_DESC?.trim() || tagline,
      url: env.LINK_URL?.trim() || "https://yuzuken.dev"
    },
    llm: {
      geminiKey: env.GEMINI_API_KEY?.trim() || "",
      geminiModel: env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
      openAiUrl: (env.AI_BASE_URL || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
      openAiKey: env.AI_API_KEY?.trim() || "",
      openAiModel: env.AI_MODEL?.trim() || "gpt-4o-mini",
      systemPrompt:
        env.AI_SYSTEM_PROMPT?.trim() ||
        `You are ${botName}, a concise, calm, helpful WhatsApp assistant built by Johaken. Reply naturally in the user's language.`
    },
    media: {
      maxVideoBytes: 64 * 1024 * 1024,
      cacheTtlMs: 7 * 24 * 60 * 60 * 1000,
      ytCookiesFile: env.YT_COOKIES_FILE?.trim() || "",
      ytProxyUrl: env.YT_PROXY_URL?.trim() || "",
      ytWarpProxy: env.YT_WARP_PROXY?.trim() || "",
      ytWarpAuto: env.YT_WARP_AUTO !== "0"
    },
    qris: {
      apiBase: (env.QRIS_API_BASE || env.GOPAY_GATEWAY_URL || "").trim().replace(/\/+$/, ""),
      apiToken: (env.QRIS_API_TOKEN || env.GOPAY_INTERNAL_TOKEN || env.INTERNAL_TOKEN || "").trim(),
      minAmount: Math.max(100, Number(env.QRIS_MIN_AMOUNT) || 1000),
      maxAmount: Math.max(1000, Number(env.QRIS_MAX_AMOUNT) || 10_000_000),
      expireMs: Math.max(30_000, Number(env.QRIS_EXPIRE_MS) || 5 * 60 * 1000),
      pollMs: Math.max(2000, Number(env.QRIS_POLL_MS) || 4000),
      storeName: env.QRIS_STORE_NAME?.trim() || "Kadokun Store"
    }
  };
}
