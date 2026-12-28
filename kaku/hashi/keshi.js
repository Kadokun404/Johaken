import {
  areJidsSameUser,
  downloadMediaMessage,
  isJidGroup,
  proto,
  WAMessageStubType
} from "baileys";
import {
  decodeKind,
  decodeText,
  formatMention,
  isSelfFrame,
  resolveGroupMentionJid,
  unwrapMessage
} from "#tsushin/kaidoku.js";
import { detectViewOnce } from "#hashi/ichido.js";
import { LruCache } from "#kura/kioku.js";

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const REVOKE_TYPES = new Set([
  0,
  35,
  proto.Message.ProtocolMessage.Type.REVOKE,
  proto.Message.ProtocolMessage.Type.MESSAGE_UNSCHEDULE
]);
const IGNORED_KINDS = new Set([
  "protocolMessage",
  "reactionMessage",
  "senderKeyDistributionMessage",
  "encReactionMessage"
]);

export function extractRevokeFromProtocol(rawMessage) {
  const inner = unwrapMessage(rawMessage?.message);
  const pm = inner?.protocolMessage;
  if (!pm || !REVOKE_TYPES.has(pm.type)) return null;
  const targetId = pm.key?.id;
  const jid = pm.key?.remoteJid || rawMessage?.key?.remoteJid;
  if (!jid || !targetId) return null;
  return {
    jid: String(jid),
    targetId: String(targetId),
    revokeKey: rawMessage?.key || pm.key || null
  };
}

function fileLengthOf(node) {
  const raw = node?.fileLength;
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === "object" && typeof raw.toNumber === "function") return raw.toNumber();
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

function buildFallbackDetails(kind, inner) {
  if (kind === "locationMessage" || kind === "liveLocationMessage") {
    const loc = inner?.[kind];
    if (loc && (loc.degreesLatitude !== undefined || loc.degreesLongitude !== undefined)) {
      const label = [loc.name, loc.address].filter(Boolean).join(" — ");
      const coords = `${loc.degreesLatitude ?? "?"}, ${loc.degreesLongitude ?? "?"}`;
      return label ? `${label}\n${coords}` : coords;
    }
  }
  const text = String(decodeText(inner, kind) || "").trim();
  return text;
}

export class AntiDeleteAdapter {
  #store;
  #stores;
  #waStore;
  #config;
  #log;
  #downloader;
  #seen = new LruCache(200, 5 * 60 * 1000);
  #recovered = 0;

  constructor({
    store,
    stores = null,
    waStore = null,
    config = null,
    log = null,
    downloader = null
  } = {}) {
    this.#store = store;
    this.#stores = stores;
    this.#waStore = waStore;
    this.#config = config;
    this.#log = log;
    this.#downloader =
      typeof downloader === "function"
        ? downloader
        : (msg, sock) =>
            downloadMediaMessage(msg, "buffer", {}, { reuploadRequest: sock?.updateMediaMessage });
  }

  #isSilentMode(sock = null) {
    const isPublic = this.#stores?.botMode?.isPublic?.() ?? true;
    if (!isPublic) return true;
    const activeBotName = sock?.user?.name || this.#config?.botName || "";
    return Boolean(this.#stores?.botLock?.isLocked?.(activeBotName));
  }

  prune() {
    return this.#seen.prune();
  }

  stats() {
    const cfg = this.#store?.get?.() || { global: false, chats: {} };
    return {
      recovered: this.#recovered,
      global: Boolean(cfg.global),
      chatOverrides: Object.keys(cfg.chats || {}).length
    };
  }

  #findOriginal(jid, targetId) {
    const cached = this.#stores?.caches?.messages?.get?.(`${jid}:${targetId}`);
    if (cached?.message) return cached;

