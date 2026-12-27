import fs from "node:fs/promises";
import crypto from "node:crypto";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  delay,
  fetchLatestWaWebVersion,
  useMultiFileAuthState
} from "baileys";
import { createWaLogger } from "#kaku/mado.js";
import { buildInteractiveFormMessage } from "#tsushin/yoshiki.js";

function makeMessageId() {
  return `YZK-${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
}

export function attachSocketWrappers(sock, { store = null, caches = null } = {}) {
  if (typeof sock.relayMessage === "function") {
    const rawRelay = sock.relayMessage.bind(sock);
    sock.relayMessage = async (jid, message, opts = {}) => {
      if (!opts.messageId) opts = { ...opts, messageId: makeMessageId() };
      const res = await rawRelay(jid, message, opts);
      const record = {
        key: { id: opts.messageId, remoteJid: jid, fromMe: true },
        message,
        messageTimestamp: Math.floor(Date.now() / 1000)
      };
      store?.upsertMessage?.(record);
      caches?.messages?.set(`${jid}:${opts.messageId}`, record);
      return res;
    };
  }

  const rawSend = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, opts = {}) => {
    if (!opts.messageId) opts = { ...opts, messageId: makeMessageId() };
    if (content && typeof content === "object" && content.interactive?.form) {
      const { message, additionalNodes } = await buildInteractiveFormMessage(content, sock, opts);
      await sock.relayMessage(jid, message, {
        messageId: opts.messageId,
        additionalNodes,
        ...(opts.additionalAttributes ? { additionalAttributes: opts.additionalAttributes } : {}),
        ...(opts.useCachedGroupMetadata !== undefined
          ? { useCachedGroupMetadata: opts.useCachedGroupMetadata }
          : {}),
        ...(opts.statusJidList ? { statusJidList: opts.statusJidList } : {}),
        ...(opts.groupStatus !== undefined ? { groupStatus: opts.groupStatus } : {})
      });
      return {
        key: { id: opts.messageId, remoteJid: jid, fromMe: true },
        message,
        messageTimestamp: Math.floor(Date.now() / 1000)
      };
    }
    const sent = await rawSend(jid, content, opts);
    if (sent?.key?.id) {
      store?.upsertMessage?.(sent);
      caches?.messages?.set(`${jid}:${sent.key.id}`, sent);
    }
    return sent;
  };

  return sock;
}

export function resolveBrowserIdentity({ registered = false, mode = "auto", fallbackWeb = false } = {}) {
  const normalized = String(mode || "auto").trim().toLowerCase();
  if (fallbackWeb || normalized === "chrome" || normalized === "web") {
    return { browser: Browsers.windows("Chrome"), isAndroid: false };
  }
  if (normalized === "android" || (normalized === "auto" && registered)) {
    return { browser: Browsers.android("Mobile"), isAndroid: true };
  }
  return { browser: Browsers.windows("Chrome"), isAndroid: false };
}

export class WaClient {
  #dirs;
  #config;
  #caches;
  #store;
  #log;
  #socketFactory;
  #sock = null;
  #auth = null;
  #attempts = 0;
  #pairingSent = false;
  #closing = false;
  #listener = null;
  #fallbackWeb = false;
  #activeAndroid = false;
  #openedOnce = false;

  constructor({ dirs, config, caches, store = null, log, socketFactory = makeWASocket }) {
    this.#dirs = dirs;
    this.#config = config;
    this.#caches = caches;
    this.#store = store;
    this.#log = log;
    this.#socketFactory = socketFactory;
  }

  getSocket() {
    return this.#sock;
  }

  isAndroid() {
    return this.#activeAndroid;
  }

  getBrowserMode() {
    return this.#activeAndroid ? "Android" : "Web";
  }

  onEvents(fn) {
    this.#listener = fn;
  }

  async #writePairingRecord(payload) {
    try {
      await fs.mkdir(this.#dirs.data, { recursive: true });
      await fs.writeFile(this.#dirs.pairingFile, JSON.stringify(payload, null, 2), "utf8");
    } catch {
      // Non-fatal
    }
  }

  async #roomMeta(jid, ref) {
    const hit = this.#caches?.roomMeta?.get(jid);
    if (hit) return hit;
    if (!ref?.groupMetadata) return null;
    try {
      const meta = await ref.groupMetadata(jid);
      if (meta) this.#caches?.roomMeta?.set(jid, meta);
      return meta;
    } catch {
      return null;
    }
  }

  async connect() {
    this.#closing = false;
    await fs.mkdir(this.#dirs.auth, { recursive: true });
    this.#auth = await useMultiFileAuthState(this.#dirs.auth);

    const registered = Boolean(this.#auth?.state?.creds?.registered);
    const { browser, isAndroid } = resolveBrowserIdentity({
      registered,
      mode: this.#config.waBrowser || "auto",
      fallbackWeb: this.#fallbackWeb
    });
    this.#activeAndroid = isAndroid;
    this.#openedOnce = false;

    let version;
    try {
      const latest = await fetchLatestWaWebVersion({});
      if (latest?.version) version = latest.version;
    } catch (err) {
      this.#log.warn(`wa version lookup failed: ${err.message}`);
    }

    let ref = null;
    const sock = this.#socketFactory({
      version,
      browser,
      auth: this.#auth.state,
      logger: createWaLogger(this.#config.waLogLevel),
      cachedGroupMetadata: (jid) => this.#roomMeta(jid, ref),
      getMessage: async (key) => {
        const hit = key?.id ? this.#store?.loadMessage?.(key.remoteJid, key.id) : null;
        if (hit?.message) return hit.message;
        const cached =
          key?.remoteJid && key?.id
            ? this.#caches?.messages?.get(`${key.remoteJid}:${key.id}`)
            : null;
        return cached?.message || undefined;
      },
      connectTimeoutMs: 60_000,
      defaultQueryTimeoutMs: 60_000,
      keepAliveIntervalMs: 25_000,
      markOnlineOnConnect: true,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false
    });
    ref = sock;
    this.#sock = sock;
    if (this.#store) {
      this.#store.bind(sock.ev);
      sock.store = this.#store;
    }

    attachSocketWrappers(sock, { store: this.#store, caches: this.#caches });

    sock.ev.process(async (events) => {
      if (events["creds.update"] && this.#auth?.saveCreds) {
        await this.#auth.saveCreds();
      }
      if (this.#listener) await this.#listener(events, sock);
    });

    return sock;
  }

  async handleConnection(update, sock) {
    const { connection, lastDisconnect, qr } = update || {};

    if (connection === "connecting") {
      this.#log.info("connecting...");
    }

    if (qr) {
      if (!this.#config.botPhone) {
        this.#log.info("qr received");
        const { default: qrcode } = await import("qrcode-terminal");
        qrcode.generate(qr, { small: true });
      } else {
        this.#log.debug("qr refreshed");
      }

      if (!this.#pairingSent && this.#config.botPhone && !this.#auth?.state?.creds?.registered) {
        this.#pairingSent = true;
        try {
          const customCode = this.#config.pairingCode || undefined;
          const code = await sock.requestPairingCode(this.#config.botPhone, customCode);
          const formatted = String(code).match(/.{1,4}/g)?.join("-") || String(code);
          this.#log.ok(`pairing code (${this.#config.botPhone}): ${formatted}`);
          await this.#writePairingRecord({
            status: "ready",
            phone: this.#config.botPhone,
            code,
            formatted,
            requestedAt: new Date().toISOString()
          });
        } catch (err) {
          this.#log.error(`pairing code failed (${this.#config.botPhone}): ${err.message}`);
          await this.#writePairingRecord({
            status: "error",
            phone: this.#config.botPhone,
            error: err.message,
            at: new Date().toISOString()
          });
          this.#pairingSent = false;
        }
      }
    }

    if (connection === "open") {
      this.#attempts = 0;
      this.#pairingSent = false;
      this.#openedOnce = true;
      await fs.rm(this.#dirs.pairingFile, { force: true }).catch(() => {});
      this.#log.ok(
        `online as ${sock?.user?.name || this.#config.botName} (${sock?.user?.id || "unknown"}) · ${this.#activeAndroid ? "Android" : "Web"}`
      );
      return "open";
    }

    if (connection === "close" && !this.#closing) {
      const code = lastDisconnect?.error?.output?.statusCode;
      const msg = lastDisconnect?.error?.message || "unknown";
      const restartRequired = code === DisconnectReason.restartRequired || code === 515;
      const loggedOut =
        code === DisconnectReason.loggedOut ||
        code === DisconnectReason.forbidden ||
        code === 401 ||
        code === 403;
      const isUnregistered =
        !this.#auth?.state?.creds?.registered && !this.#auth?.state?.creds?.account;

      if (restartRequired) {
        this.#log.info("restart required (515) · reconnecting");
        this.#attempts = 0;
        await delay(500);
        if (!this.#closing) await this.connect();
        return "restarting";
      }

      if (
        this.#activeAndroid &&
        !this.#openedOnce &&
        !this.#fallbackWeb &&
        loggedOut &&
        !isUnregistered
      ) {
        this.#log.warn(
          `android login rejected (${code}: ${msg}) · falling back to Chrome without clearing auth`
        );
        this.#fallbackWeb = true;
        this.#attempts = 0;
        await delay(1000);
        if (!this.#closing) await this.connect();
        return "fallback";
      }

      if (loggedOut || isUnregistered) {
        const why = loggedOut ? `session closed (${code}: ${msg})` : `pairing expired (${code}: ${msg})`;
        this.#log.warn(`${why} · clearing auth for fresh session`);
        await fs.rm(this.#dirs.auth, { recursive: true, force: true });
        await fs.rm(this.#dirs.pairingFile, { force: true }).catch(() => {});
        this.#pairingSent = false;
        this.#attempts = 0;
        await delay(1500);
        if (!this.#closing) await this.connect();
        return "reauth";
      }

      this.#attempts += 1;
      const wait = Math.min(30_000, 1500 * 2 ** Math.min(this.#attempts - 1, 5));
      this.#log.warn(`disconnected (${code}: ${msg}) · retry in ${wait}ms`);
      await delay(wait);
      if (!this.#closing) await this.connect();
      return "reconnecting";
    }

    return connection || "idle";
  }

  async close() {
    this.#closing = true;
    try {
      this.#sock?.end?.(new Error("shutdown"));
    } catch {
      // Ignore close errors
    }
    this.#sock = null;
  }
}
