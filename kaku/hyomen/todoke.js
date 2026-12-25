import crypto from "node:crypto";
import { jidNormalizedUser } from "baileys";
import {
  buildOrderQuote,
  hashBuffer,
  prepareAdThumb,
  prepareCardThumb,
  prepareHeaderImage,
  resolveSquareThumb
} from "#hyomen/monsho.js";

export const NATIVE_FLOW_NODES = [
  {
    tag: "biz",
    attrs: {},
    content: [
      {
        tag: "interactive",
        attrs: { type: "native_flow", v: "1" },
        content: [
          {
            tag: "native_flow",
            attrs: { v: "9", name: "mixed" }
          }
        ]
      }
    ]
  }
];

export function quoteInfo(rawMessage, mentions) {
  const info = {};
  if (rawMessage?.key) {
    info.stanzaId = rawMessage.key.id;
    info.participant = rawMessage.key.participant || rawMessage.key.remoteJid;
    if (rawMessage.key.remoteJid === "status@broadcast") {
      info.remoteJid = "status@broadcast";
    }
    info.quotedMessage = rawMessage.message;
  }
  if (Array.isArray(mentions) && mentions.length > 0) {
    info.mentionedJid = mentions;
  }
  return Object.keys(info).length ? info : undefined;
}

function normalizeThumb(raw) {
  if (!raw) return null;
  if (Buffer.isBuffer(raw)) return { buffer: raw, hash: hashBuffer(raw) };
  if (Buffer.isBuffer(raw.buffer)) {
    return { buffer: raw.buffer, hash: raw.hash || hashBuffer(raw.buffer) };
  }
  return null;
}

