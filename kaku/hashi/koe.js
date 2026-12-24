import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const TTS_ENDPOINT = "https://anytospeech.com/api/tools/famous-voice";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

export function cleanTextForTts(text) {
  return String(text || "")
    .replace(/[*_~`#|]/g, " ")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitTextIntoChunks(text, maxLen = 180, maxChunks = 6) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const sentences = clean
    .split(/(?<=[.!?,\n\r…~])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!sentences.length) return [clean.slice(0, maxLen)];

  const chunks = [];
  let current = "";
  for (const s of sentences) {
    if (!current) {
      current = s;
    } else if (current.length + 1 + s.length <= maxLen) {
      current += ` ${s}`;
    } else {
      chunks.push(current);
      if (s.length > maxLen) {
        let sub = "";
        for (const w of s.split(/\s+/)) {
          if (!sub) sub = w;
          else if (sub.length + 1 + w.length <= maxLen) sub += ` ${w}`;
          else {
            chunks.push(sub);
            sub = w;
          }
        }
        current = sub;
      } else {
        current = s;
      }
    }
    if (chunks.length >= maxChunks) break;
  }
  if (current.trim() && chunks.length < maxChunks) {
    chunks.push(current.trim());
  }
  return chunks.slice(0, maxChunks);
}

export async function fetchVoiceChunk(text, slug = "anime-girl-shy") {
  const safeSlug = String(slug || "anime-girl-shy").trim() || "anime-girl-shy";
  const res = await fetch(TTS_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": UA,
      Referer: `https://anytospeech.com/ai-voice-generator/${safeSlug}`,
      Origin: "https://anytospeech.com"
    },
    body: JSON.stringify({ slug: safeSlug, text }),
    signal: AbortSignal.timeout(20_000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`TTS HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`);
  }

  const data = await res.json();
  if (!data?.audioUrl) {
    throw new Error(data?.message || "TTS provider returned no audio URL.");
  }

  const audioUrl = data.audioUrl.startsWith("http")
    ? data.audioUrl
    : `https://anytospeech.com${data.audioUrl}`;
  const audioRes = await fetch(audioUrl, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(20_000)
  });
  if (!audioRes.ok) {
    throw new Error(`TTS download HTTP ${audioRes.status}.`);
  }
  return Buffer.from(await audioRes.arrayBuffer());
}

export async function mergeMp3ToOpusBuffer(mp3Buffers, cacheDir = path.join(os.tmpdir(), "yuzuken-koe")) {
  if (!Array.isArray(mp3Buffers) || mp3Buffers.length === 0) {
    throw new Error("No audio chunks to convert.");
  }

  await fs.mkdir(cacheDir, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(cacheDir, "vn-"));
  const outPath = path.join(workDir, "out.opus");

  try {
    if (mp3Buffers.length === 1) {
      await new Promise((resolve, reject) => {
        const proc = spawn("ffmpeg", [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          "pipe:0",
          "-af",
          "volume=1.2",
          "-vn",
          "-c:a",
          "libopus",
          "-b:a",
          "64k",
          "-ar",
          "48000",
          "-f",
          "ogg",
          outPath
        ]);
        proc.stdin.on("error", () => {});
        proc.on("error", reject);
        proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
        proc.stdin.end(mp3Buffers[0]);
      });
    } else {
      const listPath = path.join(workDir, "files.txt");
      const lines = [];
      for (let i = 0; i < mp3Buffers.length; i++) {
        const chunkPath = path.join(workDir, `chunk-${i}.mp3`);
        await fs.writeFile(chunkPath, mp3Buffers[i]);
        lines.push(`file '${chunkPath.replace(/'/g, "'\\''")}'`);
      }
      await fs.writeFile(listPath, lines.join("\n"), "utf8");

      await new Promise((resolve, reject) => {
        const proc = spawn("ffmpeg", [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          "-af",
          "volume=1.2",
          "-vn",
          "-c:a",
          "libopus",
          "-b:a",
          "64k",
          "-ar",
          "48000",
          "-f",
          "ogg",
          outPath
        ]);
        proc.on("error", reject);
        proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg concat exit ${code}`))));
      });
    }

    return await fs.readFile(outPath);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function synthesizeVoiceNote(
  text,
  { slug = "anime-girl-shy", cacheDir, fetcher = fetchVoiceChunk } = {}
) {
  const clean = cleanTextForTts(text);
  if (!clean) throw new Error("No speakable text found.");
  const chunks = splitTextIntoChunks(clean, 180, 6);
  if (!chunks.length) throw new Error("Unable to prepare voice note text.");

  const buffers = [];
  for (const chunk of chunks) {
    buffers.push(await fetcher(chunk, slug));
  }
  return mergeMp3ToOpusBuffer(buffers, cacheDir);
}
