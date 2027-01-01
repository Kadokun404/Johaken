import fs from "node:fs/promises";
import path from "node:path";
import { createDirs } from "#settei/michi.js";
import { readConfig } from "#settei/kankyoku.js";
import { createTerm, renderBootHeader } from "#kaku/mado.js";
import { buildChain } from "#kaku/kusari.js";
import { CommandLoader } from "#kaku/yomikomi.js";
import { collectGarbage } from "#kaku/seiso.js";
import { createStores } from "#kura/tana.js";
import { makeInMemoryStore } from "#kura/zo.js";
import { createFrame } from "#tsushin/waku.js";
import { WaClient } from "#tsushin/sen.js";
import { bindEvents } from "#tsushin/kiki.js";
import { createGuards } from "#seki/nagare.js";
import { LlmAdapter } from "#hashi/chie.js";
import { YoutubeAdapter } from "#hashi/eizo.js";
import { TracksAdapter } from "#hashi/kyoku.js";
import { RoomOps } from "#hashi/heya.js";
import { PendingJoinTracker } from "#hashi/machi.js";
import { BackupAdapter } from "#hashi/hokan.js";
import { ViewOnceAdapter } from "#hashi/ichido.js";
import { AntiDeleteAdapter } from "#hashi/keshi.js";
import { PaymentAdapter } from "#hashi/kaikei.js";
import * as webpAdapter from "#hashi/harigami.js";
import * as audioAdapter from "#hashi/oto.js";
import apk from "../../scrape/apkpure.js";
import ucs from "../../scrape/ucshare.js";

export class YuzukenRuntime {
  constructor({ rootDir, env = process.env, version = "1.0.0", dirsOverride = null } = {}) {
    this.version = version;
    this.config = readConfig(env);
    this.dirs = dirsOverride || createDirs(rootDir);
    this.log = createTerm(this.config.botName.toLowerCase(), this.config.logLevel);
    this.stores = null;
    this.store = null;
    this.loader = null;
    this.adapters = null;
    this.client = null;
    this.chain = null;
    this.bootedAt = Date.now();
  }

  async init() {
    globalThis.apk = apk;
    globalThis.ucs = ucs;
    await Promise.all([
      fs.mkdir(this.dirs.db, { recursive: true }),
      fs.mkdir(this.dirs.cache, { recursive: true }),
      fs.mkdir(this.dirs.trash, { recursive: true })
    ]);

    this.stores = await createStores(this.dirs, this.config);
    this.store = makeInMemoryStore({ logger: this.log.child("store") });
    this.loader = new CommandLoader({
      commandsDir: this.dirs.commands,
      trashDir: this.dirs.trash,
      cmdState: this.stores.cmdState,
      log: this.log.child("loader")
    });
    await this.loader.loadAll();

    const youtube = new YoutubeAdapter({
      cacheDir: this.dirs.cache,
      config: this.config,
      cookiesFile: this.config.media.ytCookiesFile || this.dirs.ytCookiesFile
    });
    const tracks = new TracksAdapter({ youtube });
    const llm = new LlmAdapter({ config: this.config, aiMemory: this.stores.aiMemory });
    const roomOps = new RoomOps({
      rooms: this.stores.rooms,
      config: this.config,
      dirs: this.dirs,
      stores: this.stores,
      log: this.log.child("room")
    });

    const pendingJoin = new PendingJoinTracker({
      store: this.stores.pendingJoins,
      config: this.config,
      log: this.log.child("join")
    });
    await pendingJoin.pruneExpired();

    const backup = new BackupAdapter({
      dirs: this.dirs,
      config: this.config,
      stores: this.stores
    });

    const viewOnce = new ViewOnceAdapter({
      cacheDir: this.dirs.viewOnceCache || path.join(this.dirs.cache, "viewonce"),
      store: this.stores.viewOnce,
      stores: this.stores,
      config: this.config,
      log: this.log.child("viewonce")
    });
    await viewOnce.init();

    const antiDelete = new AntiDeleteAdapter({
      store: this.stores.antiDelete,
      stores: this.stores,
      waStore: this.store,
      config: this.config,
      log: this.log.child("antidel")
    });

    const payment = new PaymentAdapter({
      config: this.config,
      stores: this.stores,
      log: this.log.child("pay")
    });

    this.adapters = {
      llm,
      youtube,
      tracks,
      roomOps,
      pendingJoin,
      backup,
      viewOnce,
      antiDelete,
      payment,
      webp: webpAdapter,
      audio: audioAdapter
    };

    this.chain = buildChain(createGuards());
    this.client = new WaClient({
      dirs: this.dirs,
      config: this.config,
      caches: this.stores.caches,
      store: this.store,
      log: this.log.child("wire")
    });
    bindEvents(this, this.client);

    return this;
  }

