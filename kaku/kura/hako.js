import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sharedLock } from "#kaku/kagi.js";

function copy(val) {
  return val === undefined ? undefined : structuredClone(val);
}

export class DiskJson {
  #filePath;
  #seed;
  #lock;
  #state;
  #ready = false;

  constructor(filePath, seed = {}, lock = sharedLock) {
    this.#filePath = path.resolve(filePath);
    this.#seed = copy(seed);
    this.#lock = lock;
    this.#state = copy(seed);
  }

  get filePath() {
    return this.#filePath;
  }

  async #commit(data) {
    await fs.mkdir(path.dirname(this.#filePath), { recursive: true });
    const tmp = `${this.#filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(tmp, this.#filePath);
  }

  async init() {
    return this.#lock.run(this.#filePath, async () => {
      await fs.mkdir(path.dirname(this.#filePath), { recursive: true });
      try {
        const text = await fs.readFile(this.#filePath, "utf8");
        this.#state = JSON.parse(text);
      } catch (err) {
        if (err.code === "ENOENT") {
          this.#state = copy(this.#seed);
          await this.#commit(this.#state);
        } else {
          const bak = `${this.#filePath}.corrupt.${Date.now()}.bak`;
          await fs.copyFile(this.#filePath, bak).catch(() => {});
          this.#state = copy(this.#seed);
          await this.#commit(this.#state);
        }
      }
      this.#ready = true;
      return this.get();
    });
  }

  get() {
    return this.#ready ? copy(this.#state) : copy(this.#seed);
  }

  async set(value) {
    return this.#lock.run(this.#filePath, async () => {
      const next = copy(value);
      this.#state = next;
      this.#ready = true;
      await this.#commit(next);
      return copy(next);
    });
  }

  async update(mutator) {
    return this.#lock.run(this.#filePath, async () => {
      const draft = copy(this.#state);
      const out = await mutator(draft);
      const next = out === undefined ? draft : out;
      this.#state = copy(next);
      this.#ready = true;
      await this.#commit(this.#state);
      return copy(this.#state);
    });
  }

  async flush() {
    return this.#lock.run(this.#filePath, () => {});
  }
}
