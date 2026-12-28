import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ORIGIN,
  DEFAULT_HEADERS,
  clearSession,
  isPinterestUrl,
  parsePinterestUrl,
  resolvePinterestUrl,
  deriveMp4Candidates,
  resolveVideoMp4,
  getPin,
  downloadPin,
  search,
  searchPage,
  searchPins,
  searchVideos,
  searchBoards,
  searchUsers,
  searchSuggestions,
  getUserProfile,
  getUserPins,
  getUserBoards,
  stalkUser,
  getBoard,
  getBoardPins,
  getBoardSections,
  scrapePinterest
} from "../../scrape/pinterest.js";

export const MEDIA_HEADERS = {
  ...DEFAULT_HEADERS,
  Referer: `${ORIGIN}/`
};

export function findPinterestUrl(str) {
  if (!str) return null;
  const clean = String(str).replace(/^["'“”\s]+/, "");
  const matches = clean.match(/https?:\/\/[^\s"'<>]+/gi) || [];
  for (const candidate of matches) {
    const trimmed = candidate.replace(/[.,;:!?)\]"'”]+$/, "");
    if (trimmed && isPinterestUrl(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

export async function remuxHlsToMp4(url) {
  const tmp = path.join(os.tmpdir(), `yzk-pin-${randomUUID()}.mp4`);
  try {
    await new Promise((resolve, reject) => {
      execFile(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-i", url, "-c", "copy", "-movflags", "+faststart", "-fs", "24M", tmp],
        { timeout: 25_000 },
        (err) => (err ? reject(err) : resolve())
      );
    });
    const buffer = await fs.readFile(tmp);
    return buffer.length ? buffer : null;
  } catch {
    return null;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

export async function downloadPinterestMedia(url, { timeoutMs = 15_000 } = {}) {
  const target = String(url || "").trim();
  if (!target) return null;
  if (/\.m3u8(?:$|\?)/i.test(target)) return remuxHlsToMp4(target);
  const res = await fetch(target, {
    headers: MEDIA_HEADERS,
    signal: AbortSignal.timeout(timeoutMs)
  }).catch(() => null);
  if (!res?.ok) return null;
  const buffer = Buffer.from(await res.arrayBuffer());
  return buffer.length ? buffer : null;
}

export function formatCount(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return null;
  return Number(n).toLocaleString("en-US");
}

export {
  ORIGIN,
  DEFAULT_HEADERS,
  clearSession,
  isPinterestUrl,
  parsePinterestUrl,
  resolvePinterestUrl,
  deriveMp4Candidates,
  resolveVideoMp4,
  getPin,
  downloadPin,
  search,
  searchPage,
  searchPins,
  searchVideos,
  searchBoards,
  searchUsers,
  searchSuggestions,
  getUserProfile,
  getUserPins,
  getUserBoards,
  stalkUser,
  getBoard,
  getBoardPins,
  getBoardSections,
  scrapePinterest
};
