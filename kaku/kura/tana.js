import path from "node:path";
import { DiskJson } from "#kura/hako.js";
import { LruCache } from "#kura/kioku.js";

function numOnly(jid) {
  return String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
}

export const DEFAULT_OWNER_PREFIXES = [".", "!", "/", "#", "?", "~", "-", "+"];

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

function buildPrefixStore(store, fallback) {
  return {
    store,
    global() {
      const d = store.get();
      return { enabled: d.global.enabled, symbols: [...d.global.symbols] };
    },
    owner() {
      return normalizeOwnerCfg(store.get().owner, fallback);
    },
    async setOwnerMulti(flag) {
      await store.update((d) => {
        const cur = normalizeOwnerCfg(d.owner, fallback);
        cur.multi = Boolean(flag);
        d.owner = cur;
      });
      return this.owner();
    },
    async setOwnerNoPrefix(flag) {
      await store.update((d) => {
        const cur = normalizeOwnerCfg(d.owner, fallback);
        cur.noPrefix = Boolean(flag);
        d.owner = cur;
      });
      return this.owner();
    },
    async addOwnerSymbol(sym) {
      const clean = String(sym || "").trim();
      if (!clean) throw new Error("prefix symbol cannot be empty");
      await store.update((d) => {
        const cur = normalizeOwnerCfg(d.owner, fallback);
        if (!cur.symbols.includes(clean)) cur.symbols.push(clean);
        d.owner = cur;
      });
      return this.owner();
    },
    async removeOwnerSymbol(target) {
      const raw = String(target || "").trim();
      await store.update((d) => {
        const cur = normalizeOwnerCfg(d.owner, fallback);
        if (/^\d+$/.test(raw)) {
          const i = Number(raw) - 1;
          if (i >= 0 && i < cur.symbols.length) cur.symbols.splice(i, 1);
        } else {
          cur.symbols = cur.symbols.filter((s) => s !== raw);
        }
        if (!cur.symbols.length) cur.symbols.push(fallback);
        d.owner = cur;
      });
      return this.owner();
    },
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
      const raw = String(target || "").trim();
      await store.update((d) => {
        if (/^\d+$/.test(raw)) {
          const i = Number(raw) - 1;
          if (i >= 0 && i < d.global.symbols.length) d.global.symbols.splice(i, 1);
        } else {
          d.global.symbols = d.global.symbols.filter((s) => s !== raw);
        }
        if (!d.global.symbols.length) d.global.symbols.push(fallback);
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
          const symbols = [...new Set([...ownerCfg.symbols, ...baseSymbols])];
          return {
            enabled: !ownerCfg.noPrefix,
            symbols,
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
    async patch(partial) {
      return store.update((d) => {
        Object.assign(d, partial);
      });
    },
    async reset() {
      return store.set({ ...defaults });
    }
  };
}

function buildRoomsStore(store) {
  const seed = () => ({
    greet: {
      enabled: false,
      join: "Welcome @{user} to {room} · member #{count}",
      leave: "Goodbye @{user} from {room}"
    },
    nolink: {
      enabled: false,
      action: "delete",
      waOnly: true,
      maxStrikes: 3,
      strikes: {}
    }
  });

  return {
    store,
    get(jid) {
      const saved = store.get()[jid];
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
    },
    async patchGreet(jid, patch) {
      await store.update((d) => {
        const base = seed();
        const curr = d[jid] || base;
        d[jid] = { ...base, ...curr, greet: { ...base.greet, ...(curr.greet || {}), ...patch } };
      });
      return this.get(jid).greet;
    },
    async patchNolink(jid, patch) {
      await store.update((d) => {
        const base = seed();
        const curr = d[jid] || base;
        const prevNolink = { ...base.nolink, ...(curr.nolink || {}) };
        const strikes =
          patch.strikes !== undefined ? { ...patch.strikes } : { ...(prevNolink.strikes || {}) };
        d[jid] = {
          ...base,
          ...curr,
          nolink: { ...prevNolink, ...patch, strikes }
        };
      });
      return this.get(jid).nolink;
    },
    async addStrike(jid, userKey) {
      let result = { count: 1, max: 3 };
      await store.update((d) => {
        const base = seed();
        const curr = d[jid] || base;
        const prevNolink = { ...base.nolink, ...(curr.nolink || {}) };
        const strikes = { ...(prevNolink.strikes || {}) };
        const max = Math.max(1, Number(prevNolink.maxStrikes) || 3);
        const key = String(userKey || "member");
        const count = (Number(strikes[key]) || 0) + 1;
        strikes[key] = count;
        d[jid] = {
          ...base,
          ...curr,
          nolink: { ...prevNolink, maxStrikes: max, strikes }
        };
        result = { count, max };
      });
      return result;
    },
    async resetStrike(jid, userKey = null) {
      let cleared = 0;
      await store.update((d) => {
        const base = seed();
        const curr = d[jid] || base;
        const prevNolink = { ...base.nolink, ...(curr.nolink || {}) };
        const strikes = { ...(prevNolink.strikes || {}) };
        if (userKey !== null && userKey !== undefined) {
          const key = String(userKey);
          if (Object.prototype.hasOwnProperty.call(strikes, key)) {
            delete strikes[key];
            cleared = 1;
          }
        } else {
          cleared = Object.keys(strikes).length;
          for (const k of Object.keys(strikes)) delete strikes[k];
        }
        d[jid] = {
          ...base,
          ...curr,
          nolink: { ...prevNolink, strikes }
        };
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
        if (mapped?.pn) return numOnly(mapped.pn);
      }
      return numOnly(jidOrLid);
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
    async mark(jid) {
      await store.set({ jid, at: Date.now() });
    },
    async take() {
      const curr = store.get();
      if (!curr?.jid) return null;
      await store.set({ jid: null, at: null });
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

function buildBotModeStore(store) {
  return {
    store,
    isPublic() {
      const d = store.get();
      return d.isPublic !== undefined ? Boolean(d.isPublic) : true;
    },
    get() {
      const d = store.get();
      return {
        isPublic: d.isPublic !== undefined ? Boolean(d.isPublic) : true,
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

  return {
    store,
    get() {
      const d = store.get();
      return {
        isLocked: Boolean(d.isLocked),
        lockedNames: normList(d.lockedNames),
        updatedAt: d.updatedAt || null,
        updatedBy: d.updatedBy || null
      };
    },
    isLocked(botName = "") {
      const d = this.get();
      if (d.isLocked) return true;
      const target = String(botName || "").trim().toLowerCase();
      return Boolean(target && d.lockedNames.includes(target));
    },
    async lock(name = null, by = null) {
      const target = name ? String(name).trim().toLowerCase() : "";
      await store.update((d) => {
        const names = normList(d.lockedNames);
        if (target) {
          if (!names.includes(target)) names.push(target);
          d.lockedNames = names;
          d.isLocked = Boolean(d.isLocked);
        } else {
          d.isLocked = true;
          d.lockedNames = names;
        }
        d.updatedAt = new Date().toISOString();
        d.updatedBy = by || null;
      });
      return this.get();
    },
    async unlock(name = null, by = null) {
      const target = name ? String(name).trim().toLowerCase() : "";
      await store.update((d) => {
        const names = normList(d.lockedNames);
        if (target) {
          d.lockedNames = names.filter((n) => n !== target);
          d.isLocked = Boolean(d.isLocked);
        } else {
          d.isLocked = false;
          d.lockedNames = [];
        }
        d.updatedAt = new Date().toISOString();
        d.updatedBy = by || null;
      });
      return this.get();
    },
    flush() {
      return store.flush();
    }
  };
}

export async function createStores(dirs, config) {
  const defaultStyle = {
    mode: config.displayMode,
    title: config.link.title,
    description: config.link.description,
    url: config.link.url,
    thumbnail: true
  };

  const prefixes = new DiskJson(path.join(dirs.db, "shirushi.json"), {
    global: { enabled: true, symbols: [config.defaultPrefix] },
    owner: { multi: true, noPrefix: true, symbols: [...DEFAULT_OWNER_PREFIXES] },
    rooms: {}
  });
  const cmdState = new DiskJson(path.join(dirs.db, "waza.json"), {
    disabled: [],
    trash: []
  });
  const style = new DiskJson(path.join(dirs.db, "yoso.json"), defaultStyle);
  const rooms = new DiskJson(path.join(dirs.db, "heya.json"), {});
  const people = new DiskJson(path.join(dirs.db, "hito.json"), { items: {} });
  const threads = new DiskJson(path.join(dirs.db, "suji.json"), { items: {} });
  const aiMemory = new DiskJson(path.join(dirs.db, "chie.json"), {});
  const rebootMark = new DiskJson(path.join(dirs.db, "saikido.json"), { jid: null, at: null });
  const pendingJoins = new DiskJson(path.join(dirs.db, "machi.json"), { items: {} });
  const botMode = new DiskJson(dirs.botModeFile || path.join(dirs.data, "jotai.json"), {
    isPublic: true,
    updatedAt: null,
    updatedBy: null
  });
  const botLock = new DiskJson(dirs.lockFile || path.join(dirs.data, "fuin.json"), {
    isLocked: false,
    lockedNames: [],
    updatedAt: null,
    updatedBy: null
  });

  await Promise.all([
    prefixes.init(),
    cmdState.init(),
    style.init(),
    rooms.init(),
    people.init(),
    threads.init(),
    aiMemory.init(),
    rebootMark.init(),
    pendingJoins.init(),
    botMode.init(),
    botLock.init()
  ]);

  return {
    prefixes: buildPrefixStore(prefixes, config.defaultPrefix),
    cmdState: buildCmdStateStore(cmdState),
    style: buildStyleStore(style, defaultStyle),
    rooms: buildRoomsStore(rooms),
    people: buildPeopleStore(people),
    threads: buildThreadsStore(threads),
    aiMemory: buildAiMemoryStore(aiMemory),
    rebootMark: buildRebootMarkStore(rebootMark),
    pendingJoins: buildPendingJoinsStore(pendingJoins),
    botMode: buildBotModeStore(botMode),
    botLock: buildBotLockStore(botLock),
    caches: {
      messages: new LruCache(150, 10 * 60 * 1000),
      roomMeta: new LruCache(60, 5 * 60 * 1000),
      cooldowns: new Map()
    }
  };
}