  printHeader() {
    const rssMb = (process.memoryUsage().rss / 1024 ** 2).toFixed(1);
    const header = renderBootHeader({
      name: this.config.botName,
      version: this.version,
      mode: this.config.dryRun ? "dry-run" : "live",
      commands: this.loader.list().length,
      groups: this.loader.groups({ includeHidden: true, includeRoot: true }).length,
      prefix: this.config.defaultPrefix,
      display: this.stores.style.get().mode,
      owner: `${this.config.ownerName} (${[...this.config.ownerNumbers].join(", ") || "none"})`,
      botPhone: this.config.botPhone,
      memMb: rssMb
    });
    console.log(header);
  }

  async start() {
    await this.init();
    this.printHeader();
    if (this.config.dryRun) {
      this.log.info("dry-run active · skipping whatsapp connection");
      return this;
    }
    this.adapters.pendingJoin.startSweep();
    await this.client.connect();
    return this;
  }

  async ingest(rawMessage, sockOverride = null) {
    const sock = sockOverride || this.client?.getSocket();
    if (!sock || !rawMessage?.key?.remoteJid) return null;
    if (rawMessage.key.id) this.store?.upsertMessage?.(rawMessage);

    const jid = rawMessage.key.remoteJid;
    let roomMeta = null;
    if (jid.endsWith("@g.us")) {
      roomMeta = this.stores.caches.roomMeta.get(jid) || null;
      if (!roomMeta && typeof sock.groupMetadata === "function") {
        try {
          roomMeta = await sock.groupMetadata(jid);
          if (roomMeta) this.stores.caches.roomMeta.set(jid, roomMeta);
        } catch {
          roomMeta = null;
        }
      }
    }

    const isGroup = jid.endsWith("@g.us");
    const senderLid = isGroup ? rawMessage.key?.participant : jid;
    if (
      typeof senderLid === "string" &&
      senderLid.endsWith("@lid") &&
      !this.stores.people.byLid(senderLid)?.pn &&
      typeof sock.signalRepository?.lidMapping?.getPNForLID === "function"
    ) {
      try {
        const pn = await sock.signalRepository.lidMapping.getPNForLID(senderLid);
        if (pn) {
          this.stores.people.upsert({ lid: senderLid, pn });
        }
      } catch {
        // Ignore lookup error
      }
    }

    const frame = createFrame({ rawMessage, sock, runtime: this, roomMeta });
    if (
      frame.action?.name === "form_message" &&
      frame.action?.answers &&
      this.adapters?.payment &&
      (await this.adapters.payment.handleFormResponse(frame))
    ) {
      return frame;
    }
    await this.chain(frame);
    return frame;
  }

  collectGarbage(opts) {
    return collectGarbage(this, opts);
  }

  gc(opts) {
    return collectGarbage(this, opts);
  }

  async stop() {
    this.adapters?.pendingJoin?.stop();
    await this.client?.close();
    this.log.info("stopped cleanly");
  }
}
