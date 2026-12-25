import { tone } from "#hyomen/hibiki.js";

function policyTags(policy = {}, { includeCooldown = true } = {}) {
  const tags = [];
  if (policy.ownerOnly) tags.push("Owner");
  if (policy.groupOnly) tags.push("Group");
  if (policy.privateOnly) tags.push("Private");
  if (policy.adminOnly) tags.push("Admin");
  if (policy.botAdminOnly) tags.push("Bot Admin");
  if (policy.bypassPrefix) tags.push("No-prefix");
  if (policy.locked) tags.push("Locked");
  if (includeCooldown && policy.cooldownMs > 0) tags.push(`${policy.cooldownMs}ms cd`);
  return tags.length ? tags.join(" · ") : "Public";
}

function ensureDot(text) {
  const s = String(text || "").trim();
  return !s || s.endsWith(".") ? s : `${s}.`;
}

function formatGuideSteps(cmd, p, { fallbackUsage = true } = {}) {
  const guide = Array.isArray(cmd.guide) ? cmd.guide : [];
  if (guide.length === 1) {
    const [syntax, detail] = guide[0];
    return [`• ${syntax.replaceAll("{p}", p)} — ${detail.replaceAll("{p}", p)}`];
  }
  if (guide.length > 1) {
    return guide.map(
      ([syntax, detail]) => `• ${syntax.replaceAll("{p}", p)}\n  ${detail.replaceAll("{p}", p)}`
    );
  }
  if (fallbackUsage && cmd.usage) {
    return [`• ${cmd.usage.replaceAll("{p}", p)}`];
  }
  return [];
}

function renderCommandBlock(cmd, index, p) {
  const { name, cmd: aliases, desc } = cmd.meta;
  const primary = aliases[0];
  const heading =
    name.toLowerCase() === primary ? `${p}${primary}` : `${p}${primary} (${tone.title(name)})`;
  const lines = [`── ${index + 1}. ${heading}`, ensureDot(desc)];

  if (aliases.length > 1) {
    lines.push(`Aliases: ${aliases.map((a) => `${p}${a}`).join(", ")}`);
  }
  const access = policyTags(cmd.policy, { includeCooldown: false });
  if (access !== "Public") {
    lines.push(`Access: ${access}`);
  }

  const guide = Array.isArray(cmd.guide) ? cmd.guide : [];
  if (guide.length > 0) {
    lines.push(...formatGuideSteps(cmd, p, { fallbackUsage: false }));
  } else {
    lines.push(`Usage: ${(cmd.usage || `{p}${primary}`).replaceAll("{p}", p)}`);
  }

  if (guide.length !== 1 && cmd.examples?.length) {
    lines.push("Examples:", ...cmd.examples.slice(0, 3).map((e) => `• ${e.replaceAll("{p}", p)}`));
  }
  if (cmd.tip) {
    lines.push(`Note: ${cmd.tip.replaceAll("{p}", p)}`);
  }
  return lines.join("\n");
}

export function renderManual(cmd, prefix = ".") {
  const p = prefix || ".";
  const { name, category, cmd: aliases, desc } = cmd.meta;
  const rows = tone.pairs(
    [
      ["Group", tone.group(category)],
      ["Aliases", aliases.map((a) => `${p}${a}`).join(", ")],
      ["Access", policyTags(cmd.policy)]
    ],
    8
  );

  const lines = [ensureDot(desc), "", rows];
  const steps = formatGuideSteps(cmd, p);
  if (steps.length) {
    lines.push("", "How to use", ...steps);
  }
  if (cmd.examples?.length) {
    lines.push("", "Examples", ...cmd.examples.map((e) => `• ${e.replaceAll("{p}", p)}`));
  }
  if (cmd.tip) {
    lines.push("", `Note: ${cmd.tip.replaceAll("{p}", p)}`);
  }
  return {
    head: tone.title(name),
    footer: lines.join("\n")
  };
}

export function renderGuideOverview(groups, prefix = ".") {
  const p = prefix || ".";
  const total = groups.reduce((acc, g) => acc + g.count, 0);
  const header = [
    `Feature guide (${total} commands)`,
    'Tap "Browse Guide" below, or type:',
    `${p}guide <group>  ·  ${p}guide <command>`
  ].join("\n");

  const sections = groups.map((group) => {
    const entries = group.commands.map((cmd) => {
      const aliases = cmd.meta.cmd;
      const primary = aliases[0];
      const rest = aliases.slice(1);
      const shown = rest.slice(0, 2).map((a) => `${p}${a}`);
      if (rest.length > 2) shown.push("...");
      const aliasHint = shown.length ? ` (${shown.join(", ")})` : "";
      const ownerTag = cmd.policy?.ownerOnly ? " (Owner)" : "";
      return `• ${p}${primary}${aliasHint} — ${cmd.meta.desc}${ownerTag}`;
    });
    return `── ${tone.group(group.name)} (${group.count})\n${entries.join("\n")}`;
  });

  const footer = `Try: ${p}guide group · ${p}guide downloader · ${p}guide ai · ${p}guide all`;
  return `${header}\n\n${sections.join("\n\n")}\n\n${footer}`;
}

export function renderGroupGuide(group, prefix = ".") {
  const p = prefix || ".";
  const header = `${group.count} command${group.count === 1 ? "" : "s"} · Type ${p}guide <command> for single help.`;
  const blocks = group.commands.map((cmd, idx) => renderCommandBlock(cmd, idx, p));
  return `${header}\n\n${blocks.join("\n\n")}`;
}

export function renderFullGuide(groups, prefix = ".") {
  const p = prefix || ".";
  const total = groups.reduce((acc, g) => acc + g.count, 0);
  const header = `Full feature guide (${total} commands). Type ${p}guide <group> or ${p}guide <command> for a shorter view.`;
  const sections = groups.map((group) => {
    const blocks = group.commands.map((cmd, idx) => renderCommandBlock(cmd, idx, p));
    return `━━ ${tone.group(group.name)} (${group.count}) ━━\n\n${blocks.join("\n\n")}`;
  });
  return `${header}\n\n${sections.join("\n\n")}`;
}
