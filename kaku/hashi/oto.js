import { spawn } from "node:child_process";
import fs from "node:fs/promises";

function ffmpegRun(input, extraArgs) {
  return new Promise((resolve, reject) => {
    const isFile = typeof input === "string";
    const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", isFile ? input : "pipe:0", ...extraArgs, "pipe:1"];
    const proc = spawn("ffmpeg", args);
    const out = [];
    const err = [];
    proc.stdout.on("data", (c) => out.push(c));
    proc.stderr.on("data", (c) => err.push(c));
    proc.stdin.on("error", () => {});
    proc.on("error", (e) => reject(new Error(`ffmpeg unavailable: ${e.message}`)));
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(Buffer.concat(err).toString("utf8").trim() || `ffmpeg exited ${code}`));
    });
    if (!isFile) proc.stdin.end(input);
  });
}

export function waveform(size = 64) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) {
    buf[i] = Math.min(100, Math.floor(18 + Math.abs(Math.sin(i / 4.2)) * 62 + ((i * 7) % 11)));
  }
  return buf;
}

export function toOpus(input) {
  return ffmpegRun(input, [
    "-vn",
    "-c:a",
    "libopus",
    "-b:a",
    "64k",
    "-ar",
    "48000",
    "-ac",
    "1",
    "-application",
    "voip",
    "-f",
    "ogg"
  ]);
}

export function toMp3(input) {
  return ffmpegRun(input, ["-vn", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3"]);
}

export async function voicePayload(input, seconds = 0) {
  try {
    const audio = await toOpus(input);
    const payload = { audio, mimetype: "audio/ogg; codecs=opus", ptt: true, waveform: waveform() };
    if (seconds > 0) payload.seconds = Math.round(seconds);
    return payload;
  } catch {
    let audio;
    if (Buffer.isBuffer(input)) audio = input;
    else if (/^https?:\/\//i.test(String(input))) {
      const res = await fetch(input);
      if (!res.ok) throw new Error(`audio fetch failed (http ${res.status})`);
      audio = Buffer.from(await res.arrayBuffer());
    } else {
      audio = await fs.readFile(input);
    }
    return { audio, mimetype: "audio/mpeg", ptt: false };
  }
}