export async function sendSurface(frame, opts = {}) {
  const { sock, jid, rawMessage, runtime } = frame;
  const style = runtime?.stores?.style?.get?.() || {
    mode: runtime?.config?.displayMode || "ad",
    title: runtime?.config?.link?.title || "Yuzuken",
    description: runtime?.config?.link?.description || "minimal whatsapp engine",
    url: runtime?.config?.link?.url || "https://yuzuken.dev",
    thumbnail: true
  };

  const head = String(opts.head ?? runtime?.config?.botName ?? "Yuzuken").trim();
  const footer = String(opts.footer ?? opts.text ?? "").trim();
  const rawMentions = Array.isArray(opts.mentions) ? opts.mentions : [];
  const mentions = [
    ...new Set(rawMentions.filter(Boolean).map((j) => jidNormalizedUser(String(j)) || String(j)))
  ];
  const buttons = Array.isArray(opts.buttons) ? opts.buttons : [];
  const quoteOpt = opts.quoted === false ? undefined : { quoted: rawMessage };
  const plainText = head && footer ? `${head}\n\n${footer}` : footer || head;
  const thumb = style.thumbnail !== false ? normalizeThumb(opts.thumb) : null;
  const hasMentions = mentions.length > 0;

  if (
    opts.plain ||
    style.mode === "plain" ||
    (hasMentions && !buttons.length && style.mode !== "ad") ||
    (style.mode !== "ad" && typeof sock.relayMessage !== "function")
  ) {
    const payload = hasMentions ? { text: plainText, mentions } : { text: plainText };
    return sock.sendMessage(jid, payload, quoteOpt);
  }

  const loadAdThumb = async () => {
    if (style.thumbnail === false) return null;
    try {
      const sq = await resolveSquareThumb(runtime?.dirs);
      return sq ? await prepareAdThumb(sq) : null;
    } catch (thumbErr) {
      runtime?.log?.warn?.(`surface thumb (ad): ${thumbErr.message}`);
      return null;
    }
  };

  if (style.mode === "ad" && !buttons.length) {
    const adThumbBuf = await loadAdThumb();
    const botLabel = String(style.title || runtime?.config?.botName || "Yuzuken").trim();
    const adTitle = String(
      opts.title ||
        (head && !head.toLowerCase().startsWith(botLabel.toLowerCase())
          ? `${botLabel} · ${head}`
          : head || botLabel)
    ).trim();
    const adBody = String(
      opts.description || style.description || runtime?.config?.tagline || ""
    ).trim();
    const adUrl = String(
      opts.url || style.url || runtime?.config?.link?.url || "https://yuzuken.dev"
    ).trim();
    const externalAdReply = {
      title: adTitle,
      body: adBody,
      mediaType: 1,
      ...(adThumbBuf ? { thumbnail: adThumbBuf } : {}),
      sourceUrl: adUrl,
      renderLargerThumbnail: false,
      showAdAttribution: false
    };
    const orderQuote =
      opts.quoted === false
        ? undefined
        : buildOrderQuote({
            title: botLabel,
            message: head || botLabel,
            thumbnail: adThumbBuf
          });

    return sock.sendMessage(
      jid,
      {
        text: plainText,
        ...(hasMentions ? { mentions } : {}),
        contextInfo: {
          ...(hasMentions ? { mentionedJid: mentions } : {}),
          externalAdReply
        }
      },
      orderQuote ? { quoted: orderQuote } : {}
    );
  }

  if (style.mode === "card") {
    const url = opts.url || style.url || "https://yuzuken.dev";
    try {
      const extendedTextMessage = {
        text: `${url}\n\n${plainText}`,
        matchedText: url,
        title: opts.title || style.title || "Yuzuken",
        description: opts.description || style.description || "",
        previewType: "NONE",
        contextInfo: quoteInfo(opts.quoted === false ? null : rawMessage, mentions)
      };
      if (thumb) {
        try {
          extendedTextMessage.jpegThumbnail = await prepareCardThumb(thumb);
        } catch (thumbErr) {
          runtime?.log?.warn?.(`surface thumb (card): ${thumbErr.message}`);
        }
      }
      return await sock.relayMessage(
        jid,
        {
          extendedTextMessage,
          messageContextInfo: { messageSecret: crypto.randomBytes(32) }
        },
        {}
      );
    } catch (err) {
      runtime?.log?.warn?.(`surface fallback (${style.mode} -> plain): ${err.message}`);
      const payload = mentions.length ? { text: plainText, mentions } : { text: plainText };
      return sock.sendMessage(jid, payload, quoteOpt);
    }
  }

  // Interactive native_flow message (Baileys 7.3 compliant)
  const nativeFlowMessage = buttons.length
    ? { buttons, messageVersion: 1 }
    : { messageVersion: 1 };
  const interactiveMessage = {
    body: { text: head || "Yuzuken" },
    footer: { text: footer },
    nativeFlowMessage
  };
  if (thumb) {
    try {
      const imageMessage = await prepareHeaderImage(sock, thumb);
      if (imageMessage) {
        interactiveMessage.header = {
          imageMessage,
          hasMediaAttachment: true
        };
      }
    } catch (thumbErr) {
      runtime?.log?.warn?.(`surface thumb (footer): ${thumbErr.message}`);
    }
  }
  const quoteTarget =
    opts.quoted === false
      ? null
      : style.mode === "ad"
        ? buildOrderQuote({
            title: String(style.title || runtime?.config?.botName || "Yuzuken").trim(),
            message: head || String(style.title || runtime?.config?.botName || "Yuzuken").trim(),
            thumbnail: await loadAdThumb()
          })
        : rawMessage;
  const ctxInfo = quoteInfo(quoteTarget, mentions);
  if (ctxInfo) interactiveMessage.contextInfo = ctxInfo;

  try {
    return await sock.relayMessage(
      jid,
      {
        interactiveMessage,
        messageContextInfo: { messageSecret: crypto.randomBytes(32) }
      },
      { additionalNodes: NATIVE_FLOW_NODES }
    );
  } catch (err) {
    runtime?.log?.warn?.(`surface fallback (${style.mode} -> plain): ${err.message}`);
    const payload = mentions.length ? { text: plainText, mentions } : { text: plainText };
    return sock.sendMessage(jid, payload, quoteOpt);
  }
}
