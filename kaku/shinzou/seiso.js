import { flushSharpCache } from "#hashi/harigami.js";
import { clearThumbCaches } from "#hyomen/monsho.js";
import { clearMediaCache } from "#tsushin/waku.js";

function runGcPass() {
  try {
    globalThis.gc({ type: "major", execution: "sync" });
  } catch {
    globalThis.gc();
  }
}

export async function collectGarbage(
  runtime = null,
  { aggressive = false, passes = aggressive ? 3 : 2 } = {}
) {
  const started = performance.now();
  const before = process.memoryUsage();
  const caches = runtime?.stores?.caches;
  const sock = runtime?.client?.getSocket?.() || null;

  const pruned = {
    messagesCache: 0,
    roomMetaCache: 0,
    cooldowns: 0,
    storeMessages: 0,
    storeGroups: 0,
    storePresences: 0,
    thumbs: 0,
    media: 0,
    viewOnce: 0,
    antiDelete: 0,
    sharpFlushed: false
  };

  if (caches?.cooldowns instanceof Map) {
    const now = Date.now();
    for (const [k, until] of caches.cooldowns) {
      if (aggressive || until <= now) {
        caches.cooldowns.delete(k);
        pruned.cooldowns += 1;
      }
    }
  }

  if (aggressive) {
    if (caches?.messages) {
      pruned.messagesCache = caches.messages.size || 0;
      caches.messages.clear?.();
    }
    if (caches?.roomMeta) {
      pruned.roomMetaCache = caches.roomMeta.size || 0;
      caches.roomMeta.clear?.();
    }
    if (typeof runtime?.store?.prune === "function") {
      const sp = runtime.store.prune({ keepMessagesPerJid: 5 });
      pruned.storeMessages = sp.removedMessages || 0;
      pruned.storeGroups = sp.clearedGroups || 0;
      pruned.storePresences = sp.clearedPresences || 0;
    }
    pruned.thumbs = clearThumbCaches(sock);
    pruned.media = clearMediaCache(sock);
  } else {
    pruned.messagesCache = caches?.messages?.prune?.() || 0;
    pruned.roomMetaCache = caches?.roomMeta?.prune?.() || 0;
  }

  if (typeof runtime?.adapters?.viewOnce?.prune === "function") {
    pruned.viewOnce = (await runtime.adapters.viewOnce.prune()) || 0;
  }
  if (typeof runtime?.adapters?.antiDelete?.prune === "function") {
    pruned.antiDelete = runtime.adapters.antiDelete.prune() || 0;
  }
  if (typeof runtime?.adapters?.payment?.prune === "function") {
    runtime.adapters.payment.prune();
  }

  pruned.sharpFlushed = flushSharpCache();

  const gcAvailable = typeof globalThis.gc === "function";
  const totalPasses = Math.max(1, Math.min(5, Number(passes) || 1));
  if (gcAvailable) {
    for (let i = 0; i < totalPasses; i++) {
      runGcPass();
      await new Promise((r) => setImmediate(r));
    }
  }

  const after = process.memoryUsage();
  const elapsedMs = Math.max(0, Math.round(performance.now() - started));

  return {
    gcAvailable,
    aggressive: Boolean(aggressive),
    passes: totalPasses,
    pruned,
    before,
    after,
    freed: {
      rss: before.rss - after.rss,
      heapUsed: before.heapUsed - after.heapUsed,
      heapTotal: before.heapTotal - after.heapTotal,
      external: before.external - after.external,
      arrayBuffers: before.arrayBuffers - after.arrayBuffers
    },
    elapsedMs
  };
}
