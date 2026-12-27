import util from "node:util";
import {
  areJidsSameUser,
  getContentType,
  isJidGroup,
  jidDecode,
  jidNormalizedUser,
  normalizeMessageContent
} from "baileys";
import { FORM_NATIVE_FLOW, parseFormAnswers } from "#tsushin/yoshiki.js";

export function unwrapMessage(message) {
  if (!message || typeof message !== "object") return null;
  return normalizeMessageContent(message) || message;
}

export function phoneDigits(jid) {
  if (!jid) return "";
  return String(jid).split("@")[0].split(":")[0].replace(/\D/g, "");
}

export function jidUser(jid) {
  if (!jid) return "";
  return String(jid).split("@")[0].split(":")[0].trim();
}

export function formatMention(jid) {
  const user = jidUser(jid);
  return user ? `@${user}` : "@member";
}

export function resolveGroupMentionJid(candidate, roomMeta = null) {
  if (!candidate) return "";
  const raw = String(candidate);
  const normalized = jidNormalizedUser(raw) || raw;
  const members = Array.isArray(roomMeta?.participants) ? roomMeta.participants : [];
  if (!members.length) return normalized;

  const targetDigits = phoneDigits(normalized);
  for (const p of members) {
    const ids = [p?.id, p?.lid, p?.phoneNumber].filter(Boolean);
    for (const id of ids) {
      if (areJidsSameUser(id, normalized)) {
        return jidNormalizedUser(p.id) || p.id;
      }
      const memberDigits = phoneDigits(id);
      if (targetDigits && memberDigits && targetDigits === memberDigits) {
        return jidNormalizedUser(p.id) || p.id;
      }
    }
  }
  return normalized;
}

export function decodeKind(message) {
  const inner = unwrapMessage(message);
  if (!inner || typeof inner !== "object") return null;
  const detected = getContentType(inner);
  if (detected) return detected;
  if (inner.eventMessage) return "eventMessage";
  if (inner.eventInviteMessage) return "eventInviteMessage";
  return null;
}

export function decodeAction(message) {
  const inner = unwrapMessage(message);
  if (!inner || typeof inner !== "object") return null;

  if (inner.buttonsResponseMessage) {
    return {
      kind: "button",
      id: inner.buttonsResponseMessage.selectedButtonId || "",
      label: inner.buttonsResponseMessage.selectedDisplayText || ""
    };
  }

  if (inner.templateButtonReplyMessage) {
    return {
      kind: "template",
      id: inner.templateButtonReplyMessage.selectedId || "",
      label: inner.templateButtonReplyMessage.selectedDisplayText || ""
    };
  }

  const rawParams = inner.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (rawParams) {
    try {
      const parsed = JSON.parse(rawParams);
      const flowName = inner.interactiveResponseMessage?.nativeFlowResponseMessage?.name || "";
      const answers = flowName === FORM_NATIVE_FLOW ? parseFormAnswers(parsed) : undefined;
      return {
        kind: "interactive",
        id: String(parsed.id || parsed.selected_id || ""),
        label: inner.interactiveResponseMessage?.body?.text || String(parsed.display_text || ""),
        ...(flowName ? { name: flowName } : {}),
        ...(answers ? { answers } : {})
      };
    } catch {
      return null;
    }
  }

  if (inner.listResponseMessage) {
    return {
      kind: "list",
      id: String(inner.listResponseMessage.singleSelectReply?.selectedRowId || ""),
      label: inner.listResponseMessage.title || ""
    };
  }

  return null;
}

export function decodeText(message, kind = decodeKind(message)) {
  const inner = unwrapMessage(message);
  if (!inner || typeof inner !== "object") return "";
  if (typeof inner.conversation === "string") return inner.conversation;
  const node = kind ? inner[kind] : null;
  if (!node || typeof node !== "object") return "";
  return (
    node.text ||
    node.caption ||
    node.name ||
    node.eventTitle ||
    node.description ||
    node.body?.text ||
    node.message?.imageMessage?.caption ||
    node.message?.videoMessage?.caption ||
    node.message?.documentMessage?.caption ||
    ""
  );
}

