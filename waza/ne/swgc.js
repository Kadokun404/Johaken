import crypto from "node:crypto";
import { generateWAMessageContent, isJidGroup } from "baileys";
import { toOpus, waveform } from "#hashi/oto.js";

const COLORS = Object.freeze({
  biru: 0x1e88e5,
  blue: 0x1e88e5,
  hijau: 0x25d366,
  green: 0x25d366,
  kuning: 0xffd600,
  yellow: 0xffd600,
  jingga: 0xff9100,
  orange: 0xff9100,
  merah: 0xe53935,
  red: 0xe53935,
  ungu: 0x8e24aa,
  purple: 0x8e24aa,
  abu: 0x9e9e9e,
  gray: 0x9e9e9e,
  grey: 0x9e9e9e,
  hitam: 0x000000,
  black: 0x000000,
  putih: 0xffffff,
  white: 0xffffff,
  cyan: 0x00bcd4
});

const RANDOM_COLOR_KEYS = Object.freeze([
  "biru",
  "hijau",
  "kuning",
  "jingga",
  "merah",
  "ungu",
  "abu",
  "hitam",
  "putih",
  "cyan"
]);

const FONTS = Object.freeze({
  sans: 0,
  bold: 6,
  script: 7,
  serif: 8,
  tebal: 9,
  mono: 10
});

const MEDIA_RE = /^(image|video|audio|sticker)Message$/;
const EMOJI_RE = /^\p{Extended_Pictographic}/u;
const GROUP_LINK_RE = /chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/i;

const toArgb = (c) => (0xff000000 | c) >>> 0;

function buildStatusContext(listName, listEmoji) {
  return {
    expiration: 86400,
    disappearingMode: { initiator: 0 },
    featureEligibilities: {
      cannotBeRanked: false,
      canBeReshared: true,
      canReceiveMultiReact: true
    },
    statusSourceType: 4,
    statusAttributions: [{ type: 10 }],
    isGroupStatus: true,
    statusAudienceMetadata: { audienceType: 2, listName, listEmoji }
  };
}

function isTargetToken(token) {
  return /chat\.whatsapp\.com\//i.test(token) || /@g\.us$/i.test(token) || /^\d{10,}$/.test(token);
}

