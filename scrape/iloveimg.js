// Pure Node.js fetch scraper for iloveimg.com/upscale-image (zero imports / zero dependencies)
// Requires Node.js 18+ (global fetch, FormData, Blob)

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const ILOVEIMG_ORIGIN = "https://www.iloveimg.com";
const UPSCALE_PAGE_URL = `${ILOVEIMG_ORIGIN}/upscale-image`;

function parseCookies(res) {
  const raw = res.headers.getSetCookie?.() || [res.headers.get("set-cookie")].filter(Boolean);
  return raw
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

function pickServer(servers) {
  if (!Array.isArray(servers) || !servers.length) {
    throw new Error("No iloveimg API servers available");
  }
  return servers[Math.floor(Math.random() * servers.length)];
}

function normalizeMimeAndName(mimeType, fileName) {
  const mime = String(mimeType || "image/jpeg").split(";")[0].trim().toLowerCase();
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const safeName = String(fileName || `image.${ext}`).trim() || `image.${ext}`;
  return { mime, name: safeName };
}

async function getIloveimgSession({ pageUrl = UPSCALE_PAGE_URL, timeoutMs = 15_000 } = {}) {
  const res = await fetch(pageUrl, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${pageUrl}`);

  const cookie = parseCookies(res);
  const html = await res.text();

  const cfgMatch = html.match(/var\s+ilovepdfConfig\s*=\s*(\{[\s\S]*?\});/);
  if (!cfgMatch) throw new Error("Failed to locate ilovepdfConfig in iloveimg page");
  const cfg = JSON.parse(cfgMatch[1]);

  const taskMatch = html.match(/ilovepdfConfig\.taskId\s*=\s*['"]([^'"]+)['"]/);
  const taskId = taskMatch?.[1] || cfg.taskId || "";
  if (!cfg.token || !taskId) {
    throw new Error("Missing iloveimg token or taskId");
  }

  return {
    token: cfg.token,
    taskId,
    server: pickServer(cfg.servers),
    servers: cfg.servers || [],
    cookie,
    origin: ILOVEIMG_ORIGIN,
  };
}

async function uploadImage(
  session,
  imageInput,
  { fileName = "image.jpg", mimeType = "image/jpeg", timeoutMs = 30_000 } = {}
) {
  if (!session?.server || !session?.token || !session?.taskId) {
    throw new Error("Valid iloveimg session is required");
  }
  const { mime, name } = normalizeMimeAndName(mimeType, fileName);
  const blob =
    typeof Blob !== "undefined" && imageInput instanceof Blob
      ? imageInput
      : new Blob([imageInput], { type: mime });

  const form = new FormData();
  form.append("name", name);
  form.append("chunk", "0");
  form.append("chunks", "1");
  form.append("task", session.taskId);
  form.append("preview", "1");
  form.append("pdfinfo", "0");
  form.append("pdfforms", "0");
  form.append("pdfresetforms", "0");
  form.append("v", "web.0");
  form.append("file", blob, name);

  const res = await fetch(`https://${session.server}.iloveimg.com/v1/upload`, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      Authorization: `Bearer ${session.token}`,
      Origin: session.origin || ILOVEIMG_ORIGIN,
      Referer: `${session.origin || ILOVEIMG_ORIGIN}/`,
    },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.server_filename) {
    const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
    throw new Error(`iloveimg upload failed: ${msg}`);
  }
  return data.server_filename;
}

