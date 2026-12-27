import { formatMention, jidUser, resolveGroupMentionJid } from "#tsushin/kaidoku.js";
import { sendSurface } from "#hyomen/todoke.js";
import { composeWelcomeCard, resolveMenuThumb } from "#hyomen/monsho.js";

const WA_LINK_RE = /(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/[A-Za-z0-9]{10,}/i;
const ANY_URL_RE = /https?:\/\/\S+/i;
const DEFAULT_INTRO = "Name :\nAge  :\nFrom :\nHobby:";

export function fillGreetTemplate(tpl, vars) {
  const userTag = `@${vars.user}`;
  return String(tpl || "")
    .replace(/@\{user\}/gi, () => userTag)
    .replace(/@user\b/gi, () => userTag)
    .replace(/(^|[\s(\["'])@(?=$|[\s.,!?;:)\]"'])/g, (_, pre) => `${pre}${userTag}`)
    .replace(/\{user\}/gi, () => String(vars.user))
    .replace(/@(?:group|room)\b|\{(?:group|room)\}/gi, () => String(vars.room))
    .replace(/@count\b|\{count\}/gi, () => String(vars.count))
    .replace(/@bot\b|\{bot\}/gi, () => String(vars.bot));
}

async function fetchProfilePic(sock, jid) {
  if (!jid || typeof sock?.profilePictureUrl !== "function") return null;
  let url = null;
  try {
    url = await sock.profilePictureUrl(jid, "image");
  } catch {
    try {
      url = await sock.profilePictureUrl(jid);
    } catch {
      return null;
    }
  }
  if (!url || typeof url !== "string") return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length ? buf : null;
  } catch {
    return null;
  }
}

export async function sendGreetCard({
  sock,
  roomJid,
  memberJid,
  rawMemberJid = null,
  meta = null,
  action = "add",
  cfg,
  runtime
}) {
  const isLeave = action === "remove" || action === "leave";
  const [groupPic, primaryMemberPic] = await Promise.all([
    fetchProfilePic(sock, roomJid),
    fetchProfilePic(sock, memberJid)
  ]);
  const memberPic =
    primaryMemberPic ||
    (rawMemberJid && rawMemberJid !== memberJid ? await fetchProfilePic(sock, rawMemberJid) : null);
  const fallbackBg = !groupPic ? (await resolveMenuThumb(runtime?.dirs))?.buffer || null : null;

  let cardBuffer = null;
  try {
    cardBuffer = await composeWelcomeCard({
      avatarBuffer: memberPic,
      backgroundBuffer: groupPic,
      fallbackBgBuffer: fallbackBg,
      isLeave
    });
  } catch (err) {
    runtime?.log?.warn?.(`greet card compose failed: ${err.message}`);
  }

  const vars = {
    user: jidUser(memberJid) || "member",
    room: meta?.subject || "Group",
    count: meta?.participants?.length || 0,
    bot: runtime?.config?.botName || "Yuzuken"
  };
  const body = fillGreetTemplate(isLeave ? cfg.leave : cfg.join, vars);
  const buttons = isLeave
    ? []
    : [
        {
          name: "cta_copy",
          buttonParamsJson: JSON.stringify({
            display_text: "Introduce you",
            copy_code: fillGreetTemplate(cfg.intro || DEFAULT_INTRO, vars)
          })
        }
      ];

  return sendSurface(
    { sock, jid: roomJid, rawMessage: null, runtime },
    {
      head: isLeave ? "Goodbye" : "Welcome",
      footer: body,
      thumb: cardBuffer,
      buttons,
      mentions: memberJid ? [memberJid] : [],
      quoted: false
    }
  );
}

export class RoomOps {
  #rooms;
  #config;
  #dirs;
  #stores;
  #log;

  constructor({ rooms, config, dirs = null, stores = null, log }) {
    this.#rooms = rooms;
    this.#config = config;
    this.#dirs = dirs;
    this.#stores = stores;
    this.#log = log;
  }

  violates(text, cfg) {
    if (!cfg?.enabled || !text) return false;
    return cfg.waOnly ? WA_LINK_RE.test(text) : ANY_URL_RE.test(text);
  }

  #isSilentMode(sock = null) {
    const isPublic = this.#stores?.botMode?.isPublic?.() ?? true;
    if (!isPublic) return true;
    const activeBotName = sock?.user?.name || this.#config?.botName || "";
    return Boolean(this.#stores?.botLock?.isLocked?.(activeBotName));
  }

  async inspect(frame) {
    if (this.#isSilentMode(frame.sock)) return false;
    if (!frame.isGroup || frame.isOwner || frame.isAdmin) return false;
    const cfg = this.#rooms.get(frame.jid).nolink;
    if (!this.violates(frame.text, cfg)) return false;

    const mentionJid = resolveGroupMentionJid(
      frame.key?.participant || frame.senderLid || frame.senderPn || frame.sender,
      frame.roomMeta
    );
    const tag = formatMention(mentionJid);
    const strikeKey = frame.digits || jidUser(mentionJid) || mentionJid;

    try {
      if (frame.isBotAdmin && (cfg.action === "delete" || cfg.action === "strike" || cfg.action === "kick")) {
        await frame.drop(frame.key);
      }

      if (cfg.action === "delete") {
        if (frame.isBotAdmin) {
          await frame.note(`Link from ${tag} has been removed.`, { mentions: [mentionJid], quoted: false });
        } else {
          await frame.note(`${tag} links are not allowed here (promote bot to admin to delete messages).`, {
            mentions: [mentionJid]
          });
        }
      } else if (cfg.action === "strike") {
        const { count, max } = await this.#rooms.addStrike(frame.jid, strikeKey);
        if (count >= max) {
          if (frame.isBotAdmin && frame.sock?.groupParticipantsUpdate) {
            await frame.sock.groupParticipantsUpdate(frame.jid, [mentionJid], "remove");
            await this.#rooms.resetStrike(frame.jid, strikeKey);
            await frame.note(`${tag} has been removed after ${count}/${max} link violations.`, {
              mentions: [mentionJid],
              quoted: false
            });
          } else {
            await frame.note(
              `${tag} reached ${count}/${max} link violations (promote bot to admin to kick).`,
              { mentions: [mentionJid] }
            );
          }
        } else if (frame.isBotAdmin) {
          await frame.note(
            `Link from ${tag} removed · warning ${count}/${max} (auto-kick at ${max}).`,
            { mentions: [mentionJid], quoted: false }
          );
        } else {
          await frame.note(
            `${tag} posted a link · warning ${count}/${max} (promote bot to admin to delete/kick).`,
            { mentions: [mentionJid] }
          );
        }
      } else if (cfg.action === "kick") {
        if (frame.isBotAdmin && frame.sock?.groupParticipantsUpdate) {
          await frame.sock.groupParticipantsUpdate(frame.jid, [mentionJid], "remove");
          await this.#rooms.resetStrike(frame.jid, strikeKey);
          await frame.note(`${tag} has been removed for posting a link.`, {
            mentions: [mentionJid],
            quoted: false
          });
        } else {
          await frame.note(`${tag} posted a link (promote bot to admin to kick).`, {
            mentions: [mentionJid]
          });
        }
      } else {
        await frame.note(`${tag} links are not allowed here.`, { mentions: [mentionJid] });
      }
    } catch (err) {
      this.#log?.warn(`nolink action failed: ${err.message}`);
    }
    return true;
  }

  async onParticipantChange(ev, sock) {
    if (this.#isSilentMode(sock)) return;
    const { id: roomJid, participants = [], action } = ev || {};
    if (!roomJid || (action !== "add" && action !== "remove") || !participants.length) return;

    const cfg = this.#rooms.get(roomJid).greet;
    if (!cfg?.enabled) return;

    let meta;
    try {
      meta = await sock.groupMetadata(roomJid);
    } catch {
      meta = { subject: "Group", participants: [] };
    }

    for (const p of participants) {
      const rawJid = typeof p === "string" ? p : p?.id;
      if (!rawJid) continue;
      const mentionJid = resolveGroupMentionJid(rawJid, meta);
      await sendGreetCard({
        sock,
        roomJid,
        memberJid: mentionJid,
        rawMemberJid: rawJid,
        meta,
        action,
        cfg,
        runtime: { config: this.#config, dirs: this.#dirs, stores: this.#stores, log: this.#log }
      });
    }
  }
}
