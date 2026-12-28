import path from "node:path";
import { DiskJson } from "#kura/hako.js";
import { LruCache } from "#kura/kioku.js";
import { phoneDigits } from "#tsushin/kaidoku.js";

const DEFAULT_OWNER_PREFIXES = [".", "!", "/", "#", "?", "~", "-", "+"];

function normalizeOwnerCfg(raw, fallback) {
  const symbols =
    Array.isArray(raw?.symbols) && raw.symbols.length
      ? [...raw.symbols]
      : [...DEFAULT_OWNER_PREFIXES];
  if (!symbols.includes(fallback)) symbols.unshift(fallback);
  return {
    multi: raw?.multi !== undefined ? Boolean(raw.multi) : true,
    noPrefix: raw?.noPrefix !== undefined ? Boolean(raw.noPrefix) : true,
    symbols
  };
}

function removeSymbol(list, target, fallback) {
  const raw = String(target || "").trim();
  const next = [...list];
  if (/^\d+$/.test(raw)) {
    const i = Number(raw) - 1;
    if (i >= 0 && i < next.length) next.splice(i, 1);
  } else {
    const kept = next.filter((s) => s !== raw);
    next.length = 0;
    next.push(...kept);
  }
  if (!next.length) next.push(fallback);
  return next;
}

function buildPrefixStore(store, fallback) {
  const updateOwner = async (fn) => {
    await store.update((d) => {
      const cur = normalizeOwnerCfg(d.owner, fallback);
      fn(cur);
      d.owner = cur;
    });
    return normalizeOwnerCfg(store.get().owner, fallback);
  };

  return {
    store,
    global() {
      const d = store.get();
      return { enabled: d.global.enabled, symbols: [...d.global.symbols] };
    },
    owner() {
      return normalizeOwnerCfg(store.get().owner, fallback);
    },
    setOwnerMulti: (flag) => updateOwner((cur) => { cur.multi = Boolean(flag); }),
    setOwnerNoPrefix: (flag) => updateOwner((cur) => { cur.noPrefix = Boolean(flag); }),
    addOwnerSymbol: (sym) => {
      const clean = String(sym || "").trim();
      if (!clean) return Promise.reject(new Error("prefix symbol cannot be empty"));
      return updateOwner((cur) => {
        if (!cur.symbols.includes(clean)) cur.symbols.push(clean);
      });
    },
    removeOwnerSymbol: (target) => updateOwner((cur) => {
      cur.symbols = removeSymbol(cur.symbols, target, fallback);
    }),
    async setGlobalEnabled(flag) {
      await store.update((d) => {
        d.global.enabled = Boolean(flag);
      });
      return this.global();
    },
    async addGlobal(sym) {
      const clean = String(sym || "").trim();
      if (!clean) throw new Error("prefix symbol cannot be empty");
      await store.update((d) => {
        if (!d.global.symbols.includes(clean)) d.global.symbols.push(clean);
      });
      return this.global();
    },
    async removeGlobal(target) {
      await store.update((d) => {
        d.global.symbols = removeSymbol(d.global.symbols, target, fallback);
      });
      return this.global();
    },
    room(jid) {
      const item = store.get().rooms[jid];
      return item ? { ...item } : null;
    },
    async setRoom(jid, { enabled, symbol }) {
      await store.update((d) => {
        const prev = d.rooms[jid] || {};
        d.rooms[jid] = {
          enabled: enabled !== undefined ? Boolean(enabled) : prev.enabled ?? true,
          symbol: symbol !== undefined ? String(symbol).trim() : prev.symbol ?? null
        };
      });
      return this.room(jid);
    },
    async resetRoom(jid) {
      await store.update((d) => {
        delete d.rooms[jid];
      });
    },
    overrides() {
      return Object.entries(store.get().rooms).map(([jid, cfg]) => ({ jid, ...cfg }));
    },
    resolveFor(jid, { isOwner = false } = {}) {
      const d = store.get();
      const custom = jid ? d.rooms[jid] : null;
      const ownerCfg = normalizeOwnerCfg(d.owner, fallback);

      if (isOwner) {
        if (ownerCfg.multi) {
          const baseSymbols = [
            ...(custom?.symbol ? [custom.symbol] : []),
            ...(Array.isArray(d.global?.symbols) ? d.global.symbols : [fallback])
          ];
          return {
            enabled: !ownerCfg.noPrefix,
            symbols: [...new Set([...ownerCfg.symbols, ...baseSymbols])],
            custom: Boolean(custom),
            multi: true,
            scope: "owner"
          };
        }
        return {
          enabled: ownerCfg.noPrefix ? false : custom ? (custom.enabled ?? d.global.enabled) : d.global.enabled,
          symbols: custom?.symbol ? [custom.symbol] : [fallback],
          custom: Boolean(custom),
          multi: false,
          scope: "owner"
        };
      }

      if (custom) {
        return {
          enabled: custom.enabled ?? d.global.enabled,
          symbols: custom.symbol ? [custom.symbol] : [fallback],
          custom: true,
          multi: false,
          scope: "room"
        };
      }

      return {
        enabled: d.global.enabled,
        symbols: [fallback],
        custom: false,
        multi: false,
        scope: "default"
      };
    }
  };
}

