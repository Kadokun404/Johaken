import {
  renderFullGuide,
  renderGroupGuide,
  renderGuideOverview,
  renderManual
} from "#hyomen/annai.js";
import { resolveMenuThumb } from "#hyomen/monsho.js";
import { tone } from "#hyomen/hibiki.js";

function renderGroup(group, prefix) {
  const lines = group.commands.map((cmd) => {
    const primary = cmd.meta.cmd[0];
    return `${prefix}${primary.padEnd(10, " ")} ${cmd.meta.desc}`;
  });
  return `${tone.title(group.name)}\n${lines.join("\n")}`;
}

function guideTargetFor(cmd, groupNames) {
  return cmd.meta.cmd.find((a) => !groupNames.has(a)) || cmd.id;
}

function buildGuideButtons(groups, p, activeGroup = null) {
  const groupNames = new Set(groups.map((g) => g.name));
  const sections = [];

  if (activeGroup) {
    sections.push({
      title: `${tone.title(activeGroup.name)} Commands`,
      rows: activeGroup.commands.map((c) => ({
        title: `${c.meta.name} (${p}${c.meta.cmd[0]})`,
        description: c.meta.desc.slice(0, 72),
        id: `${p}guide ${guideTargetFor(c, groupNames)}`
      }))
    });
    sections.push({
      title: "Other Guides",
      rows: [
        ...groups
          .filter((g) => g.name !== activeGroup.name)
          .map((g) => ({
            title: `${tone.title(g.name)} Guide`,
            description: `${g.count} command${g.count === 1 ? "" : "s"}`,
            id: `${p}guide ${g.name}`
          })),
        {
          title: "Guide Overview",
          description: "Return to guide summary",
          id: `${p}guide`
        }
      ]
    });
  } else {
    sections.push({
      title: "By Group",
      rows: [
        ...groups.map((g) => ({
          title: `${tone.title(g.name)} Guide`,
          description: `${g.count} command${g.count === 1 ? "" : "s"} · ${g.commands.map((c) => c.meta.cmd[0]).join(", ")}`.slice(0, 72),
          id: `${p}guide ${g.name}`
        })),
        {
          title: "Full Guide (All)",
          description: "Detailed guide for all groups",
          id: `${p}guide all`
        }
      ]
    });

    const detailed = groups
      .flatMap((g) => g.commands)
      .filter((c) => Array.isArray(c.guide) && c.guide.length > 1);
    if (detailed.length) {
      sections.push({
        title: "Command Details",
        rows: detailed.map((c) => ({
          title: `${c.meta.name} (${p}${c.meta.cmd[0]})`,
          description: c.meta.desc.slice(0, 72),
          id: `${p}guide ${guideTargetFor(c, groupNames)}`
        }))
      });
    }
  }

  return [
    {
      name: "single_select",
      buttonParamsJson: JSON.stringify({
        title: "Browse Guide",
        sections
      })
    }
  ];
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
    if (!sub) {
      return frame.reply(renderGuideOverview(groups, p), {
        head: `${bot} · Guide`,
        buttons: plain ? [] : buildGuideButtons(groups, p),
        plain,
        thumb
      });
    }
    if (sub === "all") {
      return frame.reply(renderFullGuide(groups, p), {
        head: `${bot} · Full Guide`,
        buttons: plain ? [] : buildGuideButtons(groups, p),
        plain,
        thumb
      });
    }
    const match = groups.find((g) => g.name === sub);
    if (match) {
      return frame.reply(renderGroupGuide(match, p), {
        head: `${bot} · Guide · ${tone.title(match.name)}`,
        buttons: plain ? [] : buildGuideButtons(groups, p, match),
        plain,
        thumb
      });
    }
    const clean = sub.startsWith(p) ? sub.slice(p.length) : sub;
    const cmdMatch = groups
      .flatMap((g) => g.commands)
      .find((c) => c.id.toLowerCase() === clean || c.meta.cmd.includes(clean));
    if (cmdMatch) {
      const manual = renderManual(cmdMatch, p);
      return frame.reply(manual.footer, {
        head: `${bot} · Guide · ${manual.head}`,
        plain,
        thumb
      });
    }
    const names = groups.map((g) => g.name).join(", ");
    return frame.note(`Unknown group or command '${sub}'. Groups: ${names} · Try ${p}guide`, { plain });
  }

  if (!target) {
    const overview = tone.pairs(
      groups.map((g) => [tone.title(g.name), g.commands.map((c) => c.meta.cmd[0]).join(", ")]),
      8
    );
    const footer = [
      `Hi ${frame.pushName} · ${total} commands`,
      "",
      overview,
      "",
      `${p}menu <group> · ${p}guide · ${p}menu all · ${p}<command> -h`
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
                      description: "Clear feature guide & options",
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
  usage: "{p}menu [group | guide [group | command | all] | all | -t]",
  guide: [
    ["{p}menu", "Open main menu with group picker"],
    ["{p}menu <group>", "Show commands in one group"],
    ["{p}menu all", "Show compact list of all commands"],
    ["{p}guide", "Open feature guide overview and picker"],
    ["{p}guide <group | command>", "Show detailed guide for a group or command"],
    ["{p}guide all", "Show full guide for every group"],
    ["{p}menu -t", "Send menu or guide as plain text"]
  ],
  examples: ["{p}menu", "{p}guide", "{p}guide room", "{p}guide antilink", "{p}menu -t"]
};

export default yuzuken;
