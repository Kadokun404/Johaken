import { areJidsSameUser, downloadMediaMessage, isJidGroup, prepareWAMessageMedia } from "baileys";
import {
  decodeAction,
  decodeKind,
  decodeQuoted,
  decodeSender,
  decodeText,
  isSelfFrame,
  phoneDigits,
  unwrapMessage,
  wrapInspect
} from "#tsushin/kaidoku.js";
import { quoteInfo, sendSurface } from "#hyomen/todoke.js";
import { SheetBuilder } from "#hyomen/fuda.js";

const MEDIA_CACHE_TTL_MS = 25 * 60 * 1000;
const MAX_MEDIA_CACHE = 40;
const sockMediaCache = new WeakMap();

function getMediaEntry(sock, cacheKey) {
  if (!sock || !cacheKey) return null;
  const map = sockMediaCache.get(sock);
  if (!map) return null;
  const entry = map.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > MEDIA_CACHE_TTL_MS) {
    map.delete(cacheKey);
    return null;
  }
  return entry;
}

function setMediaEntry(sock, cacheKey, media) {
  if (!sock || !cacheKey || !media) return;
  let map = sockMediaCache.get(sock);
  if (!map) {
    map = new Map();
    sockMediaCache.set(sock, map);
  }
  if (map.has(cacheKey)) map.delete(cacheKey);
  while (map.size >= MAX_MEDIA_CACHE) {
    map.delete(map.keys().next().value);
  }
  map.set(cacheKey, { media, at: Date.now() });
}

export function clearMediaCache(sock = null) {
  if (!sock) return 0;
  const map = sockMediaCache.get(sock);
  if (!map) return 0;
  const count = map.size;
  map.clear();
  return count;
}

function matchesAdmin(roomMeta, candidates = []) {
  const members = roomMeta?.participants || [];
  if (!members.length || !candidates.length) return false;
  for (const m of members) {
    if (m.admin !== "admin" && m.admin !== "superadmin") continue;
    for (const c of candidates) {
      if (
        (m.id && areJidsSameUser(m.id, c)) ||
        (m.lid && areJidsSameUser(m.lid, c)) ||
        (m.phoneNumber && areJidsSameUser(m.phoneNumber, c))
      ) {
        return true;
      }
      const md = phoneDigits(m.id || m.phoneNumber);
      const cd = phoneDigits(c);
      if (md && cd && md === cd) return true;
    }
  }
  return false;
}

class Frame {
  constructor(props) {
    Object.assign(this, props);
  }
}

function defineHidden(target, props) {
  const descriptors = {};
  for (const [k, v] of Object.entries(props)) {
    descriptors[k] = { value: v, enumerable: false, writable: true, configurable: true };
  }
  Object.defineProperties(target, descriptors);
  return target;
}