function buildCmdStateStore(store) {
  return {
    store,
    isDisabled(id) {
      return store.get().disabled.includes(id);
    },
    async setDisabled(id, disabled) {
      await store.update((d) => {
        const set = new Set(d.disabled);
        if (disabled) set.add(id);
        else set.delete(id);
        d.disabled = [...set].sort();
      });
    },
    async addTrash(entry) {
      await store.update((d) => {
        d.trash.push(entry);
      });
    },
    getTrash() {
      return [...store.get().trash];
    },
    async removeTrash(name) {
      await store.update((d) => {
        d.trash = d.trash.filter((item) => item.trashName !== name);
      });
    },
    async clearTrash() {
      await store.update((d) => {
        d.trash = [];
      });
    }
  };
}

function buildStyleStore(store, defaults) {
  return {
    store,
    get() {
      return { ...defaults, ...store.get() };
    },
    patch(partial) {
      return store.update((d) => {
        Object.assign(d, partial);
      });
    },
    reset() {
      return store.set({ ...defaults });
    }
  };
}

function buildRoomsStore(store) {
  const seed = () => ({
    greet: {
      enabled: false,
      join: "Welcome @user to @group · member #@count",
      leave: "Goodbye @user from @group",
      intro: "Name :\nAge  :\nFrom :\nHobby:"
    },
    nolink: {
      enabled: false,
      action: "delete",
      waOnly: true,
      maxStrikes: 3,
      strikes: {}
    }
  });

  const normalizeRoom = (saved) => {
    const base = seed();
    if (!saved) return base;
    return {
      greet: { ...base.greet, ...(saved.greet || {}) },
      nolink: {
        ...base.nolink,
        ...(saved.nolink || {}),
        maxStrikes: Math.max(1, Number(saved.nolink?.maxStrikes) || 3),
        strikes: { ...(saved.nolink?.strikes || {}) }
      }
    };
  };

  const updateRoom = (jid, fn) =>
    store.update((d) => {
      const room = normalizeRoom(d[jid]);
      fn(room);
      d[jid] = room;
    });

  return {
    store,
    get(jid) {
      return normalizeRoom(store.get()[jid]);
    },
    async patchGreet(jid, patch) {
      await updateRoom(jid, (room) => {
        Object.assign(room.greet, patch);
      });
      return this.get(jid).greet;
    },
    async resetGreet(jid) {
      const defaults = seed().greet;
      await updateRoom(jid, (room) => {
        room.greet.join = defaults.join;
        room.greet.leave = defaults.leave;
        room.greet.intro = defaults.intro;
      });
      return this.get(jid).greet;
    },
    async patchNolink(jid, patch) {
      await updateRoom(jid, (room) => {
        const strikes = patch.strikes !== undefined ? { ...patch.strikes } : room.nolink.strikes;
        room.nolink = { ...room.nolink, ...patch, strikes };
      });
      return this.get(jid).nolink;
    },
    async addStrike(jid, userKey) {
      let result = { count: 1, max: 3 };
      await updateRoom(jid, (room) => {
        const max = Math.max(1, Number(room.nolink.maxStrikes) || 3);
        const key = String(userKey || "member");
        const count = (Number(room.nolink.strikes[key]) || 0) + 1;
        room.nolink.maxStrikes = max;
        room.nolink.strikes[key] = count;
        result = { count, max };
      });
      return result;
    },
    async resetStrike(jid, userKey = null) {
      let cleared = 0;
      await updateRoom(jid, (room) => {
        const strikes = room.nolink.strikes;
        if (userKey !== null && userKey !== undefined) {
          const key = String(userKey);
          if (Object.prototype.hasOwnProperty.call(strikes, key)) {
            delete strikes[key];
            cleared = 1;
          }
        } else {
          cleared = Object.keys(strikes).length;
          room.nolink.strikes = {};
        }
      });
      return cleared;
    }
  };
}

