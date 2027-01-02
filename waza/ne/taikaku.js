import { exec } from "node:child_process";
import util from "node:util";
import { proto } from "baileys";
import { NATIVE_FLOW_NODES, quoteInfo } from "#hyomen/todoke.js";
import { SCRAPE_GLOBALS, installScrapeGlobals } from "#kaku/sekai.js";
import apk, { downloadApkBuffer } from "../../scrape/apkpure.js";
import ucs, { downloadUcShareBuffer } from "../../scrape/ucshare.js";
import { downloadVideoBuffer as downloadXhamsterBuffer } from "../../scrape/xhamster.js";
import { downloadY2mateBuffer } from "../../scrape/y2mate.js";
import { downloadVideoBuffer as downloadPornhubBuffer } from "../../scrape/pornhub.js";

installScrapeGlobals();

const WA_CHUNK_SIZE = 60_000;
export const EVAL_HANDLED = Symbol("eval_handled");

async function mapConcurrent(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  const limit = Math.max(1, Math.min(8, Number(concurrency) || 3));
  let cursor = 0;

  async function run() {
    while (true) {
      const idx = cursor++;
      if (idx >= list.length) break;
      out[idx] = await worker(list[idx], idx);
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(limit, list.length); i++) workers.push(run());
  await Promise.all(workers);
  return out;
}

export function createFrameUcs(frame) {
  async function frameUcs(input, opts = {}) {
    if (opts?.send === false) {
      return ucs(input, opts);
    }
    void frame.react("⏳").catch(() => {});
    try {
      const data = await ucs(input, opts);
      const maxItems = Math.max(1, Math.min(20, Number(opts.limit) || 10));
      const targets = (Array.isArray(data.media) ? data.media : []).slice(0, maxItems);
      if (!targets.length) {
        throw new Error("No downloadable media/files found in this UC Share link.");
      }

      let lastErr = null;
      const fetched = await mapConcurrent(targets, 3, async (entry) => {
        try {
          return await downloadUcShareBuffer(entry, {
            maxBytes: opts.maxBytes || 1024 * 1024 * 1024,
            headers: data.downloadHeaders,
            timeoutMs: opts.timeoutMs || 60_000
          });
        } catch (err) {
          lastErr = err;
          return null;
        }
      });

      const downloaded = fetched.filter(Boolean);
      if (!downloaded.length) {
        throw lastErr || new Error("Failed to download UC Share media.");
      }

      const visual = downloaded.filter((x) => x.kind === "image" || x.kind === "video");
      const others = downloaded.filter((x) => x.kind !== "image" && x.kind !== "video");

      if (visual.length > 1) {
        const visualCaption = `${data.title || "UC Share"} (${visual.length} media)`;
        const albumItems = visual.map((entry, idx) => ({
          [entry.kind]: entry.buffer,
          mimetype: entry.mimetype,
          ...(entry.kind === "video" && entry.duration
            ? { seconds: Math.round(entry.duration) }
            : {}),
          ...(idx === 0 ? { caption: visualCaption } : {})
        }));
        await frame.sendAlbum(albumItems);
      } else if (visual.length === 1) {
        const item = visual[0];
        const caption = `${item.name}${item.size ? ` · ${item.size}` : ""}`;
        if (item.kind === "video") {
          await frame.sendVideo(item.buffer, caption, {
            mimetype: item.mimetype,
            ...(item.duration ? { seconds: Math.round(item.duration) } : {})
          });
        } else {
          await frame.sendImage(item.buffer, caption, { mimetype: item.mimetype });
        }
      }

      for (const entry of others) {
        if (entry.kind === "audio") {
          await frame.sendAudio(entry.buffer, {
            mimetype: entry.mimetype,
            ptt: false,
            fileName: entry.name,
            ...(entry.duration ? { seconds: Math.round(entry.duration) } : {})
          });
        } else {
          await frame.sendDoc(entry.buffer, {
            fileName: entry.name || "file",
            mimetype: entry.mimetype,
            caption: `${entry.name}${entry.size ? ` · ${entry.size}` : ""}`
          });
        }
      }

      await frame.react("✅").catch(() => {});
      return EVAL_HANDLED;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      throw err;
    }
  }

  frameUcs.info = ucs;
  frameUcs.get = ucs;
  frameUcs.detail = ucs.detail;
  frameUcs.video = ucs.video;
  frameUcs.buffer = ucs.buffer;
  frameUcs.isUrl = ucs.isUrl;
  frameUcs.extractShareId = ucs.extractShareId;
  return frameUcs;
}

export function createFrameApk(frame) {
  async function sendApk(input, opts = {}) {
    const options = typeof opts === "string" ? { format: opts } : opts || {};
    if (options.send === false) {
      return apk.dl(input, options);
    }
    void frame.react("⏳").catch(() => {});
    try {
      const file = await downloadApkBuffer(input, {
        format: options.format || "auto",
        maxBytes: options.maxBytes || 1024 * 1024 * 1024,
        timeoutMs: options.timeoutMs || 120_000
      });
      const ext = String(file.format || "APK").toLowerCase() === "xapk" ? "xapk" : "apk";
      const fileName = file.filename || `${file.packageId || "app"}.${ext}`;
      const mimetype =
        file.contentType ||
        (ext === "xapk"
          ? "application/xapk-package-archive"
          : "application/vnd.android.package-archive");
      const parts = [file.title || file.packageId || fileName];
      if (file.version) parts.push(`v${file.version}`);
      if (file.size) parts.push(file.size);
      if (file.format) parts.push(file.format);
      const caption = parts.join(" · ");
      await frame.sendDoc(file.buffer, { fileName, mimetype, caption });
      await frame.react("✅").catch(() => {});
      return EVAL_HANDLED;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      throw err;
    }
  }

  async function frameApk(input, opts = {}) {
    if (apk.isUrl(input)) {
      return sendApk(input, opts);
    }
    return apk.search(input, opts);
  }

  frameApk.dl = sendApk;
  frameApk.download = sendApk;
  frameApk.info = apk.dl;
  frameApk.search = apk.search;
  frameApk.detail = apk.detail;
  frameApk.buffer = apk.buffer;
  frameApk.isUrl = apk.isUrl;
  frameApk.extractPackageId = apk.extractPackageId;
  return frameApk;
}

export function createFrameXh(frame) {
  const rawXh = SCRAPE_GLOBALS.xh;

  async function sendXhVideo(input, opts = {}) {
    const options = typeof opts === "string" ? { quality: opts } : opts || {};
    if (options.send === false) {
      return rawXh.video(input, options.quality || "1080p");
    }
    void frame.react("⏳").catch(() => {});
    try {
      const file = await downloadXhamsterBuffer(input, {
        quality: options.quality || "1080p",
        minQuality: options.minQuality || "720p",
        maxQuality: options.maxQuality || "1080p",
        maxBytes: options.maxBytes || 1024 * 1024 * 1024,
        concurrency: options.concurrency || 4,
        timeoutMs: options.timeoutMs || 180_000
      });
      const caption = [file.title || file.idHashSlug || "xHamster Video", file.quality, file.size]
        .filter(Boolean)
        .join(" · ");
      await frame.sendVideo(file.buffer, caption, {
        mimetype: file.mimetype || "video/mp4",
        ...(file.duration ? { seconds: Math.round(file.duration) } : {})
      });
      await frame.react("✅").catch(() => {});
      return EVAL_HANDLED;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      throw err;
    }
  }

  async function frameXh(input, opts = {}) {
    return rawXh(input, opts);
  }

  frameXh.dl = sendXhVideo;
  frameXh.download = sendXhVideo;
  frameXh.info = rawXh.video;
  frameXh.video = rawXh.video;
  frameXh.get = rawXh.video;
  frameXh.search = rawXh.search;
  frameXh.cat = rawXh.cat;
  frameXh.category = rawXh.cat;
  frameXh.categories = rawXh.categories;
  frameXh.stalk = rawXh.stalk;
  frameXh.user = rawXh.stalk;
  frameXh.board = rawXh.board;
  frameXh.boards = rawXh.boards;
  frameXh.gallery = rawXh.board;
  frameXh.buffer = rawXh.buffer;
  frameXh.hls = rawXh.hls;
  frameXh.isUrl = rawXh.isUrl;
  frameXh.parseUrl = rawXh.parseUrl;
  return frameXh;
}

export function createFrameY2mate(frame) {
  const rawY2mate = SCRAPE_GLOBALS.y2mate;

  async function sendY2mate(input, opts = {}, defaultType = "mp3") {
    let options;
    if (typeof opts === "string") {
      const tok = opts.trim().toLowerCase();
      if (tok === "mp3" || tok === "audio" || tok === "music") {
        options = { type: "mp3" };
      } else if (tok === "mp4" || tok === "video") {
        options = { type: "mp4" };
      } else {
        options = { type: defaultType, quality: opts };
      }
    } else {
      options = opts || {};
    }
    const type = options.type || defaultType;

    if (options.send === false) {
      return rawY2mate.dl(input, { ...options, type });
    }

    void frame.react("⏳").catch(() => {});
    try {
      const file = await downloadY2mateBuffer(input, {
        type,
        quality: options.quality || null,
        provider: options.provider || "auto",
        maxBytes: options.maxBytes || 1024 * 1024 * 1024,
        timeoutMs: options.timeoutMs || 180_000
      });
      const caption = [
        file.title || file.videoId || "YouTube",
        file.selectedFormat?.note || file.ext?.toUpperCase(),
        file.size
      ]
        .filter(Boolean)
        .join(" · ");

      if (file.ext === "mp4" || String(file.mimetype || "").startsWith("video/")) {
        await frame.sendVideo(file.buffer, caption, {
          mimetype: file.mimetype || "video/mp4",
          ...(file.duration ? { seconds: Math.round(file.duration) } : {})
        });
      } else {
        await frame.sendAudio(file.buffer, {
          mimetype: file.mimetype || "audio/mpeg",
          ptt: false,
          fileName: file.filename,
          ...(file.duration ? { seconds: Math.round(file.duration) } : {})
        });
      }

      await frame.react("✅").catch(() => {});
      return EVAL_HANDLED;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      throw err;
    }
  }

  async function frameY2mate(input, opts = {}) {
    return rawY2mate(input, opts);
  }

  frameY2mate.mp3 = (input, opts) => sendY2mate(input, opts, "mp3");
  frameY2mate.music = frameY2mate.mp3;
  frameY2mate.audio = frameY2mate.mp3;
  frameY2mate.mp4 = (input, opts) => sendY2mate(input, opts, "mp4");
  frameY2mate.video = frameY2mate.mp4;
  frameY2mate.dl = (input, opts) => sendY2mate(input, opts, "mp3");
  frameY2mate.download = frameY2mate.dl;
  frameY2mate.gs = (input, opts = {}) => {
    const o =
      typeof opts === "string"
        ? opts.trim().toLowerCase() === "mp4" || opts.trim().toLowerCase() === "video"
          ? { type: "mp4" }
          : { type: "mp3" }
        : opts || {};
    return sendY2mate(input, { ...o, provider: "gs" }, o.type || "mp3");
  };
  frameY2mate.info = rawY2mate.info;
  frameY2mate.search = rawY2mate.search;
  frameY2mate.buffer = rawY2mate.buffer;
  frameY2mate.isUrl = rawY2mate.isUrl;
  frameY2mate.extractVideoId = rawY2mate.extractVideoId;
  return frameY2mate;
}

function formatPhDuration(seconds) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total <= 0) return null;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