    const stored = this.#waStore?.loadMessage?.(jid, targetId);
    if (stored?.message) return stored;
    if (stored?.deletedMessage) {
      return {
        ...stored,
        key: stored.deletedKey || stored.key,
        message: stored.deletedMessage
      };
    }
    return null;
  }

  async #downloadSafely(kind, node, originalKey, sock) {
    const length = fileLengthOf(node);
    if (length > MAX_MEDIA_BYTES) return null;
    try {
      const buf = await this.#downloader(
        { key: originalKey, message: { [kind]: node } },
        sock
      );
      if (Buffer.isBuffer(buf) && buf.length > 0 && buf.length <= MAX_MEDIA_BYTES) {
        return buf;
      }
      return null;
    } catch (err) {
      this.#log?.warn?.(`antidelete download failed (${kind}): ${err.message}`);
      return null;
    }
  }

  async handleRevoke({ jid, targetId, revokeKey = null } = {}, sock, { recentDeletes = null } = {}) {
    if (!jid || !targetId || jid === "status@broadcast") return null;
    const dedupeKey = `${jid}:${targetId}`;
    if (this.#seen.has(dedupeKey)) return null;

    if (recentDeletes?.has?.(dedupeKey)) {
      this.#seen.set(dedupeKey, true);
      return null;
    }
    if (String(targetId).startsWith("YZK-")) return null;
    if (this.#isSilentMode(sock)) return null;
    if (!this.#store?.isEnabled?.(jid)) return null;

    const original = this.#findOriginal(jid, targetId);
    if (!original?.message) return null;
    if (original.key?.fromMe || isSelfFrame(original)) return null;
    if (detectViewOnce(original)) return null;

    const inner = unwrapMessage(original.message);
    const kind = decodeKind(original.message);
    if (!kind || IGNORED_KINDS.has(kind)) return null;

    this.#seen.set(dedupeKey, true);

    const isGroup = isJidGroup(jid);
    const roomMeta = isGroup ? this.#stores?.caches?.roomMeta?.get?.(jid) : null;
    const rawSender = isGroup ? original.key?.participant || original.participant || "" : jid;
    const senderMentionJid = rawSender ? resolveGroupMentionJid(rawSender, roomMeta) : "";
    const rawActor = isGroup ? revokeKey?.participant || "" : "";
    const actorMentionJid =
      rawActor && senderMentionJid && !areJidsSameUser(rawActor, senderMentionJid)
        ? resolveGroupMentionJid(rawActor, roomMeta)
        : "";
    const mentions = [...new Set([senderMentionJid, actorMentionJid].filter(Boolean))];

    const headerLine = actorMentionJid
      ? `From: ${formatMention(senderMentionJid)} (deleted by ${formatMention(actorMentionJid)})`
      : `From: ${senderMentionJid ? formatMention(senderMentionJid) : original.pushName || "Unknown"}`;

    const node = inner?.[kind];

    if (kind === "conversation" || kind === "extendedTextMessage") {
      const text = String(decodeText(inner, kind) || "").trim();
      const body = text ? `*Anti-Delete*\n${headerLine}\n\n${text}` : `*Anti-Delete*\n${headerLine}`;
      await sock.sendMessage(jid, { text: body, mentions });
      this.#recovered += 1;
      return { kind, jid, targetId };
    }

    if (kind === "imageMessage" && node) {
      const buf = await this.#downloadSafely(kind, node, original.key, sock);
      if (buf) {
        const origCap = String(node.caption || "").trim();
        const caption = origCap
          ? `*Anti-Delete*\n${headerLine}\n\n${origCap}`
          : `*Anti-Delete*\n${headerLine}`;
        await sock.sendMessage(jid, {
          image: buf,
          caption,
          mentions,
          ...(node.mimetype ? { mimetype: node.mimetype } : {})
        });
        this.#recovered += 1;
        return { kind, jid, targetId };
      }
    }

    if (kind === "videoMessage" && node) {
      const buf = await this.#downloadSafely(kind, node, original.key, sock);
      if (buf) {
        const origCap = String(node.caption || "").trim();
        const caption = origCap
          ? `*Anti-Delete*\n${headerLine}\n\n${origCap}`
          : `*Anti-Delete*\n${headerLine}`;
        await sock.sendMessage(jid, {
          video: buf,
          caption,
          mentions,
          mimetype: node.mimetype || "video/mp4",
          ...(node.gifPlayback ? { gifPlayback: true } : {})
        });
        this.#recovered += 1;
        return { kind, jid, targetId };
      }
    }

    if (kind === "audioMessage" && node) {
      const buf = await this.#downloadSafely(kind, node, original.key, sock);
      if (buf) {
        const label = node.ptt ? "Voice Note" : "Audio";
        const headerMsg = await sock.sendMessage(jid, {
          text: `*Anti-Delete · ${label}*\n${headerLine}`,
          mentions
        });
        await sock.sendMessage(
          jid,
          {
            audio: buf,
            mimetype: node.mimetype || "audio/ogg; codecs=opus",
            ptt: Boolean(node.ptt),
            ...(node.seconds ? { seconds: node.seconds } : {})
          },
          headerMsg ? { quoted: headerMsg } : {}
        );
        this.#recovered += 1;
        return { kind, jid, targetId };
      }
    }

    if (kind === "stickerMessage" && node) {
      const buf = await this.#downloadSafely(kind, node, original.key, sock);
      if (buf) {
        const headerMsg = await sock.sendMessage(jid, {
          text: `*Anti-Delete · Sticker*\n${headerLine}`,
          mentions
        });
        await sock.sendMessage(jid, { sticker: buf }, headerMsg ? { quoted: headerMsg } : {});
        this.#recovered += 1;
        return { kind, jid, targetId };
      }
    }

    if (kind === "documentMessage" && node) {
      const buf = await this.#downloadSafely(kind, node, original.key, sock);
      if (buf) {
        const origCap = String(node.caption || "").trim();
        const caption = origCap
          ? `*Anti-Delete*\n${headerLine}\n\n${origCap}`
          : `*Anti-Delete*\n${headerLine}`;
        await sock.sendMessage(jid, {
          document: buf,
          fileName: node.fileName || "file",
          mimetype: node.mimetype || "application/octet-stream",
          caption,
          mentions
        });
        this.#recovered += 1;
        return { kind, jid, targetId };
      }
    }

    const details = buildFallbackDetails(kind, inner);
    const fallbackText = [
      "*Anti-Delete*",
      headerLine,
      `Type: ${kind}`,
      ...(details ? ["", details] : [])
    ].join("\n");
    await sock.sendMessage(jid, { text: fallbackText, mentions });
    this.#recovered += 1;
    return { kind, jid, targetId };
  }

  async handleUpdates(updates, sock, opts = {}) {
    if (!Array.isArray(updates) || !updates.length) return [];
    const results = [];
    for (const item of updates) {
      const key = item?.key;
      const update = item?.update;
      if (!key?.remoteJid || !key?.id || !update) continue;
      const isRevoke =
        update.messageStubType === WAMessageStubType.REVOKE ||
        update.messageStubType === 1 ||
        update.message === null;
      if (!isRevoke) continue;
      const res = await this.handleRevoke(
        {
          jid: key.remoteJid,
          targetId: key.id,
          revokeKey: update.key || key
        },
        sock,
        opts
      );
      if (res) results.push(res);
    }
    return results;
  }

  async handleProtocolRevoke(rawMessage, sock, opts = {}) {
    const info = extractRevokeFromProtocol(rawMessage);
    if (!info) return null;
    return this.handleRevoke(info, sock, opts);
  }
}