export function createFrame({ rawMessage, sock, runtime, roomMeta = null }) {
  const key = rawMessage?.key || {};
  const jid = String(key.remoteJid || "");
  const isGroup = isJidGroup(jid);
  const rawMsg = rawMessage?.message || null;
  const message = unwrapMessage(rawMsg);
  const kind = decodeKind(rawMsg);
  const text = decodeText(rawMsg, kind);
  const action = decodeAction(rawMsg);
  const sender = decodeSender(rawMessage, sock, runtime?.stores?.people);
  const quoted = decodeQuoted(
    rawMessage,
    sock,
    runtime?.stores?.caches,
    runtime?.stores?.people,
    runtime?.store
  );

  const owners = runtime?.config?.ownerNumbers || new Set();
  const botDigits = new Set(
    [runtime?.config?.botPhone, phoneDigits(sock?.user?.id)].filter(Boolean)
  );
  const mappedDigits = sender.lid ? runtime?.stores?.people?.digitsOf?.(sender.lid) : "";
  let roomDigits = "";
  if (isGroup && Array.isArray(roomMeta?.participants)) {
    const senderRef = sender.lid || key.participant || "";
    if (senderRef) {
      for (const p of roomMeta.participants) {
        if (
          (p?.id && areJidsSameUser(p.id, senderRef)) ||
          (p?.lid && areJidsSameUser(p.lid, senderRef))
        ) {
          if (p.phoneNumber) {
            roomDigits = phoneDigits(p.phoneNumber);
            if (sender.lid && runtime?.stores?.people) {
              runtime.stores.people.upsert({ lid: sender.lid, pn: p.phoneNumber });
            }
            break;
          }
        }
      }
    }
  }
  const isBotSelf = Boolean(
    (sender.digits && botDigits.has(sender.digits)) ||
      (mappedDigits && botDigits.has(mappedDigits)) ||
      (roomDigits && botDigits.has(roomDigits)) ||
      (sender.lid && sock?.user?.lid && areJidsSameUser(sender.lid, sock.user.lid))
  );
  const isOwner = Boolean(
    key.fromMe ||
      isBotSelf ||
      (sender.digits && owners.has(sender.digits)) ||
      (mappedDigits && owners.has(mappedDigits)) ||
      (roomDigits && owners.has(roomDigits))
  );

  const senderIds = [sender.pn, sender.lid, key.participant, key.participantAlt].filter(Boolean);
  const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
  const isAdmin = isGroup ? matchesAdmin(roomMeta, senderIds) : false;
  const isBotAdmin = isGroup ? matchesAdmin(roomMeta, botIds) : false;

  if (runtime?.stores?.threads && jid) {
    runtime.stores.threads.upsert({
      jid,
      name: isGroup ? roomMeta?.subject || null : sender.name,
      isGroup
    });
  }

  const frame = new Frame({
    key,
    jid,
    isGroup,
    fromMe: Boolean(key.fromMe),
    sender: sender.lid || sender.pn || jid,
    ...(sender.lid ? { senderLid: sender.lid } : {}),
    ...(sender.pn ? { senderPn: sender.pn } : {}),
    digits: sender.digits,
    pushName: sender.name,
    isOwner,
    ...(isGroup ? { isAdmin, isBotAdmin } : {}),
    kind,
    text,
    ...(action ? { action } : {}),
    prefix: "",
    alias: "",
    args: [],
    argText: "",
    message,
    quoted
  });

  defineHidden(frame, {
    rawMessage,
    roomMeta,
    sock,
    runtime,
    cmd: null,
    isSelfFrame: isSelfFrame(rawMessage),
    ...(!sender.lid ? { senderLid: null } : {}),
    ...(!sender.pn ? { senderPn: null } : {}),
    ...(!action ? { action: null } : {}),
    ...(!isGroup ? { isAdmin: false, isBotAdmin: false } : {}),

    reply(footer, opts = {}) {
      return sendSurface(frame, { ...opts, footer });
    },

    plain(textValue, opts = {}) {
      const payload = typeof textValue === "string" ? { text: textValue } : textValue;
      const sendOpts = opts.quoted === false ? {} : { quoted: rawMessage, ...opts };
      return sock.sendMessage(jid, payload, sendOpts);
    },

    ok(messageText, opts = {}) {
      return sendSurface(frame, { ...opts, head: "Done", footer: messageText });
    },

    err(messageText, opts = {}) {
      return sendSurface(frame, { ...opts, head: "Error", footer: messageText });
    },

    note(messageText, opts = {}) {
      return sendSurface(frame, { ...opts, head: "Notice", footer: messageText });
    },

    react(emoji) {
      return sock.sendMessage(jid, { react: { text: String(emoji || ""), key } });
    },

    edit(targetKey, nextText) {
      return sock.sendMessage(jid, { text: String(nextText || ""), edit: targetKey });
    },

    drop(targetKey = key) {
      return sock.sendMessage(jid, { delete: targetKey });
    },

    sendImage(image, caption = "", opts = {}) {
      return sock.sendMessage(jid, { image, caption, ...opts }, { quoted: rawMessage });
    },

    hasVideoCache(cacheKey) {
      return Boolean(getMediaEntry(sock, `video:${cacheKey}`));
    },

    async sendVideo(video, caption = "", opts = {}) {
      const { cacheKey = "", mimetype = "video/mp4", seconds, ...rest } = opts;
      const storeKey = cacheKey ? `video:${cacheKey}` : "";

      if (storeKey && typeof sock.relayMessage === "function") {
        const cached = getMediaEntry(sock, storeKey);
        if (cached) {
          try {
            const videoMessage = {
              ...cached.media,
              caption: String(caption || ""),
              ...(seconds ? { seconds } : {})
            };
            const ctx = quoteInfo(rawMessage);
            if (ctx) videoMessage.contextInfo = ctx;
            return await sock.relayMessage(jid, { videoMessage }, {});
          } catch {
            sockMediaCache.get(sock)?.delete(storeKey);
            if (!video) throw new Error("Cached video handle expired.");
          }
        }

        if (video && typeof sock.waUploadToServer === "function") {
          const mediaInput = {
            video,
            mimetype,
            caption: String(caption || ""),
            ...(seconds ? { seconds } : {})
          };
          const prepared = await prepareWAMessageMedia(mediaInput, {
            upload: sock.waUploadToServer
          });
          if (prepared?.videoMessage) {
            setMediaEntry(sock, storeKey, prepared.videoMessage);
            const videoMessage = { ...prepared.videoMessage, caption: String(caption || "") };
            const ctx = quoteInfo(rawMessage);
            if (ctx) videoMessage.contextInfo = ctx;
            return await sock.relayMessage(jid, { videoMessage }, {});
          }
        }
      }

      if (!video) throw new Error("Video buffer is required.");
      return sock.sendMessage(
        jid,
        { video, caption, mimetype, ...(seconds ? { seconds } : {}), ...rest },
        { quoted: rawMessage }
      );
    },

    hasAudioCache(cacheKey) {
      return Boolean(getMediaEntry(sock, `audio:${cacheKey}`));
    },

    async sendAudio(audio, opts = {}) {
      const { cacheKey = "", mimetype = "audio/mpeg", ptt = false, seconds, fileName, ...rest } = opts;
      const storeKey = cacheKey ? `audio:${cacheKey}` : "";

      if (storeKey && typeof sock.relayMessage === "function") {
        const cached = getMediaEntry(sock, storeKey);
        if (cached) {
          try {
            const audioMessage = {
              ...cached.media,
              ptt: Boolean(ptt),
              ...(seconds ? { seconds } : {})
            };
            const ctx = quoteInfo(rawMessage);
            if (ctx) audioMessage.contextInfo = ctx;
            return await sock.relayMessage(jid, { audioMessage }, {});
          } catch {
            sockMediaCache.get(sock)?.delete(storeKey);
            if (!audio) throw new Error("Cached audio handle expired.");
          }
        }

        if (audio && typeof sock.waUploadToServer === "function") {
          const mediaInput = {
            audio,
            mimetype,
            ptt: Boolean(ptt),
            ...(seconds ? { seconds } : {})
          };
          const prepared = await prepareWAMessageMedia(mediaInput, {
            upload: sock.waUploadToServer
          });
          if (prepared?.audioMessage) {
            setMediaEntry(sock, storeKey, prepared.audioMessage);
            const audioMessage = { ...prepared.audioMessage };
            const ctx = quoteInfo(rawMessage);
            if (ctx) audioMessage.contextInfo = ctx;
            return await sock.relayMessage(jid, { audioMessage }, {});
          }
        }
      }

      if (!audio) throw new Error("Audio buffer is required.");
      const payload = {
        audio,
        mimetype,
        ptt: Boolean(ptt),
        ...(seconds ? { seconds } : {}),
        ...(fileName ? { fileName } : {}),
        ...rest
      };
      return sock.sendMessage(jid, payload, { quoted: rawMessage });
    },

    sendSticker(sticker, opts = {}) {
      return sock.sendMessage(jid, { sticker, ...opts }, { quoted: rawMessage });
    },

    sendDoc(document, { fileName = "file", mimetype = "application/octet-stream", caption = "" } = {}) {
      return sock.sendMessage(jid, { document, fileName, mimetype, caption }, { quoted: rawMessage });
    },

    async sendAlbum(items = [], opts = {}) {
      const list = Array.isArray(items) ? items.filter(Boolean) : [];
      if (!list.length) return { parent: null, count: 0 };
      const sendOpts = opts.quoted === false ? {} : { quoted: rawMessage, ...opts };
      if (list.length === 1) {
        const parent = await sock.sendMessage(jid, list[0], sendOpts);
        return { parent, count: 1 };
      }
      const expectedImageCount = list.filter((i) => i.image).length;
      const expectedVideoCount = list.filter((i) => i.video).length;
      const parent = await sock.sendMessage(
        jid,
        { album: { expectedImageCount, expectedVideoCount } },
        sendOpts
      );
      for (const item of list) {
        await sock.sendMessage(jid, { ...item, association: { type: "MEDIA_ALBUM", parent } });
      }
      return { parent, count: list.length };
    },

    sheet() {
      return new SheetBuilder(sock, jid, rawMessage);
    },

    pickMedia(kinds) {
      const allowed = kinds instanceof Set ? kinds : new Set(Array.isArray(kinds) ? kinds : [kinds]);
      if (allowed.has(kind)) {
        const inner = unwrapMessage(rawMessage?.message);
        return { kind, node: inner?.[kind] || null, target: rawMessage, isQuoted: false };
      }
      if (quoted && allowed.has(quoted.kind)) {
        const inner = unwrapMessage(quoted.raw?.message || quoted.message);
        return { kind: quoted.kind, node: inner?.[quoted.kind] || null, target: quoted, isQuoted: true };
      }
      return null;
    },

    download(target = rawMessage) {
      const node = target?.raw || target;
      return downloadMediaMessage(node, "buffer", {}, { reuploadRequest: sock?.updateMediaMessage });
    }
  });

  if (quoted) {
    defineHidden(quoted, { download: () => frame.download(quoted) });
  }

  wrapInspect(rawMessage, { deep: true });
  wrapInspect(message, { deep: true });
  wrapInspect(key, { deep: true });
  if (action) wrapInspect(action, { deep: true });
  if (roomMeta) wrapInspect(roomMeta, { deep: false });
  wrapInspect(frame, { deep: false });

  return frame;
}
