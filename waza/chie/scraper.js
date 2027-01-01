import fs from "node:fs/promises";
import path from "node:path";
import { tone } from "#hyomen/hibiki.js";
import {
  formatReconSummary,
  generateScraper,
  listLocalScrapers,
  parseScraperInput,
  probeTargetSite,
  readLocalScraper
} from "#hashi/scraper_gen.js";

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(n >= 10_240 ? 0 : 1)} KB`;
}

const yuzuken = async (frame) => {
  const p = frame.prefix || frame.runtime.config.defaultPrefix || ".";
  const alias = frame.alias || "scraper";
  const raw = String(frame.argText || "").trim();
  const first = (frame.args[0] || "").toLowerCase();
  const rootDir = frame.runtime.dirs?.root || process.cwd();
  const scrapeDir = path.join(rootDir, "scrape");

  if (!raw) {
    const usage = tone.pairs(
      [
        ["Generate", `${p}${alias} <url> | <fitur yang diminta>`],
        ["Example", `${p}${alias} https://xnxx.com | search by query, download 720p 1080p, stalk by username, search by kategori`],
        ["Save", `${p}${alias} --save <url> | <fitur>`],
        ["Name", `${p}${alias} --name custom <url> | <fitur>`],
        ["Recon", `${p}${alias} --recon <url>`],
        ["List", `${p}${alias} list`],
        ["Get File", `${p}${alias} get <name>`]
      ],
      9
    );
    return frame.reply(usage, { head: "Scraper Builder" });
  }

  if (first === "list" || first === "ls") {
    const items = await listLocalScrapers(scrapeDir);
    if (!items.length) return frame.note("No files found in scrape/.");
    const body = items.map((it, i) => `${i + 1}. ${it.fileName} (${it.size})`).join("\n");
    return frame.reply(body, { head: `Scrapers (${items.length})` });
  }

  if (first === "get" || first === "send") {
    const target = frame.args.slice(1).join(" ").trim();
    if (!target) return frame.note(`Usage: ${p}${alias} get <name>`);
    try {
      const file = await readLocalScraper(scrapeDir, target);
      await frame.sendDoc(file.buffer, {
        fileName: file.fileName,
        mimetype: "application/javascript",
        caption: `${file.fileName} · ${file.size}`
      });
      await frame.react("✅").catch(() => {});
      return;
    } catch (err) {
      await frame.react("❌").catch(() => {});
      return frame.err(`Failed to read scraper: ${err.message}`);
    }
  }

  const parsed = parseScraperInput(raw, frame.quoted?.text || "");
  if (!parsed.url) {
    return frame.note(
      `Masukkan URL target.\nContoh: ${p}${alias} https://xnxx.com | search by query, download 720p 1080p, stalk by username, search by kategori`
    );
  }

  void frame.react("⏳").catch(() => {});
  let statusMsg = null;
  const updateStatus = async (text) => {
    try {
      if (statusMsg?.key) {
        await frame.edit(statusMsg.key, text);
      } else {
        statusMsg = await frame.plain(text);
      }
    } catch {
      // Non-fatal progress edit failure
    }
  };

  let hostLabel = parsed.slug;
  try {
    hostLabel = new URL(parsed.url).hostname;
  } catch {
    hostLabel = parsed.slug;
  }

  try {
    if (parsed.reconOnly) {
      await updateStatus(`🔍 Sniffing ${hostLabel}...`);
      const recon = await probeTargetSite(parsed.url, parsed.requirements);
      await frame.reply(formatReconSummary(recon), { head: `Recon · ${hostLabel}` });
      await frame.react("✅").catch(() => {});
      return;
    }

    const llm = frame.runtime.adapters?.llm;
    if (!llm) {
      throw new Error("LLM adapter is unavailable.");
    }

    const res = await generateScraper({
      url: parsed.url,
      requirements: parsed.requirements,
      llm,
      slug: parsed.slug,
      onStage: async (stage, meta = {}) => {
        if (stage === "sniff") {
          await updateStatus(`🔍 Sniffing ${hostLabel}...`);
        } else if (stage === "generate") {
          await updateStatus(`⚙️ Generating ${parsed.slug}.js via ${llm.provider}...`);
        } else if (stage === "repair") {
          await updateStatus(`🔧 Repairing ${parsed.slug}.js (attempt ${meta.attempt})...`);
        } else if (stage === "validate") {
          await updateStatus(`✅ Validating syntax & zero-import...`);
        }
      }
    });

    let savedPath = "";
    if (parsed.save) {
      const resolvedDir = path.resolve(scrapeDir);
      await fs.mkdir(resolvedDir, { recursive: true });
      const targetPath = path.resolve(resolvedDir, res.fileName);
      if (path.dirname(targetPath) !== resolvedDir) {
        throw new Error(`Invalid output path: ${res.fileName}`);
      }
      await fs.writeFile(targetPath, res.code, "utf8");
      savedPath = `scrape/${res.fileName}`;
    }

    const caption = tone.pairs(
      [
        ["File", res.fileName],
        ["Target", res.recon.finalUrl],
        ["Features", parsed.requirements.slice(0, 120)],
        ["Exports", res.validation.exports.join(", ") || "default"],
        ["Size", `${res.validation.lines} lines · ${formatSize(res.validation.bytes)}`],
        ["Check", "node --check OK · 0 imports"],
        ["Model", `${res.provider} (${res.attempts}x · ${(res.elapsedMs / 1000).toFixed(1)}s)`],
        ...(savedPath ? [["Saved", savedPath]] : [])
      ],
      8
    );

    await frame.sendDoc(Buffer.from(res.code, "utf8"), {
      fileName: res.fileName,
      mimetype: "application/javascript",
      caption
    });
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || String(err));
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "intel.scraper",
  name: "Scraper",
  cmd: ["scraper", "genscrape", "mkscrape"],
  desc: "Sniff a site and generate a zero-import pure-fetch .js scraper file in WhatsApp",
  category: "ai",
  usage: "{p}scraper [--save] [--name slug] [--recon] <url> | <requirements>",
  guide: [
    ["{p}scraper <url> | <features>", "Sniff site, generate pure-fetch .js, validate, and send file"],
    ["{p}scraper --save <url> | <features>", "Also save generated file to scrape/<name>.js"],
    ["{p}scraper --recon <url>", "Inspect HTML hydration, routes, and API hints without AI"],
    ["{p}scraper list", "List existing scrapers inside scrape/"],
    ["{p}scraper get <name>", "Send an existing scrape/<name>.js file"]
  ],
  examples: [
    "{p}scraper https://xnxx.com | search by query, download 720p 1080p, stalk by username, search by kategori",
    "{p}scraper --save https://example.com | search, detail",
    "{p}scraper --recon https://xhamster.com",
    "{p}scraper get xhamster"
  ],
  tip: "For adult sites or large scrapers, set GEMINI_API_KEY or AI_API_KEY in .env to avoid gemini-web refusals."
};
yuzuken.policy = { ownerOnly: true, bypassPrefix: true, cooldownMs: 3000 };

export default yuzuken;
