export function buildChain(guards) {
  if (!Array.isArray(guards)) {
    throw new TypeError("guards must be an array");
  }
  for (const fn of guards) {
    if (typeof fn !== "function") {
      throw new TypeError("every guard must be a function");
    }
  }

  return function execute(frame, finalStep) {
    let cursor = -1;

    const step = (idx) => {
      if (idx <= cursor) {
        return Promise.reject(new Error("next() invoked more than once"));
      }
      cursor = idx;
      const fn = idx === guards.length ? finalStep : guards[idx];
      if (!fn) return Promise.resolve();
      try {
        return Promise.resolve(fn(frame, () => step(idx + 1)));
      } catch (err) {
        return Promise.reject(err);
      }
    };

    return step(0);
  };
}
