import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defineCommand, normalizeCommand, verifyCommand } from "#kaku/katachi.js";
import { buildChain } from "#kaku/kusari.js";
import { KeyedLock } from "#kaku/kagi.js";
import { CommandLoader } from "#kaku/yomikomi.js";
import { DiskJson } from "#kura/hako.js";

test("defineCommand & verifyCommand validate specs", () => {
  const cmd = defineCommand({
    id: "base.sample",
    label: "Sample",
    group: "Base",
    aliases: ["Hi", "HELLO", "hi"],
    note: "sample command",
    run: async () => {}
  });
  assert.equal(cmd.meta.category, "base");
  assert.deepEqual([...cmd.meta.cmd], ["hi", "hello"]);
  assert.deepEqual([...cmd.guide], []);
  assert.equal(cmd.tip, "");
  assert.deepEqual(verifyCommand(cmd), { ok: true, issues: [] });
  assert.equal(verifyCommand({ id: "" }).ok, false);

  const guided = defineCommand({
    id: "base.guided",
    meta: {
      name: "Guided",
      category: "base",
      cmd: ["guided"],
      desc: "guided sample",
      guide: [
        ["{p}guided on", "Enable sample"],
        ["", "Invalid entry"],
        ["{p}guided off", ""]
      ],
      tip: "Reply to a message."
    },
    run: async () => {}
  });
  assert.deepEqual(
    guided.guide.map((pair) => [...pair]),
    [["{p}guided on", "Enable sample"]]
  );
  assert.equal(guided.tip, "Reply to a message.");
});

test("buildChain orders guards and rejects duplicate next()", async () => {
  const log = [];
  const run = buildChain([
    async (_f, next) => {
      log.push("a:in");
      await next();
      log.push("a:out");
    },
    async (f, next) => {
      log.push("b:in");
      f.ok = true;
      await next();
      log.push("b:out");
    }
  ]);

  const frame = {};
  await run(frame, () => log.push("end"));
  assert.deepEqual(log, ["a:in", "b:in", "end", "b:out", "a:out"]);
  assert.equal(frame.ok, true);

  const dup = buildChain([
    async (_f, next) => {
      await next();
      await next();
    }
  ]);
  await assert.rejects(() => dup({}), /more than once/);
});

test("KeyedLock serializes work and prunes completed keys", async () => {
  const lock = new KeyedLock();
  const seq = [];
  await Promise.all([
    lock.run("k", async () => {
      seq.push("1-in");
      await new Promise((r) => setTimeout(r, 20));
      seq.push("1-out");
    }),
    lock.run("k", async () => {
      seq.push("2-in");
      seq.push("2-out");
    })
  ]);
  assert.deepEqual(seq, ["1-in", "1-out", "2-in", "2-out"]);
  assert.equal(lock.activeCount, 0);
});

