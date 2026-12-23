import { clearCustomThumb, hasCustomThumb, saveCustomThumb } from "#hyomen/monsho.js";
import { tone } from "#hyomen/hibiki.js";

const MODES = new Set(["footer", "card", "plain"]);

const yuzuken = async (frame) => {
  const store = frame.runtime.stores.style;
  const sub = (frame.args[0] || "show").toLowerCase();
  const rest = frame.args.slice(1).join(" ").trim();

  if (sub === "mode") {
    const mode = rest.toLowerCase();
    if (!MODES.has(mode)) return frame.note("Modes: footer, card, plain.");
    await store.patch({ mode });
    return frame.ok(`Display mode set to ${tone.title(mode)}.`);
  }

  if (sub === "thumb" || sub === "thumbnail") {
    const arg = rest.toLowerCase();
    if (arg === "on" || arg === "off") {
      await store.patch({ thumbnail: arg === "on" });
      return frame.ok(`Menu thumbnail ${arg === "on" ? "On" : "Off"}.`);
    }
    if (arg === "reset") {
      await clearCustomThumb(frame.runtime.dirs);
      await store.patch({ thumbnail: true });
      return frame.ok("Menu thumbnail reset to default.");
    }

    const target =
      frame.kind === "imageMessage"
        ? frame.rawMessage
        : frame.quoted?.kind === "imageMessage"
          ? frame.quoted
          : null;
    if (!target) {
      return frame.note("Reply to an image with 'style thumb', or use 'style thumb on|off|reset'.");
    }

    const buffer = await frame.download(target);
    await saveCustomThumb(frame.runtime.dirs, buffer);
    await store.patch({ thumbnail: true });
    return frame.ok("Menu thumbnail updated.");
  }

  if (sub === "title") {
    if (!rest) return frame.note("Provide a title.");
    await store.patch({ title: rest });
    return frame.ok(`Title set to '${rest}'.`);
  }

  if (sub === "desc" || sub === "description") {
    if (!rest) return frame.note("Provide a description.");
    await store.patch({ description: rest });
    return frame.ok("Description updated.");
  }

  if (sub === "url") {
    if (!/^https?:\/\//i.test(rest)) return frame.note("URL must start with http:// or https://");
    await store.patch({ url: rest });
    return frame.ok(`URL set to ${rest}`);
  }

  if (sub === "reset") {
    await store.reset();
    return frame.ok("Style reset to defaults.");
  }

  const curr = store.get();
  const custom = await hasCustomThumb(frame.runtime.dirs);
  const thumbLabel = curr.thumbnail !== false ? (custom ? "On (Custom)" : "On (Default)") : "Off";
  const footer = tone.pairs(
    [
      ["Mode", tone.title(curr.mode)],
      ["Thumb", thumbLabel],
      ["Title", curr.title],
      ["Desc", curr.description],
      ["URL", curr.url]
    ],
    7
  );
  return frame.reply(footer, { head: "Style" });
};

yuzuken.menu = false;
yuzuken.meta = {
  id: "root.style",
  name: "Style",
  cmd: ["style", "theme"],
  desc: "Switch display surface mode, menu thumbnail, and preview metadata",
  category: "root",
  usage: "{p}style <show | mode footer|card|plain | thumb [on|off|reset] | title <t> | desc <d> | url <u> | reset>",
  examples: ["{p}style show", "{p}style mode footer", "{p}style thumb off", "{p}style thumb reset"]
};
yuzuken.policy = { ownerOnly: true };

export default yuzuken;
