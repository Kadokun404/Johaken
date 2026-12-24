import { areJidsSameUser, downloadMediaMessage, isJidGroup, prepareWAMessageMedia } from "baileys";
import {
  decodeAction,
  decodeKind,
  decodeQuoted,
  decodeSender,
  decodeText,
  isSelfFrame,
  phoneDigits,
  unwrapMessage
} from "#tsushin/kaidoku.js";
import { quoteInfo, sendSurface } from "#hyomen/todoke.js";
import { SheetBuilder } from "#hyomen/fuda.js";

const AUDIO_CACHE_TTL_MS = 25 * 60 * 1000;
const MAX_AUDIO_CACHE = 40;
const sockAudioCache = new WeakMap();

function getAudioEntry(sock, cacheKey) {
  if (!sock || !cacheKey) return null;
  const map = sockAudioCache.get(sock);
  if (!map) return null;
  const entry = map.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > AUDIO_CACHE_TTL_MS) {
    map.delete(cacheKey);
    return null;
  }
  return entry;
}

function setAudioEntry(sock, cacheKey, audioMessage) {
  if (!sock || !cacheKey || !audioMessage) return;
  let map = sockAudioCache.get(sock);
  if (!map) {
    map = new Map();
    sockAudioCache.set(sock, map);
  }
  if (map.has(cacheKey)) map.delete(cacheKey);
  while (map.size >= MAX_AUDIO_CACHE) {
    map.delete(map.keys().next().value);
  }
  map.set(cacheKey, { audioMessage, at: Date.now() });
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

export function createFrame({ rawMessage, sock, runtime, roomMeta = null }) {
  const key = rawMessage?.key || {};
  const jid = String(key.remoteJid || "");
  const isGroup = isJidGroup(jid);
  const message = rawMessage?.message || null;
  const kind = decodeKind(message);
  const text = decodeText(message, kind);
  const action = decodeAction(message);
  const sender = decodeSender(rawMessage, sock, runtime?.stores?.people);
  const quoted = decodeQuoted(rawMessage, sock, runtime?.stores?.caches, runtime?.stores?.people);

  const owners = runtime?.config?.ownerNumbers || new Set();
  const mappedDigits = sender.lid ? runtime?.stores?.people?.digitsOf?.(sender.lid) : "";
  const isOwner = Boolean(
    key.fromMe ||
      (sender.digits && owners.has(sender.digits)) ||
      (mappedDigits && owners.has(mappedDigits))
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

  const frame = {
    rawMessage,
    key,
    jid,
    isGroup,
    fromMe: Boolean(key.fromMe),
    isSelfFrame: isSelfFrame(rawMessage),
    kind,
    text,
    action,
    quoted,
    roomMeta,
    sender: sender.lid || sender.pn || jid,
    senderLid: sender.lid,
    senderPn: sender.pn,
    digits: sender.digits,
    pushName: sender.name,
    isOwner,
    isAdmin,
    isBotAdmin,
    prefix: "",
    alias: "",
    args: [],
    argText: "",
    cmd: null,
    sock,
    runtime,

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

    sendVideo(video, caption = "", opts = {}) {
      return sock.sendMessage(jid, { video, caption, ...opts }, { quoted: rawMessage });
    },

    hasAudioCache(cacheKey) {
      return Boolean(getAudioEntry(sock, cacheKey));
    },

    async sendAudio(audio, opts = {}) {
      const { cacheKey = "", mimetype = "audio/mpeg", ptt = false, seconds, fileName, ...rest } = opts;

      if (cacheKey && typeof sock.relayMessage === "function") {
        const cached = getAudioEntry(sock, cacheKey);
        if (cached) {
          try {
            const audioMessage = {
              ...cached.audioMessage,
              ptt: Boolean(ptt),
              ...(seconds ? { seconds } : {})
            };
            const ctx = quoteInfo(rawMessage);
            if (ctx) audioMessage.contextInfo = ctx;
            return await sock.relayMessage(jid, { audioMessage }, {});
          } catch {
            sockAudioCache.get(sock)?.delete(cacheKey);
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
            setAudioEntry(sock, cacheKey, prepared.audioMessage);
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
  };

  return frame;
}