export function parseSwgcArgs(argText = "", { hasMedia = false, quotedText = "" } = {}) {
  let raw = String(argText || "").trim();
  let explicitCaption = "";

  if (hasMedia && raw) {
    const pipeCap = raw.match(/^(?:-c|--cap)\s+([^|]+)(?:\|([\s\S]*))?$/i);
    if (pipeCap) {
      explicitCaption = pipeCap[1].trim();
      raw = (pipeCap[2] || "").trim();
    } else {
      const inlineCap = raw.match(/^(.*?)(?:^|\s)(?:-c|--cap)\s+([\s\S]+)$/i);
      if (inlineCap) {
        raw = inlineCap[1].trim();
        explicitCaption = inlineCap[2].trim();
      }
    }
  }

  const tokens = raw
    ? (hasMedia && !raw.includes("|") ? raw.split(/\s+/) : raw.split("|"))
        .map((v) => v.trim())
        .filter(Boolean)
    : [];

  let text = "";
  let color = "";
  let emoji = "";
  let listName = "";
  let target = "";
  let fontId = FONTS.bold;
  let fontSet = false;

  for (const v of tokens) {
    const low = v.toLowerCase();
    if (!target && isTargetToken(v)) {
      target = v;
    } else if (!color && COLORS[low] !== undefined) {
      color = low;
    } else if (!fontSet && FONTS[low] !== undefined) {
      fontId = FONTS[low];
      fontSet = true;
    } else if (!emoji && EMOJI_RE.test(v) && [...v].length <= 4) {
      emoji = v;
    } else if (!text && !hasMedia) {
      text = v;
    } else if (!listName) {
      listName = v;
    }
  }

  const caption = hasMedia ? explicitCaption : text || String(quotedText || "").trim();

  return {
    caption,
    color,
    emoji,
    listName,
    target,
    fontId,
    fontSet
  };
}

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const src =
    frame.quoted && MEDIA_RE.test(frame.quoted.kind || "")
      ? frame.quoted
      : MEDIA_RE.test(frame.kind || "")
        ? frame
        : null;
  const hasMedia = Boolean(src);
  const parsed = parseSwgcArgs(frame.argText, {
    hasMedia,
    quotedText: !hasMedia ? frame.quoted?.text || "" : ""
  });

  if (!hasMedia && !parsed.caption) {
    const guide = [
      `Text: ${p}swgc <text> [| color | font | emoji | name | group-link]`,
      `Media (reply/caption): ${p}swgc [color | font | emoji | name | group-link]`,
      `Media caption: ${p}swgc -c <caption> [| color | emoji | name | group-link]`,
      "",
      `Colors: ${RANDOM_COLOR_KEYS.join(", ")}`,
      `Fonts: ${Object.keys(FONTS).join(", ")}`
    ].join("\n");
    return frame.reply(guide, { head: "GroupStatus" });
  }

  let targetJid = frame.jid;
  if (parsed.target) {
    const inviteMatch = parsed.target.match(GROUP_LINK_RE);
    if (inviteMatch) {
      try {
        const info = await frame.sock.groupGetInviteInfo(inviteMatch[1]);
        targetJid = info?.id || "";
      } catch {
        return frame.err("Invalid group invite link or bot has not joined that group.");
      }
    } else if (/^\d+$/.test(parsed.target)) {
      targetJid = `${parsed.target}@g.us`;
    } else {
      targetJid = parsed.target;
    }
  }

  if (!isJidGroup(targetJid)) {
    return frame.err("Target must be a group. Run inside a group or include a group link/JID.");
  }

  const chosenColor =
    parsed.color || RANDOM_COLOR_KEYS[Math.floor(Math.random() * RANDOM_COLOR_KEYS.length)];
  const bgColor = toArgb(COLORS[chosenColor]);
  const textColor = chosenColor === "putih" || chosenColor === "white" ? 0xff000000 : 0xffffffff;
  const listName = parsed.listName || frame.runtime.config.botName || "Yuzuken";
  const listEmoji = parsed.emoji || "✨";
  const contextInfo = buildStatusContext(listName, listEmoji);

  await frame.react("⏳");
  try {
    let innerMessage;
    if (src) {
      const buffer = await src.download();
      let payload;
      let key;
      if (src.kind === "imageMessage") {
        payload = { image: buffer, ...(parsed.caption ? { caption: parsed.caption } : {}) };
        key = "imageMessage";
      } else if (src.kind === "videoMessage") {
        payload = {
          video: buffer,
          mimetype: "video/mp4",
          ...(parsed.caption ? { caption: parsed.caption } : {})
        };
        key = "videoMessage";
      } else if (src.kind === "audioMessage") {
        const opus = await toOpus(buffer);
        payload = {
          audio: opus,
          ptt: true,
          mimetype: "audio/ogg; codecs=opus",
          waveform: waveform()
        };
        key = "audioMessage";
      } else {
        payload = { sticker: buffer };
        key = "stickerMessage";
      }

      const content = await generateWAMessageContent(payload, {
        upload: frame.sock.waUploadToServer
      });
      const media = content[key];
      media.contextInfo = { ...(media.contextInfo || {}), ...contextInfo };
      innerMessage = { [key]: media };
    } else {
      innerMessage = {
        extendedTextMessage: {
          text: parsed.caption,
          textArgb: textColor,
          backgroundArgb: bgColor,
          font: parsed.fontId,
          contextInfo
        }
      };
    }

    await frame.sock.relayMessage(
      targetJid,
      {
        groupStatusMessageV2: { message: innerMessage },
        messageContextInfo: { messageSecret: crypto.randomBytes(32) }
      },
      {
        groupStatus: true,
        additionalNodes: [{ tag: "meta", attrs: { is_group_status: "true" } }]
      }
    );

    await frame.react("✅");
    return frame.ok(`Group status posted to ${targetJid}.`);
  } catch (err) {
    await frame.react("❌");
    return frame.err(`Failed to upload group status: ${err.message || err}`);
  }
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.swgc",
  name: "GroupStatus",
  cmd: ["swgc", "upswgc", "uoswgc"],
  desc: "Upload WhatsApp group status (colored text, image, video, VN, sticker), supports invite links",
  category: "owner",
  usage: "{p}swgc <text> [| color | font | emoji | name | group-link] | reply media",
  guide: [
    ["{p}swgc <text>", "Post a colored text status to the current group"],
    ["{p}swgc <text> | merah | mono | 🔥 | News", "Customize color, font, emoji, and status name"],
    ["{p}swgc (reply media)", "Post replied photo, video, audio (as VN), or sticker"],
    ["{p}swgc -c <caption> (reply media)", "Attach an explicit caption when posting media"],
    ["{p}swgc ... | <group-link>", "Target another group via invite link or JID"]
  ],
  examples: [
    "{p}swgc Hello everyone | biru",
    "{p}swgc Update live | hitam | mono | ⚡ | Yuzuken",
    "{p}swgc -c Check this out | hijau",
    "{p}swgc https://chat.whatsapp.com/ABC123"
  ]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, cooldownMs: 0 };

export default yuzuken;
