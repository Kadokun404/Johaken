import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { toMp3 } from "#hashi/oto.js";
import { tone } from "#hyomen/hibiki.js";

let ytsMod = null;
async function loadYts() {
  if (!ytsMod) {
    const mod = await import("yt-search");
    ytsMod = mod.default;
  }
  return ytsMod;
}

const YT_ID_RE = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export function parseYoutubeId(input) {
  const s = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  return s.match(YT_ID_RE)?.[1] || null;
}

export async function scrapeYtAudio(videoId, title = "audio") {
  const cleanTitle = String(title || "audio").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 50);
  const targetUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const tryFlvto = async () => {
    const conv = await fetch("https://ht.flvto.online/converter", {
      method: "POST",
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/json",
        Origin: "https://ht.flvto.online",
        Referer: `https://ht.flvto.online/button?url=${encodeURIComponent(targetUrl)}&fileType=mp3`
      },
      body: JSON.stringify({ id: videoId, fileType: "mp3" }),
      signal: AbortSignal.timeout(12000)
    });
    if (!conv.ok) throw new Error(`flvto conv ${conv.status}`);
    const data = await conv.json();
    const link = data?.link || data?.downloadUrl;
    if (!link) throw new Error("flvto no link");
    const dl = await fetch(link, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25000) });
    if (!dl.ok) throw new Error(`flvto dl ${dl.status}`);
    const buf = Buffer.from(await dl.arrayBuffer());
    if (buf.length <= 50000) throw new Error("flvto empty");
    return { buf, download_url: link, title: data.title || title, source: "flvto" };
  };

  const tryYtMediaSave = async () => {
    const prep = await fetch("https://ytmediasave.com/api/prepare-download", {
      method: "POST",
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/json",
        Origin: "https://ytmediasave.com",
        Referer: "https://ytmediasave.com/id/youtube-video-downloader/"
      },
      body: JSON.stringify({
        videoId,
        quality: "128k",
        ext: "mp3",
        type: "audio",
        bytes: 0,
        size: "",
        title: cleanTitle
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (!prep.ok) throw new Error(`ytmediasave prep ${prep.status}`);
    const data = await prep.json();
    if (!data?.downloadUrl) throw new Error("ytmediasave no url");
    let directUrl = data.downloadUrl;
    if (directUrl.includes("url=")) {
      const u = new URL(directUrl.startsWith("http") ? directUrl : `https://ytmediasave.com${directUrl}`);
      directUrl = u.searchParams.get("url") || directUrl;
    } else if (!directUrl.startsWith("http")) {
      directUrl = `https://ytmediasave.com${directUrl}`;
    }
    const dlRes = await fetch(directUrl, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25000) });
    if (!dlRes.ok) throw new Error(`ytmediasave dl ${dlRes.status}`);
    let buf = Buffer.from(await dlRes.arrayBuffer());
    if (buf.length <= 50000) throw new Error("ytmediasave empty");
    if (buf.subarray(4, 12).toString("ascii").includes("ftypdash")) {
      try {
        buf = await toMp3(buf);
      } catch {
        // Keep raw buffer if ffmpeg conversion fails
      }
    }
    return { buf, download_url: directUrl, title, source: "ytmediasave" };
  };

  return await Promise.any([tryFlvto(), tryYtMediaSave()]);
}

