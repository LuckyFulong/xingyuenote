const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal zero-dependency ZIP archive builder (Store method) for Markdown + assets exports. */
export function buildZipBlob(entries: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localChunks.push(localHeader, data);
    centralChunks.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralChunks.reduce((sum, c) => sum + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localChunks, ...centralChunks, eocd] as BlobPart[], { type: 'application/zip' });
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

async function inflateRawBytes(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持 Deflate 解压，请升级浏览器或客户端');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressed as BufferSource).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        if (total + value.byteLength > maxBytes) {
          await reader.cancel().catch(() => {});
          await writePromise.catch(() => {});
          throw new Error('ZIP 解压体积超过安全上限，已中止以防止内存溢出');
        }
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export interface ZipReadLimits {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_ZIP_MAX_ENTRIES = 25_000;
const DEFAULT_ZIP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const DEFAULT_ZIP_MAX_TOTAL_BYTES = 512 * 1024 * 1024;

/** Minimal zero-dependency ZIP archive reader supporting Store (0) and Deflate (8) with zip-bomb bounds. */
export async function readZipEntries(buffer: ArrayBuffer, limits?: ZipReadLimits): Promise<ZipEntry[]> {
  const maxEntries = limits?.maxEntries ?? DEFAULT_ZIP_MAX_ENTRIES;
  const maxEntryBytes = limits?.maxEntryBytes ?? DEFAULT_ZIP_MAX_ENTRY_BYTES;
  const maxTotalBytes = limits?.maxTotalBytes ?? DEFAULT_ZIP_MAX_TOTAL_BYTES;
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 22) {
    throw new Error('无效的 ZIP 压缩包（文件过短）');
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 scanning backwards.
  const minEocd = Math.max(0, bytes.length - 65_557);
  let eocdOffset = -1;
  for (let pos = bytes.length - 22; pos >= minEocd; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无法识别 ZIP 压缩包目录结构');
  }

  let totalEntries = view.getUint16(eocdOffset + 10, true);
  let centralDirOffset = view.getUint32(eocdOffset + 16, true);

  // Detect ZIP64 EOCD Locator (0x07064b50) 20 bytes before EOCD when 16/32-bit fields are saturated
  const needsZip64Eocd = totalEntries === 0xffff || centralDirOffset === 0xffffffff;
  const hasZip64Locator = eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === 0x07064b50;
  if (needsZip64Eocd || hasZip64Locator) {
    if (!hasZip64Locator) {
      throw new Error('不支持的 ZIP64 压缩包（缺少 ZIP64 目录定位记录），建议先解压为本地文件夹后导入');
    }
    const zip64EocdOffsetBig = view.getBigUint64(eocdOffset - 12, true);
    if (zip64EocdOffsetBig > BigInt(bytes.length - 56)) {
      throw new Error('ZIP64 压缩包超出当前浏览器内存寻址范围（>2GB），请先解压为本地文件夹后导入');
    }
    const zip64EocdOffset = Number(zip64EocdOffsetBig);
    if (view.getUint32(zip64EocdOffset, true) !== 0x06064b50) {
      throw new Error('ZIP64 中央目录结束记录损坏，建议先解压为本地文件夹后导入');
    }
    const zip64EntriesBig = view.getBigUint64(zip64EocdOffset + 32, true);
    const zip64CdOffsetBig = view.getBigUint64(zip64EocdOffset + 48, true);
    if (zip64EntriesBig > BigInt(maxEntries)) {
      throw new Error(`ZIP64 文件条目数过多（超过 ${maxEntries} 上限），已中止解压`);
    }
    if (zip64CdOffsetBig > BigInt(bytes.length)) {
      throw new Error('ZIP64 压缩包体积超出当前缓冲区范围，请先解压为本地文件夹后导入');
    }
    totalEntries = Number(zip64EntriesBig);
    centralDirOffset = Number(zip64CdOffsetBig);
  }

  if (totalEntries > maxEntries) {
    throw new Error(`ZIP 文件条目数过多（超过 ${maxEntries} 上限），已中止解压`);
  }
  const dec = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;

  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = view.getUint16(cursor + 10, true);
    let compressedSize = view.getUint32(cursor + 20, true);
    let declaredUncompressed = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    let localHeaderOffset = view.getUint32(cursor + 42, true);

    const rawName = dec.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    const extraStart = cursor + 46 + nameLen;
    const extraEnd = extraStart + extraLen;
    if (
      (declaredUncompressed === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff)
      && extraEnd <= bytes.length
    ) {
      let ex = extraStart;
      while (ex + 4 <= extraEnd) {
        const headerId = view.getUint16(ex, true);
        const dataSize = view.getUint16(ex + 2, true);
        const fieldEnd = ex + 4 + dataSize;
        if (fieldEnd > extraEnd) break;
        if (headerId === 0x0001) {
          let ptr = ex + 4;
          if (declaredUncompressed === 0xffffffff && ptr + 8 <= fieldEnd) {
            const v = view.getBigUint64(ptr, true);
            if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`ZIP64 单文件体积过大：${normalizedName}`);
            declaredUncompressed = Number(v);
            ptr += 8;
          }
          if (compressedSize === 0xffffffff && ptr + 8 <= fieldEnd) {
            const v = view.getBigUint64(ptr, true);
            if (v > BigInt(bytes.length)) throw new Error(`ZIP64 文件条目越界：${normalizedName}`);
            compressedSize = Number(v);
            ptr += 8;
          }
          if (localHeaderOffset === 0xffffffff && ptr + 8 <= fieldEnd) {
            const v = view.getBigUint64(ptr, true);
            if (v > BigInt(bytes.length)) throw new Error(`ZIP64 文件偏移越界：${normalizedName}`);
            localHeaderOffset = Number(v);
          }
          break;
        }
        ex = fieldEnd;
      }
    }
    cursor += 46 + nameLen + extraLen + commentLen;

    // Skip directories and macOS resource forks.
    if (!normalizedName || normalizedName.endsWith('/') || normalizedName.startsWith('__MACOSX/')) {
      continue;
    }

    if (declaredUncompressed > maxEntryBytes) {
      throw new Error(`ZIP 单文件超过安全上限：${normalizedName}`);
    }
    const remainingBudget = maxTotalBytes - totalUncompressed;
    const entryBudget = Math.min(maxEntryBytes, remainingBudget);
    if (entryBudget < 0 || declaredUncompressed > remainingBudget) {
      throw new Error(`ZIP 累计解压体积超过安全上限，已中止：${normalizedName}`);
    }

    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP 文件条目头损坏：${normalizedName}`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) {
      throw new Error(`ZIP 文件条目越界：${normalizedName}`);
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      if (slice.byteLength > entryBudget) {
        throw new Error(`ZIP 文件超过安全上限：${normalizedName}`);
      }
      data = slice.slice();
    } else if (method === 8) {
      data = await inflateRawBytes(slice, entryBudget);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method})：${normalizedName}`);
    }
    totalUncompressed += data.byteLength;
    entries.push({ name: normalizedName, data });
  }

  return entries;
}
