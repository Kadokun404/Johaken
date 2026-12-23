import crypto from "node:crypto";
import { prepareWAMessageMedia } from "baileys";

export class SheetBuilder {
  #sock;
  #jid;
  #quoted;
  #headerText = "";
  #headerMedia = null;
  #bodyText = "";
  #footerText = "";
  #buttons = [];

  constructor(sock, jid, quoted = null) {
    this.#sock = sock;
    this.#jid = jid;
    this.#quoted = quoted;
  }

  title(value) {
    if (typeof value === "string") {
      this.#headerText = value;
      this.#headerMedia = null;
    } else if (value && typeof value === "object") {
      this.#headerMedia = value;
    }
    return this;
  }

  body(value) {
    this.#bodyText = String(value || "");
    return this;
  }

  footer(value) {
    this.#footerText = String(value || "");
    return this;
  }

  replyButton(label, id) {
    this.#buttons.push({
      name: "quick_reply",
      buttonParamsJson: JSON.stringify({
        display_text: String(label),
        id: String(id)
      })
    });
    return this;
  }

  copyButton(label, code) {
    this.#buttons.push({
      name: "cta_copy",
      buttonParamsJson: JSON.stringify({
        display_text: String(label),
        copy_code: String(code)
      })
    });
    return this;
  }

  urlButton(label, url) {
    this.#buttons.push({
      name: "cta_url",
      buttonParamsJson: JSON.stringify({
        display_text: String(label),
        url: String(url),
        merchant_url: String(url)
      })
    });
    return this;
  }

  select(title, sections = []) {
    this.#buttons.push({
      name: "single_select",
      buttonParamsJson: JSON.stringify({
        title: String(title),
        sections
      })
    });
    return this;
  }

  async send(fallback) {
    const nativeFlowMessage = this.#buttons.length
      ? { buttons: this.#buttons, messageVersion: 1 }
      : { messageVersion: 1 };
    const interactiveMessage = {
      body: { text: this.#bodyText },
      footer: { text: this.#footerText },
      nativeFlowMessage
    };
    if (this.#headerText) {
      interactiveMessage.header = { title: this.#headerText, hasMediaAttachment: false };
    }

    if (this.#quoted?.key) {
      interactiveMessage.contextInfo = {
        stanzaId: this.#quoted.key.id,
        participant: this.#quoted.key.participant || this.#quoted.key.remoteJid,
        quotedMessage: this.#quoted.message
      };
    }

    try {
      if (this.#headerMedia) {
        const prepared = await prepareWAMessageMedia(this.#headerMedia, {
          upload: this.#sock.waUploadToServer
        });
        interactiveMessage.header = {
          ...prepared,
          ...(this.#headerText ? { title: this.#headerText } : {}),
          hasMediaAttachment: true
        };
      }

      if (typeof this.#sock.relayMessage !== "function") {
        throw new Error("relay unavailable");
      }

      return await this.#sock.relayMessage(
        this.#jid,
        {
          interactiveMessage,
          messageContextInfo: { messageSecret: crypto.randomBytes(32) }
        },
        {
          additionalNodes: [
            {
              tag: "biz",
              attrs: {},
              content: [
                {
                  tag: "interactive",
                  attrs: { type: "native_flow", v: "1" },
                  content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }]
                }
              ]
            }
          ]
        }
      );
    } catch {
      const text = fallback || [this.#bodyText, this.#footerText].filter(Boolean).join("\n\n");
      return this.#sock.sendMessage(this.#jid, { text }, { quoted: this.#quoted || undefined });
    }
  }
}
