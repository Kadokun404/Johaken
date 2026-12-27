import crypto from "node:crypto";
import { normalizeMessageContent, prepareWAMessageMedia } from "baileys";
import { quoteInfo } from "#hyomen/todoke.js";

/** Button and flow name of an inline multi-step form (Baileys master `form-message.ts`). */
export const FORM_NATIVE_FLOW = "form_message";

/** Exact `<biz>` node WhatsApp expects for `form_message` (no `v` attribute on `<native_flow>`). */
export const FORM_BIZ_NODE = {
  tag: "biz",
  attrs: {},
  content: [
    {
      tag: "interactive",
      attrs: { type: "native_flow", v: "1" },
      content: [{ tag: "native_flow", attrs: { name: FORM_NATIVE_FLOW } }]
    }
  ]
};

const FORM_VERSION = "2";
const FORM_PAYLOAD_TYPE = "a2ui_form";
const MAX_STEPS = 3;
const MAX_CHOICE_OPTIONS = 100;
const MAX_PILLS = 14;
const MAX_FOLLOW_UPS = 3;
const MAX_TEXT_FIELDS = 5;
const MAX_DEFAULT_LENGTH = 128;
const RESERVED_IDS = new Set(["__proto__", "response"]);

function invalid(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function assertCount(count, max, what) {
  if (count < 1 || count > max) {
    throw invalid(`${what} from 1 to ${max}, got ${count}`);
  }
}

function assertText(value, what) {
  if (typeof value !== "string" || !value.trim()) {
    throw invalid(`${what} can't be empty`);
  }
}

function buildChoice(step, maxOptions = MAX_CHOICE_OPTIONS) {
  if (!Array.isArray(step.options)) {
    throw invalid(`Question "${step.id}" takes options from 1 to ${maxOptions}, got 0`);
  }
  assertCount(step.options.length, maxOptions, `Question "${step.id}" takes options`);
  const optionIds = new Set();
  for (const { id, title } of step.options) {
    assertText(id, `An option ID of question "${step.id}"`);
    assertText(title, `The title of option "${id}"`);
    if (optionIds.has(id)) {
      throw invalid(`Question "${step.id}" has the option ID "${id}" twice`);
    }
    optionIds.add(id);
  }

  const defaults = step.default === undefined ? [] : [step.default].flat();
  if (defaults.length > 1 && !step.multiple) {
    throw invalid(`Question "${step.id}" takes one default, unless multiple is set`);
  }
  const unknown = defaults.find((id) => !optionIds.has(id));
  if (unknown !== undefined) {
    throw invalid(`The default "${unknown}" is not an option of question "${step.id}"`);
  }

  return {
    id: step.id,
    component: "ChoicePicker",
    variant: step.multiple ? "multipleSelection" : "mutuallyExclusive",
    label: step.label,
    options: step.options.map(({ id, title }) => ({ id, title })),
    allow_custom_answer: Boolean(step.allowCustomAnswer),
    default_id: step.default,
    button: step.button
  };
}

function followUpsOf(pill) {
  return Array.isArray(pill.followUps) ? pill.followUps : [];
}

function buildPills(step) {
  const pills = buildChoice(step, MAX_PILLS);
  const options = step.options.map((pill) => {
    const followUps = followUpsOf(pill);
    if (followUps.length > MAX_FOLLOW_UPS) {
      throw invalid(`Pill "${pill.id}" takes up to ${MAX_FOLLOW_UPS} follow-up questions`);
    }
    if (followUps.length && step.multiple) {
      throw invalid(`Question "${step.id}" can't have follow-up questions, because multiple is set`);
    }
    const children = followUps.map((followUp) => buildChoice(followUp));
    return { id: pill.id, title: pill.title, ...(children.length ? { children } : {}) };
  });
  return { ...pills, component: "CompositePillWithChoicePicker", options };
}

function answersOf(step) {
  switch (step.type) {
    case "text":
      return Array.isArray(step.fields) ? step.fields : [];
    case "pills":
      return [step, ...(Array.isArray(step.options) ? step.options.flatMap(followUpsOf) : [])];
    default:
      return [step];
  }
}

function buildText(step, id) {
  if (!Array.isArray(step.fields)) {
    throw invalid(`A text step takes fields from 1 to ${MAX_TEXT_FIELDS}, got 0`);
  }
  assertCount(step.fields.length, MAX_TEXT_FIELDS, "A text step takes fields");
  return {
    id,
    component: "InputFields",
    label: step.label,
    fields: step.fields.map((field) => {
      assertText(field.label, `The label of field "${field.id}"`);
      if (field.default !== undefined && String(field.default).trim().length > MAX_DEFAULT_LENGTH) {
        throw invalid(`The default of field "${field.id}" takes up to ${MAX_DEFAULT_LENGTH} characters`);
      }
      return {
        id: field.id,
        label: field.label,
        type: "text",
        required: Boolean(field.required),
        default: field.default
      };
    }),
    button: step.button
  };
}

export function buildFormNativeFlow(form) {
  if (!form || typeof form !== "object") {
    throw invalid("interactive.form must be an object");
  }
  assertText(form.button, "The button of a form");
  if (!Array.isArray(form.steps)) {
    throw invalid(`A form takes steps from 1 to ${MAX_STEPS}, got 0`);
  }
  assertCount(form.steps.length, MAX_STEPS, "A form takes steps");

  const ids = new Set();
  for (const { id } of form.steps.flatMap(answersOf)) {
    assertText(id, "The ID of a question");
    if (RESERVED_IDS.has(id)) {
      throw invalid(`"${id}" can't be the ID of a question`);
    }
    if (ids.has(id)) {
      throw invalid(`The form has the ID "${id}" twice`);
    }
    ids.add(id);
  }

  const makeId = (base) => {
    let id = base;
    while (ids.has(id)) {
      id += "_";
    }
    ids.add(id);
    return id;
  };

  const root = makeId("form");
  const steps = form.steps.map((step, index) => {
    assertText(step.label, `The label of step ${index + 1}`);
    switch (step.type) {
      case "choice":
        return buildChoice(step);
      case "pills":
        return buildPills(step);
      case "text":
        return buildText(step, makeId(`step_${index + 1}`));
      default:
        throw invalid(`Unknown form step type "${step.type}"; use choice, pills or text`);
    }
  });

  return {
    buttons: [
      {
        name: FORM_NATIVE_FLOW,
        buttonParamsJson: JSON.stringify({ display_text: form.button })
      }
    ],
    messageParamsJson: JSON.stringify({
      version: FORM_VERSION,
      payload: {
        type: FORM_PAYLOAD_TYPE,
        data: {
          root,
          components: [{ id: root, component: "form", children: steps.map(({ id }) => id) }, ...steps]
        }
      }
    }),
    messageVersion: 1
  };
}

async function buildHeader(header, sock) {
  const media = [header.image, header.video, header.document, header.location].filter((m) => m !== undefined);
  if (media.length > 1) {
    throw invalid("An interactive header can carry only one of image, video, document or location");
  }
  const result = {
    ...(header.title !== undefined ? { title: header.title } : {}),
    ...(header.subtitle !== undefined ? { subtitle: header.subtitle } : {}),
    hasMediaAttachment: media.length === 1
  };

  if (header.image) {
    const prepared = await prepareWAMessageMedia({ image: header.image }, { upload: sock.waUploadToServer });
    result.imageMessage = prepared.imageMessage;
  } else if (header.video) {
    const prepared = await prepareWAMessageMedia({ video: header.video }, { upload: sock.waUploadToServer });
    result.videoMessage = prepared.videoMessage;
  } else if (header.document) {
    if (!header.mimetype) {
      throw invalid("A document header needs a mimetype");
    }
    const prepared = await prepareWAMessageMedia(
      { document: header.document, mimetype: header.mimetype, fileName: header.fileName },
      { upload: sock.waUploadToServer }
    );
    result.documentMessage = prepared.documentMessage;
  } else if (header.location) {
    result.locationMessage = header.location;
  } else if (header.jpegThumbnail) {
    result.jpegThumbnail = header.jpegThumbnail;
  }

  return result;
}

export async function buildInteractiveFormMessage(content, sock, opts = {}) {
  const interactive = content?.interactive;
  if (!interactive?.form) {
    throw invalid("interactive.form is required");
  }
  if (interactive.nativeFlow || interactive.carousel) {
    throw invalid("Set exactly one of interactive.nativeFlow, interactive.form or interactive.carousel");
  }

  const interactiveMessage = {};
  if (interactive.header) {
    interactiveMessage.header = await buildHeader(interactive.header, sock);
  }
  if (interactive.body !== undefined) {
    interactiveMessage.body = { text: interactive.body };
  }
  if (interactive.footer !== undefined) {
    interactiveMessage.footer = { text: interactive.footer };
  }
  interactiveMessage.nativeFlowMessage = buildFormNativeFlow(interactive.form);

  const quoteTarget = opts.quoted === false ? null : opts.quoted?.rawMessage || opts.quoted || null;
  const quotedCtx = quoteInfo(quoteTarget, content.mentions);
  const baseCtx =
    content.contextInfo && typeof content.contextInfo === "object" && !Array.isArray(content.contextInfo)
      ? content.contextInfo
      : null;
  if (baseCtx || quotedCtx) {
    interactiveMessage.contextInfo = { ...(baseCtx || {}), ...(quotedCtx || {}) };
  }

  return {
    message: {
      interactiveMessage,
      messageContextInfo: { messageSecret: crypto.randomBytes(32) }
    },
    additionalNodes: [FORM_BIZ_NODE]
  };
}

export function isFormInteractiveMessage(message) {
  if (!message || typeof message !== "object") return false;
  const inner = normalizeMessageContent(message) || message;
  return inner?.interactiveMessage?.nativeFlowMessage?.buttons?.[0]?.name === FORM_NATIVE_FLOW;
}

function isAnswers(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (answer) =>
        typeof answer === "string" ||
        (Array.isArray(answer) && answer.every((item) => typeof item === "string"))
    )
  );
}

export function parseFormAnswers(params) {
  if (!isAnswers(params)) return undefined;
  if (Object.keys(params).length === 1 && typeof params.response === "string") {
    try {
      const inner = JSON.parse(params.response);
      if (isAnswers(inner)) return inner;
    } catch {
      // Not a wrapped phone-app JSON payload
    }
  }
  return params;
}
