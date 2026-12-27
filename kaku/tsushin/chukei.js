import crypto from "node:crypto";
import { getBizNodeForMessage, normalizeMessageContent, proto } from "baileys";
import { decodeKind, unwrapMessage } from "#tsushin/kaidoku.js";
import { NATIVE_FLOW_NODES } from "#hyomen/todoke.js";
import { FORM_BIZ_NODE, isFormInteractiveMessage } from "#tsushin/yoshiki.js";

const PROTO_MSG_KEYS = new Set(
  Object.getOwnPropertyNames(proto.Message.prototype).filter(
    (k) => k !== "constructor" && k !== "toJSON"
  )
);

const SEND_KEYS = new Set([
  "text",
  "image",
  "video",
  "audio",
  "sticker",
  "document",
  "react",
  "poll",
  "location",
  "contacts",
  "forward",
  "interactive"
]);

const SECRET_REQUIRED_KEYS = [
  "interactiveMessage",
  "pollCreationMessage",
  "pollCreationMessageV2",
  "pollCreationMessageV3",
  "eventMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "botForwardedMessage"
];

function isPlainObject(val) {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val) && !Buffer.isBuffer(val);
}

function reviveBuffers(val) {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (Buffer.isBuffer(val) || ArrayBuffer.isView(val)) return val;
  if (Array.isArray(val)) return val.map(reviveBuffers);
  if (val.type === "Buffer" && Array.isArray(val.data)) {
    return Buffer.from(val.data);
  }
  if (typeof val.__b64 === "string" && Object.keys(val).length === 1) {
    return Buffer.from(val.__b64, "base64");
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = reviveBuffers(v);
  }
  return out;
}

function cleanMessageObject(raw) {
  const inst = raw instanceof proto.Message ? raw : proto.Message.fromObject(reviveBuffers(raw));
  const obj = proto.Message.toObject(inst, { bytes: String, longs: Number, defaults: false });
  delete obj.senderKeyDistributionMessage;
  if (obj.deviceSentMessage?.message) {
    const ctx = obj.messageContextInfo;
    const inner = obj.deviceSentMessage.message;
    const next = { ...inner };
    if (ctx && !next.messageContextInfo) next.messageContextInfo = ctx;
    delete next.senderKeyDistributionMessage;
    return next;
  }
  return obj;
}

export function computeRelayNodes(message) {
  if (!message) return undefined;
  if (isFormInteractiveMessage(message)) return [FORM_BIZ_NODE];
  const bizNode = getBizNodeForMessage(message);
  if (bizNode) return [bizNode];

  const inner = normalizeMessageContent(message) || message;
  if (inner?.interactiveMessage) return [...NATIVE_FLOW_NODES];
  if (
    inner?.pollCreationMessage ||
    inner?.pollCreationMessageV2 ||
    inner?.pollCreationMessageV3
  ) {
    return [{ tag: "meta", attrs: { polltype: "creation" } }];
  }
  if (inner?.eventMessage) {
    return [{ tag: "meta", attrs: { event_type: "creation" } }];
  }
  return undefined;
}

export function extractQuotedMessage(frame) {
  const q = frame?.quoted;
  if (!q) {
    throw new Error("Reply to a message first.");
  }

  const id = q.key?.id || "";
  const storeHit = id ? frame.runtime?.store?.loadMessage?.(frame.jid, id) : null;
  const cacheHit = id ? frame.runtime?.stores?.caches?.messages?.get?.(`${frame.jid}:${id}`) : null;

  let rawMsg;
  let source;
  if (storeHit?.message) {
    rawMsg = storeHit.message;
    source = "store";
  } else if (cacheHit?.message) {
    rawMsg = cacheHit.message;
    source = "cache";
  } else if (q.raw?.fullMessage) {
    rawMsg = q.raw.fullMessage;
    source = "quoted.full";
  } else if (q.raw?.message) {
    rawMsg = q.raw.message;
    source = "quoted.raw";
  } else {
    rawMsg = q.message;
    source = "quoted";
  }

  const cleanObj = cleanMessageObject(rawMsg || {});
  const protoMsg = proto.Message.fromObject(cleanObj);
  const unwrapped = unwrapMessage(protoMsg);
  const kind =
    decodeKind(unwrapped) ||
    Object.keys(cleanObj).find((k) => k !== "messageContextInfo") ||
    "unknown";
  const additionalNodes = computeRelayNodes(protoMsg);

  return {
    source,
    key: q.key,
    kind,
    message: cleanObj,
    protoMessage: protoMsg,
    additionalNodes
  };
}