function hasYtDlp() {
  return new Promise((resolve) => {
    const p = spawn("yt-dlp", ["--version"], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
  });
}

function spawnYtDlp(args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const proc = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    const err = [];
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error("yt-dlp timed out."));
    }, timeoutMs);

    proc.stderr.on("data", (c) => err.push(c));
    proc.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`yt-dlp failed: ${e.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        const tail = Buffer.concat(err).toString("utf8").trim().split("\n").slice(-2).join(" ");
        reject(new Error(tail || `yt-dlp exited ${code}`));
      }
    });
  });
}

async function runYtDlp(args, timeoutMs = 120_000) {
  try {
    await spawnYtDlp(["--js-runtimes", `node:${process.execPath}`, ...args], timeoutMs);
  } catch (err) {
    if (/no such option:.*--js-runtimes/i.test(String(err?.message || ""))) {
      await spawnYtDlp(args, timeoutMs);
      return;
    }
    throw err;
  }
}

export class YoutubeAdapter {
  #dir;
  #ttlMs;
  #maxVideoBytes;
  #cookiesFile;

  constructor({ cacheDir, config, cookiesFile = "" }) {
    this.#dir = path.join(cacheDir, "eizo");
    this.#ttlMs = config.media.cacheTtlMs;
    this.#maxVideoBytes = config.media.maxVideoBytes;
    this.#cookiesFile = cookiesFile || config?.media?.ytCookiesFile || "";
  }

  async #cookieArgs() {
    if (!this.#cookiesFile) return [];
    try {
      const stat = await fs.stat(this.#cookiesFile);
      return stat.isFile() && stat.size > 0 ? ["--cookies", this.#cookiesFile] : [];
    } catch {
      return [];
    }
  }

  async search(query, limit = 5) {
    const yts = await loadYts();
    const id = parseYoutubeId(query);
    if (id) {
      const info = await yts({ videoId: id });
      return [
        {
          id,
          title: info?.title || id,
          channel: info?.author?.name || "youtube",
          duration: info?.timestamp || tone.uptime(info?.seconds || 0),
          url: `https://www.youtube.com/watch?v=${id}`,
          thumbnail: info?.thumbnail || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
        }
      ];
    }

    const res = await yts(String(query || "").trim());
    return (res?.videos || []).slice(0, limit).map((v) => ({
      id: v.videoId,
      title: v.title,
      channel: v.author?.name || "youtube",
      duration: v.timestamp || tone.uptime(v.seconds || 0),
      url: v.url || `https://www.youtube.com/watch?v=${v.videoId}`,
      thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`
    }));
  }

  async #readCache(filePath) {
    try {
      const stat = await fs.stat(filePath);
      if (Date.now() - stat.mtimeMs > this.#ttlMs) {
        await fs.rm(filePath, { force: true }).catch(() => {});
        return null;
      }
      return await fs.readFile(filePath);
    } catch {
      return null;
    }
  }

  async audio(target, title = "audio") {
    const videoId = parseYoutubeId(target);
    const id = videoId || String(target || "").trim();
    const url = id.startsWith("http") ? id : `https://www.youtube.com/watch?v=${id}`;
    await fs.mkdir(this.#dir, { recursive: true });
    const file = path.join(this.#dir, `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.mp3`);

    const cached = await this.#readCache(file);
    if (cached) return { buffer: cached, mimetype: "audio/mpeg", cached: true };

    let scrapeErr = null;
    if (videoId) {
      try {
        const res = await scrapeYtAudio(videoId, title);
        await fs.writeFile(file, res.buf);
        return { buffer: res.buf, mimetype: "audio/mpeg", cached: false, source: res.source };
      } catch (err) {
        scrapeErr = err;
      }
    }

    if (!(await hasYtDlp())) {
      const extra = scrapeErr ? ` (converter failed: ${scrapeErr.message})` : "";
      throw new Error(`yt-dlp is not installed on this host${extra}.`);
    }

    try {
      await runYtDlp([
        ...(await this.#cookieArgs()),
        "-f",
        "bestaudio/best",
        "--no-playlist",
        "--extract-audio",
        "--audio-format",
        "mp3",
        "--audio-quality",
        "128K",
        "-o",
        file.replace(/\.mp3$/, ".%(ext)s"),
        url
      ]);
      return { buffer: await fs.readFile(file), mimetype: "audio/mpeg", cached: false, source: "yt-dlp" };
    } catch (ytErr) {
      if (scrapeErr) {
        throw new Error(`audio converter failed; yt-dlp fallback failed: ${ytErr.message}`);
      }
      throw ytErr;
    }
  }

  async video(target) {
    const id = parseYoutubeId(target) || String(target || "").trim();
    const url = id.startsWith("http") ? id : `https://www.youtube.com/watch?v=${id}`;
    await fs.mkdir(this.#dir, { recursive: true });
    const file = path.join(this.#dir, `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.mp4`);

    const cached = await this.#readCache(file);
    if (cached) return { buffer: cached, mimetype: "video/mp4", cached: true };

    if (!(await hasYtDlp())) {
      throw new Error("yt-dlp is not installed on this host.");
    }

    await runYtDlp([
      ...(await this.#cookieArgs()),
      "-f",
      "best[ext=mp4][filesize<64M]/best[ext=mp4]/best",
      "--no-playlist",
      "-o",
      file,
      url
    ]);

    const stat = await fs.stat(file);
    if (stat.size > this.#maxVideoBytes) {
      await fs.rm(file, { force: true }).catch(() => {});
      throw new Error(`video too large (${tone.bytes(stat.size)} > 64 MB).`);
    }
    return { buffer: await fs.readFile(file), mimetype: "video/mp4", cached: false };
  }
}
