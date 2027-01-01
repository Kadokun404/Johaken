import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isGeminiWebRefusal } from "#hashi/chie.js";

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEFAULT_HEADERS = {
  "User-Agent": DEFAULT_UA,
  "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
};

const MAX_HTML_BYTES = 512 * 1024;
const MAX_SCRIPT_BYTES = 12 * 1024;
const URL_RE = /https?:\/\/[^\s|"'<>]+/i;
const BARE_DOMAIN_RE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s|]*)?$/i;

const MULTI_TLDS = new Set([
  "co.id", "or.id", "ac.id", "go.id", "web.id", "my.id", "biz.id", "net.id",
  "co.uk", "org.uk", "ac.uk", "co.jp", "ne.jp", "com.au", "com.sg", "com.my", "com.br"
]);

function execFileAsync(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || stdout || err.message || "").trim();
        const wrapped = new Error(msg || err.message);
        wrapped.cause = err;
        reject(wrapped);
      } else {
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      }
    });
  });
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB"];
  let val = n / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[i]}`;
}

export function slugifyHost(rawUrl, customName = "") {
  if (customName) {
    const cleaned = String(customName)
      .trim()
      .toLowerCase()
      .replace(/\.js$/i, "")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (cleaned) return cleaned.slice(0, 48);
  }
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^(?:www|m)\./, "");
    const parts = host.split(".").filter(Boolean);
    if (parts.length >= 3 && MULTI_TLDS.has(parts.slice(-2).join("."))) {
      parts.splice(-2);
    } else if (parts.length >= 2) {
      parts.pop();
    }
    const base = parts.join("-").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return (base || "scraper").slice(0, 48);
  } catch {
    return "scraper";
  }
}

export function parseScraperInput(rawText, quotedText = "") {
  let text = String(rawText || "").trim();
  let save = false;
  let reconOnly = false;
  let customName = "";

  // Extract flags before splitting on |
  const extractFlag = (re, cb) => {
    text = text.replace(re, (...m) => {
      cb(...m);
      return " ";
    });
  };
  extractFlag(/(?:^|\s)--save(?=\s|$)/gi, () => {
    save = true;
  });
  extractFlag(/(?:^|\s)(?:--recon|--raw)(?=\s|$)/gi, () => {
    reconOnly = true;
  });
  extractFlag(/(?:^|\s)(?:--name|-n)\s+([a-zA-Z0-9._-]+)/gi, (_, name) => {
    customName = name;
  });

  text = text.replace(/\s+/g, " ").trim();
  const pipeIdx = text.indexOf("|");
  const left = pipeIdx >= 0 ? text.slice(0, pipeIdx).trim() : text;
  const right = pipeIdx >= 0 ? text.slice(pipeIdx + 1).trim() : "";

  let url = "";
  const urlMatch = left.match(URL_RE);
  if (urlMatch) {
    url = urlMatch[0];
  } else if (BARE_DOMAIN_RE.test(left.split(/\s+/)[0] || "")) {
    url = `https://${left.split(/\s+/)[0]}`;
  } else if (quotedText) {
    const qMatch = String(quotedText).match(URL_RE);
    if (qMatch) url = qMatch[0];
  }

  let requirements = right;
  if (!requirements && pipeIdx < 0 && url && left !== url) {
    requirements = left.replace(url, "").trim();
  }
  if (!requirements) {
    requirements = "search, list items, and get item details";
  }

  const slug = url ? slugifyHost(url, customName) : slugifyHost("", customName);
  return { url, requirements, slug, save, reconOnly };
}

export function isPrivateIp(ip) {
  let clean = String(ip || "").trim().toLowerCase();
  if (!clean) return true;
  if (clean.startsWith("[") && clean.endsWith("]")) clean = clean.slice(1, -1);

  if (clean.startsWith("::ffff:")) {
    const v4 = clean.slice(7);
    if (net.isIPv4(v4)) return isPrivateIp(v4);
  }

  const family = net.isIP(clean);
  if (family === 4) {
    const parts = clean.split(".").map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  if (family === 6) {
    if (clean === "::" || clean === "::1" || clean === "0:0:0:0:0:0:0:1") return true;
    if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(clean)) return true;
    if (/^ff/i.test(clean)) return true;
    return false;
  }

  return false;
}

