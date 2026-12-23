import fs from "node:fs/promises";
import path from "node:path";
import { isBuiltin } from "node:module";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const pkg = JSON.parse(await fs.readFile(path.join(rootDir, "package.json"), "utf8"));
const deps = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})]);
const aliases = pkg.imports || {};

const SCAN_DIRS = ["kaku", "waza"];
const IMPORT_RE =
  /(?:import|export)\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

async function walk(dir) {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return out;
    throw err;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full)));
    else if (e.isFile() && /\.(?:js|mjs|cjs)$/.test(e.name)) out.push(full);
  }
  return out;
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function resolveAlias(spec) {
  for (const [k, v] of Object.entries(aliases)) {
    const prefix = k.replace(/\*$/, "");
    const target = v.replace(/\*$/, "");
    if (spec.startsWith(prefix)) return path.resolve(rootDir, target + spec.slice(prefix.length));
  }
  return null;
}

function pkgName(spec) {
  return spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
}

const files = [path.join(rootDir, "hajime.js")];
for (const d of SCAN_DIRS) files.push(...(await walk(path.join(rootDir, d))));

const broken = [];
let count = 0;

for (const file of files) {
  const text = await fs.readFile(file, "utf8");
  const rel = path.relative(rootDir, file).replace(/\\/g, "/");
  IMPORT_RE.lastIndex = 0;
  let m;
  while ((m = IMPORT_RE.exec(text)) !== null) {
    const spec = m[1] || m[2];
    if (!spec || spec.includes("${")) continue;
    count++;

    if (spec.startsWith(".") || spec.startsWith("#")) {
      const target = spec.startsWith("#") ? resolveAlias(spec) : path.resolve(path.dirname(file), spec);
      if (!target) {
        broken.push(`${rel} -> ${spec} (unknown alias)`);
        continue;
      }
      const ok =
        (await exists(target)) || (await exists(`${target}.js`)) || (await exists(path.join(target, "index.js")));
      if (!ok) broken.push(`${rel} -> ${spec} (missing ${path.relative(rootDir, target)})`);
    } else if (!isBuiltin(spec)) {
      const name = pkgName(spec);
      if (!deps.has(name)) broken.push(`${rel} -> ${spec} (missing dependency '${name}')`);
    }
  }
}

if (broken.length) {
  console.error(`broken imports (${broken.length}):`);
  for (const b of broken) console.error(`  - ${b}`);
  process.exit(1);
}

console.log(`ok · ${files.length} files · ${count} imports verified · 0 broken`);