export function decodeSender(raw, sock, people) {
  const key = raw?.key || {};
  const remote = String(key.remoteJid || "");
  const server = jidDecode(remote)?.server || "";
  let lid = null;
  let pn = null;
  let name = raw?.pushName || raw?.verifiedBizName || "";

  if (key.fromMe) {
    lid = sock?.user?.lid ? jidNormalizedUser(sock.user.lid) : null;
    pn = sock?.user?.id ? jidNormalizedUser(sock.user.id) : null;
    name = sock?.user?.name || name;
  } else if (server === "g.us" || isJidGroup(remote)) {
    const a = String(key.participant || raw?.participant || "");
    const b = String(key.participantAlt || raw?.participantAlt || "");
    if (a.endsWith("@lid")) {
      lid = a;
      pn = b.endsWith("@s.whatsapp.net") ? b : null;
    } else if (a.endsWith("@s.whatsapp.net")) {
      pn = a;
      lid = b.endsWith("@lid") ? b : null;
    } else if (b.endsWith("@lid")) {
      lid = b;
    } else if (b.endsWith("@s.whatsapp.net")) {
      pn = b;
    } else if (a) {
      lid = a;
    }
  } else if (server === "lid") {
    lid = remote;
    const alt = String(key.remoteJidAlt || key.participantAlt || raw?.participantAlt || "");
    pn = alt.endsWith("@s.whatsapp.net") ? alt : null;
  } else if (server === "s.whatsapp.net") {
    pn = remote;
    const alt = String(key.remoteJidAlt || key.participantAlt || raw?.participantAlt || "");
    lid = alt.endsWith("@lid") ? alt : null;
  } else if (remote) {
    const fallback = String(key.participant || raw?.participant || remote);
    if (fallback.endsWith("@lid")) lid = fallback;
    else pn = fallback;
  }

  let stored = null;
  if (people) {
    stored = people.upsert({ lid, pn, name });
    if (!pn && stored?.pn) pn = stored.pn;
    if (!lid && stored?.lid) lid = stored.lid;
  }

  const digits = phoneDigits(pn) || (lid && people?.digitsOf?.(lid)) || phoneDigits(lid);
  return { lid: lid || null, pn: pn || null, digits, name: name || stored?.name || "user" };
}

const INSPECT_CUSTOM = util.inspect.custom;

function shallowInspect(_depth, opts, inspect) {
  return inspect(this, { ...opts, customInspect: false, depth: 0 });
}

function isLeafValue(val) {
  if (!val || typeof val !== "object") return true;
  if (
    ArrayBuffer.isView(val) ||
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof Map ||
    val instanceof Set ||
    val instanceof WeakMap ||
    val instanceof WeakSet ||
    val instanceof Promise ||
    val instanceof Error
  ) {
    return true;
  }
  if (val.constructor?.name === "Long") return true;
  return false;
}

export function wrapInspect(root, { deep = true } = {}, seen = new WeakSet()) {
  if (isLeafValue(root) || seen.has(root)) return root;
  seen.add(root);

  if (
    !Array.isArray(root) &&
    Object.isExtensible(root) &&
    !Object.prototype.hasOwnProperty.call(root, INSPECT_CUSTOM)
  ) {
    Object.defineProperty(root, INSPECT_CUSTOM, {
      value: shallowInspect,
      enumerable: false,
      configurable: true
    });
  }

  if (!deep) return root;

  if (Array.isArray(root)) {
    for (let i = 0; i < root.length && i < 64; i++) {
      wrapInspect(root[i], { deep: true }, seen);
    }
    return root;
  }

  for (const key of Object.keys(root)) {
    wrapInspect(root[key], { deep: true }, seen);
  }
  return root;
}

class Quoted {
  constructor(props, raw) {
    Object.assign(this, props);
    Object.defineProperty(this, "raw", {
      value: raw,
      enumerable: false,
      writable: true,
      configurable: true
    });
  }
}

export function decodeQuoted(raw, sock, caches, people, store = null) {
  const msg = unwrapMessage(raw?.message);
  const kind = decodeKind(msg);
  const ctx = kind ? msg?.[kind]?.contextInfo : null;
  const qMsg = ctx?.quotedMessage;
  if (!qMsg || typeof qMsg !== "object") return null;

  const id = ctx?.stanzaId || "";
  const participant = ctx?.participant || "";
  const remoteJid = raw?.key?.remoteJid || "";
  const cached =
    (id && store?.loadMessage?.(remoteJid, id)) ||
    (id && caches?.messages ? caches.messages.get(`${remoteJid}:${id}`) : null) ||
    null;
  const resolved = unwrapMessage(cached?.message || qMsg);
  const qKind = decodeKind(resolved);
  const fromMe = Boolean(
    (sock?.user?.id && participant && areJidsSameUser(participant, sock.user.id)) ||
      (sock?.user?.lid && participant && areJidsSameUser(participant, sock.user.lid))
  );
  const person =
    (participant.endsWith("@lid") ? people?.byLid?.(participant) : people?.byPn?.(participant)) || null;
  const qKey = { id, remoteJid, participant, fromMe };
  const rawNode = wrapInspect({ key: qKey, message: resolved }, { deep: false });
  Object.defineProperty(rawNode, "fullMessage", {
    value: cached?.message || qMsg,
    enumerable: false,
    writable: true,
    configurable: true
  });
  const quoted = new Quoted(
    {
      key: qKey,
      kind: qKind,
      text: decodeText(resolved, qKind),
      sender: participant,
      digits: person?.pn ? phoneDigits(person.pn) : phoneDigits(participant),
      message: resolved
    },
    rawNode
  );
  return wrapInspect(quoted);
}

export function isSelfFrame(raw) {
  const id = String(raw?.key?.id || "");
  if (id.startsWith("YZK-")) return true;
  if (id.startsWith("BAE5") || id.startsWith("B24E") || id.startsWith("NJX-") || id.startsWith("META-")) {
    return true;
  }
  const msg = raw?.message || {};
  return Boolean(msg.buttonsMessage || msg.templateMessage || msg.listMessage || msg.interactiveMessage);
}