export async function assertSafePublicUrl(rawUrl, { checkDns = true } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error(`Blocked private/local host: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error(`Blocked private IP: ${host}`);
    return parsed.toString();
  }

  if (checkDns) {
    let records = [];
    try {
      records = await dns.lookup(host, { all: true });
    } catch (err) {
      throw new Error(`DNS lookup failed for ${host}: ${err.message}`);
    }
    if (!records.length) {
      throw new Error(`No DNS records found for ${host}`);
    }
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        throw new Error(`Blocked host resolving to private IP (${host} -> ${rec.address})`);
      }
    }
  }

  return parsed.toString();
}

export function detectProtection(res, html = "") {
  const status = Number(res?.status || 0);
  const cfMit = String(res?.headers?.get?.("cf-mitigated") || "").toLowerCase();
  const sample = String(html || "").slice(0, 6000);

  if (cfMit === "challenge") {
    return { blocked: true, reason: "Cloudflare challenge (cf-mitigated)" };
  }
  if (
    (status === 403 || status === 503) &&
    /Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare|cf-turnstile|challenges\.cloudflare\.com/i.test(
      sample
    )
  ) {
    return { blocked: true, reason: `Cloudflare challenge (HTTP ${status})` };
  }
  if (
    (status === 403 || status === 429 || status === 503) &&
    /\b(?:h-captcha|hcaptcha\.com|g-recaptcha|altcha|verify you are human)\b/i.test(sample)
  ) {
    return { blocked: true, reason: `CAPTCHA / bot check (HTTP ${status})` };
  }
  return { blocked: false, reason: "" };
}

async function readTextCapped(res, maxBytes = MAX_HTML_BYTES) {
  if (!res.body || typeof res.body.getReader !== "function") {
    const t = await res.text();
    return t.slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      const remaining = maxBytes - total;
      if (chunk.length > remaining) {
        parts.push(chunk.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      parts.push(chunk);
      total += chunk.length;
    }
  } finally {
    // Reader completed or cancelled above.
  }
  return Buffer.concat(parts, total).toString("utf8");
}

function decodeBasicHtml(s) {
  return String(s || "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function safeJsonPreview(raw, maxLen = 1200) {
  const s = String(raw || "").trim();
  try {
    const obj = JSON.parse(s);
    const keys =
      obj && typeof obj === "object" && !Array.isArray(obj) ? Object.keys(obj).slice(0, 20) : [];
    const serialized = JSON.stringify(obj);
    return {
      keys,
      sample: serialized.length > maxLen ? `${serialized.slice(0, maxLen)}...` : serialized
    };
  } catch {
    return {
      keys: [],
      sample: s.length > maxLen ? `${s.slice(0, maxLen)}...` : s
    };
  }
}

function extractBalancedBrace(str, startIdx, maxScan = 160_000) {
  if (str[startIdx] !== "{" && str[startIdx] !== "[") return null;
  const open = str[startIdx];
  const stack = [open === "{" ? "}" : "]"];
  let inStr = false;
  let quote = '"';
  let esc = false;
  const limit = Math.min(str.length, startIdx + maxScan);
  for (let i = startIdx + 1; i < limit; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === "{") {
      stack.push("}");
    } else if (ch === "[") {
      stack.push("]");
    } else if (ch === "}" || ch === "]") {
      if (stack[stack.length - 1] !== ch) return null;
      stack.pop();
      if (!stack.length) return str.slice(startIdx, i + 1);
    }
  }
  return null;
}

function cleanDomSnippet(html, maxLen = 800) {
  const cleaned = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}...` : cleaned;
}

export function analyzeHtml(html, baseUrl) {
  const src = String(html || "");
  let origin = "";
  let hostname = "";
  try {
    const u = new URL(baseUrl);
    origin = u.origin;
    hostname = u.hostname.toLowerCase();
  } catch {
    origin = "";
  }

  const title = decodeBasicHtml(src.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  const description = decodeBasicHtml(
    src.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ||
      src.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1] ||
      ""
  );
  const canonical = decodeBasicHtml(
    src.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']*)["']/i)?.[1] || ""
  );

  // Hydration blobs
  const hydration = [];
  const nextData = src.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextData) hydration.push({ name: "__NEXT_DATA__", ...safeJsonPreview(nextData[1]) });

  const nuxtData = src.match(/<script[^>]+id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nuxtData) hydration.push({ name: "__NUXT_DATA__", ...safeJsonPreview(nuxtData[1]) });

  for (const varName of [
    "window.initials",
    "window.__INITIAL_STATE__",
    "window.__INITIAL_PROPS__",
    "window.__APOLLO_STATE__",
    "window.__NUXT__",
    "var ytInitialData"
  ]) {
    const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp(`${escaped}\\s*=\\s*([{\\[])`);
    const m = re.exec(src);
    if (m) {
      const start = m.index + m[0].length - 1;
      const jsonStr = extractBalancedBrace(src, start);
      if (jsonStr) hydration.push({ name: varName, ...safeJsonPreview(jsonStr) });
    }
  }

  const ldBlocks = [...src.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].slice(0, 3);
  for (const m of ldBlocks) {
    hydration.push({ name: "ld+json", ...safeJsonPreview(m[1], 700) });
  }

  const afKeys = [...new Set([...src.matchAll(/AF_initDataCallback\(\{\s*key\s*:\s*["']([^"']+)["']/gi)].map((m) => m[1]))].slice(0, 12);
  if (afKeys.length) {
    hydration.push({ name: "AF_initDataCallback", keys: afKeys, sample: afKeys.join(", ") });
  }

  // Forms
  const forms = [];
  for (const fm of [...src.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].slice(0, 5)) {
    const attrs = fm[1];
    const body = fm[2];
    const actionRaw = attrs.match(/action=["']([^"']*)["']/i)?.[1] || "";
    const method = (attrs.match(/method=["']([^"']*)["']/i)?.[1] || "GET").toUpperCase();
    let action = actionRaw;
    if (actionRaw && baseUrl) {
      try {
        action = new URL(decodeBasicHtml(actionRaw), baseUrl).toString();
      } catch {
        action = actionRaw;
      }
    }
    const inputs = [...new Set([...body.matchAll(/<input\b[^>]*name=["']([^"']+)["']/gi)].map((m) => m[1]))].slice(0, 8);
    forms.push({ action, method, inputs });
  }

  // Categorized internal links
  const links = { search: [], categories: [], profiles: [], items: [] };
  const seenLink = new Set();
  const pushLink = (bucket, absUrl) => {
    if (links[bucket].length >= 6 || seenLink.has(absUrl)) return;
    seenLink.add(absUrl);
    links[bucket].push(absUrl);
  };

  for (const am of src.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
    const rawHref = decodeBasicHtml(am[1]);
    if (!rawHref || /^(?:javascript:|mailto:|tel:|data:)/i.test(rawHref)) continue;
    let abs;
    try {
      abs = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }
    if (hostname && abs.hostname.toLowerCase() !== hostname) continue;
    const p = abs.pathname.toLowerCase();
    const s = abs.toString();
    if (/(?:\/search|\/find|[?&](?:q|query|k|s)=)/i.test(p + abs.search)) {
      pushLink("search", s);
    } else if (/^\/(?:categor(?:y|ies)|tags?|genres?|topics?|channels?)\/[^/]+/i.test(p)) {
      pushLink("categories", s);
    } else if (/^\/(?:users?|profiles?|creators?|models?|pornstars?|artists?|authors?|@[^/]+)\/?[^/]*/i.test(p)) {
      pushLink("profiles", s);
    } else if (/^\/(?:videos?|movies?|watch|v|post|posts|article|pin|photo|photos\/gallery|app|download|s|track|album)\/[^/]+/i.test(p)) {
      pushLink("items", s);
    }
    if (
      links.search.length >= 6 &&
      links.categories.length >= 6 &&
      links.profiles.length >= 6 &&
      links.items.length >= 6
    ) {
      break;
    }
  }

  // Inline API hints
  const apiHintSet = new Set();
  for (const sm of src.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const body = sm[1];
    if (!body || body.length < 10) continue;
    const hints = body.match(
      /(?:https?:\/\/[^\s"'<>\\)]+|\/(?:api|v\d+|graphql|ajax|search)[^\s"'<>\\)]*|html5player\.[a-zA-Z0-9_]+|fetch\(\s*["'][^"']+["'])/gi
    );
    if (!hints) continue;
    for (const h of hints) {
      if (/(?:gstatic|googleapis|googletagmanager|google-analytics|doubleclick|facebook|twitter|w3\.org|schema\.org|\.css|\.png|\.jpg|\.webp|\.svg|\.woff)/i.test(h)) {
        continue;
      }
      if (/(?:\/api\/|\/v\d+\/|graphql|\.json|\.m3u8|\.mp4|html5player\.|fetch\(|\/ajax\/)/i.test(h)) {
        apiHintSet.add(h.slice(0, 140));
        if (apiHintSet.size >= 15) break;
      }
    }
    if (apiHintSet.size >= 15) break;
  }

  // External same-origin scripts (non-analytics/ads)
  const externalScripts = [];
  const seenScript = new Set();
  for (const sm of src.matchAll(/<script\b[^>]*src=["']([^"']+)["']/gi)) {
    const rawSrc = decodeBasicHtml(sm[1]);
    if (/(?:gtag|analytics|adsbygoogle|pixel|doubleclick|recaptcha|cloudflare)/i.test(rawSrc)) continue;
    try {
      const abs = new URL(rawSrc, baseUrl);
      if (origin && abs.origin !== origin) continue;
      const s = abs.toString();
      if (!seenScript.has(s)) {
        seenScript.add(s);
        externalScripts.push(s);
        if (externalScripts.length >= 8) break;
      }
    } catch {
      // Ignore malformed src
    }
  }

  // Clean DOM samples
  const domSamples = [];
  const mainMatch = src.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const articleMatch = src.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (mainMatch) domSamples.push({ label: "main", html: cleanDomSnippet(mainMatch[1], 900) });
  if (articleMatch) domSamples.push({ label: "article", html: cleanDomSnippet(articleMatch[1], 700) });
  if (!domSamples.length) {
    const bodyMatch = src.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    domSamples.push({ label: "body", html: cleanDomSnippet(bodyMatch ? bodyMatch[1] : src, 1400) });
  }

  return {
    title,
    description,
    canonical,
    htmlLength: src.length,
    hydration,
    forms,
    links,
    apiHints: [...apiHintSet],
    externalScripts,
    domSamples
  };
}

export async function probeTargetSite(
  targetUrl,
  requirements = "",
  { timeoutMs = 15_000, checkDns = true } = {}
) {
  const safeUrl = await assertSafePublicUrl(targetUrl, { checkDns });
  const res = await fetch(safeUrl, {
    headers: DEFAULT_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs)
  });
  const finalUrl = res.url || safeUrl;
  const hostname = new URL(finalUrl).hostname;
  const html = await readTextCapped(res, MAX_HTML_BYTES);
  const prot = detectProtection(res, html);

  if (prot.blocked) {
    return {
      targetUrl: safeUrl,
      finalUrl,
      hostname,
      status: res.status,
      blocked: true,
      blockReason: prot.reason,
      main: null,
      subProbes: [],
      spaScript: null
    };
  }

  const main = analyzeHtml(html, finalUrl);
  const reqText = String(requirements || "").toLowerCase();

  // Select up to 3 intent-driven sub-probes
  const probeTargets = [];
  const addedUrls = new Set([finalUrl]);
  const addProbe = (label, candidateUrl) => {
    if (!candidateUrl || probeTargets.length >= 3 || addedUrls.has(candidateUrl)) return;
    addedUrls.add(candidateUrl);
    probeTargets.push({ label, url: candidateUrl });
  };

  const origin = new URL(finalUrl).origin;
  if (/search|cari|query/.test(reqText)) {
    if (main.links.search[0]) {
      addProbe("search", main.links.search[0]);
    } else if (main.forms[0]?.action && main.forms[0]?.method === "GET") {
      const f = main.forms[0];
      try {
        const u = new URL(f.action);
        const param = f.inputs[0] || "q";
        u.searchParams.set(param, "test");
        addProbe("search", u.toString());
      } catch {
        // Skip invalid form action
      }
    } else {
      addProbe("search", `${origin}/search?q=test`);
    }
  }
  if (/kategor|categor|tag|genre/.test(reqText) && main.links.categories[0]) {
    addProbe("category", main.links.categories[0]);
  }
  if (/download|dl|video|mp4|mp3|720p|1080p|detail|media|music|lagu/.test(reqText) && main.links.items[0]) {
    addProbe("detail", main.links.items[0]);
  }
  if (/stalk|user|profile|channel|creator|board/.test(reqText) && main.links.profiles[0]) {
    addProbe("profile", main.links.profiles[0]);
  }

  const subProbes = await Promise.all(
    probeTargets.map(async (target) => {
      try {
        const safeSub = await assertSafePublicUrl(target.url, { checkDns });
        const sr = await fetch(safeSub, {
          headers: { ...DEFAULT_HEADERS, Referer: finalUrl },
          redirect: "follow",
          signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000))
        });
        const sHtml = await readTextCapped(sr, MAX_HTML_BYTES);
        const sProt = detectProtection(sr, sHtml);
        if (sProt.blocked) {
          return { label: target.label, url: safeSub, status: sr.status, blocked: true, blockReason: sProt.reason };
        }
        const info = analyzeHtml(sHtml, sr.url || safeSub);
        return {
          label: target.label,
          url: sr.url || safeSub,
          status: sr.status,
          blocked: false,
          title: info.title,
          hydration: info.hydration.slice(0, 3),
          apiHints: info.apiHints.slice(0, 8),
          domSample: info.domSamples[0]?.html?.slice(0, 700) || ""
        };
      } catch (err) {
        return { label: target.label, url: target.url, status: 0, error: err.message };
      }
    })
  );

  // Small SPA HTML fallback: inspect 1 same-origin app script to reveal API endpoints
  let spaScript = null;
  if (main.htmlLength < 18_000 && main.externalScripts.length > 0) {
    const scriptUrl = main.externalScripts[0];
    try {
      const safeScript = await assertSafePublicUrl(scriptUrl, { checkDns });
      const jr = await fetch(safeScript, {
        headers: { ...DEFAULT_HEADERS, Referer: finalUrl },
        signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000))
      });
      if (jr.ok) {
        const content = await readTextCapped(jr, MAX_SCRIPT_BYTES);
        spaScript = { url: safeScript, sample: content };
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    targetUrl: safeUrl,
    finalUrl,
    hostname,
    status: res.status,
    blocked: false,
    blockReason: "",
    main,
    subProbes,
    spaScript
  };
}

export function formatReconSummary(recon) {
  if (!recon) return "No recon data.";
  if (recon.blocked) {
    return [
      `Target: ${recon.finalUrl || recon.targetUrl}`,
      `Status: HTTP ${recon.status} (BLOCKED)`,
      `Reason: ${recon.blockReason}`
    ].join("\n");
  }
  const m = recon.main || {};
  const lines = [
    `Target: ${recon.finalUrl}`,
    `Status: HTTP ${recon.status} · HTML ${(m.htmlLength || 0).toLocaleString("en-US")} chars`,
    ...(m.title ? [`Title: ${m.title}`] : []),
    `Hydration: ${(m.hydration || []).map((h) => h.name).join(", ") || "none"}`,
    `Forms: ${(m.forms || []).length}`,
    `Routes: search=${m.links?.search?.length || 0}, cat=${m.links?.categories?.length || 0}, profile=${m.links?.profiles?.length || 0}, item=${m.links?.items?.length || 0}`,
    `API hints: ${(m.apiHints || []).slice(0, 6).join(" | ") || "none"}`,
    ...(recon.spaScript ? [`SPA script: ${recon.spaScript.url}`] : []),
    ...(recon.subProbes || []).map(
      (p) =>
        `Sub-probe [${p.label}]: ${p.blocked ? `BLOCKED (${p.blockReason})` : p.error ? `ERR (${p.error})` : `HTTP ${p.status} · ${p.url}`}`
    )
  ];
  return lines.join("\n");
}

function buildCompactDossier(recon, requirements) {
  const payload = {
    url: recon.finalUrl,
    hostname: recon.hostname,
    requirements,
    main: recon.main
      ? {
          title: recon.main.title,
          description: recon.main.description,
          hydration: recon.main.hydration,
          forms: recon.main.forms,
          links: recon.main.links,
          apiHints: recon.main.apiHints,
          domSamples: recon.main.domSamples
        }
      : null,
    subProbes: recon.subProbes,
    spaScript: recon.spaScript
  };
  const json = JSON.stringify(payload, null, 2);
  return json.length > 16_000 ? `${json.slice(0, 16_000)}\n... [truncated]` : json;
}

const SCRAPER_SYSTEM_PROMPT = [
  "You are a senior Node.js reverse-engineering assistant.",
  "Generate ONE complete, standalone, pure-fetch ESM JavaScript scraper file.",
  "STRICT RULES:",
  "- ZERO imports and ZERO require() calls. Do NOT use import, dynamic import(), require(), fs, child_process, eval, new Function, or process.env.",
  "- Use only Node.js 18+ built-in globals: fetch, URL, URLSearchParams, AbortSignal, Buffer, atob, btoa, setTimeout, console, process.argv, process.exit.",
  "- Export clean async named functions for every requested feature AND export default callable or object.",
  "- Include a zero-import CLI block at the bottom using import.meta.url comparison against process.argv[1].",
  "- Return ONLY one fenced ```js code block with no extra prose before or after.",
  "- Base all endpoints, hydration keys, regexes, and selectors strictly on the live recon JSON provided."
].join("\n");

export function extractJsCode(rawReply) {
  const text = String(rawReply || "").trim();
  if (!text) return "";

  const blocks = [...text.matchAll(/```(?:js|javascript|mjs|cjs)?\s*\r?\n([\s\S]*?)```/gi)];
  if (blocks.length > 0) {
    blocks.sort((a, b) => b[1].length - a[1].length);
    return blocks[0][1].trim();
  }

  if (/^(?:\/\/|\/\*|const |let |var |function |async function |export )/i.test(text)) {
    return text;
  }
  return "";
}

function extractExportNames(code) {
  const names = new Set();
  for (const m of code.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1]);
  }
  for (const m of code.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1]);
  }
  for (const m of code.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(",")) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const asMatch = cleaned.match(/\bas\s+([A-Za-z_$][\w$]*)$/);
      names.add(asMatch ? asMatch[1] : cleaned);
    }
  }
  if (/export\s+default\b/.test(code)) names.add("default");
  return [...names];
}

