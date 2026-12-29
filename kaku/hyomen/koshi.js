// Pure-JS ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1-15)

const VERSION_SPECS = [
  null,
  { ec: 7, groups: [[1, 19]], align: [] },
  { ec: 10, groups: [[1, 34]], align: [6, 18] },
  { ec: 15, groups: [[1, 55]], align: [6, 22] },
  { ec: 20, groups: [[1, 80]], align: [6, 26] },
  { ec: 26, groups: [[1, 108]], align: [6, 30] },
  { ec: 18, groups: [[2, 68]], align: [6, 34] },
  { ec: 20, groups: [[2, 78]], align: [6, 22, 38] },
  { ec: 24, groups: [[2, 97]], align: [6, 24, 42] },
  { ec: 30, groups: [[2, 116]], align: [6, 26, 46] },
  { ec: 18, groups: [[2, 68], [2, 69]], align: [6, 28, 50] },
  { ec: 20, groups: [[4, 81]], align: [6, 30, 54] },
  { ec: 24, groups: [[2, 92], [2, 93]], align: [6, 32, 58] },
  { ec: 26, groups: [[4, 107]], align: [6, 34, 62] },
  { ec: 30, groups: [[3, 115], [1, 116]], align: [6, 26, 46, 66] },
  { ec: 22, groups: [[5, 87], [1, 88]], align: [6, 26, 48, 70] }
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function totalDataCodewords(spec) {
  let total = 0;
  for (const [count, size] of spec.groups) total += count * size;
  return total;
}

function pickVersion(byteLength) {
  for (let v = 1; v < VERSION_SPECS.length; v++) {
    const capBits = totalDataCodewords(VERSION_SPECS[v]) * 8;
    const lenBits = v <= 9 ? 8 : 16;
    if (4 + lenBits + byteLength * 8 <= capBits) return v;
  }
  throw new Error(`QR payload too large (${byteLength} bytes; max 520 bytes for ECC-L V15).`);
}

function buildCodewords(bytes, version) {
  const spec = VERSION_SPECS[version];
  const dataCap = totalDataCodewords(spec);
  const lenBits = version <= 9 ? 8 : 16;
  const bits = [];

  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, lenBits);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const maxBits = dataCap * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(dataCap);
  let pos = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data[pos++] = b;
  }
  let padToggle = 0;
  while (pos < dataCap) {
    data[pos++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  let maxBlockLen = 0;
  for (const [count, size] of spec.groups) {
    if (size > maxBlockLen) maxBlockLen = size;
    for (let b = 0; b < count; b++) {
      const slice = data.subarray(offset, offset + size);
      offset += size;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ec));
    }
  }

  const out = [];
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return Uint8Array.from(out);
}

function createMatrix(version) {
  const size = 17 + 4 * version;
  const modules = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);

  const set = (r, c, dark, fn = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    const idx = r * size + c;
    modules[idx] = dark ? 1 : 0;
    if (fn) isFunc[idx] = 1;
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark =
          inOuter &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(rr, cc, dark, true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    set(6, i, dark, true);
    set(i, 6, dark, true);
  }

  // Alignment patterns
  const align = VERSION_SPECS[version].align;
  for (const r of align) {
    for (const c of align) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          set(r + dr, c + dc, dist === 2 || dist === 0, true);
        }
      }
    }
  }

  // Dark module
  set(4 * version + 9, 8, true, true);

  // Reserve format info areas
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunc[8 * size + i] = 1;
      isFunc[i * size + 8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) isFunc[8 * size + (size - 1 - i)] = 1;
  for (let i = 0; i < 7; i++) isFunc[(size - 1 - i) * size + 8] = 1;

  // Reserve version info areas (v >= 7)
  if (version >= 7) {
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 3; c++) {
        isFunc[r * size + (size - 11 + c)] = 1;
        isFunc[(size - 11 + c) * size + r] = 1;
      }
    }
  }

  return { size, modules, isFunc };
}