export function serializeCodeExport(extracted) {
  return {
    type: "yuzuken-code",
    kind: extracted.kind,
    ...(extracted.additionalNodes?.length ? { additionalNodes: extracted.additionalNodes } : {}),
    message: extracted.message
  };
}

function hasProtoMessageKey(obj) {
  if (!isPlainObject(obj)) return false;
  return Object.keys(obj).some((k) => k !== "messageContextInfo" && PROTO_MSG_KEYS.has(k));
}

export function isRelayOrSendJson(val) {
  if (!isPlainObject(val)) return false;
  if (val.type === "yuzuken-code" && isPlainObject(val.message)) return true;
  if (isPlainObject(val.message) && hasProtoMessageKey(val.message)) return true;
  if (hasProtoMessageKey(val)) return true;
  return Object.keys(val).some((k) => SEND_KEYS.has(k));
}

function needsMessageSecret(msgObj) {
  if (!isPlainObject(msgObj)) return false;
  if (msgObj.messageContextInfo) return true;
  const inner = normalizeMessageContent(msgObj) || msgObj;
  return SECRET_REQUIRED_KEYS.some((k) => Boolean(msgObj[k] || inner?.[k]));
}

export function reviveRelayPayload(rawObj, { targetJid = null } = {}) {
  const revived = reviveBuffers(rawObj);
  if (!isPlainObject(revived)) {
    throw new Error("Payload must be a JSON object.");
  }

  let explicitNodes = null;
  let additionalAttributes = null;
  let rawMsg = null;

  if (revived.type === "yuzuken-code" && isPlainObject(revived.message)) {
    rawMsg = revived.message;
    if (Array.isArray(revived.additionalNodes)) explicitNodes = revived.additionalNodes;
    if (isPlainObject(revived.additionalAttributes)) additionalAttributes = revived.additionalAttributes;
  } else if (isPlainObject(revived.message) && hasProtoMessageKey(revived.message)) {
    rawMsg = revived.message;
    if (Array.isArray(revived.additionalNodes)) explicitNodes = revived.additionalNodes;
    if (isPlainObject(revived.additionalAttributes)) additionalAttributes = revived.additionalAttributes;
  } else if (hasProtoMessageKey(revived)) {
    rawMsg = revived;
  } else if (Object.keys(revived).some((k) => SEND_KEYS.has(k))) {
    return { mode: "send", content: revived, targetJid };
  } else {
    throw new Error("Unrecognized message JSON structure.");
  }

  const msgObj = { ...rawMsg };
  delete msgObj.senderKeyDistributionMessage;
  if (msgObj.deviceSentMessage?.message) {
    const ctx = msgObj.messageContextInfo;
    const inner = { ...msgObj.deviceSentMessage.message };
    if (ctx && !inner.messageContextInfo) inner.messageContextInfo = ctx;
    delete inner.senderKeyDistributionMessage;
    Object.keys(msgObj).forEach((k) => delete msgObj[k]);
    Object.assign(msgObj, inner);
  }

  if (needsMessageSecret(msgObj)) {
    const prevCtx = isPlainObject(msgObj.messageContextInfo) ? msgObj.messageContextInfo : {};
    msgObj.messageContextInfo = {
      ...prevCtx,
      messageSecret: crypto.randomBytes(32)
    };
  }

  const protoMsg = proto.Message.fromObject(msgObj);
  const unwrapped = unwrapMessage(protoMsg);
  const kind =
    decodeKind(unwrapped) ||
    Object.keys(msgObj).find((k) => k !== "messageContextInfo") ||
    "unknown";
  const additionalNodes = explicitNodes?.length ? explicitNodes : computeRelayNodes(protoMsg);

  return {
    mode: "relay",
    kind,
    message: protoMsg,
    additionalNodes,
    additionalAttributes,
    targetJid
  };
}

export async function relayAnyMessage(sock, jid, payload, { quoted = null } = {}) {
  const dest = payload.targetJid || jid;
  if (payload.mode === "send") {
    return sock.sendMessage(dest, payload.content, quoted ? { quoted } : {});
  }
  const relayOpts = {
    ...(payload.additionalNodes?.length ? { additionalNodes: payload.additionalNodes } : {}),
    ...(payload.additionalAttributes ? { additionalAttributes: payload.additionalAttributes } : {})
  };
  return sock.relayMessage(dest, payload.message, relayOpts);
}