export async function validateScraperCode(code) {
  const src = String(code || "");
  const errors = [];

  if (src.trim().length < 150) {
    errors.push("Generated code is empty or too short (< 150 chars).");
  }
  if (!/\bexport\b/.test(src)) {
    errors.push("Missing ESM export statement.");
  }

  // Zero-import rule
  if (/^\s*import\b/m.test(src)) errors.push("Contains forbidden `import` statement (must be zero-import).");
  if (/\bimport\s*\(/.test(src)) errors.push("Contains forbidden dynamic `import()` call.");
  if (/\brequire\s*\(/.test(src)) errors.push("Contains forbidden `require()` call.");

  // Safety bans
  if (/\bchild_process\b/.test(src)) errors.push("Contains forbidden `child_process` reference.");
  if (/\bexecSync\b|\bexecFile\b|\bspawn\s*\(/.test(src)) errors.push("Contains forbidden process execution call.");
  if (/\bprocess\.env\b/.test(src)) errors.push("Contains forbidden `process.env` access.");
  if (/\beval\s*\(/.test(src)) errors.push("Contains forbidden `eval()` call.");
  if (/\bnew\s+Function\s*\(/.test(src)) errors.push("Contains forbidden `new Function()` call.");
  if (/\bfs\.(?:write|rm|unlink|mkdir|read)/.test(src)) errors.push("Contains forbidden filesystem call.");

  // Parse-only syntax check with Node.js (never executes generated code)
  if (src.trim().length > 0) {
    const tmpFile = path.join(os.tmpdir(), `yzk-check-${randomUUID()}.mjs`);
    try {
      await fs.writeFile(tmpFile, src, "utf8");
      await execFileAsync(process.execPath, ["--check", tmpFile], { timeout: 10_000 });
    } catch (err) {
      errors.push(`Syntax check failed: ${err.message.replaceAll(tmpFile, "scraper.js")}`);
    } finally {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    exports: extractExportNames(src),
    lines: src ? src.split(/\r?\n/).length : 0,
    bytes: Buffer.byteLength(src, "utf8")
  };
}

export async function generateScraper({
  url,
  requirements,
  llm,
  slug,
  maxRepairs = 2,
  checkDns = true,
  timeoutMs = 60_000,
  onStage = null
}) {
  if (!llm || typeof llm.complete !== "function") {
    throw new Error("LLM adapter is unavailable.");
  }
  const started = Date.now();
  const safeSlug = slug || slugifyHost(url);

  if (onStage) await onStage("sniff");
  const recon = await probeTargetSite(url, requirements, { checkDns });
  if (recon.blocked) {
    throw new Error(
      `Target dilindungi ${recon.blockReason} — tidak bisa di-scrape pure fetch tanpa bypass anti-bot.`
    );
  }

  const dossier = buildCompactDossier(recon, requirements);
  let lastCode = "";
  let lastValidation = null;
  let provider = llm.provider || "unknown";
  let attempts = 0;

  for (let i = 0; i <= maxRepairs; i++) {
    attempts = i + 1;
    if (onStage) await onStage(i === 0 ? "generate" : "repair", { attempt: attempts, errors: lastValidation?.errors || [] });

    const prompt =
      i === 0
        ? [
            `Build a pure-fetch zero-import ESM scraper for: ${recon.finalUrl}`,
            `Requested features: ${requirements}`,
            "",
            "Live site recon JSON:",
            dossier
          ].join("\n")
        : [
            `Fix the following validation errors in your generated scraper for ${recon.finalUrl}.`,
            `Requested features: ${requirements}`,
            "Validation errors:",
            ...lastValidation.errors.map((e) => `- ${e}`),
            "",
            "Previous code:",
            "```js",
            lastCode.slice(0, 18_000),
            "```",
            "",
            "Return ONLY the fixed complete ```js file with ZERO imports/require."
          ].join("\n");

    const res = await llm.complete(prompt, {
      systemPrompt: SCRAPER_SYSTEM_PROMPT,
      timeoutMs
    });
    provider = res?.provider || provider;
    const reply = String(res?.reply || "");

    if (isGeminiWebRefusal(reply)) {
      const hint =
        provider === "gemini-web"
          ? " Pasang GEMINI_API_KEY atau AI_API_KEY di .env biar lebih stabil."
          : "";
      throw new Error(`LLM (${provider}) menolak permintaan.${hint}`);
    }

    lastCode = extractJsCode(reply);
    if (onStage) await onStage("validate", { attempt: attempts });
    lastValidation = await validateScraperCode(lastCode);

    if (lastValidation.ok) {
      return {
        slug: safeSlug,
        fileName: `${safeSlug}.js`,
        code: lastCode,
        validation: lastValidation,
        recon,
        provider,
        attempts,
        elapsedMs: Date.now() - started
      };
    }
  }

  throw new Error(
    `Scraper gagal lolos validasi setelah ${attempts}x percobaan:\n- ${lastValidation?.errors?.join("\n- ") || "Unknown error"}`
  );
}

export async function listLocalScrapers(scrapeDir) {
  let entries;
  try {
    entries = await fs.readdir(scrapeDir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
  const files = entries.filter((e) => e.isFile() && e.name.endsWith(".js")).sort((a, b) => a.name.localeCompare(b.name));
  const out = [];
  for (const e of files) {
    const stat = await fs.stat(path.join(scrapeDir, e.name));
    out.push({
      name: e.name.replace(/\.js$/i, ""),
      fileName: e.name,
      bytes: stat.size,
      size: formatBytes(stat.size)
    });
  }
  return out;
}

export async function readLocalScraper(scrapeDir, rawName) {
  const clean = String(rawName || "").trim();
  if (!clean || clean.includes("/") || clean.includes("\\") || clean.includes("..")) {
    throw new Error(`Invalid scraper name: ${rawName}`);
  }
  const fileName = clean.endsWith(".js") ? clean : `${clean}.js`;
  const resolvedDir = path.resolve(scrapeDir);
  const fullPath = path.resolve(resolvedDir, fileName);
  if (path.dirname(fullPath) !== resolvedDir) {
    throw new Error(`Invalid scraper path: ${rawName}`);
  }
  const buffer = await fs.readFile(fullPath);
  return {
    name: fileName.replace(/\.js$/i, ""),
    fileName,
    bytes: buffer.length,
    size: formatBytes(buffer.length),
    buffer
  };
}
