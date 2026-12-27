import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { downloadMediaMessage, proto } from "baileys";
import { isSelfFrame } from "#tsushin/kaidoku.js";
import { quoteInfo } from "#hyomen/todoke.js";

export const VIEW_ONCE_KINDS = ["imageMessage", "videoMessage", "audioMessage"];
const MAX_CACHE_ENTRIES = 50;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
const MAX_REVEALED_KEYS = 200;

function hasNonEmptyMediaKey(node) {
  const key = node?.mediaKey;
  if (!key) return false;
  if (typeof key === "string") return key.trim().length > 0;
  if (ArrayBuffer.isView(key)) return key.byteLength > 0;
  if (Array.isArray(key)) return key.length > 0;
  return false;
}

function unwrapViewOnce(message) {
  let curr = message;
  let wrappedViewOnce = false;
  for (let i = 0; i < 8 && curr && typeof curr === "object"; i++) {
    if (curr.viewOnceMessage?.message) {
      wrappedViewOnce = true;
      curr = curr.viewOnceMessage.message;
      continue;
    }
    if (curr.viewOnceMessageV2?.message) {
      wrappedViewOnce = true;
      curr = curr.viewOnceMessageV2.message;
      continue;
    }
    if (curr.viewOnceMessageV2Extension?.message) {
      wrappedViewOnce = true;
      curr = curr.viewOnceMessageV2Extension.message;
      continue;
    }
    if (curr.ephemeralMessage?.message) {
      curr = curr.ephemeralMessage.message;
      continue;
    }
    if (curr.deviceSentMessage?.message) {
      curr = curr.deviceSentMessage.message;
      continue;
    }
    if (curr.documentWithCaptionMessage?.message) {
      curr = curr.documentWithCaptionMessage.message;
      continue;
    }
    break;
  }
  return { inner: curr, wrappedViewOnce };
}

function extractOriginalQuote(node, fallbackRemoteJid = "") {
  const ctx = node?.contextInfo;
  if (!ctx?.stanzaId || !ctx?.quotedMessage) return null;
  let quotedMsgObj;
  try {
    const inst =
      ctx.quotedMessage instanceof proto.Message
        ? ctx.quotedMessage
        : proto.Message.fromObject(ctx.quotedMessage);
    quotedMsgObj = proto.Message.toObject(inst, {
      bytes: String,
      longs: Number,
      defaults: false
    });
  } catch {
    return null;
  }
  return {
    key: {
      id: String(ctx.stanzaId),
      remoteJid: String(ctx.remoteJid || fallbackRemoteJid || ""),
      ...(ctx.participant ? { participant: String(ctx.participant) } : {}),
      fromMe: false
    },
    message: quotedMsgObj
  };
}

export function detectViewOnce(rawMessage) {
  const rawMsg = rawMessage?.message || null;
  const { inner, wrappedViewOnce } = unwrapViewOnce(rawMsg);
  const kind = inner && typeof inner === "object" ? VIEW_ONCE_KINDS.find((k) => Boolean(inner[k])) || null : null;
  const node = kind ? inner[kind] : null;
  const isViewOnce = Boolean(rawMessage?.key?.isViewOnce || wrappedViewOnce || node?.viewOnce);
  if (!isViewOnce) return null;

  const hasMediaKey = hasNonEmptyMediaKey(node);
  if (!node || !hasMediaKey) {
    return {
      isViewOnce: true,
      unavailable: true,
      kind,
      node,
      inner,
      hasMediaKey: false
    };
  }

  return {
    isViewOnce: true,
    unavailable: false,
    kind,
    node,
    inner,
    hasMediaKey: true,
    caption: String(node.caption || ""),
    mimetype: String(node.mimetype || ""),
    ptt: Boolean(node.ptt),
    seconds: Number(node.seconds) || undefined,
    originalQuote: extractOriginalQuote(node, rawMessage?.key?.remoteJid || "")
  };
}

export function stripViewOnceMessage(inner, kind) {
  const src = inner?.[kind];
  if (!src || typeof src !== "object") return null;
  const cloned = { ...src };
  delete cloned.viewOnce;
  delete cloned.contextInfo;
  return { [kind]: cloned };
}