function sanitizePhFileName(name, fallback = "pornhub") {
  const cleaned = String(name || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

function buildPhCaption(info, file) {
  const title = info?.title || file?.title || file?.viewkey || info?.id || "Pornhub Video";
  const dur = formatPhDuration(info?.duration);
  const hasViews = info?.views !== null && info?.views !== undefined && Number.isFinite(Number(info.views));
  const hasLikes = info?.likes !== null && info?.likes !== undefined && Number.isFinite(Number(info.likes));
  const q = file?.quality ? `${String(file.quality).replace(/p$/i, "")}p` : null;
  const mb = file?.bytes ? `${(file.bytes / (1024 * 1024)).toFixed(1)} MB` : null;
  const qualityLine = q && mb ? `${q} (${mb})` : q || mb || null;

  const lines = [`*${title}*`];
  if (info?.channel?.name) lines.push(`• Channel: ${info.channel.name}`);
  if (dur) lines.push(`• Durasi: ${dur}`);
  if (hasViews || hasLikes) {
    const statParts = [];
    if (hasViews) statParts.push(`Views: ${Number(info.views).toLocaleString("id-ID")}`);
    if (hasLikes) statParts.push(`Likes: ${Number(info.likes).toLocaleString("id-ID")}`);
    lines.push(`• ${statParts.join(" · ")}`);
  }
  if (qualityLine) lines.push(`• Kualitas: ${qualityLine}`);
  if (Array.isArray(info?.tags) && info.tags.length > 0) {
    lines.push(`• Tags: ${info.tags.slice(0, 6).join(", ")}`);
  }
  if (info?.url) lines.push(`• Link: ${info.url}`);
  return lines.join("\n");
}

export function createFramePh(frame) {
  const rawPh = SCRAPE_GLOBALS.ph;
  const rawPhdl = SCRAPE_GLOBALS.phdl;

  async function sendPhVideo(input, opts = {}) {
    const options = typeof opts === "string" ? { quality: opts } : opts || {};
    if (options.send === false) {
      return rawPhdl(input, options);
    }
    void frame.react("⏳").catch(() => {});
    try {
      const timeoutMs = options.timeoutMs || 300_000;
      let info =
        typeof input === "string"
          ? await rawPhdl(input, { timeoutMs: Math.min(timeoutMs, 30_000) })
          : input;
      if (info?.type === "search") {
        const first = info.items?.[0];
        if (!first?.url) {
          throw new Error(`No Pornhub video found for query: ${info.query || input}`);
        }
        info = await rawPhdl(first.url, { timeoutMs: Math.min(timeoutMs, 30_000) });
      }
      const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 1024 * 1024 * 1024;
      const file = await downloadPornhubBuffer(info, {
        quality: options.quality || null,
        maxBytes,
        concurrency: options.concurrency || 4,
        timeoutMs
      });
      const caption =
        typeof options.caption === "string" ? options.caption : buildPhCaption(info, file);
      const asDocument = options.document !== false && options.asVideo !== true;

      if (asDocument) {
        const qTag = file.quality ? `_${String(file.quality).replace(/p$/i, "")}p` : "";
        const ext = file.container === "ts" ? "ts" : "mp4";
        const baseName = sanitizePhFileName(
          info?.title || file.title || file.viewkey || info?.id,
          file.viewkey || "pornhub"
        );
        const fileName = options.fileName || `${baseName}${qTag}.${ext}`;
        await frame.sendDoc(file.buffer, {
          fileName,
          mimetype: file.mimeType || "video/mp4",
          caption
        });
      } else {
        await frame.sendVideo(file.buffer, caption, {
          mimetype: file.mimeType || "video/mp4",
          ...(info?.duration ? { seconds: Math.round(info.duration) } : {})
        });
      }
      await frame.react("✅").catch(() => {});
      return EVAL_HANDLED;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      throw err;
    }
  }

  async function framePhdl(input, opts = {}) {
    if (opts && typeof opts === "object" && opts.send === true) {
      return sendPhVideo(input, opts);
    }
    return rawPhdl(input, opts);
  }

  framePhdl.send = sendPhVideo;
  framePhdl.dl = sendPhVideo;
  framePhdl.doc = sendPhVideo;
  framePhdl.info = rawPhdl;
  framePhdl.buffer = rawPh.buffer;
  framePhdl.hls = rawPh.hls;
  framePhdl.search = rawPh.search;
  framePhdl.tag = rawPh.tag;

  async function framePh(input, opts = {}) {
    return rawPh(input, opts);
  }

  framePh.dl = sendPhVideo;
  framePh.send = sendPhVideo;
  framePh.doc = sendPhVideo;
  framePh.phdl = framePhdl;
  framePh.video = rawPh.video;
  framePh.search = rawPh.search;
  framePh.tag = rawPh.tag;
  framePh.buffer = rawPh.buffer;
  framePh.hls = rawPh.hls;
  return { framePh, framePhdl };
}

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
  const frameXh = createFrameXh(frame);
  const { framePh, framePhdl } = createFramePh(frame);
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
    ...SCRAPE_GLOBALS,
    apk: createFrameApk(frame),
    ucs: createFrameUcs(frame),
    xh: frameXh,
    xhamster: frameXh,
    ph: framePh,
    pornhub: framePh,
    phdl: framePhdl,
    y2mate: createFrameY2mate(frame),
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
    if (result === EVAL_HANDLED) return;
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
