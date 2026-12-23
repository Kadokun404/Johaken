export class KeyedLock {
  #queues = new Map();

  async run(key, task) {
    const id = String(key ?? "__global__");
    const prev = this.#queues.get(id) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate, () => gate);
    this.#queues.set(id, tail);

    await prev.catch(() => {});
    try {
      return await task();
    } finally {
      release();
      if (this.#queues.get(id) === tail) {
        this.#queues.delete(id);
      }
    }
  }

  get activeCount() {
    return this.#queues.size;
  }
}

export const sharedLock = new KeyedLock();