async function generateSp(session, { preview = true, timeoutMs = 15_000 } = {}) {
  const qs = `ts=${Date.now()}${preview ? "&preview=1" : ""}`;
  const origin = session?.origin || ILOVEIMG_ORIGIN;
  const res = await fetch(`${origin}/b/gensp/upscaleimage?${qs}`, {
    headers: {
      ...DEFAULT_HEADERS,
      Accept: "application/json",
      Referer: UPSCALE_PAGE_URL,
      ...(session?.cookie ? { Cookie: session.cookie } : {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.payload) {
    const code = data?.code || data?.error?.code || "";
    if (res.status === 403 || code === "free-premium-exhausted") {
      throw new Error("iloveimg free upscale quota exhausted for this session/IP");
    }
    throw new Error(`iloveimg gensp failed: ${data?.message || code || `HTTP ${res.status}`}`);
  }

  return {
    payload: data.payload,
    exp: data.exp ?? null,
    remaining: data.remaining ?? null,
  };
}

async function upscaleImage(
  input,
  { scale = 2, fileName = "image.jpg", mimeType = "image/jpeg", timeoutMs = 60_000 } = {}
) {
  const targetScale = Number(scale) === 4 ? 4 : 2;
  let imageBytes = input;
  let resolvedName = fileName;
  let resolvedMime = mimeType;

  if (typeof input === "string" && /^https?:\/\//i.test(input.trim())) {
    const imgRes = await fetch(input.trim(), {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status} fetching source image`);
    resolvedMime = imgRes.headers.get("content-type") || mimeType;
    imageBytes = new Uint8Array(await imgRes.arrayBuffer());
  } else if (typeof input === "string" && /^data:/i.test(input.trim())) {
    const imgRes = await fetch(input.trim());
    resolvedMime = imgRes.headers.get("content-type") || mimeType;
    imageBytes = new Uint8Array(await imgRes.arrayBuffer());
  }

  const session = await getIloveimgSession();
  const serverFilename = await uploadImage(session, imageBytes, {
    fileName: resolvedName,
    mimeType: resolvedMime,
    timeoutMs,
  });
  const sp = await generateSp(session, { preview: true });

  const form = new FormData();
  form.append("task", session.taskId);
  form.append("server_filename", serverFilename);
  form.append("scale", String(targetScale));
  form.append("sp", sp.payload);

  const res = await fetch(`https://${session.server}.iloveimg.com/v1/upscale`, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      Authorization: `Bearer ${session.token}`,
      Origin: session.origin || ILOVEIMG_ORIGIN,
      Referer: `${session.origin || ILOVEIMG_ORIGIN}/`,
    },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`iloveimg upscale failed: HTTP ${res.status}${errText ? ` (${errText.slice(0, 120)})` : ""}`);
  }

  const contentType = res.headers.get("content-type") || resolvedMime;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error("iloveimg returned an empty image");

  return {
    data: bytes,
    contentType: contentType.split(";")[0].trim(),
    scale: targetScale,
    server: session.server,
    remaining: sp.remaining,
    size: bytes.length,
  };
}

export {
  DEFAULT_HEADERS,
  ILOVEIMG_ORIGIN,
  UPSCALE_PAGE_URL,
  getIloveimgSession,
  uploadImage,
  generateSp,
  upscaleImage,
};

export default {
  getIloveimgSession,
  uploadImage,
  generateSp,
  upscaleImage,
};

const isMain = (() => {
  if (typeof process === "undefined" || typeof process.argv?.[1] !== "string") return false;
  const arg = process.argv[1].replace(/\\/g, "/");
  const cwd = process.cwd().replace(/\\/g, "/").replace(/\/?$/, "/");
  const entryPath = arg.startsWith("/")
    ? arg
    : decodeURIComponent(new URL(arg, `file://${cwd}`).pathname);
  const selfPath = decodeURIComponent(new URL(import.meta.url).pathname);
  return selfPath === entryPath;
})();

if (isMain) {
  const imageUrl = process.argv[2];
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
    console.error("Usage: node iloveimg.js <image-url> [2|4]");
    process.exit(1);
  }
  const scale = Number(process.argv[3]) === 4 ? 4 : 2;
  upscaleImage(imageUrl, { scale })
    .then((res) =>
      console.log(
        JSON.stringify(
          {
            contentType: res.contentType,
            scale: res.scale,
            server: res.server,
            remaining: res.remaining,
            size: res.size,
          },
          null,
          2
        )
      )
    )
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
