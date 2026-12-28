const RANKS = {
  debug: 10,
  info: 20,
  ok: 25,
  warn: 30,
  error: 40,
  silent: 100
};

const COLOR_MAP = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  gray: "\x1b[90m"
};

function paint(color, text) {
  if (process.env.NO_COLOR || !process.stdout.isTTY || !COLOR_MAP[color]) {
    return String(text);
  }
  return `${COLOR_MAP[color]}${text}${COLOR_MAP.reset}`;
}

function clock() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function stringify(parts) {
  return parts
    .map((item) => {
      if (item instanceof Error) return item.stack || item.message;
      if (typeof item === "string") return item;
      try {
        return JSON.stringify(item);
      } catch {
        return String(item);
      }
    })
    .join(" ");
}

const LEVELS = {
  debug: { tag: "dbg", color: "gray" },
  info: { tag: "inf", color: "cyan" },
  ok: { tag: "ok ", color: "green" },
  warn: { tag: "wrn", color: "yellow" },
  error: { tag: "err", color: "red" }
};

export function createTerm(scope = "yuzuken", minLevel = process.env.LOG_LEVEL || "info") {
  const floor = RANKS[String(minLevel).toLowerCase()] ?? RANKS.info;
  const label = String(scope).slice(0, 10).padEnd(10, " ");

  const write = (level, args) => {
    if ((RANKS[level] ?? 20) < floor) return;
    const style = LEVELS[level] || LEVELS.info;
    const line = `${paint("gray", clock())}  ${paint(style.color, style.tag)}  ${paint("dim", label)}  ${stringify(args)}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };

  return {
    debug: (...a) => write("debug", a),
    info: (...a) => write("info", a),
    ok: (...a) => write("ok", a),
    warn: (...a) => write("warn", a),
    error: (...a) => write("error", a),
    child: (next) => createTerm(next, minLevel)
  };
}

const WA_RANKS = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: 100
};

function makeWaLogger(initialLevel = "silent", bindings = {}) {
  const logger = {
    level: String(initialLevel || "silent").toLowerCase(),
    child(extra = {}) {
      return makeWaLogger(logger.level, { ...bindings, ...extra });
    }
  };

  const emit = (lvl, obj, msg) => {
    const curRank = WA_RANKS[String(logger.level || "silent").toLowerCase()] ?? 100;
    const msgRank = WA_RANKS[lvl] ?? 100;
    if (msgRank < curRank) return;
    const payload =
      msg !== undefined
        ? [obj, msg]
        : [obj];
    const hasBindings = bindings && Object.keys(bindings).length > 0;
    const parts = hasBindings ? [bindings, ...payload] : payload;
    const line = stringify(parts.filter((x) => x !== undefined));
    if (lvl === "error" || lvl === "fatal") console.error(line);
    else if (lvl === "warn") console.warn(line);
    else console.log(line);
  };

  for (const lvl of ["trace", "debug", "info", "warn", "error", "fatal"]) {
    logger[lvl] = (obj, msg) => emit(lvl, obj, msg);
  }
  return logger;
}

export function createWaLogger(level = "silent") {
  return makeWaLogger(level);
}

export function renderBootHeader({
  name = "Yuzuken",
  version = "1.0.0",
  mode = "live",
  commands = 0,
  groups = 0,
  prefix = ".",
  display = "footer",
  owner = "Johaken",
  botPhone = "",
  memMb = ""
} = {}) {
  const rule = paint("dim", "─".repeat(48));
  return [
    rule,
    `  ${paint("cyan", name)} ${paint("dim", `v${version}`)} · ${toneLabel(mode)} · ${toneLabel(display)} mode`,
    `  Owner     ${owner}`,
    `  Bot       ${botPhone || "QR-only"}`,
    `  Commands  ${commands} loaded (${groups} groups) · prefix "${prefix}"`,
    `  Runtime   Node ${process.version}${memMb ? ` · ${memMb} MB` : ""}`,
    rule
  ].join("\n");
}

function toneLabel(s) {
  const str = String(s || "");
  return str ? str[0].toUpperCase() + str.slice(1) : "";
}