function extForMedia(kind, mimetype = "") {
  const mt = String(mimetype || "").toLowerCase();
  if (kind === "videoMessage") return ".mp4";
  if (kind === "audioMessage") {
    if (mt.includes("mpeg") || mt.includes("mp3")) return ".mp3";
    if (mt.includes("mp4") || mt.includes("m4a")) return ".m4a";
    return ".ogg";
  }
  if (mt.includes("png")) return ".png";
  if (mt.includes("webp")) return ".webp";
  return ".jpg";
}

function cacheStem(cacheKey) {
  return crypto.createHash("sha1").update(cacheKey).digest("hex").slice(0, 20);
}

function buildSendPayload(kind, buffer, meta = {}) {
  if (kind === "videoMessage") {
    return {
      video: buffer,
      caption: meta.caption || "",
      mimetype: meta.mimetype || "video/mp4",
      ...(meta.seconds ? { seconds: meta.seconds } : {})
    };
  }
  if (kind === "audioMessage") {
    return {
      audio: buffer,
      mimetype: meta.mimetype || "audio/ogg; codecs=opus",
      ptt: Boolean(meta.ptt),
      ...(meta.seconds ? { seconds: meta.seconds } : {})
    };
  }
  return {
    image: buffer,
    caption: meta.caption || "",
    ...(meta.mimetype ? { mimetype: meta.mimetype } : {})
  };
}

export class ViewOnceAdapter {
  #cacheDir;
  #store;
  #stores;
  #config;
  #log;
  #maxEntries;
  #ttlMs;
  #downloader;
  #index = new Map();
  #revealed = new Set();

  constructor({
    cacheDir,
    store,
    stores = null,
    config = null,
    log = null,
    maxEntries = MAX_CACHE_ENTRIES,
    ttlMs = CACHE_TTL_MS,
    downloader = null
  } = {}) {
    this.#cacheDir = cacheDir;
    this.#store = store;
    this.#stores = stores;
    this.#config = config;
    this.#log = log;
    this.#maxEntries = Math.max(1, Number(maxEntries) || MAX_CACHE_ENTRIES);
    this.#ttlMs = Math.max(1000, Number(ttlMs) || CACHE_TTL_MS);
    this.#downloader =
      typeof downloader === "function"
        ? downloader
        : (node, sock) => downloadMediaMessage(node, "buffer", {}, { reuploadRequest: sock?.updateMediaMessage });
  }

  #isSilentMode(sock = null) {
    const isPublic = this.#stores?.botMode?.isPublic?.() ?? true;
    if (!isPublic) return true;
    const activeBotName = sock?.user?.name || this.#config?.botName || "";
    return Boolean(this.#stores?.botLock?.isLocked?.(activeBotName));
  }

  #markRevealed(cacheKey) {
    if (this.#revealed.has(cacheKey)) return;
    if (this.#revealed.size >= MAX_REVEALED_KEYS) {
      const oldest = this.#revealed.values().next().value;
      if (oldest !== undefined) this.#revealed.delete(oldest);
    }
    this.#revealed.add(cacheKey);
  }

  #hydrateEntry(raw, metaPath) {
    if (!raw?.jid || !raw?.id) return null;
    return {
      ...raw,
      metaPath,
      filePath: raw.fileName ? path.join(this.#cacheDir, raw.fileName) : null
    };
  }

