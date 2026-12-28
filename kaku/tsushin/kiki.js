import { areJidsSameUser, isJidGroup } from "baileys";
import { isSelfFrame, phoneDigits } from "#tsushin/kaidoku.js";
import { LruCache } from "#kura/kioku.js";
import { extractRevokeFromProtocol } from "#hashi/keshi.js";

export const DELETE_REACTION_EMOJI = "❌";

function normalizeEmoji(text) {
  return String(text || "").replace(/[\uFE0E\uFE0F]/g, "").trim();
}

function isBotJid(jid, sock) {
  if (!jid) return false;
  return Boolean(
    (sock?.user?.id && areJidsSameUser(jid, sock.user.id)) ||
      (sock?.user?.lid && areJidsSameUser(jid, sock.user.lid))
  );
}

async function isOwnerReactor(runtime, reactorKey, remoteJid, sock) {
  if (!reactorKey) return false;
  if (reactorKey.fromMe) {
    return !isSelfFrame({ key: reactorKey });
  }

  const owners = runtime?.config?.ownerNumbers || new Set();
  const botPhone = runtime?.config?.botPhone || "";
  if (!owners.size && !botPhone && !sock?.user?.id && !sock?.user?.lid) return false;

  const candidates = isJidGroup(remoteJid)
    ? [reactorKey.participant, reactorKey.participantAlt]
    : [reactorKey.remoteJid, reactorKey.remoteJidAlt, reactorKey.participant, reactorKey.participantAlt];

  const roomMeta = isJidGroup(remoteJid) ? runtime?.stores?.caches?.roomMeta?.get?.(remoteJid) : null;
  const members = Array.isArray(roomMeta?.participants) ? roomMeta.participants : [];

  for (const c of candidates) {
    if (!c) continue;
    if (isBotJid(c, sock)) return true;
    const cDigits = phoneDigits(c);
    if (cDigits && (owners.has(cDigits) || (botPhone && cDigits === botPhone))) return true;
    const knownDigits = runtime?.stores?.people?.digitsOf?.(c);
    if (knownDigits && (owners.has(knownDigits) || (botPhone && knownDigits === botPhone))) return true;

    for (const p of members) {
      if (
        (p?.id && areJidsSameUser(p.id, c)) ||
        (p?.lid && areJidsSameUser(p.lid, c))
      ) {
        if (p.phoneNumber) {
          const pDigits = phoneDigits(p.phoneNumber);
          if (pDigits && (owners.has(pDigits) || (botPhone && pDigits === botPhone))) return true;
        }
      }
    }

    if (
      typeof c === "string" &&
      c.endsWith("@lid") &&
      typeof sock?.signalRepository?.lidMapping?.getPNForLID === "function"
    ) {
      try {
        const pn = await sock.signalRepository.lidMapping.getPNForLID(c);
        if (pn) {
          runtime?.stores?.people?.upsert?.({ lid: c, pn });
          const pDigits = phoneDigits(pn);
          if (pDigits && (owners.has(pDigits) || (botPhone && pDigits === botPhone))) return true;
        }
      } catch {
        // Ignore LID lookup failure
      }
    }
  }

  return false;
}

export async function handleReactionDelete(runtime, { key: targetKey, reaction } = {}, sock, recent = null) {
  if (normalizeEmoji(reaction?.text) !== DELETE_REACTION_EMOJI) return false;

  const targetId = targetKey?.id;
  const remoteJid = targetKey?.remoteJid || reaction?.key?.remoteJid;
  if (!targetId || !remoteJid) return false;

  const dedupeKey = `${remoteJid}:${targetId}`;
  if (recent?.has(dedupeKey)) return false;

  if (!(await isOwnerReactor(runtime, reaction?.key, remoteJid, sock))) return false;

  const stored =
    runtime?.store?.loadMessage?.(remoteJid, targetId) ||
    runtime?.stores?.caches?.messages?.get?.(dedupeKey) ||
    null;

  const isBotTarget = Boolean(
    stored?.key?.fromMe ||
      targetKey?.fromMe ||
      String(targetId).startsWith("YZK-") ||
      isBotJid(targetKey?.participant || stored?.key?.participant, sock)
  );

  let deleteKey;
  if (isBotTarget) {
    deleteKey = { remoteJid, id: targetId, fromMe: true };
  } else if (isJidGroup(remoteJid)) {
    const participant = stored?.key?.participant || targetKey?.participant || undefined;
    deleteKey = {
      remoteJid,
      id: targetId,
      fromMe: false,
      ...(participant ? { participant } : {})
    };
  } else {
    return false;
  }

  recent?.set(dedupeKey, true);
  try {
    await sock.sendMessage(remoteJid, { delete: deleteKey });
    runtime?.log?.info?.(`react-del · ${remoteJid} · ${targetId} (${isBotTarget ? "self" : "admin"})`);
    return true;
  } catch (err) {
    runtime?.log?.warn?.(`react-del failed: ${err.message}`);
    return false;
  }
}

