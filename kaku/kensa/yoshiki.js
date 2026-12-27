import test from "node:test";
import assert from "node:assert/strict";
import {
  FORM_BIZ_NODE,
  FORM_NATIVE_FLOW,
  buildFormNativeFlow,
  buildInteractiveFormMessage,
  isFormInteractiveMessage,
  parseFormAnswers
} from "#tsushin/yoshiki.js";
import { attachSocketWrappers } from "#tsushin/sen.js";
import { computeRelayNodes, isRelayOrSendJson, reviveRelayPayload } from "#tsushin/chukei.js";
import { decodeAction } from "#tsushin/kaidoku.js";

const SAMPLE_SNIPPET = {
  interactive: {
    body: "When should we deliver?",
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
            { id: "tomorrow", title: "Tomorrow" }
          ]
        }
      ]
    }
  }
};

test("buildInteractiveFormMessage compiles exact user choice form snippet to a2ui_form v2", async () => {
  const { message, additionalNodes } = await buildInteractiveFormMessage(SAMPLE_SNIPPET, {});
  assert.deepEqual(additionalNodes, [FORM_BIZ_NODE]);
  assert.equal(FORM_BIZ_NODE.content[0].content[0].attrs.name, "form_message");
  assert.equal(FORM_BIZ_NODE.content[0].content[0].attrs.v, undefined);
  assert.ok(Buffer.isBuffer(message.messageContextInfo.messageSecret));
  assert.equal(message.messageContextInfo.messageSecret.length, 32);

  const im = message.interactiveMessage;
  assert.equal(im.body.text, "When should we deliver?");
  assert.equal(im.nativeFlowMessage.messageVersion, 1);
  assert.deepEqual(im.nativeFlowMessage.buttons, [
    {
      name: FORM_NATIVE_FLOW,
      buttonParamsJson: JSON.stringify({ display_text: "Pick a day" })
    }
  ]);

  const params = JSON.parse(im.nativeFlowMessage.messageParamsJson);
  assert.equal(params.version, "2");
  assert.equal(params.payload.type, "a2ui_form");
  assert.equal(params.payload.data.root, "form");
  assert.deepEqual(params.payload.data.components, [
    { id: "form", component: "form", children: ["day"] },
    {
      id: "day",
      component: "ChoicePicker",
      variant: "mutuallyExclusive",
      label: "Delivery day",
      options: [
        { id: "today", title: "Today" },
        { id: "tomorrow", title: "Tomorrow" }
      ],
      allow_custom_answer: false,
      default_id: "today"
    }
  ]);
  assert.equal(isFormInteractiveMessage(message), true);
});

test("buildInteractiveFormMessage supports pills with followUps, text fields, header, footer, quoted, and mentions", async () => {
  const quoted = {
    key: { id: "Q-1", remoteJid: "1203630001@g.us", participant: "628111@s.whatsapp.net" },
    message: { conversation: "hi" }
  };
  const { message } = await buildInteractiveFormMessage(
    {
      interactive: {
        header: { title: "Order", subtitle: "Quick survey" },
        body: "Configure your order",
        footer: "Yuzuken",
        form: {
          button: "Start",
          steps: [
            {
              type: "pills",
              id: "item",
              label: "Choose item",
              default: "shirt",
              options: [
                {
                  id: "shirt",
                  title: "Shirt",
                  followUps: [
                    {
                      type: "choice",
                      id: "size",
                      label: "Size",
                      options: [
                        { id: "m", title: "M" },
                        { id: "l", title: "L" }
                      ]
                    }
                  ]
                },
                { id: "hat", title: "Hat" }
              ]
            },
            {
              type: "text",
              label: "Details",
              button: "Done",
              fields: [{ id: "note", label: "Note", required: true, default: "Leave at door" }]
            }
          ]
        }
      },
      mentions: ["628111@s.whatsapp.net"]
    },
    {},
    { quoted }
  );

  const im = message.interactiveMessage;
  assert.deepEqual(im.header, { title: "Order", subtitle: "Quick survey", hasMediaAttachment: false });
  assert.equal(im.footer.text, "Yuzuken");
  assert.equal(im.contextInfo.stanzaId, "Q-1");
  assert.deepEqual(im.contextInfo.mentionedJid, ["628111@s.whatsapp.net"]);

  const params = JSON.parse(im.nativeFlowMessage.messageParamsJson);
  const [, pillsStep, textStep] = params.payload.data.components;
  assert.equal(pillsStep.component, "CompositePillWithChoicePicker");
  assert.equal(pillsStep.options[0].children[0].id, "size");
  assert.equal(textStep.component, "InputFields");
  assert.equal(textStep.id, "step_2");
  assert.deepEqual(textStep.fields, [
    { id: "note", label: "Note", type: "text", required: true, default: "Leave at door" }
  ]);
});