function buildPeopleStore(store) {
  const byLid = new LruCache(300);
  const byPn = new LruCache(300);
  for (const row of Object.values(store.get().items || {})) {
    if (row.lid) byLid.set(row.lid, row);
    if (row.pn) byPn.set(row.pn, row);
  }

  return {
    store,
    upsert({ lid, pn, name }) {
      if (!lid && !pn) return null;
      const prev = (lid && byLid.get(lid)) || (pn && byPn.get(pn)) || {};
      const record = {
        lid: lid || prev.lid || null,
        pn: pn || prev.pn || null,
        name: name || prev.name || null,
        at: Date.now()
      };
      if (record.lid) byLid.set(record.lid, record);
      if (record.pn) byPn.set(record.pn, record);
      store.update((d) => {
        d.items[record.lid || record.pn] = record;
      }).catch(() => {});
      return record;
    },
    byLid(lid) {
      return lid ? byLid.get(lid) || null : null;
    },
    byPn(pn) {
      return pn ? byPn.get(pn) || null : null;
    },
    digitsOf(jidOrLid) {
      if (!jidOrLid) return "";
      if (String(jidOrLid).endsWith("@lid")) {
        const mapped = byLid.get(jidOrLid);
        if (mapped?.pn) return phoneDigits(mapped.pn);
      }
      return phoneDigits(jidOrLid);
    },
    flush() {
      return store.flush();
    }
  };
}

function buildThreadsStore(store) {
  const cache = new LruCache(150);
  for (const [jid, row] of Object.entries(store.get().items || {})) {
    cache.set(jid, row);
  }

  return {
    store,
    upsert({ jid, name, isGroup }) {
      if (!jid) return null;
      const prev = cache.get(jid) || {};
      const record = {
        jid,
        name: name || prev.name || null,
        isGroup: isGroup ?? prev.isGroup ?? jid.endsWith("@g.us"),
        at: Date.now()
      };
      cache.set(jid, record);
      store.update((d) => {
        d.items[jid] = record;
      }).catch(() => {});
      return record;
    },
    get(jid) {
      return jid ? cache.get(jid) || null : null;
    },
    flush() {
      return store.flush();
    }
  };
}

function buildAiMemoryStore(store) {
  return {
    store,
    history(userId) {
      return [...(store.get()[userId] || [])];
    },
    getSession(userId) {
      return String(store.get().__sessions?.[userId] || "");
    },
    hasSession(userId) {
      return Boolean(store.get().__sessions?.[userId]);
    },
    async setSession(userId, token) {
      await store.update((d) => {
        if (!d.__sessions || typeof d.__sessions !== "object") d.__sessions = {};
        if (token) d.__sessions[userId] = String(token);
        else delete d.__sessions[userId];
      });
    },
    async append(userId, prompt, answer, maxTurns = 20) {
      await store.update((d) => {
        const list = Array.isArray(d[userId]) ? d[userId] : [];
        list.push({ role: "user", text: String(prompt), at: Date.now() });
        list.push({ role: "assistant", text: String(answer), at: Date.now() });
        d[userId] = list.slice(-Math.max(2, maxTurns * 2));
      });
    },
    async clear(userId) {
      let had = false;
      await store.update((d) => {
        if (Array.isArray(d[userId]) && d[userId].length > 0) had = true;
        if (d.__sessions?.[userId]) had = true;
        delete d[userId];
        if (d.__sessions && typeof d.__sessions === "object") {
          delete d.__sessions[userId];
        }
      });
      return had;
    },
    exportData(userId) {
      return {
        version: 1,
        userId,
        exportedAt: new Date().toISOString(),
        messages: this.history(userId)
      };
    },
    async importData(userId, payload) {
      if (!Array.isArray(payload?.messages)) {
        throw new Error("invalid session file: 'messages' array required");
      }
      const clean = payload.messages
        .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m?.text === "string")
        .map((m) => ({ role: m.role, text: m.text, at: Number(m.at) || Date.now() }));
      await store.update((d) => {
        d[userId] = clean;
      });
      return clean.length;
    }
  };
}

