export function bindEvents(runtime, client) {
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
        await runtime.adapters.roomOps.onParticipantChange(ev, sock);
      } catch (err) {
        runtime.log.error(`participant update error: ${err.message}`);
      }
    }

    if (events["messages.upsert"]) {
      const { messages = [], type } = events["messages.upsert"];
      if (type !== "notify" && type !== "append") return;
      for (const rawMessage of messages) {
        if (!rawMessage?.key?.remoteJid) continue;
        if (rawMessage.key.id) {
          runtime.store?.upsertMessage?.(rawMessage);
          runtime.stores.caches.messages.set(`${rawMessage.key.remoteJid}:${rawMessage.key.id}`, rawMessage);
        }
        if (type === "notify") {
          await runtime.ingest(rawMessage, sock);
        }
      }
    }
  });
}
