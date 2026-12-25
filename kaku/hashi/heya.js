import { formatMention, jidUser, resolveGroupMentionJid } from "#tsushin/kaidoku.js";
import { sendSurface } from "#hyomen/todoke.js";

const WA_LINK_RE = /(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/[A-Za-z0-9]{10,}/i;
const ANY_URL_RE = /https?:\/\/\S+/i;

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

export class RoomOps {
  #rooms;
  #config;
  #log;

  constructor({ rooms, config, log }) {
    this.#rooms = rooms;
    this.#config = config;
    this.#log = log;
  }

  violates(text, cfg) {
    if (!cfg?.enabled || !text) return false;
    return cfg.waOnly ? WA_LINK_RE.test(text) : ANY_URL_RE.test(text);
  }

  async inspect(frame) {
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

    const template = action === "add" ? cfg.join : cfg.leave;
    for (const p of participants) {
      const rawJid = typeof p === "string" ? p : p?.id;
      if (!rawJid) continue;
      const mentionJid = resolveGroupMentionJid(rawJid, meta);
      const body = fillGreetTemplate(template, {
        user: jidUser(mentionJid) || "member",
        room: meta?.subject || "Group",
        count: meta?.participants?.length || 0,
        bot: this.#config.botName
      });
      await sendSurface(
        { sock, jid: roomJid, rawMessage: null, runtime: { config: this.#config, stores: null } },
        { head: action === "add" ? "Welcome" : "Goodbye", footer: body, mentions: [mentionJid], quoted: false }
      );
    }
  }
}
