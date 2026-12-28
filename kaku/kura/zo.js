import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { proto } from "baileys";

function touchKey(orderSet, key, limit, onEvict) {
  if (orderSet.has(key)) orderSet.delete(key);
  orderSet.add(key);
  while (orderSet.size > limit) {
    const oldest = orderSet.values().next().value;
    orderSet.delete(oldest);
    onEvict(oldest);
  }
}

function makeChatCollection(maxChats) {
  const map = new Map();
  const touch = (id, value) => {
    if (map.has(id)) map.delete(id);
    map.set(id, value);
    while (map.size > maxChats) {
      map.delete(map.keys().next().value);
    }
  };

  return {
    get: (id) => map.get(id),
    set: (id, value) => {
      if (!id) return undefined;
      touch(id, value);
      return value;
    },
    delete: (id) => map.delete(id),
    has: (id) => map.has(id),
    all: () => [...map.values()],
    get array() {
      return [...map.values()];
    },
    get size() {
      return map.size;
    },
    clear: () => map.clear(),
    upsert: (items = []) => {
      for (const item of Array.isArray(items) ? items : [items]) {
        if (!item?.id) continue;
        const prev = map.get(item.id) || {};
        touch(item.id, { ...prev, ...item });
      }
    }
  };
}

function makeMessageBucket(maxMessagesPerJid) {
  const map = new Map();
  return {
    get: (id) => map.get(id),
    upsert: (msg) => {
      const id = msg?.key?.id;
      if (!id) return undefined;
      const prev = map.get(id);
      if (map.has(id)) map.delete(id);
      const next = prev ? { ...prev, ...msg } : msg;
      map.set(id, next);
      while (map.size > maxMessagesPerJid) {
        map.delete(map.keys().next().value);
      }
      return next;
    },
    update: (id, patch) => {
      const prev = map.get(id);
      if (!prev) return undefined;
      const next = { ...prev, ...patch };
      map.set(id, next);
      return next;
    },
    delete: (id) => map.delete(id),
    all: () => [...map.values()],
    get array() {
      return [...map.values()];
    },
    get length() {
      return map.size;
    }
  };
}

function serializeWaMessage(msg) {
  try {
    const inst = msg instanceof proto.WebMessageInfo ? msg : proto.WebMessageInfo.fromObject(msg);
    return proto.WebMessageInfo.toObject(inst, { bytes: String, longs: Number, defaults: false });
  } catch {
    return null;
  }
}

