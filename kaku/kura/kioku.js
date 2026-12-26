export class LruCache {
  #limit;
  #ttlMs;
  #entries = new Map();

  constructor(limit = 500, ttlMs = 0) {
    this.#limit = Math.max(1, limit);
    this.#ttlMs = Math.max(0, ttlMs);
  }

  get size() {
    return this.#entries.size;
  }

  #expired(entry) {
    return this.#ttlMs > 0 && Date.now() > entry.exp;
  }

  get(key) {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (this.#expired(entry)) {
      this.#entries.delete(key);
      return undefined;
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (this.#entries.has(key)) this.#entries.delete(key);
    this.#entries.set(key, {
      value,
      exp: this.#ttlMs > 0 ? Date.now() + this.#ttlMs : 0
    });
    while (this.#entries.size > this.#limit) {
      const oldest = this.#entries.keys().next().value;
      this.#entries.delete(oldest);
    }
    return value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  delete(key) {
    return this.#entries.delete(key);
  }

  prune() {
    if (this.#ttlMs <= 0) return 0;
    let removed = 0;
    const now = Date.now();
    for (const [k, entry] of this.#entries) {
      if (now > entry.exp) {
        this.#entries.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  clear() {
    this.#entries.clear();
  }
}
