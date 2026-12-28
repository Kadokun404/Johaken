import { buildFormNativeFlow } from "#tsushin/yoshiki.js";
import { tone } from "#hyomen/hibiki.js";

export const FORM_PRESETS = Object.freeze({
  demo: {
    header: { title: "Delivery" },
    body: "When should we deliver?",
    footer: "Yuzuken · Form",
    form: {
      button: "Pick a day",
      steps: [
        {
          type: "choice",
          id: "day",
          label: "Delivery day",
          default: "today",
          options: [
            { id: "today", title: "Today" },
            { id: "tomorrow", title: "Tomorrow" },
            { id: "next_week", title: "Next week" }
          ]
        },
        {
          type: "text",
          label: "Recipient",
          button: "Submit",
          fields: [
            { id: "name", label: "Name", required: true },
            { id: "note", label: "Note" }
          ]
        }
      ]
    }
  },
  feedback: {
    header: { title: "Feedback" },
    body: "How was your experience?",
    footer: "Yuzuken · Form",
    form: {
      button: "Rate now",
      steps: [
        {
          type: "pills",
          id: "rating",
          label: "Rating",
          options: [
            { id: "r1", title: "1 ⭐" },
            { id: "r2", title: "2 ⭐" },
            { id: "r3", title: "3 ⭐" },
            { id: "r4", title: "4 ⭐" },
            { id: "r5", title: "5 ⭐" }
          ]
        },
        {
          type: "text",
          label: "Comments",
          button: "Send",
          fields: [
            { id: "feedback", label: "Feedback", required: true },
            { id: "suggestion", label: "Suggestion" }
          ]
        }
      ]
    }
  },
  poll: {
    header: { title: "Schedule Poll" },
    body: "Which times work best for you?",
    footer: "Yuzuken · Form",
    form: {
      button: "Vote",
      steps: [
        {
          type: "choice",
          id: "schedule",
          label: "Preferred schedule",
          multiple: true,
          allowCustomAnswer: true,
          options: [
            { id: "morning", title: "Morning" },
            { id: "afternoon", title: "Afternoon" },
            { id: "evening", title: "Evening" },
            { id: "weekend", title: "Weekend" }
          ]
        }
      ]
    }
  },
  order: {
    header: { title: "Quick Order" },
    body: "Choose an item and share delivery details.",
    footer: "Yuzuken · Form",
    form: {
      button: "Order",
      steps: [
        {
          type: "pills",
          id: "item",
          label: "Item",
          options: [
            {
              id: "shirt",
              title: "Shirt",
              followUps: [
                {
                  type: "choice",
                  id: "shirt_size",
                  label: "Size",
                  options: [
                    { id: "s", title: "S" },
                    { id: "m", title: "M" },
                    { id: "l", title: "L" },
                    { id: "xl", title: "XL" }
                  ]
                }
              ]
            },
            {
              id: "hoodie",
              title: "Hoodie",
              followUps: [
                {
                  type: "choice",
                  id: "hoodie_size",
                  label: "Size",
                  options: [
                    { id: "m", title: "M" },
                    { id: "l", title: "L" },
                    { id: "xl", title: "XL" }
                  ]
                }
              ]
            },
            { id: "cap", title: "Cap" }
          ]
        },
        {
          type: "choice",
          id: "payment",
          label: "Payment",
          options: [
            { id: "qris", title: "QRIS" },
            { id: "transfer", title: "Transfer" },
            { id: "cash", title: "Cash" }
          ]
        },
        {
          type: "text",
          label: "Details",
          button: "Confirm",
          fields: [
            { id: "name", label: "Name", required: true },
            { id: "address", label: "Address", required: true }
          ]
        }
      ]
    }
  }
});

function slugId(raw, fallback) {
  const clean = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean && clean !== "response" && clean !== "__proto__" ? clean : fallback;
}

function uniqueId(base, used, fallback) {
  let id = slugId(base, fallback);
  if (!used.has(id)) {
    used.add(id);
    return id;
  }
  let n = 2;
  while (used.has(`${id}_${n}`)) n += 1;
  const next = `${id}_${n}`;
  used.add(next);
  return next;
}

function clonePreset(preset) {
  return JSON.parse(JSON.stringify(preset));
}