test("CommandLoader handles install, collision, lock, toggle, trash, restore, empty", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-ldr-"));
  const commandsDir = path.join(tmp, "waza");
  const trashDir = path.join(tmp, "gomi");
  await fs.mkdir(commandsDir, { recursive: true });

  const store = new DiskJson(path.join(tmp, "waza.json"), { disabled: [], trash: [] });
  await store.init();
  const cmdState = {
    isDisabled: (id) => store.get().disabled.includes(id),
    setDisabled: (id, flag) =>
      store.update((d) => {
        const s = new Set(d.disabled);
        flag ? s.add(id) : s.delete(id);
        d.disabled = [...s];
      }),
    addTrash: (entry) =>
      store.update((d) => {
        d.trash.push(entry);
      }),
    getTrash: () => store.get().trash,
    removeTrash: (name) =>
      store.update((d) => {
        d.trash = d.trash.filter((x) => x.trashName !== name);
      }),
    clearTrash: () =>
      store.update((d) => {
        d.trash = [];
      })
  };

  try {
    const loader = new CommandLoader({ commandsDir, trashDir, cmdState });
    const src = (id, alias, locked = false) => `
      export default {
        id: "${id}",
        label: "${id}",
        group: "test",
        aliases: ["${alias}"],
        note: "test cmd",
        policy: { locked: ${locked} },
        run: async () => {}
      };
    `;

    assert.equal((await loader.install("test/one.js", src("test.one", "one"))).ok, true);
    assert.equal((await loader.install("test/two.js", src("test.two", "one"))).ok, false);
    assert.equal((await loader.install("test/lock.js", src("test.lock", "lock", true))).ok, true);
    assert.equal((await loader.setEnabled("test.lock", false)).ok, false);
    assert.equal((await loader.trash("test.lock")).ok, false);

    assert.equal((await loader.setEnabled("test.one", false)).ok, true);
    assert.equal(loader.isDisabled("test.one"), true);
    assert.equal((await loader.setEnabled("test.one", true)).ok, true);

    assert.equal((await loader.trash("test.one")).ok, true);
    assert.equal(loader.trashList().length, 1);
    assert.equal((await loader.restore("1")).ok, true);
    assert.equal(loader.get("test.one")?.id, "test.one");

    await loader.trash("test.one");
    assert.equal((await loader.emptyTrash()).removed, 1);
    assert.equal(loader.trashList().length, 0);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("normalizeCommand supports yuzuken.menu and yuzuken.meta function exports", () => {
  const fn = async () => "ok";
  fn.menu = true;
  fn.meta = {
    name: "Dice",
    cmd: ["dice", "roll"],
    desc: "Roll a six-sided die",
    category: "Fun"
  };

  const cmd = normalizeCommand(fn, "/tmp/waza/misc/dice.js");
  assert.equal(cmd.id, "fun.dice");
  assert.equal(cmd.menu, true);
  assert.equal(cmd.policy.hidden, false);
  assert.equal(cmd.meta.category, "fun");
  assert.equal(cmd.meta.name, "Dice");
  assert.equal(cmd.meta.desc, "Roll a six-sided die");
  assert.deepEqual([...cmd.meta.cmd], ["dice", "roll"]);
  assert.equal("label" in cmd, false);
  assert.equal("group" in cmd, false);
  assert.equal("aliases" in cmd, false);
  assert.equal("note" in cmd, false);
  assert.deepEqual(cmd.meta, {
    name: "Dice",
    cmd: ["dice", "roll"],
    desc: "Roll a six-sided die",
    category: "fun"
  });
  assert.deepEqual(verifyCommand(cmd), { ok: true, issues: [] });

  const hiddenFn = async () => "secret";
  hiddenFn.menu = false;
  hiddenFn.meta = {
    name: "Secret",
    cmd: "secret",
    desc: "Hidden utility",
    category: "Fun"
  };
  const hiddenCmd = normalizeCommand(hiddenFn);
  assert.equal(hiddenCmd.id, "fun.secret");
  assert.equal(hiddenCmd.menu, false);
  assert.equal(hiddenCmd.policy.hidden, true);
  assert.deepEqual([...hiddenCmd.meta.cmd], ["secret"]);
  assert.deepEqual(verifyCommand(hiddenCmd), { ok: true, issues: [] });
});

test("CommandLoader.groups({ menuOnly: true }) detects yuzuken.menu plugins dynamically", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "yuzuken-menu-"));
  const commandsDir = path.join(tmp, "waza");
  const trashDir = path.join(tmp, "gomi");
  await fs.mkdir(commandsDir, { recursive: true });

  const store = new DiskJson(path.join(tmp, "waza.json"), { disabled: [], trash: [] });
  await store.init();
  const cmdState = {
    isDisabled: (id) => store.get().disabled.includes(id),
    setDisabled: () => Promise.resolve(),
    addTrash: () => Promise.resolve(),
    getTrash: () => [],
    removeTrash: () => Promise.resolve(),
    clearTrash: () => Promise.resolve()
  };

  try {
    const loader = new CommandLoader({ commandsDir, trashDir, cmdState });
    const diceSrc = `
      const yuzuken = async () => "rolled";
      yuzuken.menu = true;
      yuzuken.meta = {
        name: "Dice",
        cmd: ["dice"],
        desc: "Roll a die",
        category: "fun"
      };
      export default yuzuken;
    `;
    const secretSrc = `
      const yuzuken = async () => "shh";
      yuzuken.menu = false;
      yuzuken.meta = {
        name: "Secret",
        cmd: ["secret"],
        desc: "Hidden fun command",
        category: "fun"
      };
      export default yuzuken;
    `;

    assert.equal((await loader.install("fun/dice.js", diceSrc)).ok, true);
    assert.equal((await loader.install("fun/secret.js", secretSrc)).ok, true);

    const menuGroups = loader.groups({ menuOnly: true });
    assert.equal(menuGroups.length, 1);
    assert.equal(menuGroups[0].name, "fun");
    assert.deepEqual(
      menuGroups[0].commands.map((c) => c.meta.cmd[0]),
      ["dice"]
    );

    // Both remain callable via resolve()
    assert.equal(loader.resolve("dice")?.id, "fun.dice");
    assert.equal(loader.resolve("secret")?.id, "fun.secret");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