function buildRebootMarkStore(store) {
  return {
    store,
    async mark(jid, rawMessage = null, text = null) {
      const quoted = rawMessage?.key
        ? {
            key: { ...rawMessage.key },
            ...(rawMessage.message ? { message: rawMessage.message } : {}),
            ...(rawMessage.pushName ? { pushName: rawMessage.pushName } : {}),
            ...(rawMessage.messageTimestamp != null
              ? { messageTimestamp: rawMessage.messageTimestamp }
              : {})
          }
        : null;
      const customText = typeof text === "string" && text.trim() ? text : null;
      await store.set({ jid, quoted, text: customText, at: Date.now() });
    },
    async take() {
      const curr = store.get();
      if (!curr?.jid) return null;
      await store.set({ jid: null, quoted: null, text: null, at: null });
      return curr;
    }
  };
}

function buildPendingJoinsStore(store) {
  return {
    store,
    async put(groupJid, record) {
      await store.update((d) => {
        d.items[groupJid] = record;
      });
      return record;
    },
    get(groupJid) {
      return groupJid ? store.get().items[groupJid] || null : null;
    },
    async take(groupJid) {
      let removed = null;
      await store.update((d) => {
        if (d.items[groupJid]) {
          removed = d.items[groupJid];
          delete d.items[groupJid];
        }
      });
      return removed;
    },
    list() {
      return Object.values(store.get().items || {});
    },
    async prune(now = Date.now()) {
      let count = 0;
      await store.update((d) => {
        for (const [jid, entry] of Object.entries(d.items || {})) {
          if (!entry || (entry.expiresAt && entry.expiresAt <= now)) {
            delete d.items[jid];
            count++;
          }
        }
      });
      return count;
    },
    async clear() {
      let count = 0;
      await store.update((d) => {
        count = Object.keys(d.items || {}).length;
        d.items = {};
      });
      return count;
    },
    flush() {
      return store.flush();
    }
  };
}

function buildBotModeStore(store, defaultPublic = true) {
  return {
    store,
    isPublic() {
      const d = store.get();
      return d.isPublic !== undefined ? Boolean(d.isPublic) : defaultPublic;
    },
    isSelf() {
      return !this.isPublic();
    },
    get() {
      const d = store.get();
      return {
        isPublic: d.isPublic !== undefined ? Boolean(d.isPublic) : defaultPublic,
        updatedAt: d.updatedAt || null,
        updatedBy: d.updatedBy || null
      };
    },
    async setPublic(flag, by = null) {
      await store.set({
        isPublic: Boolean(flag),
        updatedAt: new Date().toISOString(),
        updatedBy: by || null
      });
      return this.get();
    },
    flush() {
      return store.flush();
    }
  };
}

function buildBotLockStore(store) {
  const normList = (arr) =>
    Array.isArray(arr)
      ? [...new Set(arr.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))]
      : [];

  const get = () => {
    const d = store.get();
    return {
      isLocked: Boolean(d.isLocked),
      lockedNames: normList(d.lockedNames),
      updatedAt: d.updatedAt || null,
      updatedBy: d.updatedBy || null
    };
  };

  const mutate = async (name, by, updater) => {
    const target = name ? String(name).trim().toLowerCase() : "";
    await store.update((d) => {
      updater(d, target, normList(d.lockedNames));
      d.updatedAt = new Date().toISOString();
      d.updatedBy = by || null;
    });
    return get();
  };

  return {
    store,
    get,
    isLocked(botName = "") {
      const d = get();
      if (d.isLocked) return true;
      const target = String(botName || "").trim().toLowerCase();
      return Boolean(target && d.lockedNames.includes(target));
    },
    lock: (name = null, by = null) =>
      mutate(name, by, (d, target, names) => {
        if (target && !names.includes(target)) names.push(target);
        d.lockedNames = names;
        d.isLocked = target ? Boolean(d.isLocked) : true;
      }),
    unlock: (name = null, by = null) =>
      mutate(name, by, (d, target, names) => {
        if (target) {
          d.lockedNames = names.filter((n) => n !== target);
          d.isLocked = Boolean(d.isLocked);
        } else {
          d.isLocked = false;
          d.lockedNames = [];
        }
      }),
    flush() {
      return store.flush();
    }
  };
}

