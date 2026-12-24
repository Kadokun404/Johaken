import { tone } from "#hyomen/hibiki.js";

function policyTags(policy = {}) {
  const tags = [];
  if (policy.ownerOnly) tags.push("Owner");
  if (policy.groupOnly) tags.push("Group");
  if (policy.privateOnly) tags.push("Private");
  if (policy.adminOnly) tags.push("Admin");
  if (policy.botAdminOnly) tags.push("Bot Admin");
  if (policy.bypassPrefix) tags.push("No-prefix");
  if (policy.locked) tags.push("Locked");
  if (policy.cooldownMs > 0) tags.push(`${policy.cooldownMs}ms cd`);
  return tags.length ? tags.join(" · ") : "Public";
}

export function renderManual(cmd, prefix = ".") {
  const p = prefix || ".";
  const { name, category, cmd: aliases, desc } = cmd.meta;
  const rows = tone.pairs(
    [
      ["ID", cmd.id],
      ["Group", tone.title(category)],
      ["Aliases", aliases.map((a) => `${p}${a}`).join(", ")],
      ["Access", policyTags(cmd.policy)]
    ],
    8
  );

  const lines = [desc, "", rows];
  if (cmd.usage) {
    lines.push("", `Usage    ${cmd.usage.replaceAll("{p}", p)}`);
  }
  if (cmd.examples?.length) {
    lines.push(`Example  ${cmd.examples.map((e) => e.replaceAll("{p}", p)).join(" · ")}`);
  }
  return {
    head: tone.title(name),
    footer: lines.join("\n")
  };
}
