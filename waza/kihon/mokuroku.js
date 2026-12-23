import { resolveMenuThumb } from "#hyomen/monsho.js";
import { tone } from "#hyomen/hibiki.js";

function renderGroup(group, prefix) {
  const lines = group.commands.map((cmd) => {
    const primary = cmd.meta?.cmd?.[0] ?? cmd.aliases[0];
    const desc = cmd.meta?.desc ?? cmd.note;
    return `${prefix}${primary.padEnd(10, " ")} ${desc}`;
  });
  return `${tone.title(group.name)}\n${lines.join("\n")}`;
}

function renderGuide(groups, prefix, total) {
  const header = `Complete feature guide (${total} commands). Run ${prefix}<cmd> -h for individual command help.`;
  const sections = groups.map((group) => {
    const entries = group.commands.map((cmd) => {
      const cmdList = cmd.meta?.cmd ?? cmd.aliases;
      const primary = cmdList[0];
      const restAliases = cmdList.slice(1).map((a) => `${prefix}${a}`);
      const extras = restAliases.length ? ` (${restAliases.join(", ")})` : "";
      const rawDesc = cmd.meta?.desc ?? cmd.note;
      const note = rawDesc.endsWith(".") ? rawDesc : `${rawDesc}.`;
      const usage = (cmd.usage || `{p}${primary}`).replaceAll("{p}", prefix);
      const lines = [`• ${prefix}${primary}${extras}`, `  ${note}`, `  Usage: ${usage}`];
      if (cmd.examples?.length) {
        const ex = cmd.examples
          .slice(0, 2)
          .map((e) => e.replaceAll("{p}", prefix))
          .join(" · ");
        lines.push(`  Example: ${ex}`);
      }
      return lines.join("\n");
    });
    return `${tone.title(group.name)}\n${entries.join("\n\n")}`;
  });
  return `${header}\n\n${sections.join("\n\n")}`;
}

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const plain = frame.args.includes("-t");
  const positional = frame.args.filter((a) => a !== "-t");
  const target = (positional[0] || "").toLowerCase();

  const groups = frame.runtime.loader.groups({ menuOnly: true });
  const total = groups.reduce((acc, g) => acc + g.count, 0);
  const bot = frame.runtime.config.botName;
  const thumbEnabled = frame.runtime.stores.style.get().thumbnail !== false;
  const thumb = !plain && thumbEnabled ? await resolveMenuThumb(frame.runtime.dirs) : null;

  if (frame.alias === "guide" || target === "guide") {
    const sub = (frame.alias === "guide" ? target : positional[1] || "").toLowerCase();
    if (sub) {
      const match = groups.find((g) => g.name === sub);
      if (!match) {
        const names = groups.map((g) => g.name).join(", ");
        return frame.note(`Unknown group '${sub}'. Available: ${names}`, { plain });
      }
      return frame.reply(renderGuide([match], p, match.count), {
        head: `${bot} · Guide (${tone.title(match.name)})`,
        plain,
        thumb
      });
    }
    return frame.reply(renderGuide(groups, p, total), {
      head: `${bot} · Guide`,
      plain,
      thumb
    });
  }

  if (!target) {
    const overview = tone.pairs(
      groups.map((g) => [
        tone.title(g.name),
        g.commands.map((c) => c.meta?.cmd?.[0] ?? c.aliases[0]).join(", ")
      ]),
      8
    );
    const footer = [
      `Hi ${frame.pushName} · ${total} commands`,
      "",
      overview,
      "",
      `${p}menu <group> · ${p}menu guide · ${p}menu all · ${p}<cmd> -h`
    ].join("\n");

    const buttons = plain
      ? []
      : [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: "Browse",
              sections: [
                {
                  title: "Groups",
                  rows: [
                    ...groups.map((g) => ({
                      title: tone.title(g.name),
                      description: `${g.count} commands`,
                      id: `${p}menu ${g.name}`
                    })),
                    {
                      title: "Guide",
                      description: "Full English feature guide",
                      id: `${p}menu guide`
                    },
                    {
                      title: "All",
                      description: "Show every command",
                      id: `${p}menu all`
                    }
                  ]
                }
              ]
            })
          }
        ];

    return frame.reply(footer, { head: bot, buttons, plain, thumb });
  }

  if (target === "all") {
    const footer = groups.map((g) => renderGroup(g, p)).join("\n\n");
    return frame.reply(footer, { head: `${bot} · All (${total})`, plain, thumb });
  }

  const match = groups.find((g) => g.name === target);
  if (!match) {
    const names = groups.map((g) => g.name).join(", ");
    return frame.note(`Unknown group '${target}'. Available: ${names}`, { plain });
  }

  return frame.reply(renderGroup(match, p), { head: `${bot} · ${tone.title(match.name)}`, plain, thumb });
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "base.menu",
  name: "Menu",
  cmd: ["menu", "help", "m", "guide"],
  desc: "Browse command groups, full list, or English feature guide",
  category: "base",
  usage: "{p}menu [group | guide [group] | all | -t]",
  examples: ["{p}menu", "{p}menu guide", "{p}menu media", "{p}menu all", "{p}menu -t"]
};

export default yuzuken;
