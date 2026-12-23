import { areJidsSameUser } from "baileys";
import { KeyedLock } from "#kaku/kagi.js";
import { formatMention, phoneDigits, resolveGroupMentionJid } from "#tsushin/kaidoku.js";
import { sendSurface } from "#hyomen/todoke.js";
import { tone } from "#hyomen/hibiki.js";

export const DEFAULT_PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export class PendingJoinTracker {
  #store;
  #config;
  #log;
  #ttlMs;
  #liveMessages = new Map();
  #lock = new KeyedLock();
  #sweepTimer = null;

  constructor({ store, config, log, ttlMs = DEFAULT_PENDING_TTL_MS }) {
    this.#store = store;
    this.#config = config;
    this.#log = log;
    this.#ttlMs = ttlMs;
  }

  get ttlMs() {
    return this.#ttlMs;
  }

  async pruneExpired(now = Date.now()) {
    const removed = await this.#store.prune(now);
    const active = new Set(this.#store.list().map((item) => item.groupJid));
    for (const jid of this.#liveMessages.keys()) {
      if (!active.has(jid)) {
        this.#liveMessages.delete(jid);
      }
    }
    if (removed > 0) {
      this.#log?.debug(`pruned ${removed} expired pending join(s)`);
    }
    return removed;
  }

  startSweep(intervalMs = 30 * 60 * 1000) {
    this.stop();
    this.pruneExpired().catch(() => {});
    this.#sweepTimer = setInterval(() => {
      this.pruneExpired().catch(() => {});
    }, intervalMs);
    this.#sweepTimer.unref?.();
  }

  stop() {
    if (this.#sweepTimer) {
      clearInterval(this.#sweepTimer);
      this.#sweepTimer = null;
    }
  }

  async track({ groupJid, code, subject, size, chatJid, requesterJid, rawMessage }) {
    if (!groupJid) throw new Error("groupJid is required to track pending join");
    const now = Date.now();
    await this.pruneExpired(now);

    if (rawMessage) {
      this.#liveMessages.set(groupJid, rawMessage);
    }

    const quoted = rawMessage?.key
      ? {
          key: rawMessage.key,
          message: rawMessage.message || null
        }
      : null;

    const record = {
      groupJid,
      code: String(code || ""),
      subject: String(subject || groupJid),
      size: Number(size) || 0,
      chatJid: String(chatJid || requesterJid || ""),
      requesterJid: String(requesterJid || ""),
      requestedAt: now,
      expiresAt: now + this.#ttlMs,
      quoted
    };

    await this.#store.put(groupJid, record);
    this.#log?.info(`tracking pending join · ${record.subject} (${groupJid})`);
    return record;
  }

  async list(now = Date.now()) {
    await this.pruneExpired(now);
    return this.#store.list().sort((a, b) => a.requestedAt - b.requestedAt);
  }

  async clear() {
    this.#liveMessages.clear();
    return this.#store.clear();
  }

  isBotParticipant(participant, sock) {
    const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
    if (!botIds.length || !participant) return false;

    const candidates =
      typeof participant === "string"
        ? [participant]
        : [participant.id, participant.lid, participant.phoneNumber].filter(Boolean);

    for (const c of candidates) {
      const cDigits = phoneDigits(c);
      for (const b of botIds) {
        if (areJidsSameUser(c, b)) return true;
        const bDigits = phoneDigits(b);
        if (cDigits && bDigits && cDigits === bDigits) return true;
      }
    }
    return false;
  }

  async notifyApproved(groupJid, metaOverride, sock, runtime) {
    if (!groupJid) return false;
    return this.#lock.run(groupJid, async () => {
      await this.pruneExpired();
      const entry = await this.#store.take(groupJid);
      if (!entry) return false;

      const rawMessage = this.#liveMessages.get(groupJid) || entry.quoted || null;
      this.#liveMessages.delete(groupJid);

      let subject = metaOverride?.subject || entry.subject || "";
      let size = metaOverride?.size ?? metaOverride?.participants?.length ?? null;

      if ((!subject || size == null) && typeof sock?.groupMetadata === "function") {
        try {
          const fresh = await sock.groupMetadata(groupJid);
          if (!subject && fresh?.subject) subject = fresh.subject;
          if (size == null) size = fresh?.size ?? fresh?.participants?.length ?? null;
        } catch {
          // Fall back to stored metadata
        }
      }

      subject = subject || groupJid;
      size = size ?? entry.size ?? 0;

      const inGroup = entry.chatJid.endsWith("@g.us") && Boolean(entry.requesterJid);
      let mentionJid = "";
      let mentions = [];
      if (inGroup) {
        let chatMeta = null;
        try {
          chatMeta = runtime?.stores?.caches?.roomMeta?.get?.(entry.chatJid) || null;
        } catch {
          chatMeta = null;
        }
        mentionJid = resolveGroupMentionJid(entry.requesterJid, chatMeta);
        mentions = mentionJid ? [mentionJid] : [];
      }

      const footer = [
        "Admin approved the join request · bot joined the group.",
        "",
        tone.pairs(
          [
            ["Group", subject],
            ["JID", groupJid],
            ["Members", String(size)],
            ...(mentionJid ? [["By", formatMention(mentionJid)]] : [])
          ],
          8
        )
      ].join("\n");

      await sendSurface(
        { sock, jid: entry.chatJid, rawMessage, runtime: runtime || { config: this.#config, stores: null } },
        { head: "Join Approved", footer, mentions }
      );
      this.#log?.ok(`join approved · ${subject} (${groupJid})`);
      return true;
    });
  }

  async handleGroupsUpsert(groups, sock, runtime) {
    if (!Array.isArray(groups)) return;
    for (const group of groups) {
      if (group?.id) {
        await this.notifyApproved(group.id, group, sock, runtime);
      }
    }
  }

  async handleParticipantsUpdate(ev, sock, runtime) {
    if (!ev?.id || ev.action !== "add" || !Array.isArray(ev.participants)) return;
    if (ev.participants.some((p) => this.isBotParticipant(p, sock))) {
      await this.notifyApproved(ev.id, null, sock, runtime);
    }
  }
}