function maskMatches(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function formatBitsFor(mask) {
  const data = (0b01 << 3) | mask; // ECC Level L = 01
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBitsFor(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function writeFormatInfo(modules, size, mask) {
  const bits = formatBitsFor(mask);
  const bit = (i) => (bits >>> i) & 1;

  // Copy 1 around top-left finder (bits 14..0)
  for (let i = 0; i <= 5; i++) modules[8 * size + i] = bit(14 - i);
  modules[8 * size + 7] = bit(8);
  modules[8 * size + 8] = bit(7);
  modules[7 * size + 8] = bit(6);
  for (let i = 0; i <= 5; i++) modules[(5 - i) * size + 8] = bit(5 - i);

  // Copy 2 bottom-left (bits 14..8) and top-right (bits 7..0)
  for (let i = 0; i < 7; i++) modules[(size - 1 - i) * size + 8] = bit(14 - i);
  for (let i = 0; i < 8; i++) modules[8 * size + (size - 8 + i)] = bit(7 - i);
}

function writeVersionInfo(modules, size, version) {
  if (version < 7) return;
  const bits = versionBitsFor(version);
  for (let i = 0; i < 18; i++) {
    const b = (bits >>> i) & 1;
    const a = Math.floor(i / 3);
    const c = size - 11 + (i % 3);
    modules[c * size + a] = b;
    modules[a * size + c] = b;
  }
}

function penaltyScore(modules, size) {
  let score = 0;

  // N1: runs of 5+ identical modules in rows and columns
  for (let r = 0; r < size; r++) {
    let runVal = modules[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const v = modules[r * size + c];
      if (v === runVal) runLen++;
      else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runVal = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runVal = modules[c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = modules[r * size + c];
      if (v === runVal) runLen++;
      else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runVal = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // N2: 2x2 blocks of identical modules
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r * size + c];
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        score += 3;
      }
    }
  }

  // N3: finder-like patterns in rows and columns
  const matchFinder = (get, offset) => {
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    let m1 = true;
    let m2 = true;
    for (let k = 0; k < 11; k++) {
      const v = get(offset + k);
      if (v !== p1[k]) m1 = false;
      if (v !== p2[k]) m2 = false;
    }
    return m1 || m2;
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      if (matchFinder((i) => modules[r * size + i], c)) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      if (matchFinder((i) => modules[i * size + c], r)) score += 40;
    }
  }

  // N4: dark module ratio deviation from 50%
  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i];
  const pct = (dark * 100) / modules.length;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

export function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text || ""), "utf8");
  const version = pickVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const { size, modules, isFunc } = createMatrix(version);

  // Place data bits in zigzag order
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        const idx = row * size + c;
        if (isFunc[idx]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        modules[idx] = dark;
      }
    }
    upward = !upward;
  }

  // Pick lowest-penalty mask
  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = Uint8Array.from(modules);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (!isFunc[idx] && maskMatches(mask, r, c)) candidate[idx] ^= 1;
      }
    }
    writeFormatInfo(candidate, size, mask);
    writeVersionInfo(candidate, size, version);
    const sc = penaltyScore(candidate, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return { version, size, mask: bestMask, modules: bestModules };
}

export function renderQrTerminal(text, { margin = 2 } = {}) {
  const { size, modules } = encodeQrMatrix(text);
  const pad = Math.max(0, Number(margin) || 0);
  const total = size + pad * 2;
  // White quiet zone around black modules (inverted polarity for dark terminals)
  const isLight = (r, c) => {
    const rr = r - pad;
    const cc = c - pad;
    if (rr < 0 || cc < 0 || rr >= size || cc >= size) return true;
    return modules[rr * size + cc] === 0;
  };

  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let line = "";
    for (let c = 0; c < total; c++) {
      const top = isLight(r, c);
      const bottom = r + 1 < total ? isLight(r + 1, c) : true;
      if (top && bottom) line += "█";
      else if (top && !bottom) line += "▀";
      else if (!top && bottom) line += "▄";
      else line += " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export async function renderQrPng(text, { width = 512, margin = 2 } = {}) {
  const { size, modules } = encodeQrMatrix(text);
  const pad = Math.max(0, Number(margin) || 0);
  const total = size + pad * 2;
  const parts = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r * size + c]) {
        parts.push(`M${c + pad},${r + pad}h1v1h-1z`);
      }
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path d="${parts.join("")}" fill="#000000"/>` +
    `</svg>`;
  const { default: sharp } = await import("sharp");
  const px = Math.max(128, Math.min(2048, Number(width) || 512));
  return sharp(Buffer.from(svg))
    .resize(px, px, { kernel: sharp.kernel.nearest })
    .png()
    .toBuffer();
}