function extractFlags(rawInput) {
  let s = String(rawInput || "").trim();
  let header = "";
  let footer = "";
  let multiple = false;
  let allowCustomAnswer = false;
  let pills = false;

  const takeValueFlag = (re) => {
    let value = "";
    s = s.replace(re, (_, quotedDouble, quotedSingle, bare) => {
      value = (quotedDouble ?? quotedSingle ?? bare ?? "").trim();
      return " ";
    });
    return value;
  };

  header = takeValueFlag(/(?:^|\s)(?:--header|-H)\s+(?:"([^"]*)"|'([^']*)'|(\S+))/i);
  footer = takeValueFlag(/(?:^|\s)(?:--footer|-F)\s+(?:"([^"]*)"|'([^']*)'|(\S+))/i);

  s = s.replace(/(?:^|\s)(?:--multi|-m)(?=\s|$)/gi, () => {
    multiple = true;
    return " ";
  });
  s = s.replace(/(?:^|\s)(?:--custom|-c)(?=\s|$)/gi, () => {
    allowCustomAnswer = true;
    return " ";
  });
  s = s.replace(/(?:^|\s)--pills(?=\s|$)/gi, () => {
    pills = true;
    return " ";
  });

  return {
    rest: s.replace(/\s{2,}/g, " ").trim(),
    header,
    footer,
    multiple,
    allowCustomAnswer,
    pills
  };
}

function splitLabelAndItems(raw) {
  const colonIdx = raw.indexOf(":");
  if (colonIdx > 0) {
    const before = raw.slice(0, colonIdx).trim();
    const after = raw.slice(colonIdx + 1).trim();
    if (before && !before.includes(",") && after) {
      return { label: before, itemsRaw: after };
    }
  }
  return { label: "", itemsRaw: raw };
}

function buildInlineStep(rawStep, index, { defaultBody, multiple, allowCustomAnswer, usePills }, usedStepIds) {
  let text = String(rawStep || "").trim();
  if (!text) throw new Error(`Step ${index + 1} cannot be empty.`);

  let type = usePills ? "pills" : "choice";
  const prefixMatch = text.match(/^(choice|pills|text)\s*:\s*([\s\S]+)$/i);
  if (prefixMatch) {
    type = prefixMatch[1].toLowerCase();
    text = prefixMatch[2].trim();
  }

  const { label: parsedLabel, itemsRaw } = splitLabelAndItems(text);
  const label = parsedLabel || (type === "text" ? `Details ${index + 1}` : defaultBody || `Question ${index + 1}`);
  const items = itemsRaw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

  if (!items.length) {
    throw new Error(`Step ${index + 1} needs at least one comma-separated option or field.`);
  }

  if (type === "text") {
    const fields = items.map((entry, fIdx) => {
      const required = entry.endsWith("*");
      const fieldLabel = (required ? entry.slice(0, -1) : entry).trim();
      if (!fieldLabel) throw new Error(`Field ${fIdx + 1} in step ${index + 1} cannot be empty.`);
      const id = uniqueId(fieldLabel, usedStepIds, `field_${fIdx + 1}`);
      return { id, label: fieldLabel, ...(required ? { required: true } : {}) };
    });
    return { type: "text", label, fields };
  }

  const optIds = new Set();
  const defaults = [];
  const options = items.map((entry, oIdx) => {
    const isDefault = entry.startsWith("*");
    const title = (isDefault ? entry.slice(1) : entry).trim();
    if (!title) throw new Error(`Option ${oIdx + 1} in step ${index + 1} cannot be empty.`);
    const id = uniqueId(title, optIds, `opt_${oIdx + 1}`);
    if (isDefault) defaults.push(id);
    return { id, title };
  });

  const stepId = uniqueId(label, usedStepIds, `step_${index + 1}`);
  const step = {
    type,
    id: stepId,
    label,
    options,
    ...(multiple ? { multiple: true } : {}),
    ...(allowCustomAnswer ? { allowCustomAnswer: true } : {})
  };
  if (defaults.length) {
    step.default = multiple ? defaults : defaults[0];
  }
  return step;
}

export function parseFormInput(argText = "") {
  const { rest, header, footer, multiple, allowCustomAnswer, pills } = extractFlags(argText);
  if (!rest || rest.toLowerCase() === "-h" || rest.toLowerCase() === "help") {
    return { kind: "help" };
  }

  const presetKey = rest.toLowerCase() === "vote" ? "poll" : rest.toLowerCase();
  if (FORM_PRESETS[presetKey]) {
    const interactive = clonePreset(FORM_PRESETS[presetKey]);
    if (header) interactive.header = { ...(interactive.header || {}), title: header };
    if (footer) interactive.footer = footer;
    buildFormNativeFlow(interactive.form);
    return { kind: "interactive", interactive };
  }

  const parts = rest.split("|").map((v) => v.trim());
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    throw new Error("Expected syntax: Question | Option 1, Option 2 (or Body | Button | Step 1 ;; Step 2)");
  }

  const body = parts[0];
  const button = parts.length >= 3 ? parts[1] || "Choose" : "Choose";
  const stepsRaw = parts.length >= 3 ? parts.slice(2).join(" | ") : parts[1];
  const stepParts = stepsRaw
    .split(";;")
    .map((v) => v.trim())
    .filter(Boolean);

  if (!stepParts.length || stepParts.length > 3) {
    throw new Error("Forms support 1 to 3 steps separated by ;;");
  }

  const usedIds = new Set();
  const steps = stepParts.map((rawStep, i) =>
    buildInlineStep(rawStep, i, { defaultBody: body, multiple, allowCustomAnswer, usePills: pills }, usedIds)
  );

  const interactive = {
    ...(header ? { header: { title: header } } : {}),
    body,
    ...(footer ? { footer } : {}),
    form: { button, steps }
  };

  buildFormNativeFlow(interactive.form);
  return { kind: "interactive", interactive };
}

