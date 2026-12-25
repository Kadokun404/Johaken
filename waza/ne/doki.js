import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tone } from "#hyomen/hibiki.js";

const execFileAsync = promisify(execFile);
const REF_RE = /^[A-Za-z0-9._/-]+$/;
const MAX_COMMITS_SHOWN = 8;
const MAX_DIFF_CHARS = 3500;

function isSafeRef(raw) {
  const s = String(raw || "").trim();
  return Boolean(s && REF_RE.test(s) && !s.startsWith("-") && !s.includes("..") && !s.endsWith("/"));
}

async function runGit(cwd, args) {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024
    });
    const out = String(stdout || "").trim();
    const err = String(stderr || "").trim();
    return {
      ok: true,
      code: 0,
      stdout: out,
      stderr: err,
      out: [out, err].filter(Boolean).join("\n")
    };
  } catch (err) {
    const stdout = String(err?.stdout || "").trim();
    const stderr = String(err?.stderr || "").trim();
    const msg = String(err?.message || "");
    const combined = [stdout, stderr].filter(Boolean).join("\n") || msg;
    return {
      ok: false,
      code: typeof err?.code === "number" ? err.code : 1,
      stdout,
      stderr,
      out: combined
    };
  }
}

async function currentBranch(cwd) {
  const res = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const name = res.ok ? res.stdout.trim() : "";
  return name && name !== "HEAD" ? name : "main";
}

