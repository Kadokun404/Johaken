import fs from "node:fs/promises";
import path from "node:path";
import { YuzukenRuntime } from "#kaku/shinzou.js";

const rootDir = import.meta.dirname;
const pkg = JSON.parse(await fs.readFile(path.join(rootDir, "package.json"), "utf8"));

const runtime = new YuzukenRuntime({ rootDir, version: pkg.version });

process.on("unhandledRejection", (reason) => {
  runtime.log.error("unhandled rejection:", reason);
});

process.on("uncaughtException", (err) => {
  runtime.log.error("uncaught exception:", err);
});

const shutdown = async (sig) => {
  runtime.log.info(`received ${sig}, closing`);
  await runtime.stop();
  process.exit(0);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

setInterval(() => {
  const rss = process.memoryUsage().rss;
  if (rss > 85 * 1024 * 1024) {
    void runtime.gc({ aggressive: rss > 140 * 1024 * 1024 }).catch(() => {});
  }
}, 60_000).unref();

await runtime.start();

setTimeout(() => {
  void runtime.gc().catch(() => {});
}, 8_000).unref();