test("buildFormNativeFlow and buildInteractiveFormMessage validate limits and conflicts", async () => {
  const baseChoice = (id) => ({
    type: "choice",
    id,
    label: `Q ${id}`,
    options: [{ id: "a", title: "A" }]
  });

  assert.throws(() => buildFormNativeFlow({ button: " ", steps: [baseChoice("q1")] }), /button/i);
  assert.throws(
    () =>
      buildFormNativeFlow({
        button: "Go",
        steps: [baseChoice("q1"), baseChoice("q2"), baseChoice("q3"), baseChoice("q4")]
      }),
    /steps from 1 to 3/i
  );
  assert.throws(
    () => buildFormNativeFlow({ button: "Go", steps: [baseChoice("dup"), baseChoice("dup")] }),
    /twice/i
  );
  assert.throws(() => buildFormNativeFlow({ button: "Go", steps: [baseChoice("response")] }), /response/i);
  assert.throws(
    () =>
      buildFormNativeFlow({
        button: "Go",
        steps: [{ ...baseChoice("q1"), default: "missing" }]
      }),
    /default/i
  );
  assert.throws(
    () =>
      buildFormNativeFlow({
        button: "Go",
        steps: [
          {
            type: "pills",
            id: "p1",
            label: "Pick",
            multiple: true,
            options: [{ id: "a", title: "A", followUps: [baseChoice("f1")] }]
          }
        ]
      }),
    /follow-up/i
  );
  await assert.rejects(
    () =>
      buildInteractiveFormMessage(
        {
          interactive: {
            form: { button: "Go", steps: [baseChoice("q1")] },
            nativeFlow: { buttons: [] }
          }
        },
        {}
      ),
    /Set exactly one of interactive\.nativeFlow, interactive\.form or interactive\.carousel/
  );
  await assert.rejects(
    () =>
      buildInteractiveFormMessage(
        {
          interactive: {
            form: { button: "Go", steps: [baseChoice("q1")] },
            carousel: { cards: [] }
          }
        },
        {}
      ),
    /Set exactly one of interactive\.nativeFlow, interactive\.form or interactive\.carousel/
  );
});

test("parseFormAnswers and decodeAction handle WA Web flat and phone-wrapped form responses", () => {
  assert.deepEqual(parseFormAnswers({ day: "today", tags: ["a", "b"] }), {
    day: "today",
    tags: ["a", "b"]
  });
  assert.deepEqual(parseFormAnswers({ response: JSON.stringify({ day: "tomorrow" }) }), {
    day: "tomorrow"
  });
  assert.equal(parseFormAnswers({ bad: 123 }), undefined);

  const webAction = decodeAction({
    interactiveResponseMessage: {
      body: { text: "Today" },
      nativeFlowResponseMessage: {
        name: "form_message",
        paramsJson: JSON.stringify({ day: "today" })
      }
    }
  });
  assert.equal(webAction.name, "form_message");
  assert.deepEqual(webAction.answers, { day: "today" });

  const phoneAction = decodeAction({
    interactiveResponseMessage: {
      body: { text: "Submitted" },
      nativeFlowResponseMessage: {
        name: "form_message",
        paramsJson: JSON.stringify({ response: JSON.stringify({ day: "tomorrow" }) })
      }
    }
  });
  assert.equal(phoneAction.name, "form_message");
  assert.deepEqual(phoneAction.answers, { day: "tomorrow" });
});

test("chukei computeRelayNodes preserves FORM_BIZ_NODE and accepts interactive send payloads", async () => {
  const { message } = await buildInteractiveFormMessage(SAMPLE_SNIPPET, {});
  assert.deepEqual(computeRelayNodes(message), [FORM_BIZ_NODE]);
  assert.equal(isRelayOrSendJson(SAMPLE_SNIPPET), true);

  const revived = reviveRelayPayload(SAMPLE_SNIPPET);
  assert.equal(revived.mode, "send");
  assert.deepEqual(revived.content, SAMPLE_SNIPPET);
});

test("attachSocketWrappers intercepts interactive.form on sendMessage and relays with FORM_BIZ_NODE", async () => {
  const relayed = [];
  const sentRaw = [];
  const stored = [];
  const cacheMap = new Map();

  const sock = attachSocketWrappers(
    {
      async sendMessage(jid, content, opts) {
        sentRaw.push({ jid, content, opts });
        return { key: { id: opts.messageId, remoteJid: jid, fromMe: true } };
      },
      async relayMessage(jid, message, opts) {
        relayed.push({ jid, message, opts });
        return opts.messageId;
      }
    },
    {
      store: { upsertMessage: (rec) => stored.push(rec) },
      caches: { messages: { set: (k, v) => cacheMap.set(k, v) } }
    }
  );

  const res = await sock.sendMessage("6280000000001@s.whatsapp.net", SAMPLE_SNIPPET);
  assert.equal(sentRaw.length, 0);
  assert.equal(relayed.length, 1);
  assert.match(relayed[0].opts.messageId, /^YZK-/);
  assert.deepEqual(relayed[0].opts.additionalNodes, [FORM_BIZ_NODE]);
  assert.equal(isFormInteractiveMessage(relayed[0].message), true);
  assert.equal(res.key.id, relayed[0].opts.messageId);
  assert.equal(res.key.remoteJid, "6280000000001@s.whatsapp.net");
  assert.equal(res.key.fromMe, true);
  assert.ok(res.messageTimestamp > 0);
  assert.equal(stored.length, 1);
  assert.equal(cacheMap.has(`6280000000001@s.whatsapp.net:${res.key.id}`), true);
});