function formatCommitLines(rawLog) {
  const lines = String(rawLog || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return { count: 0, text: "" };
  const shown = lines.slice(0, MAX_COMMITS_SHOWN).map((l) => `• ${l}`);
  if (lines.length > MAX_COMMITS_SHOWN) {
    shown.push(`... +${lines.length - MAX_COMMITS_SHOWN} more`);
  }
  return { count: lines.length, text: shown.join("\n") };
}

function parseRemoteBranch(args, knownRemotes, fallbackBranch) {
  if (!args.length) return { remote: "origin", branch: fallbackBranch };
  if (args.length === 1) {
    const first = args[0];
    if (knownRemotes.has(first)) {
      return { remote: first, branch: fallbackBranch };
    }
    return { remote: "origin", branch: first };
  }
  return { remote: args[0], branch: args[1] };
}

const yuzuken = async (frame) => {
  const cwd = frame.runtime.dirs.root;
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const sub = String(frame.args[0] || "status").toLowerCase();
  const rest = frame.args.slice(1);

  if (sub === "status" || sub === "st") {
    const [branch, latestRes, statusRes] = await Promise.all([
      currentBranch(cwd),
      runGit(cwd, ["log", "-1", "--format=%h %s"]),
      runGit(cwd, ["status", "-sb"])
    ]);
    if (!statusRes.ok) {
      return frame.err(`Git status failed:\n${statusRes.out || "unknown error"}`);
    }
    const statusLines = statusRes.stdout.split(/\r?\n/).filter(Boolean);
    const header = statusLines[0] || "";
    const changed = statusLines.slice(1);
    const rows = tone.pairs(
      [
        ["Branch", branch],
        ["Commit", latestRes.ok ? latestRes.stdout : "unknown"],
        ["State", header.replace(/^##\s*/, "") || branch]
      ],
      8
    );
    const body = changed.length
      ? `${rows}\n\nChanged (${changed.length})\n${changed.slice(0, 15).join("\n")}${
          changed.length > 15 ? `\n... +${changed.length - 15} more` : ""
        }`
      : `${rows}\n\nWorking tree clean`;
    return frame.reply(body, { head: "Git Status" });
  }

  if (sub === "pull" || sub === "sync") {
    let noRestart = false;
    let forceRestart = false;
    const positional = [];

    for (const arg of rest) {
      const low = arg.toLowerCase();
      if (low === "--no-restart" || low === "-n") noRestart = true;
      else if (low === "--force" || low === "-f") forceRestart = true;
      else positional.push(arg);
    }

    const remotesRes = await runGit(cwd, ["remote"]);
    const knownRemotes = new Set(
      remotesRes.ok
        ? remotesRes.stdout
            .split(/\r?\n/)
            .map((r) => r.trim())
            .filter(Boolean)
        : ["origin"]
    );
    const defBranch = await currentBranch(cwd);
    const { remote, branch } = parseRemoteBranch(positional, knownRemotes, defBranch);

    if (!isSafeRef(remote) || !isSafeRef(branch)) {
      return frame.note("Invalid remote or branch name.");
    }

    const beforeRes = await runGit(cwd, ["rev-parse", "HEAD"]);
    if (!beforeRes.ok) {
      return frame.err(`Git failed to read HEAD:\n${beforeRes.out || "unknown error"}`);
    }
    const beforeFull = beforeRes.stdout.trim();
    const before = beforeFull.slice(0, 7);

    const pullRes = await runGit(cwd, ["pull", "--ff-only", remote, branch]);
    if (!pullRes.ok) {
      return frame.err(`Git pull failed:\n${pullRes.out || "unknown error"}`);
    }

    const afterRes = await runGit(cwd, ["rev-parse", "HEAD"]);
    const afterFull = afterRes.ok ? afterRes.stdout.trim() : beforeFull;
    const after = afterFull.slice(0, 7);

    if (beforeFull === afterFull && !forceRestart) {
      const latestRes = await runGit(cwd, ["log", "-1", "--format=%h %s"]);
      const body = tone.pairs(
        [
          ["Branch", branch],
          ["Commit", latestRes.ok ? latestRes.stdout : after],
          ["Status", "Already up to date"]
        ],
        8
      );
      return frame.reply(body, { head: "Git Pull" });
    }

    const isUpdated = beforeFull !== afterFull;
    const [logRes, statRes] = isUpdated
      ? await Promise.all([
          runGit(cwd, ["log", "--oneline", `${beforeFull}..${afterFull}`]),
          runGit(cwd, ["diff", "--shortstat", `${beforeFull}..${afterFull}`])
        ])
      : [{ ok: true, stdout: "" }, { ok: true, stdout: "" }];
    const commits = formatCommitLines(logRes.ok ? logRes.stdout : "");
    const shortstat = statRes.ok ? statRes.stdout.trim() : "";

    if (noRestart) {
      const rows = tone.pairs(
        [
          ["Branch", branch],
          ["Commits", `${before}..${after} (${commits.count} commit${commits.count === 1 ? "" : "s"})`],
          ...(shortstat ? [["Changes", shortstat]] : []),
          ["Restart", "Skipped (-n)"]
        ],
        8
      );
      const body = commits.text ? `${rows}\n\n${commits.text}` : rows;
      return frame.reply(body, { head: "Git Pull" });
    }

    const postRows = [
      ["Branch", branch],
      [
        "Commits",
        isUpdated
          ? `${before}..${after} (${commits.count} commit${commits.count === 1 ? "" : "s"})`
          : `${after} (forced restart)`
      ],
      ...(shortstat ? [["Changes", shortstat]] : []),
      ["Commands", "{commands} loaded"]
    ];
    const postParts = ["Git Pull · Online", tone.pairs(postRows, 9)];
    if (commits.text) postParts.push("", commits.text);
    const postText = postParts.join("\n");

    await frame.runtime.stores.rebootMark.mark(frame.jid, frame.rawMessage, postText);
    const preText = isUpdated
      ? `Pulled ${commits.count} commit${commits.count === 1 ? "" : "s"} (${before}..${after}). Restarting...`
      : "Already up to date. Restarting...";
    await frame.plain(preText);
    setTimeout(() => process.exit(0), 600).unref();
    return;
  }

  if (sub === "fetch") {
    const remote = rest[0] || "origin";
    if (!isSafeRef(remote)) return frame.note("Invalid remote name.");
    const fetchRes = await runGit(cwd, ["fetch", remote]);
    if (!fetchRes.ok) {
      return frame.err(`Git fetch failed:\n${fetchRes.out || "unknown error"}`);
    }
    const branch = await currentBranch(cwd);
    const logRes = await runGit(cwd, ["log", "--oneline", `HEAD..${remote}/${branch}`]);
    const commits = formatCommitLines(logRes.ok ? logRes.stdout : "");
    const rows = tone.pairs(
      [
        ["Remote", `${remote}/${branch}`],
        ["Status", commits.count ? `${commits.count} incoming commit${commits.count === 1 ? "" : "s"}` : "Up to date"]
      ],
      8
    );
    const body = commits.text ? `${rows}\n\n${commits.text}\n\nRun ${p}git pull to apply & restart.` : rows;
    return frame.reply(body, { head: "Git Fetch" });
  }

  if (sub === "log") {
    const parsed = Number.parseInt(rest[0] || "8", 10);
    const count = Number.isFinite(parsed) ? Math.max(1, Math.min(20, parsed)) : 8;
    const res = await runGit(cwd, ["log", "-n", String(count), "--oneline"]);
    if (!res.ok) return frame.err(`Git log failed:\n${res.out || "unknown error"}`);
    return frame.reply(res.stdout || "(no commits)", { head: `Git Log (${count})` });
  }

  if (sub === "diff") {
    const target = rest[0] || "";
    if (target && (target.startsWith("-") || target.includes("..") || target.startsWith("/"))) {
      return frame.note("Invalid relative file path.");
    }
    const args = target ? ["diff", "--", target] : ["diff", "--stat"];
    const res = await runGit(cwd, args);
    if (!res.ok) return frame.err(`Git diff failed:\n${res.out || "unknown error"}`);
    const text = res.stdout || "(no diff)";
    const clipped = text.length > MAX_DIFF_CHARS ? `${text.slice(0, MAX_DIFF_CHARS)}\n... (truncated)` : text;
    return frame.reply(clipped, { head: target ? `Git Diff · ${target}` : "Git Diff" });
  }

  if (sub === "branch" || sub === "br") {
    const res = await runGit(cwd, ["branch", "-a"]);
    if (!res.ok) return frame.err(`Git branch failed:\n${res.out || "unknown error"}`);
    return frame.reply(res.stdout || "(no branches)", { head: "Git Branches" });
  }

  if (sub === "push") {
    const remotesRes = await runGit(cwd, ["remote"]);
    const knownRemotes = new Set(
      remotesRes.ok
        ? remotesRes.stdout
            .split(/\r?\n/)
            .map((r) => r.trim())
            .filter(Boolean)
        : ["origin"]
    );
    const defBranch = await currentBranch(cwd);
    const { remote, branch } = parseRemoteBranch(rest, knownRemotes, defBranch);
    if (!isSafeRef(remote) || !isSafeRef(branch)) {
      return frame.note("Invalid remote or branch name.");
    }
    const res = await runGit(cwd, ["push", remote, branch]);
    if (!res.ok) return frame.err(`Git push failed:\n${res.out || "unknown error"}`);
    return frame.ok(`Pushed ${remote}/${branch}.\n${res.out || "Everything up-to-date"}`);
  }

  return frame.note(
    `Usage: ${p}git <status | pull [remote] [branch] [-n|-f] | fetch | log [n] | diff [file] | branch | push>`
  );
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.git",
  name: "Git",
  cmd: ["git"],
  desc: "Manage git sync, pull with auto PM2 restart notice, fetch, status, log, and push",
  category: "owner",
  usage: "{p}git <status | pull [remote] [branch] [-n|-f] | fetch | log [n] | diff [file] | branch | push>",
  guide: [
    ["{p}git status", "Show current branch, HEAD commit, and working tree status"],
    ["{p}git pull", "Pull latest commits from origin and auto-restart PM2 with post-restart reply"],
    ["{p}git pull -n", "Pull latest commits without restarting"],
    ["{p}git fetch", "Fetch remote and preview incoming commits before pulling"],
    ["{p}git log [n]", "Show recent commit history (default 8)"],
    ["{p}git push", "Push local commits to origin"]
  ],
  examples: ["{p}git status", "{p}git pull", "{p}git fetch", "{p}git log 5"]
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, hidden: true, locked: true, cooldownMs: 0 };

export default yuzuken;