function buildChatToggleStore(store) {
  const get = () => {
    const d = store.get();
    return {
      global: Boolean(d.global),
      chats: d.chats && typeof d.chats === "object" ? { ...d.chats } : {}
    };
  };

  return {
    store,
    get,
    isEnabled(jid) {
      const d = get();
      if (jid && typeof d.chats[jid] === "boolean") return d.chats[jid];
      return d.global;
    },
    async setGlobal(flag) {
      await store.update((d) => {
        d.global = Boolean(flag);
        if (!d.chats || typeof d.chats !== "object") d.chats = {};
      });
      return get();
    },
    async setChat(jid, flag) {
      await store.update((d) => {
        if (!d.chats || typeof d.chats !== "object") d.chats = {};
        if (flag === null) delete d.chats[jid];
        else d.chats[jid] = Boolean(flag);
      });
      return get();
    },
    flush() {
      return store.flush();
    }
  };
}

export async function createStores(dirs, config) {
  const defaultPublic = !config.selfMode;
  const defaultStyle = {
    mode: config.displayMode,
    title: config.link.title,
    description: config.link.description,
    url: config.link.url,
    thumbnail: true
  };

  const rawStores = {
    prefixes: new DiskJson(path.join(dirs.db, "shirushi.json"), {
      global: { enabled: true, symbols: [config.defaultPrefix] },
      owner: { multi: true, noPrefix: true, symbols: [...DEFAULT_OWNER_PREFIXES] },
      rooms: {}
    }),
    cmdState: new DiskJson(path.join(dirs.db, "waza.json"), { disabled: [], trash: [] }),
    style: new DiskJson(path.join(dirs.db, "yoso.json"), defaultStyle),
    rooms: new DiskJson(path.join(dirs.db, "heya.json"), {}),
    people: new DiskJson(path.join(dirs.db, "hito.json"), { items: {} }),
    threads: new DiskJson(path.join(dirs.db, "suji.json"), { items: {} }),
    aiMemory: new DiskJson(path.join(dirs.db, "chie.json"), {}),
    rebootMark: new DiskJson(path.join(dirs.db, "saikido.json"), { jid: null, quoted: null, text: null, at: null }),
    pendingJoins: new DiskJson(path.join(dirs.db, "machi.json"), { items: {} }),
    viewOnce: new DiskJson(path.join(dirs.db, "ichido.json"), { global: false, chats: {} }),
    antiDelete: new DiskJson(path.join(dirs.db, "keshi.json"), { global: false, chats: {} }),
    botMode: new DiskJson(dirs.botModeFile || path.join(dirs.data, "jotai.json"), {
      isPublic: defaultPublic,
      updatedAt: null,
      updatedBy: null
    }),
    botLock: new DiskJson(dirs.lockFile || path.join(dirs.data, "fuin.json"), {
      isLocked: false,
      lockedNames: [],
      updatedAt: null,
      updatedBy: null
    })
  };

  await Promise.all(Object.values(rawStores).map((s) => s.init()));

  return {
    prefixes: buildPrefixStore(rawStores.prefixes, config.defaultPrefix),
    cmdState: buildCmdStateStore(rawStores.cmdState),
    style: buildStyleStore(rawStores.style, defaultStyle),
    rooms: buildRoomsStore(rawStores.rooms),
    people: buildPeopleStore(rawStores.people),
    threads: buildThreadsStore(rawStores.threads),
    aiMemory: buildAiMemoryStore(rawStores.aiMemory),
    rebootMark: buildRebootMarkStore(rawStores.rebootMark),
    pendingJoins: buildPendingJoinsStore(rawStores.pendingJoins),
    viewOnce: buildChatToggleStore(rawStores.viewOnce),
    antiDelete: buildChatToggleStore(rawStores.antiDelete),
    botMode: buildBotModeStore(rawStores.botMode, defaultPublic),
    botLock: buildBotLockStore(rawStores.botLock),
    caches: {
      messages: new LruCache(150, 10 * 60 * 1000),
      roomMeta: new LruCache(60, 5 * 60 * 1000),
      cooldowns: new Map()
    }
  };
}
