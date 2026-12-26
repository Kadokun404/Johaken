import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DiskJson } from "#kura/hako.js";
import { LruCache } from "#kura/kioku.js";
import { createStores } from "#kura/tana.js";
import { makeInMemoryStore } from "#kura/zo.js";
import { collectGarbage } from "#kaku/seiso.js";
import { YuzukenRuntime } from "#kaku/shinzou.js";
import { createDirs } from "#settei/michi.js";
import { readConfig } from "#settei/kankyoku.js";

test("DiskJson serializes concurrent updates and recovers corrupt files", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-disk-"));
  const file = path.join(tmp, "count.json");
  try {
    const db = new DiskJson(file, { n: 0 });
    await db.init();
    await Promise.all(
      Array.from({ length: 20 }, () =>
        db.update((d) => {
          d.n += 1;
        })
      )
    );
    assert.equal(db.get().n, 20);

    await fs.writeFile(file, "{bad", "utf8");
    const healed = new DiskJson(file, { n: 9 });
    await healed.init();
    assert.equal(healed.get().n, 9);
    const files = await fs.readdir(tmp);
    assert.ok(files.some((f) => f.includes(".corrupt.")));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("LruCache evicts oldest entry and honors TTL", async () => {
  const cache = new LruCache(2, 0);
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);

  const ttl = new LruCache(4, 30);
  ttl.set("x", "ok");
  assert.equal(ttl.get("x"), "ok");
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(ttl.get("x"), undefined);
});

test("stores persist prefixes, rooms, style mode, and ai memory", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-stores-"));
  const dirs = { ...createDirs(tmp), data: tmp, db: path.join(tmp, "tana") };
  const cfg = readConfig({ DEFAULT_PREFIX: ".", DISPLAY_MODE: "footer", BOT_NAME: "Yuzuken" });

  try {
    const stores = await createStores(dirs, cfg);
    await stores.prefixes.addGlobal("!");
    assert.deepEqual(stores.prefixes.global().symbols, [".", "!"]);
    const guestRes = stores.prefixes.resolveFor("9@s.whatsapp.net", { isOwner: false });
    assert.deepEqual(guestRes.symbols, ["."]);
    assert.equal(guestRes.enabled, true);
    const ownerRes = stores.prefixes.resolveFor("9@s.whatsapp.net", { isOwner: true });
    assert.equal(ownerRes.multi, true);
    assert.equal(ownerRes.enabled, false);
    assert.ok(ownerRes.symbols.includes("/"));
    assert.ok(ownerRes.symbols.includes("!"));
    await stores.prefixes.setRoom("1@g.us", { enabled: true, symbol: "#" });
    assert.deepEqual(stores.prefixes.resolveFor("1@g.us", { isOwner: false }).symbols, ["#"]);

    assert.equal(stores.style.get().mode, "footer");
    await stores.style.patch({ mode: "plain" });
    assert.equal(stores.style.get().mode, "plain");

    await stores.rooms.patchGreet("1@g.us", { enabled: true });
    assert.equal(stores.rooms.get("1@g.us").greet.enabled, true);

    await stores.aiMemory.append("6280000000001", "hi", "hello");
    const exp = stores.aiMemory.exportData("6280000000001");
    await stores.aiMemory.clear("6280000000001");
    assert.equal(await stores.aiMemory.importData("6280000000001", exp), 2);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("LruCache.prune, store.prune, collectGarbage, and .rss gc command work cleanly", async () => {
  // 1. LruCache.prune drops expired TTL entries while keeping valid entries
  const ttl = new LruCache(4, 30);
  ttl.set("old", 1);
  await new Promise((r) => setTimeout(r, 45));
  ttl.set("fresh", 2);
  assert.equal(ttl.prune(), 1);
  assert.equal(ttl.size, 1);
  assert.equal(ttl.get("fresh"), 2);

  // 2. makeInMemoryStore.prune trims messages per JID and clears presences & groupMetadata
  const store = makeInMemoryStore({ maxMessagesPerJid: 10 });
  for (let i = 1; i <= 8; i++) {
    store.upsertMessage({
      key: { remoteJid: "room@g.us", id: `m${i}` },
      message: { conversation: `msg ${i}` }
    });
  }
  store.groupMetadata["room@g.us"] = { id: "room@g.us", subject: "test" };
  store.presences["room@g.us"] = { "u@s.whatsapp.net": { lastKnownPresence: "available" } };
  const bindEv = {
    on(event, fn) {
      if (event === "groups.upsert") fn([{ id: "room@g.us", subject: "test" }]);
      if (event === "presence.update") fn({ id: "room@g.us", presences: { "u@s.whatsapp.net": { lastKnownPresence: "available" } } });
    }
  };
  store.bind(bindEv);
  const prunedStore = store.prune({ keepMessagesPerJid: 3 });
  assert.equal(prunedStore.removedMessages, 5);
  assert.equal(prunedStore.clearedGroups, 1);
  assert.equal(prunedStore.clearedPresences, 1);
  assert.equal(store.messages["room@g.us"].length, 3);
  assert.equal(store.loadMessage("room@g.us", "m1"), undefined);
  assert.equal(store.loadMessage("room@g.us", "m8").key.id, "m8");

  // 3. collectGarbage aggressive mode prunes caches/cooldowns/store and returns structured stats
  const rootDir = path.resolve(import.meta.dirname, "..", "..");
  const base = createDirs(rootDir);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-gc-"));
  const runtime = new YuzukenRuntime({
    rootDir,
    dirsOverride: {
      ...base,
      data: tmp,
      auth: path.join(tmp, "ninsho"),
      db: path.join(tmp, "tana"),
      cache: path.join(tmp, "ichiji"),
      trash: path.join(tmp, "gomi"),
      pairingFile: path.join(tmp, "tsunagi.txt"),
      botModeFile: path.join(tmp, "jotai.json"),
      lockFile: path.join(tmp, "fuin.json"),
      customThumbFile: path.join(tmp, "monsho.jpg")
    },
    env: {
      ...process.env,
      YUZUKEN_DRY_RUN: "1",
      DISPLAY_MODE: "footer",
      OWNER_NUMBERS: "6280000000001",
      LOG_LEVEL: "error"
    }
  });
  await runtime.init();
  const sent = [];
  const sock = {
    sent,
    user: { id: "15550001234@s.whatsapp.net", lid: "100001@lid", name: "Yuzuken" },
    async sendMessage(jid, content, opts) {
      sent.push({ kind: "send", jid, content, opts });
      return { key: { id: `S-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async relayMessage(jid, message, opts) {
      sent.push({ kind: "relay", jid, message, opts });
      return { key: { id: `R-${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async groupMetadata(jid) {
      return { id: jid, subject: "gc room", participants: [] };
    }
  };
  const lastText = () => {
    const item = sent[sent.length - 1];
    return item?.kind === "relay" ? item.message?.interactiveMessage?.footer?.text || "" : item?.content?.text || "";
  };
  const send = (text, { jid = "6280000000001@s.whatsapp.net", participant = undefined } = {}) =>
    runtime.ingest(
      {
        key: { id: `GC-${Date.now()}-${Math.random()}`, remoteJid: jid, participant, fromMe: false },
        pushName: "Johaken",
        message: { conversation: text }
      },
      sock
    );

  try {
    runtime.stores.caches.messages.set("k1", { msg: 1 });
    runtime.stores.caches.roomMeta.set("r1", { id: "r1" });
    runtime.stores.caches.cooldowns.set("expired", Date.now() - 1000);
    runtime.stores.caches.cooldowns.set("active", Date.now() + 60_000);
    for (let i = 1; i <= 7; i++) {
      runtime.store.upsertMessage({ key: { remoteJid: "c@g.us", id: `c${i}` }, message: { conversation: `${i}` } });
    }

    const res = await collectGarbage(runtime, { aggressive: true });
    assert.equal(res.aggressive, true);
    assert.equal(res.pruned.messagesCache, 1);
    assert.equal(res.pruned.roomMetaCache, 1);
    assert.equal(res.pruned.cooldowns, 2);
    assert.equal(res.pruned.storeMessages, 2);
    assert.equal(typeof res.before.rss, "number");
    assert.equal(typeof res.after.rss, "number");
    assert.equal(typeof res.freed.rss, "number");
    assert.equal(runtime.stores.caches.messages.size, 0);
    assert.equal(runtime.stores.caches.cooldowns.size, 0);

    // 4. .rss works for everyone; .rss gc works for owner and denies non-owner
    await send(".rss", { jid: "120363000000000001@g.us", participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastText(), /Heap Used/);

    runtime.stores.caches.cooldowns.clear();
    await send(".rss gc", { jid: "120363000000000001@g.us", participant: "6285555555555@s.whatsapp.net" });
    assert.match(lastText(), /Owner access only/);

    await send(".rss gc");
    assert.match(lastText(), /Mode\s+Light/);
    assert.match(lastText(), /RSS/);

    await send(".rss gc -a");
    assert.match(lastText(), /Mode\s+Aggressive/);
  } finally {
    await runtime.stop();
    await Promise.all([runtime.stores.people.flush(), runtime.stores.threads.flush()]);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