export function bindEvents(runtime, client) {
  const recentDeletes = new LruCache(64, 10_000);

  client.onEvents(async (events, sock) => {
    if (events["connection.update"]) {
      const state = await client.handleConnection(events["connection.update"], sock);
      if (state === "open") {
        try {
          const mark = await runtime.stores.rebootMark.take();
          if (mark?.jid) {
            const rawText = mark.text || "im back, let's play together!";
            const text = rawText.replaceAll("{commands}", String(runtime.loader?.list?.().length || 0));
            await sock.sendMessage(
              mark.jid,
              { text },
              mark.quoted ? { quoted: mark.quoted } : {}
            );
          }
        } catch (err) {
          runtime.log.warn(`reboot notice failed: ${err.message}`);
        }
      }
    }

    if (events["groups.upsert"]) {
      const groups = events["groups.upsert"];
      for (const item of Array.isArray(groups) ? groups : []) {
        if (item?.id) runtime.stores.caches.roomMeta.delete(item.id);
      }
      try {
        await runtime.adapters.pendingJoin.handleGroupsUpsert(groups, sock, runtime);
      } catch (err) {
        runtime.log.error(`groups.upsert pending join error: ${err.message}`);
      }
    }

    if (events["groups.update"]) {
      for (const item of events["groups.update"]) {
        if (item?.id) runtime.stores.caches.roomMeta.delete(item.id);
      }
    }

    if (events["group-participants.update"]) {
      const ev = events["group-participants.update"];
      if (ev?.id) runtime.stores.caches.roomMeta.delete(ev.id);
      try {
        await runtime.adapters.pendingJoin.handleParticipantsUpdate(ev, sock, runtime);
      } catch (err) {
        runtime.log.error(`participant pending join error: ${err.message}`);
      }
      try {
        const isPublic = runtime.stores?.botMode?.isPublic?.() ?? true;
        const activeBotName = sock?.user?.name || runtime.config.botName;
        const locked = runtime.stores?.botLock?.isLocked?.(activeBotName) ?? false;
        if (isPublic && !locked) {
          await runtime.adapters.roomOps.onParticipantChange(ev, sock);
        }
      } catch (err) {
        runtime.log.error(`participant update error: ${err.message}`);
      }
    }

    if (events["messages.reaction"]) {
      const list = Array.isArray(events["messages.reaction"]) ? events["messages.reaction"] : [];
      for (const item of list) {
        await handleReactionDelete(runtime, item, sock, recentDeletes);
      }
    }

    if (events["messages.update"] && runtime.adapters?.antiDelete) {
      try {
        await runtime.adapters.antiDelete.handleUpdates(events["messages.update"], sock, {
          recentDeletes
        });
      } catch (err) {
        runtime.log.warn(`antidelete update error: ${err.message}`);
      }
    }

    if (events["messages.upsert"]) {
      const { messages = [], type } = events["messages.upsert"];
      if (type !== "notify" && type !== "append") return;
      for (const rawMessage of messages) {
        if (!rawMessage?.key?.remoteJid) continue;
        if (runtime.adapters?.antiDelete && extractRevokeFromProtocol(rawMessage)) {
          try {
            await runtime.adapters.antiDelete.handleProtocolRevoke(rawMessage, sock, {
              recentDeletes
            });
          } catch (err) {
            runtime.log.warn(`antidelete protocol error: ${err.message}`);
          }
          continue;
        }
        if (rawMessage.key.id) {
          runtime.store?.upsertMessage?.(rawMessage);
          runtime.stores.caches.messages.set(`${rawMessage.key.remoteJid}:${rawMessage.key.id}`, rawMessage);
        }
        if (type === "notify") {
          const rx = rawMessage.message?.reactionMessage;
          if (rx) {
            await handleReactionDelete(
              runtime,
              { key: rx.key, reaction: { ...rx, key: rawMessage.key } },
              sock,
              recentDeletes
            );
          }
          if (runtime.adapters?.viewOnce) {
            try {
              await runtime.adapters.viewOnce.capture(rawMessage, sock);
            } catch (err) {
              runtime.log.warn(`viewonce capture error: ${err.message}`);
            }
          }
          await runtime.ingest(rawMessage, sock);
        }
      }
    }
  });
}