export function makeInMemoryStore(config = {}) {
  const maxChats = Math.max(1, Number(config.maxChats) || 200);
  const maxContacts = Math.max(1, Number(config.maxContacts) || 400);
  const maxMessagesPerJid = Math.max(1, Number(config.maxMessagesPerJid) || 40);
  const maxMessageJids = Math.max(1, Number(config.maxMessageJids) || 120);
  const maxGroups = Math.max(1, Number(config.maxGroups) || 80);
  const maxPresences = Math.max(1, Number(config.maxPresences) || 80);
  const logger = config.logger || null;

  const chats = makeChatCollection(maxChats);
  const contacts = {};
  const contactOrder = new Set();
  const messages = {};
  const bucketOrder = new Set();
  const groupMetadata = {};
  const groupOrder = new Set();
  const presences = {};
  const presenceOrder = new Set();
  const state = { connection: "close" };

  let boundEv = null;
  let boundHandlers = [];

  const setContact = (jid, patch) => {
    if (!jid) return;
    const prev = contacts[jid] || { id: jid };
    contacts[jid] = { ...prev, ...patch, id: jid };
    touchKey(contactOrder, jid, maxContacts, (old) => {
      delete contacts[old];
    });
  };

  const setGroup = (jid, data) => {
    if (!jid || !data) return;
    const prev = groupMetadata[jid] || {};
    groupMetadata[jid] = { ...prev, ...data, id: jid };
    touchKey(groupOrder, jid, maxGroups, (old) => {
      delete groupMetadata[old];
    });
  };

  const setPresence = (jid, map) => {
    if (!jid || !map) return;
    presences[jid] = { ...(presences[jid] || {}), ...map };
    touchKey(presenceOrder, jid, maxPresences, (old) => {
      delete presences[old];
    });
  };

  const ensureBucket = (jid) => {
    if (!messages[jid]) {
      messages[jid] = makeMessageBucket(maxMessagesPerJid);
    }
    touchKey(bucketOrder, jid, maxMessageJids, (old) => {
      delete messages[old];
    });
    return messages[jid];
  };

  const upsertMessage = (msg) => {
    const jid = msg?.key?.remoteJid;
    const id = msg?.key?.id;
    if (!jid || !id) return undefined;
    return ensureBucket(jid).upsert(msg);
  };

  const unbind = () => {
    if (boundEv && typeof boundEv.off === "function") {
      for (const [event, fn] of boundHandlers) {
        try {
          boundEv.off(event, fn);
        } catch {
          // Ignore unbind errors
        }
      }
    }
    boundEv = null;
    boundHandlers = [];
  };

  const bind = (ev) => {
    if (!ev || typeof ev.on !== "function") return;
    if (boundEv) unbind();
    boundEv = ev;

    const on = (event, fn) => {
      ev.on(event, fn);
      boundHandlers.push([event, fn]);
    };

    on("connection.update", (update) => {
      if (update && typeof update === "object") {
        Object.assign(state, update);
      }
    });

    on("messaging-history.set", (payload = {}) => {
      const { chats: hChats = [], contacts: hContacts = [], messages: hMessages = [] } = payload;
      chats.upsert(hChats);
      for (const c of hContacts) {
        if (c?.id) setContact(c.id, c);
      }
      for (const m of hMessages) {
        upsertMessage(m);
      }
    });

    on("contacts.upsert", (list = []) => {
      for (const c of Array.isArray(list) ? list : [list]) {
        if (c?.id) setContact(c.id, c);
      }
    });

    on("contacts.update", (list = []) => {
      for (const c of Array.isArray(list) ? list : [list]) {
        if (c?.id) setContact(c.id, c);
      }
    });

    on("chats.upsert", (list = []) => {
      chats.upsert(list);
    });

    on("chats.update", (list = []) => {
      for (const u of Array.isArray(list) ? list : [list]) {
        if (!u?.id) continue;
        const prev = chats.get(u.id);
        if (prev) chats.set(u.id, { ...prev, ...u });
        else chats.set(u.id, u);
      }
    });

    on("chats.delete", (ids = []) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) {
        if (id) chats.delete(id);
      }
    });

    on("presence.update", ({ id, presences: map } = {}) => {
      if (id && map) setPresence(id, map);
    });

    on("messages.upsert", (payload = {}) => {
      const list = Array.isArray(payload.messages) ? payload.messages : [];
      for (const msg of list) {
        upsertMessage(msg);
      }
    });

    on("messages.update", (updates = []) => {
      for (const { key, update } of Array.isArray(updates) ? updates : []) {
        const jid = key?.remoteJid;
        const id = key?.id;
        if (!jid || !id || !messages[jid] || !update) continue;
        const existing = messages[jid].get(id);
        if (existing?.message && update.message === null && !existing.deletedMessage) {
          messages[jid].update(id, {
            ...update,
            deletedMessage: existing.message,
            deletedKey: existing.key
          });
        } else {
          messages[jid].update(id, update);
        }
      }
    });

    on("messages.delete", (item = {}) => {
      if (item.all && item.jid && messages[item.jid]) {
        delete messages[item.jid];
        bucketOrder.delete(item.jid);
        return;
      }
      if (Array.isArray(item.keys)) {
        for (const key of item.keys) {
          if (key?.remoteJid && key?.id && messages[key.remoteJid]) {
            messages[key.remoteJid].delete(key.id);
          }
        }
      }
    });

    on("messages.reaction", (reactions = []) => {
      for (const { key, reaction } of Array.isArray(reactions) ? reactions : []) {
        const jid = key?.remoteJid;
        const id = key?.id;
        if (!jid || !id || !messages[jid] || !reaction) continue;
        const existing = messages[jid].get(id);
        if (!existing) continue;
        const list = Array.isArray(existing.reactions) ? [...existing.reactions] : [];
        const rKey = reaction.key?.participant || reaction.key?.remoteJid || "";
        const idx = list.findIndex(
          (r) => (r.key?.participant || r.key?.remoteJid || "") === rKey
        );
        if (!reaction.text) {
          if (idx >= 0) list.splice(idx, 1);
        } else if (idx >= 0) {
          list[idx] = reaction;
        } else {
          list.push(reaction);
        }
        messages[jid].update(id, { reactions: list });
      }
    });

    on("groups.upsert", (list = []) => {
      for (const g of Array.isArray(list) ? list : [list]) {
        if (g?.id) setGroup(g.id, g);
      }
    });

    on("groups.update", (list = []) => {
      for (const g of Array.isArray(list) ? list : [list]) {
        if (g?.id) setGroup(g.id, g);
      }
    });

    on("group-participants.update", ({ id, participants = [], action } = {}) => {
      const meta = id ? groupMetadata[id] : null;
      if (!meta || !Array.isArray(meta.participants) || !participants.length) return;
      const ids = new Set(participants.map((p) => (typeof p === "string" ? p : p?.id)).filter(Boolean));
      const next = [...meta.participants];
      if (action === "add") {
        for (const pid of ids) {
          if (!next.some((p) => p.id === pid)) next.push({ id: pid, admin: null });
        }
      } else if (action === "remove") {
        setGroup(id, { participants: next.filter((p) => !ids.has(p.id)) });
        return;
      } else if (action === "promote" || action === "demote") {
        const role = action === "promote" ? "admin" : null;
        for (let i = 0; i < next.length; i++) {
          if (ids.has(next[i].id)) next[i] = { ...next[i], admin: role };
        }
      }
      setGroup(id, { participants: next });
    });
  };

  const loadMessage = (jid, id) => {
    if (!id) return undefined;
    if (jid && messages[jid]) {
      const hit = messages[jid].get(id);
      if (hit) return hit;
    }
    for (const bucket of Object.values(messages)) {
      const hit = bucket.get(id);
      if (hit) return hit;
    }
    return undefined;
  };

  const loadMessages = (jid, count = 25, cursor) => {
    const bucket = jid ? messages[jid] : null;
    if (!bucket) return [];
    const list = bucket.all();
    const limit = Math.max(1, Number(count) || 25);
    const beforeId = cursor?.before?.id;
    if (beforeId) {
      const idx = list.findIndex((m) => m?.key?.id === beforeId);
      if (idx >= 0) {
        return list.slice(Math.max(0, idx - limit), idx);
      }
    }
    return list.slice(Math.max(0, list.length - limit));
  };

  const mostRecentMessage = (jid) => {
    const bucket = jid ? messages[jid] : null;
    if (!bucket) return undefined;
    const list = bucket.all();
    return list.length ? list[list.length - 1] : undefined;
  };

  const fetchGroupMetadata = async (jid, sock) => {
    if (!jid) return null;
    if (groupMetadata[jid]) return groupMetadata[jid];
    if (typeof sock?.groupMetadata !== "function") return null;
    const meta = await sock.groupMetadata(jid);
    if (meta) setGroup(jid, meta);
    return meta;
  };

  const fetchImageUrl = async (jid, sock) => {
    if (!jid) return null;
    if (contacts[jid]?.imgUrl) return contacts[jid].imgUrl;
    if (typeof sock?.profilePictureUrl !== "function") return null;
    const url = await sock.profilePictureUrl(jid);
    if (url) setContact(jid, { imgUrl: url });
    return url || null;
  };

  const toJSON = () => {
    const outMessages = {};
    for (const [jid, bucket] of Object.entries(messages)) {
      const items = [];
      for (const m of bucket.all()) {
        const serialized = serializeWaMessage(m);
        if (serialized) items.push(serialized);
      }
      if (items.length) outMessages[jid] = items;
    }
    return {
      chats: chats.all(),
      contacts: { ...contacts },
      messages: outMessages
    };
  };

  const fromJSON = (json = {}) => {
    if (!json || typeof json !== "object") return;
    if (Array.isArray(json.chats)) chats.upsert(json.chats);
    if (json.contacts && typeof json.contacts === "object") {
      for (const [jid, c] of Object.entries(json.contacts)) {
        if (jid && c) setContact(jid, c);
      }
    }
    if (json.messages && typeof json.messages === "object") {
      for (const list of Object.values(json.messages)) {
        if (!Array.isArray(list)) continue;
        for (const raw of list) {
          try {
            upsertMessage(proto.WebMessageInfo.fromObject(raw));
          } catch {
            // Skip malformed entry
          }
        }
      }
    }
  };

  const writeToFile = async (filePath) => {
    const target = path.resolve(filePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(toJSON()), "utf8");
    await fs.rename(tmp, target);
    logger?.debug?.(`store saved to ${target}`);
  };

  const readFromFile = async (filePath) => {
    try {
      const raw = await fs.readFile(path.resolve(filePath), "utf8");
      fromJSON(JSON.parse(raw));
      return true;
    } catch {
      return false;
    }
  };

  const prune = ({ keepMessagesPerJid = 5 } = {}) => {
    const keep = Math.max(0, Number(keepMessagesPerJid) || 0);
    let removedMessages = 0;
    for (const [jid, bucket] of Object.entries(messages)) {
      const list = bucket.all();
      const extra = list.length - keep;
      if (extra > 0) {
        for (let i = 0; i < extra; i++) {
          const id = list[i]?.key?.id;
          if (id && bucket.delete(id)) removedMessages += 1;
        }
      }
      if (bucket.length === 0) {
        delete messages[jid];
        bucketOrder.delete(jid);
      }
    }
    const clearedGroups = groupOrder.size;
    for (const jid of Object.keys(groupMetadata)) delete groupMetadata[jid];
    groupOrder.clear();
    const clearedPresences = presenceOrder.size;
    for (const jid of Object.keys(presences)) delete presences[jid];
    presenceOrder.clear();
    return { removedMessages, clearedGroups, clearedPresences };
  };

  const stats = () => {
    let totalMessages = 0;
    for (const bucket of Object.values(messages)) {
      totalMessages += bucket.length;
    }
    return {
      chats: chats.size,
      contacts: contactOrder.size,
      messageJids: bucketOrder.size,
      messages: totalMessages,
      groups: groupOrder.size,
      presences: presenceOrder.size
    };
  };

  return {
    chats,
    contacts,
    messages,
    groupMetadata,
    presences,
    state,
    bind,
    unbind,
    upsertMessage,
    loadMessage,
    loadMessages,
    mostRecentMessage,
    fetchGroupMetadata,
    fetchImageUrl,
    toJSON,
    fromJSON,
    writeToFile,
    readFromFile,
    prune,
    stats
  };
}