  async init() {
    if (!this.#cacheDir) return;
    await fs.mkdir(this.#cacheDir, { recursive: true });
    let names = [];
    try {
      names = await fs.readdir(this.#cacheDir);
    } catch {
      return;
    }

    const loaded = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const metaPath = path.join(this.#cacheDir, name);
      try {
        const raw = JSON.parse(await fs.readFile(metaPath, "utf8"));
        const entry = this.#hydrateEntry(raw, metaPath);
        if (entry) loaded.push(entry);
      } catch {
        await fs.rm(metaPath, { force: true }).catch(() => {});
      }
    }

    loaded.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
    this.#index.clear();
    for (const entry of loaded) {
      this.#index.set(`${entry.jid}:${entry.id}`, entry);
    }
    await this.prune();
  }

  async prune(now = Date.now()) {
    let removed = 0;
    for (const [key, entry] of [...this.#index.entries()]) {
      if (entry.savedAt && now - entry.savedAt > this.#ttlMs) {
        this.#index.delete(key);
        if (entry.filePath) await fs.rm(entry.filePath, { force: true }).catch(() => {});
        if (entry.metaPath) await fs.rm(entry.metaPath, { force: true }).catch(() => {});
        removed += 1;
      }
    }

    const diskEntries = [...this.#index.entries()]
      .filter(([, entry]) => !entry.unavailable)
      .sort((a, b) => (a[1].savedAt || 0) - (b[1].savedAt || 0));

    while (diskEntries.length > this.#maxEntries) {
      const [oldestKey, oldest] = diskEntries.shift();
      this.#index.delete(oldestKey);
      if (oldest.filePath) await fs.rm(oldest.filePath, { force: true }).catch(() => {});
      if (oldest.metaPath) await fs.rm(oldest.metaPath, { force: true }).catch(() => {});
      removed += 1;
    }

    return removed;
  }

  lookup(jid, id) {
    if (!jid || !id) return null;
    const key = `${jid}:${id}`;
    const entry = this.#index.get(key);
    if (!entry) return null;
    if (entry.savedAt && Date.now() - entry.savedAt > this.#ttlMs) {
      this.#index.delete(key);
      if (entry.filePath) fs.rm(entry.filePath, { force: true }).catch(() => {});
      if (entry.metaPath) fs.rm(entry.metaPath, { force: true }).catch(() => {});
      return null;
    }
    return entry;
  }

  stats() {
    const cfg = this.#store?.get?.() || { global: false, chats: {} };
    let cached = 0;
    for (const entry of this.#index.values()) {
      if (!entry.unavailable) cached += 1;
    }
    return {
      cached,
      totalIndexed: this.#index.size,
      global: Boolean(cfg.global),
      chatOverrides: Object.keys(cfg.chats || {}).length
    };
  }

  async capture(rawMessage, sock) {
    const jid = rawMessage?.key?.remoteJid;
    const id = rawMessage?.key?.id;
    if (!jid || !id) return null;

    const detected = detectViewOnce(rawMessage);
    if (!detected) return null;

    const cacheKey = `${jid}:${id}`;
    const existing = this.lookup(jid, id);
    if (existing) return existing;

    if (detected.unavailable) {
      const stubEntry = { id, jid, unavailable: true, kind: detected.kind, savedAt: Date.now() };
      this.#index.set(cacheKey, stubEntry);
      return stubEntry;
    }

    let fileName = null;
    let filePath = null;
    const stem = cacheStem(cacheKey);
    if (this.#cacheDir) {
      await fs.mkdir(this.#cacheDir, { recursive: true });
    }

    try {
      const buf = await this.#downloader(
        { key: rawMessage.key, message: { [detected.kind]: detected.node } },
        sock
      );
      if (this.#cacheDir && Buffer.isBuffer(buf) && buf.length > 0 && buf.length <= MAX_MEDIA_BYTES) {
        fileName = `${stem}${extForMedia(detected.kind, detected.mimetype)}`;
        filePath = path.join(this.#cacheDir, fileName);
        await fs.writeFile(filePath, buf);
      }
    } catch (err) {
      this.#log?.warn?.(`viewonce cache download failed (${id}): ${err.message}`);
    }

    const stripped = stripViewOnceMessage(detected.inner, detected.kind);
    const strippedProto = stripped
      ? proto.Message.toObject(proto.Message.fromObject(stripped), {
          bytes: String,
          longs: Number,
          defaults: false
        })
      : null;

    const record = {
      id,
      jid,
      unavailable: false,
      kind: detected.kind,
      mimetype: detected.mimetype,
      caption: detected.caption,
      ptt: detected.ptt,
      seconds: detected.seconds,
      fileName,
      strippedProto,
      originalQuote: detected.originalQuote || null,
      savedAt: Date.now()
    };

    const metaPath = this.#cacheDir ? path.join(this.#cacheDir, `${stem}.json`) : null;
    if (metaPath) {
      await fs.writeFile(metaPath, JSON.stringify(record), "utf8");
    }

    const entry = { ...record, metaPath, filePath };
    this.#index.set(cacheKey, entry);
    await this.prune();

    if (
      !rawMessage.key.fromMe &&
      !isSelfFrame(rawMessage) &&
      !this.#isSilentMode(sock) &&
      this.#store?.isEnabled?.(jid) &&
      !this.#revealed.has(cacheKey)
    ) {
      this.#markRevealed(cacheKey);
      try {
        await this.reveal({ sock, targetJid: jid, rawMessage, entry, quoted: rawMessage });
      } catch (err) {
        this.#log?.warn?.(`viewonce auto-reveal failed (${id}): ${err.message}`);
      }
    }

    return entry;
  }

  async reveal({ sock, targetJid, rawMessage = null, entry = null, quoted = null } = {}) {
    const resolvedEntry =
      entry || (rawMessage?.key?.id ? this.lookup(targetJid, rawMessage.key.id) : null);
    const detected = rawMessage ? detectViewOnce(rawMessage) : null;

    if (
      (resolvedEntry?.unavailable && (!detected || detected.unavailable)) ||
      (!resolvedEntry && detected?.unavailable)
    ) {
      throw new Error("View-once media unavailable (WhatsApp withheld mediaKey for this device).");
    }

    let buffer = null;
    if (resolvedEntry?.filePath) {
      try {
        const disk = await fs.readFile(resolvedEntry.filePath);
        if (disk.length > 0) buffer = disk;
      } catch {
        buffer = null;
      }
    }

    if (!buffer && detected && !detected.unavailable) {
      try {
        const live = await this.#downloader(
          { key: rawMessage.key, message: { [detected.kind]: detected.node } },
          sock
        );
        if (Buffer.isBuffer(live) && live.length > 0) buffer = live;
      } catch (err) {
        this.#log?.warn?.(`viewonce live download failed: ${err.message}`);
      }
    }

    const kind =
      (detected && !detected.unavailable ? detected.kind : null) || resolvedEntry?.kind || "imageMessage";
    const meta = {
      caption: resolvedEntry?.caption ?? detected?.caption ?? "",
      mimetype: resolvedEntry?.mimetype || detected?.mimetype || "",
      ptt: resolvedEntry?.ptt ?? detected?.ptt ?? false,
      seconds: resolvedEntry?.seconds ?? detected?.seconds
    };

    const orig = resolvedEntry?.originalQuote || detected?.originalQuote || null;
    const targetQuote = orig
      ? { key: orig.key, message: proto.Message.fromObject(orig.message) }
      : quoted;

    if (buffer) {
      const payload = buildSendPayload(kind, buffer, meta);
      await sock.sendMessage(targetJid, payload, targetQuote ? { quoted: targetQuote } : {});
      return { method: "buffer", kind, bytes: buffer.length };
    }

    const strippedRaw =
      detected && !detected.unavailable
        ? stripViewOnceMessage(detected.inner, detected.kind)
        : null;
    const relayMsg = strippedRaw
      ? proto.Message.fromObject(strippedRaw)
      : resolvedEntry?.strippedProto
        ? proto.Message.fromObject(resolvedEntry.strippedProto)
        : null;

    if (relayMsg && relayMsg[kind] && typeof sock.relayMessage === "function") {
      if (targetQuote) {
        const qCtx = quoteInfo(targetQuote?.rawMessage || targetQuote);
        if (qCtx) {
          relayMsg[kind].contextInfo = {
            ...(relayMsg[kind].contextInfo || {}),
            ...qCtx
          };
        }
      }
      await sock.relayMessage(targetJid, relayMsg, {});
      return { method: "relay", kind, bytes: 0 };
    }

    throw new Error("Failed to download or relay view-once media.");
  }
}