function normalizeJsonInteractive(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON payload must be an object.");
  }
  let interactive;
  if (parsed.interactive?.form) {
    interactive = parsed.interactive;
  } else if (parsed.form) {
    interactive = {
      ...(parsed.header ? { header: parsed.header } : {}),
      body: parsed.body || "Fill out the form.",
      ...(parsed.footer ? { footer: parsed.footer } : {}),
      form: parsed.form
    };
  } else if (parsed.button && Array.isArray(parsed.steps)) {
    interactive = {
      body: "Fill out the form.",
      form: parsed
    };
  } else {
    throw new Error("JSON must contain interactive.form, form, or { button, steps }.");
  }

  buildFormNativeFlow(interactive.form);
  return interactive;
}

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix;
  const rawArg = String(frame.argText || "").trim();
  const firstLow = (frame.args[0] || "").toLowerCase();

  const isJsonFlag = firstLow === "-j" || firstLow === "--json";
  const isQuotedJson =
    !rawArg &&
    Boolean(
      frame.quoted &&
        (frame.quoted.kind === "documentMessage" || /^\s*\{[\s\S]*\}\s*$/.test(frame.quoted.text || ""))
    );

  if (isJsonFlag || isQuotedJson) {
    let rawJson = isJsonFlag ? rawArg.replace(/^(?:-j|--json)\s*/i, "").trim() : "";
    try {
      if (!rawJson && frame.quoted) {
        if (frame.quoted.kind === "documentMessage") {
          const buf = await frame.quoted.download();
          rawJson = buf.toString("utf8");
        } else {
          rawJson = String(frame.quoted.text || "").trim();
        }
      }
      if (!rawJson) {
        return frame.note(`Provide JSON after ${p}form -j or reply to a JSON message/file.`);
      }
      const parsed = JSON.parse(rawJson);
      const interactive = normalizeJsonInteractive(parsed);
      await frame.sock.sendMessage(frame.jid, { interactive }, { quoted: frame.rawMessage });
      return;
    } catch (err) {
      return frame.err(`Invalid form JSON: ${err.message || err}`);
    }
  }

  let parsed;
  try {
    parsed = parseFormInput(rawArg);
  } catch (err) {
    return frame.err(err.message || "Invalid form definition.");
  }

  if (parsed.kind === "help") {
    const footer = [
      tone.pairs(
        [
          ["Presets", "demo, feedback, poll, order"],
          ["Flags", "--multi, --custom, --pills, --header, --footer"],
          ["JSON", `${p}form -j <json> (or reply JSON)`]
        ],
        8
      ),
      "",
      `${p}form Pick day | *Today, Tomorrow`,
      `${p}form Survey | Start | choice:Mood: Good, Bad ;; text:Notes: Name*, Note`
    ].join("\n");
    return frame.reply(footer, { head: "Form" });
  }

  try {
    await frame.sock.sendMessage(
      frame.jid,
      { interactive: parsed.interactive },
      { quoted: frame.rawMessage }
    );
  } catch (err) {
    return frame.err(`Failed to send form: ${err.message || err}`);
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "tools.form",
  name: "Form",
  cmd: ["form", "survey"],
  desc: "Send native interactive multi-step WhatsApp forms (presets, inline builder, or JSON)",
  category: "tools",
  usage: "{p}form <demo|feedback|poll|order> | {p}form <question> | <opt1, opt2> | {p}form -j <json>",
  guide: [
    ["{p}form demo|feedback|poll|order", "Send a ready-made interactive form preset"],
    ["{p}form <question> | <opt1, opt2>", "Quick single-step choice form (leading * for default)"],
    ["{p}form <body> | <btn> | <step1> ;; <step2>", "Multi-step form (up to 3 steps: choice:, pills:, text:)"],
    ["--multi --custom --pills --header --footer", "Optional form flags (trailing * marks text field required)"],
    ["{p}form -j <json>", "Send raw form JSON (or reply to JSON text / .json file)"]
  ],
  examples: [
    "{p}form demo",
    "{p}form Lunch? | *Ramen, Sushi, Pizza",
    "{p}form Order | Start | pills:Item: Tea, Coffee ;; text:Details: Name*, Note",
    "{p}form --multi --custom Pick tags | Design, Code, Ops"
  ]
};
yuzuken.policy = { cooldownMs: 1500 };

export default yuzuken;
