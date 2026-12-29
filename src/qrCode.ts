/**
 * Zero-dependency QR Code generator (ISO/IEC 18004, Byte mode, ECC Level L, Versions 1..14).
 * Supports up to 458 UTF-8 bytes so encrypted LAN pairing URIs with 256-bit keys and
 * CJK device names always encode cleanly.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  totalCodewords: number;
  ecCodewordsPerBlock: number;
  group1Blocks: number;
  group1DataCodewords: number;
  group2Blocks: number;
  group2DataCodewords: number;
  alignmentCenters: number[];
}

// ISO/IEC 18004 Table 9 (ECC Level L) for versions 1..14
const VERSION_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, totalCodewords: 26, ecCodewordsPerBlock: 7, group1Blocks: 1, group1DataCodewords: 19, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [] },
  { version: 2, size: 25, totalCodewords: 44, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCodewords: 34, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 18] },
  { version: 3, size: 29, totalCodewords: 70, ecCodewordsPerBlock: 15, group1Blocks: 1, group1DataCodewords: 55, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 22] },
  { version: 4, size: 33, totalCodewords: 100, ecCodewordsPerBlock: 20, group1Blocks: 1, group1DataCodewords: 80, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 26] },
  { version: 5, size: 37, totalCodewords: 134, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 108, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 30] },
  { version: 6, size: 41, totalCodewords: 172, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 34] },
  { version: 7, size: 45, totalCodewords: 196, ecCodewordsPerBlock: 20, group1Blocks: 2, group1DataCodewords: 78, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 22, 38] },
  { version: 8, size: 49, totalCodewords: 242, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 97, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 24, 42] },
  { version: 9, size: 53, totalCodewords: 292, ecCodewordsPerBlock: 30, group1Blocks: 2, group1DataCodewords: 116, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 26, 46] },
  { version: 10, size: 57, totalCodewords: 346, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 2, group2DataCodewords: 69, alignmentCenters: [6, 28, 50] },
  { version: 11, size: 61, totalCodewords: 404, ecCodewordsPerBlock: 20, group1Blocks: 4, group1DataCodewords: 81, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 30, 54] },
  { version: 12, size: 65, totalCodewords: 466, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 92, group2Blocks: 2, group2DataCodewords: 93, alignmentCenters: [6, 32, 58] },
  { version: 13, size: 69, totalCodewords: 532, ecCodewordsPerBlock: 26, group1Blocks: 4, group1DataCodewords: 107, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 34, 62] },
  { version: 14, size: 73, totalCodewords: 581, ecCodewordsPerBlock: 30, group1Blocks: 3, group1DataCodewords: 115, group2Blocks: 1, group2DataCodewords: 116, alignmentCenters: [6, 26, 46, 66] },
];

// GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

class BitBuffer {
  bits: number[] = [];
  push(value: number, length: number) {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1);
    }
  }
}

function totalDataBytes(spec: QrVersionSpec): number {
  return spec.group1Blocks * spec.group1DataCodewords + spec.group2Blocks * spec.group2DataCodewords;
}

function byteModeCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

function selectSpec(byteLen: number): QrVersionSpec {
  for (const spec of VERSION_SPECS) {
    const countBits = byteModeCountBits(spec.version);
    const requiredBits = 4 + countBits + byteLen * 8;
    if (requiredBits <= totalDataBytes(spec) * 8) {
      return spec;
    }
  }
  throw new Error('二维码内容过长');
}

function encodeCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const capacityDataBytes = totalDataBytes(spec);
  const buf = new BitBuffer();
  // Mode: Byte = 0100
  buf.push(0b0100, 4);
  buf.push(bytes.length, byteModeCountBits(spec.version));
  for (let i = 0; i < bytes.length; i += 1) {
    buf.push(bytes[i], 8);
  }
  // Terminator (up to 4 zeros)
  const remaining = capacityDataBytes * 8 - buf.bits.length;
  buf.push(0, Math.min(4, Math.max(0, remaining)));
  // Align to byte boundary
  while (buf.bits.length % 8 !== 0) buf.push(0, 1);

  const dataBytes = new Uint8Array(capacityDataBytes);
  for (let i = 0; i < buf.bits.length / 8; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | buf.bits[i * 8 + b];
    }
    dataBytes[i] = val;
  }
  // Pad codewords alternating 0xEC, 0x11
  let padIdx = 0;
  for (let i = buf.bits.length / 8; i < capacityDataBytes; i += 1) {
    dataBytes[i] = padIdx % 2 === 0 ? 0xec : 0x11;
    padIdx += 1;
  }

  // Split into group 1 + group 2 blocks and compute ECC
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.group1Blocks; b += 1) {
    const block = dataBytes.slice(offset, offset + spec.group1DataCodewords);
    offset += spec.group1DataCodewords;
    dataBlocks.push(block);
    eccBlocks.push(rsComputeEcc(block, spec.ecCodewordsPerBlock));
  }
  for (let b = 0; b < spec.group2Blocks; b += 1) {
    const block = dataBytes.slice(offset, offset + spec.group2DataCodewords);
    offset += spec.group2DataCodewords;
    dataBlocks.push(block);
    eccBlocks.push(rsComputeEcc(block, spec.ecCodewordsPerBlock));
  }

  // Interleave data blocks (handling variable lengths between group 1 and group 2)
  const out = new Uint8Array(spec.totalCodewords);
  let outIdx = 0;
  const maxDataLen = Math.max(spec.group1DataCodewords, spec.group2DataCodewords);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) {
        out[outIdx] = dataBlocks[b][i];
        outIdx += 1;
      }
    }
  }
  // Interleave ECC blocks
  for (let i = 0; i < spec.ecCodewordsPerBlock; i += 1) {
    for (let b = 0; b < eccBlocks.length; b += 1) {
      out[outIdx] = eccBlocks[b][i];
      outIdx += 1;
    }
  }
  return out;
}

function bchFormatInfo(ecLevelBits: number, maskPattern: number): number {
  const data = (ecLevelBits << 3) | maskPattern;
  let d = data << 10;
  const g = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((d >>> i) & 1) {
      d ^= g << (i - 10);
    }
  }
  return ((data << 10) | d) ^ 0b101010000010010;
}

function bchVersionInfo(version: number): number {
  let d = version << 12;
  const g = 0b1111100100101;
  for (let i = 17; i >= 12; i -= 1) {
    if ((d >>> i) & 1) {
      d ^= g << (i - 12);
    }
  }
  return (version << 12) | d;
}

function createEmptyGrid(size: number): { modules: boolean[][]; reserved: boolean[][] } {
  const modules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  return { modules, reserved };
}

function placeFinder(modules: boolean[][], reserved: boolean[][], row: number, col: number) {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      modules[r][c] = inOuter && (inBorder || inCenter);
      reserved[r][c] = true;
    }
  }
}

function placeAlignment(modules: boolean[][], reserved: boolean[][], rCenter: number, cCenter: number) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const r = rCenter + dr;
      const c = cCenter + dc;
      const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
      modules[r][c] = dark;
      reserved[r][c] = true;
    }
  }
}

function reserveFormatAreas(reserved: boolean[][]) {
  const size = reserved.length;
  for (let i = 0; i <= 8; i += 1) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true;
  }
  for (let i = 0; i < 7; i += 1) {
    reserved[size - 1 - i][8] = true;
  }
}

function placeVersionInfo(modules: boolean[][], reserved: boolean[][], version: number) {
  if (version < 7) return;
  const size = modules.length;
  const bits = bchVersionInfo(version);
  for (let i = 0; i < 18; i += 1) {
    const dark = Boolean((bits >>> i) & 1);
    const r = Math.floor(i / 3);
    const c = size - 11 + (i % 3);
    // Top-right 6x3 block
    modules[r][c] = dark;
    reserved[r][c] = true;
    // Bottom-left 3x6 block
    modules[c][r] = dark;
    reserved[c][r] = true;
  }
}

function writeFormatInfo(modules: boolean[][], maskPattern: number) {
  const size = modules.length;
  // ECC Level L = 01; bit 14 is MSB, bit 0 is LSB (ISO/IEC 18004 Fig. 25)
  const bits = bchFormatInfo(0b01, maskPattern);
  const bit = (i: number) => Boolean((bits >>> i) & 1);

  // Top-left: horizontal (8,0..5), (8,7), (8,8), then vertical (7,8), (5..0,8)
  for (let i = 0; i <= 5; i += 1) modules[8][i] = bit(14 - i);
  modules[8][7] = bit(8);
  modules[8][8] = bit(7);
  modules[7][8] = bit(6);
  for (let i = 0; i <= 5; i += 1) modules[5 - i][8] = bit(5 - i);

  // Bottom-left: 7 bits (size-1..size-7, 8), keeping (size-8, 8) as the dark module
  for (let i = 0; i < 7; i += 1) modules[size - 1 - i][8] = bit(14 - i);
  modules[size - 8][8] = true;

  // Top-right: 8 bits (8, size-8..size-1)
  for (let i = 0; i < 8; i += 1) modules[8][size - 8 + i] = bit(7 - i);
}

function applyMask(maskPattern: number, r: number, c: number): boolean {
  switch (maskPattern) {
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

function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;
  // Rule 1: consecutive runs in rows and cols
  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  return score;
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = selectSpec(bytes.length);
  const codewords = encodeCodewords(bytes, spec);
  const size = spec.size;

  const { modules: baseModules, reserved } = createEmptyGrid(size);

  // Finder patterns
  placeFinder(baseModules, reserved, 0, 0);
  placeFinder(baseModules, reserved, 0, size - 7);
  placeFinder(baseModules, reserved, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    baseModules[6][i] = dark;
    reserved[6][i] = true;
    baseModules[i][6] = dark;
    reserved[i][6] = true;
  }

  // Alignment patterns (skip only the 3 corner centers that overlap finder patterns)
  const centers = spec.alignmentCenters;
  for (const r of centers) {
    for (const c of centers) {
      const overlapsFinder =
        (r <= 8 && c <= 8) ||
        (r <= 8 && c >= size - 9) ||
        (r >= size - 9 && c <= 8);
      if (overlapsFinder) continue;
      placeAlignment(baseModules, reserved, r, c);
    }
  }

  // Dark module
  baseModules[size - 8][8] = true;
  reserved[size - 8][8] = true;

  reserveFormatAreas(reserved);
  placeVersionInfo(baseModules, reserved, spec.version);

  // Place data bits in zig-zag order
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let goingUp = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = goingUp ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (reserved[row][c]) continue;
        let bit = false;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3];
          bit = Boolean((byte >>> (7 - (bitIdx & 7))) & 1);
          bitIdx += 1;
        }
        baseModules[row][c] = bit;
      }
    }
    goingUp = !goingUp;
  }

  // Try all 8 masks and pick the lowest penalty score
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid: boolean[][] = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const grid = baseModules.map((row) => row.slice());
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!reserved[r][c] && applyMask(mask, r, c)) {
          grid[r][c] = !grid[r][c];
        }
      }
    }
    writeFormatInfo(grid, mask);
    const score = penaltyScore(grid);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = grid;
    }
  }
  return bestGrid;
}

export function qrMatrixToSvgPath(matrix: boolean[][]): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r];
    for (let c = 0; c < row.length; c += 1) {
      if (row[c]) {
        parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
  }
  return parts.join('');
}
