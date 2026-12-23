import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DiskJson } from "#kura/hako.js";
import { LruCache } from "#kura/kioku.js";
import { createStores } from "#kura/tana.js";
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
