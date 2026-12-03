/**
 * Client-side Embedded Audio Track Extractor & MP4 Remuxer.
 * Extracts secondary audio tracks from local MKV/WebM and MP4/MOV/M4V files
 * into sample-accurate playable Blob URLs for browsers without native audioTracks API.
 */

export interface ExtractedAudioResult {
  blobUrl: string;
  mimeType: string;
  codec: string;
  startOffsetSec: number;
  durationSec: number;
}

export interface AudioExtractionError {
  unsupportedCodec?: string;
  message: string;
}

// ============================================================================
// EBML / Matroska Helpers
// ============================================================================

function readElementId(buf: Uint8Array, pos: number): { id: number; length: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;
  let mask = 0x80;
  let len = 1;
  while (len <= 4 && !(first & mask)) {
    mask >>= 1;
    len++;
  }
  if (len > 4 || pos + len > buf.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) {
    id = (id * 256) + buf[pos + i];
  }
  return { id, length: len };
}

function readVint(buf: Uint8Array, pos: number): { value: number; length: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;
  let mask = 0x80;
  let len = 1;
  while (len <= 8 && !(first & mask)) {
    mask >>= 1;
    len++;
  }
  if (len > 8 || pos + len > buf.length) return null;
  let value = first & ~mask;
  for (let i = 1; i < len; i++) {
    value = (value * 256) + buf[pos + i];
  }
  return { value, length: len };
}

function readSignedVint(buf: Uint8Array, pos: number): { value: number; length: number } | null {
  const res = readVint(buf, pos);
  if (!res) return null;
  // Bias for EBML signed vint: 2^(7*len - 1) - 1
  const bias = Math.pow(2, 7 * res.length - 1) - 1;
  return { value: res.value - bias, length: res.length };
}

interface MKVAudioMeta {
  trackNumber: number;
  codecId: string;
  codecPrivate: Uint8Array | null;
  channels: number;
  samplingFrequency: number;
  timecodeScale: number; // nanoseconds per tick (default 1_000_000 = 1ms)
}

async function parseMKVAudioMeta(file: File, targetTrackNumber: number): Promise<MKVAudioMeta | null> {
  const headerChunkSize = Math.min(file.size, 16 * 1024 * 1024);
  const buf = new Uint8Array(await file.slice(0, headerChunkSize).arrayBuffer());
  const decoder = new TextDecoder('utf-8');

  let timecodeScale = 1000000;
  let result: MKVAudioMeta | null = null;
  let offset = 0;

  while (offset < buf.length - 8) {
    const elId = readElementId(buf, offset);
    if (!elId) break;
    offset += elId.length;

    const size = readVint(buf, offset);
    if (!size) break;
    offset += size.length;

    const elementEnd = offset + size.value;

    // 0x1549A966 = Info
    if (elId.id === 0x1549A966) {
      let infoPos = offset;
      while (infoPos < Math.min(elementEnd, buf.length)) {
        const subId = readElementId(buf, infoPos);
        if (!subId) break;
        infoPos += subId.length;
        const subSz = readVint(buf, infoPos);
        if (!subSz) break;
        infoPos += subSz.length;
        if (subId.id === 0x2AD7B1 && subSz.value <= 8) {
          let val = 0;
          for (let i = 0; i < subSz.value; i++) {
            val = (val * 256) + buf[infoPos + i];
          }
          if (val > 0) timecodeScale = val;
        }
        infoPos += subSz.value;
      }
    }

    // 0x1654AE6B = Tracks
    if (elId.id === 0x1654AE6B) {
      let trackOffset = offset;
      while (trackOffset < Math.min(elementEnd, buf.length)) {
        const tId = readElementId(buf, trackOffset);
        if (!tId) break;
        trackOffset += tId.length;
        const tSize = readVint(buf, trackOffset);
        if (!tSize) break;
        trackOffset += tSize.length;
        const tEnd = trackOffset + tSize.value;

        if (tId.id === 0xAE) {
          let entryPos = trackOffset;
          let trackNum = 0;
          let codecId = '';
          let codecPrivate: Uint8Array | null = null;
          let channels = 2;
          let samplingFrequency = 48000;

          while (entryPos < Math.min(tEnd, buf.length)) {
            const subId = readElementId(buf, entryPos);
            if (!subId) break;
            entryPos += subId.length;
            const subSize = readVint(buf, entryPos);
            if (!subSize) break;
            entryPos += subSize.length;

            if (subId.id === 0xD7 && subSize.value <= 4) {
              trackNum = 0;
              for (let i = 0; i < subSize.value; i++) {
                trackNum = (trackNum << 8) | buf[entryPos + i];
              }
            } else if (subId.id === 0x86) {
              codecId = decoder.decode(buf.subarray(entryPos, entryPos + subSize.value));
            } else if (subId.id === 0x63A2) {
              codecPrivate = buf.slice(entryPos, entryPos + subSize.value);
            } else if (subId.id === 0xE1) {
              let aPos = entryPos;
              const aEnd = entryPos + subSize.value;
              while (aPos < Math.min(aEnd, buf.length)) {
                const aId = readElementId(buf, aPos);
                if (!aId) break;
                aPos += aId.length;
                const aSize = readVint(buf, aPos);
                if (!aSize) break;
                aPos += aSize.length;
                if (aId.id === 0x9F && aSize.value <= 2) {
                  channels = 0;
                  for (let i = 0; i < aSize.value; i++) {
                    channels = (channels * 256) + buf[aPos + i];
                  }
                } else if (aId.id === 0xB5 && aSize.value <= 8 && aPos + aSize.value <= buf.length) {
                  const dv = new DataView(buf.buffer, buf.byteOffset + aPos, aSize.value);
                  if (aSize.value === 4) samplingFrequency = Math.round(dv.getFloat32(0, false));
                  else if (aSize.value === 8) samplingFrequency = Math.round(dv.getFloat64(0, false));
                }
                aPos += aSize.value;
              }
            }
            entryPos += subSize.value;
          }

          if (trackNum === targetTrackNumber) {
            result = {
              trackNumber: trackNum,
              codecId,
              codecPrivate,
              channels,
              samplingFrequency,
              timecodeScale
            };
          }
        }
        trackOffset = tEnd;
      }
      if (result) {
        result.timecodeScale = timecodeScale;
        return result;
      }
    }

    if (elId.id !== 0x18538067 && elId.id !== 0x1654AE6B) {
      offset = elementEnd;
    }
  }

  return result;
}

/**
 * Unpacks Matroska Block / SimpleBlock payload (handling Xiph, Fixed, EBML lacing).
 */
function unpackMKVLacedFrames(buf: Uint8Array, payloadStart: number, blockEnd: number, flags: number): Uint8Array[] {
  const lacing = (flags >> 1) & 0x03;
  if (lacing === 0 || payloadStart >= blockEnd) {
    return [buf.slice(payloadStart, blockEnd)];
  }

  let pos = payloadStart;
  if (pos >= blockEnd) return [];
  const frameCount = buf[pos++] + 1;
  const frames: Uint8Array[] = [];

  if (lacing === 1) {
    // Xiph lacing
    const sizes: number[] = [];
    let used = 0;
    for (let i = 0; i < frameCount - 1; i++) {
      let sz = 0;
      while (pos < blockEnd) {
        const b = buf[pos++];
        sz += b;
        if (b !== 255) break;
      }
      sizes.push(sz);
      used += sz;
    }
    const lastSize = Math.max(0, (blockEnd - pos) - used);
    sizes.push(lastSize);

    for (const sz of sizes) {
      const end = Math.min(pos + sz, blockEnd);
      if (end > pos) frames.push(buf.slice(pos, end));
      pos = end;
    }
  } else if (lacing === 2) {
    // Fixed-size lacing
    const total = blockEnd - pos;
    const frameSize = Math.floor(total / frameCount);
    for (let i = 0; i < frameCount; i++) {
      const end = i === frameCount - 1 ? blockEnd : Math.min(pos + frameSize, blockEnd);
      if (end > pos) frames.push(buf.slice(pos, end));
      pos = end;
    }
  } else if (lacing === 3) {
    // EBML lacing
    const sizes: number[] = [];
    let used = 0;
    const firstSz = readVint(buf, pos);
    if (!firstSz) return [buf.slice(payloadStart, blockEnd)];
    pos += firstSz.length;
    let prevSz = firstSz.value;
    sizes.push(prevSz);
    used += prevSz;

    for (let i = 1; i < frameCount - 1; i++) {
      const delta = readSignedVint(buf, pos);
      if (!delta) break;
      pos += delta.length;
      prevSz += delta.value;
      sizes.push(prevSz);
      used += prevSz;
    }
    const lastSize = Math.max(0, (blockEnd - pos) - used);
    sizes.push(lastSize);

    for (const sz of sizes) {
      const end = Math.min(pos + sz, blockEnd);
      if (end > pos) frames.push(buf.slice(pos, end));
      pos = end;
    }
  }

  return frames;
}

// ============================================================================
// Minimal ISO BMFF / MP4 Muxer for Audio-Only Seeking
// ============================================================================

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, false);
  return b;
}

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xffff, false);
  return b;
}

function ascii(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function mp4Box(type: string, ...children: Uint8Array[]): Uint8Array {
  const body = concatBytes(children);
  return concatBytes([u32(8 + body.length), ascii(type), body]);
}

function fullBox(type: string, version: number, flags: number, ...children: Uint8Array[]): Uint8Array {
  const vf = new Uint8Array(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >> 16) & 0xff;
  vf[2] = (flags >> 8) & 0xff;
  vf[3] = flags & 0xff;
  return mp4Box(type, vf, ...children);
}

function synthesizeAACConfig(sampleRate: number, channels: number): Uint8Array {
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  let idx = rates.indexOf(sampleRate);
  if (idx === -1) idx = 3; // 48000 fallback
  const objType = 2; // AAC-LC
  const ch = Math.min(Math.max(channels || 2, 1), 7);
  const b0 = ((objType & 0x1f) << 3) | ((idx >> 1) & 0x07);
  const b1 = ((idx & 0x01) << 7) | ((ch & 0x0f) << 3);
  return new Uint8Array([b0, b1]);
}

function buildEsdsBox(audioSpecificConfig: Uint8Array): Uint8Array {
  const ascLen = audioSpecificConfig.length;
  const decConfigLen = 13 + 2 + ascLen;
  const esDescLen = 3 + 2 + decConfigLen + 3;

  const esdsPayload = concatBytes([
    new Uint8Array([0x03, esDescLen, 0x00, 0x01, 0x00]), // ES_Descriptor
    new Uint8Array([0x04, decConfigLen, 0x40, 0x15, 0x00, 0x00, 0x00]), // DecoderConfigDescriptor (0x40 = Audio ISO/IEC 14496-3)
    u32(128000), // maxBitrate
    u32(128000), // avgBitrate
    new Uint8Array([0x05, ascLen]), // DecoderSpecificInfo
    audioSpecificConfig,
    new Uint8Array([0x06, 0x01, 0x02]) // SLConfigDescriptor
  ]);

  return fullBox('esds', 0, 0, esdsPayload);
}

function buildAudioOnlyMP4(
  frames: Uint8Array[],
  stsdBox: Uint8Array,
  timescale: number,
  sampleDelta: number
): Blob {
  const totalSamples = frames.length;
  const totalDuration = totalSamples * sampleDelta;

  // Build stsz (variable sample sizes)
  const stszHeader = new Uint8Array(8);
  const stszDv = new DataView(stszHeader.buffer);
  stszDv.setUint32(0, 0, false); // sample_size = 0 (variable)
  stszDv.setUint32(4, totalSamples, false);
  const stszSizes = new Uint8Array(totalSamples * 4);
  const sizesDv = new DataView(stszSizes.buffer);
  let mdatPayloadSize = 0;
  for (let i = 0; i < totalSamples; i++) {
    const len = frames[i].length;
    sizesDv.setUint32(i * 4, len, false);
    mdatPayloadSize += len;
  }
  const stsz = fullBox('stsz', 0, 0, stszHeader, stszSizes);

  // Build stts (constant sampleDelta)
  const stts = fullBox(
    'stts',
    0,
    0,
    u32(1),
    u32(totalSamples),
    u32(sampleDelta)
  );

  // Build stsc (1 chunk containing all samples)
  const stsc = fullBox(
    'stsc',
    0,
    0,
    u32(1),
    u32(1), // first_chunk
    u32(totalSamples), // samples_per_chunk
    u32(1) // sample_description_index
  );

  // Build stco with placeholder offset (patched once moov size is known)
  const buildMoov = (chunkOffset: number) => {
    const stco = fullBox('stco', 0, 0, u32(1), u32(chunkOffset));
    const stbl = mp4Box('stbl', stsdBox, stts, stsc, stsz, stco);
    const smhd = fullBox('smhd', 0, 0, new Uint8Array(4));
    const urlBox = fullBox('url ', 0, 1);
    const dref = fullBox('dref', 0, 0, u32(1), urlBox);
    const dinf = mp4Box('dinf', dref);
    const minf = mp4Box('minf', smhd, dinf, stbl);

    const mdhd = fullBox(
      'mdhd',
      0,
      0,
      u32(0), u32(0),
      u32(timescale),
      u32(totalDuration),
      u16(0x55C4), // 'und'
      u16(0)
    );
    const hdlr = fullBox(
      'hdlr',
      0,
      0,
      u32(0),
      ascii('soun'),
      new Uint8Array(12),
      ascii('SoundHandler\0')
    );
    const mdia = mp4Box('mdia', mdhd, hdlr, minf);

    const tkhdMatrix = new Uint8Array([
      0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0x00, 0x00, 0x00
    ]);
    const tkhd = fullBox(
      'tkhd',
      0,
      0x07,
      u32(0), u32(0),
      u32(1), // track_id
      u32(0),
      u32(totalDuration),
      new Uint8Array(8),
      u16(0), u16(0),
      u16(0x0100), // volume = 1.0
      u16(0),
      tkhdMatrix,
      u32(0), u32(0)
    );
    const trak = mp4Box('trak', tkhd, mdia);

    const mvhd = fullBox(
      'mvhd',
      0,
      0,
      u32(0), u32(0),
      u32(timescale),
      u32(totalDuration),
      u32(0x00010000), // rate 1.0
      u16(0x0100), // volume 1.0
      new Uint8Array(10),
      tkhdMatrix,
      new Uint8Array(24),
      u32(2) // next_track_id
    );

    return mp4Box('moov', mvhd, trak);
  };

  const ftyp = mp4Box('ftyp', ascii('isom'), u32(512), ascii('isomiso2mp41'));
  const dummyMoov = buildMoov(0);
  const mdatDataOffset = ftyp.length + dummyMoov.length + 8; // +8 for mdat box header
  const moov = buildMoov(mdatDataOffset);
  const mdatHeader = concatBytes([u32(8 + mdatPayloadSize), ascii('mdat')]);

  const blobParts: BlobPart[] = [
    ftyp.buffer.slice(ftyp.byteOffset, ftyp.byteOffset + ftyp.byteLength) as ArrayBuffer,
    moov.buffer.slice(moov.byteOffset, moov.byteOffset + moov.byteLength) as ArrayBuffer,
    mdatHeader.buffer.slice(mdatHeader.byteOffset, mdatHeader.byteOffset + mdatHeader.byteLength) as ArrayBuffer,
  ];
  for (const f of frames) {
    blobParts.push(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer);
  }

  return new Blob(blobParts, { type: 'audio/mp4' });
}

function buildMp4aStsd(sampleRate: number, channels: number, codecPrivate: Uint8Array | null): Uint8Array {
  const asc = codecPrivate && codecPrivate.length >= 2
    ? codecPrivate
    : synthesizeAACConfig(sampleRate, channels);
  const esds = buildEsdsBox(asc);
  const mp4a = mp4Box(
    'mp4a',
    new Uint8Array(6), // reserved
    u16(1), // data_reference_index
    new Uint8Array(8), // reserved
    u16(channels || 2),
    u16(16), // sampleSize
    u16(0), u16(0),
    u32((sampleRate & 0xffff) << 16), // 16.16 fixed point
    esds
  );
  return fullBox('stsd', 0, 0, u32(1), mp4a);
}

function buildOpusStsd(channels: number, codecPrivate: Uint8Array | null): Uint8Array {
  // dOps box: version(1) + OutputChannelCount(1) + PreSkip(2) + InputSampleRate(4) + OutputGain(2) + ChannelMappingFamily(1)
  let dOpsPayload: Uint8Array;
  if (codecPrivate && codecPrivate.length >= 19 && String.fromCharCode(...codecPrivate.subarray(0, 8)) === 'OpusHead') {
    const dv = new DataView(codecPrivate.buffer, codecPrivate.byteOffset, codecPrivate.byteLength);
    const ch = codecPrivate[9];
    const preSkip = dv.getUint16(10, true);
    const inputRate = dv.getUint32(12, true);
    const gain = dv.getInt16(16, true);
    const mapping = codecPrivate[18];
    const rest = codecPrivate.subarray(19);
    const head = new Uint8Array(11);
    const hdv = new DataView(head.buffer);
    head[0] = 0; // dOps version 0
    head[1] = ch;
    hdv.setUint16(2, preSkip, false);
    hdv.setUint32(4, inputRate, false);
    hdv.setInt16(8, gain, false);
    head[10] = mapping;
    dOpsPayload = concatBytes([head, rest]);
  } else {
    const head = new Uint8Array(11);
    const hdv = new DataView(head.buffer);
    head[0] = 0;
    head[1] = channels || 2;
    hdv.setUint16(2, 312, false);
    hdv.setUint32(4, 48000, false);
    hdv.setInt16(8, 0, false);
    head[10] = 0;
    dOpsPayload = head;
  }

  const dOps = mp4Box('dOps', dOpsPayload);
  const opusEntry = mp4Box(
    'Opus',
    new Uint8Array(6),
    u16(1),
    new Uint8Array(8),
    u16(channels || 2),
    u16(16),
    u16(0), u16(0),
    u32((48000 & 0xffff) << 16),
    dOps
  );
  return fullBox('stsd', 0, 0, u32(1), opusEntry);
}

// ============================================================================
// MKV Audio Track Extractor
// ============================================================================

async function extractMKVAudioTrack(
  file: File,
  targetTrackNumber: number,
  signal?: AbortSignal,
  onProgress?: (percent: number) => void
): Promise<ExtractedAudioResult> {
  const meta = await parseMKVAudioMeta(file, targetTrackNumber);
  if (!meta) {
    throw new Error(`Audio track #${targetTrackNumber} metadata not found in MKV.`);
  }

  const codecUpper = meta.codecId.toUpperCase();
  const isAAC = codecUpper.startsWith('A_AAC');
  const isOpus = codecUpper === 'A_OPUS';
  const isMP3 = codecUpper === 'A_MPEG/L3' || codecUpper === 'A_MPEG/L2';
  const isFLAC = codecUpper === 'A_FLAC';

  if (!isAAC && !isOpus && !isMP3 && !isFLAC) {
    const err: AudioExtractionError = {
      unsupportedCodec: meta.codecId,
      message: `Browser cannot natively decode ${meta.codecId.replace('A_', '')} audio in an alternate track. Only AAC, Opus, MP3, and FLAC are supported for browser audio switching.`
    };
    throw err;
  }

  const fileSize = file.size;
  const CHUNK_SIZE = 16 * 1024 * 1024;
  const buffer = new Uint8Array(CHUNK_SIZE);

  let clusterTime = 0;
  let bytesInBuffer = 0;
  let bufferStartFilePos = 0;
  let offset = 0;
  let lastYieldTime = performance.now();
  let lastProgressPct = -1;

  const frames: Uint8Array[] = [];
  let firstTsMs: number | null = null;
  let lastTsMs = 0;
  const tickToMs = meta.timecodeScale / 1000000;

  const ensureBytes = async (needed: number): Promise<boolean> => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (offset + needed <= bytesInBuffer) return true;

    const absOffset = bufferStartFilePos + offset;
    if (absOffset >= fileSize) return false;

    const remainingInBuf = bytesInBuffer - offset;
    if (remainingInBuf > 0 && offset > 0) {
      buffer.copyWithin(0, offset, bytesInBuffer);
    }
    bufferStartFilePos = absOffset;
    offset = 0;
    bytesInBuffer = Math.max(0, remainingInBuf);

    while (bytesInBuffer < needed) {
      const readStart = bufferStartFilePos + bytesInBuffer;
      if (readStart >= fileSize) break;
      const readLen = Math.min(CHUNK_SIZE - bytesInBuffer, fileSize - readStart);
      if (readLen <= 0) break;

      const chunk = new Uint8Array(await file.slice(readStart, readStart + readLen).arrayBuffer());
      buffer.set(chunk, bytesInBuffer);
      bytesInBuffer += chunk.length;
    }

    if (onProgress && fileSize > 0) {
      const pct = Math.min(99, Math.floor((bufferStartFilePos / fileSize) * 100));
      if (pct > lastProgressPct) {
        lastProgressPct = pct;
        onProgress(pct);
      }
    }

    return bytesInBuffer >= needed;
  };

  while (bufferStartFilePos + offset < fileSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const now = performance.now();
    if (now - lastYieldTime > 12) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYieldTime = performance.now();
    }

    if (!(await ensureBytes(16))) break;

    const el = readElementId(buffer, offset);
    if (!el) { offset++; continue; }

    const sz = readVint(buffer, offset + el.length);
    if (!sz) { offset++; continue; }

    const headerLen = el.length + sz.length;

    // Enter Segment (0x18538067) and Cluster (0x1F43B675)
    if (el.id === 0x18538067 || el.id === 0x1F43B675) {
      offset += headerLen;
      continue;
    }

    // 0xE7 = Cluster Timecode
    if (el.id === 0xE7) {
      if (!(await ensureBytes(sz.value + headerLen))) break;
      const curData = offset + headerLen;
      let tc = 0;
      for (let i = 0; i < Math.min(sz.value, 8); i++) {
        tc = (tc * 256) + buffer[curData + i];
      }
      clusterTime = tc;
      offset = curData + sz.value;
      continue;
    }

    // 0xA3 = SimpleBlock
    if (el.id === 0xA3) {
      if (await ensureBytes(Math.min(sz.value, 16) + headerLen)) {
        const curData = offset + headerLen;
        const tNum = readVint(buffer, curData);
        if (tNum && tNum.value === targetTrackNumber) {
          if (await ensureBytes(sz.value + headerLen)) {
            const freshData = offset + headerLen;
            const p = freshData + tNum.length;
            const dv = new DataView(buffer.buffer, buffer.byteOffset + p, 2);
            const relTc = dv.getInt16(0, false);
            const flags = buffer[p + 2];
            const tsMs = (clusterTime + relTc) * tickToMs;
            if (firstTsMs === null) firstTsMs = tsMs;
            lastTsMs = tsMs;
            const unpacked = unpackMKVLacedFrames(buffer, p + 3, freshData + sz.value, flags);
            for (const f of unpacked) frames.push(f);
          }
        }
      }
      offset = offset + headerLen + sz.value;
      if (offset > bytesInBuffer) {
        bufferStartFilePos += offset;
        bytesInBuffer = 0;
        offset = 0;
      }
      continue;
    }

    // 0xA0 = BlockGroup
    if (el.id === 0xA0) {
      if (await ensureBytes(Math.min(sz.value, 32) + headerLen)) {
        const curData = offset + headerLen;
        // Peek inside BlockGroup for Block (0xA1)
        const subEl = readElementId(buffer, curData);
        if (subEl && subEl.id === 0xA1) {
          const subSz = readVint(buffer, curData + subEl.length);
          if (subSz) {
            const subHeaderLen = subEl.length + subSz.length;
            const tNum = readVint(buffer, curData + subHeaderLen);
            if (tNum && tNum.value === targetTrackNumber) {
              if (await ensureBytes(sz.value + headerLen)) {
                const freshSubData = offset + headerLen + subHeaderLen;
                const p = freshSubData + tNum.length;
                const dv = new DataView(buffer.buffer, buffer.byteOffset + p, 2);
                const relTc = dv.getInt16(0, false);
                const flags = buffer[p + 2];
                const tsMs = (clusterTime + relTc) * tickToMs;
                if (firstTsMs === null) firstTsMs = tsMs;
                lastTsMs = tsMs;
                const unpacked = unpackMKVLacedFrames(buffer, p + 3, freshSubData + subSz.value, flags);
                for (const f of unpacked) frames.push(f);
              }
            }
          }
        }
      }
      offset = offset + headerLen + sz.value;
      if (offset > bytesInBuffer) {
        bufferStartFilePos += offset;
        bytesInBuffer = 0;
        offset = 0;
      }
      continue;
    }

    // Skip all non-Cluster, non-Segment elements (or jump past large payloads)
    const absNext = bufferStartFilePos + offset + headerLen + sz.value;
    if (absNext > bufferStartFilePos + bytesInBuffer && sz.value > CHUNK_SIZE / 2) {
      bufferStartFilePos = absNext;
      bytesInBuffer = 0;
      offset = 0;
    } else {
      offset = offset + headerLen + sz.value;
    }
  }

  if (frames.length === 0) {
    throw new Error(`No audio frames found for track #${targetTrackNumber}.`);
  }

  onProgress?.(100);

  const startOffsetSec = Math.max(0, (firstTsMs ?? 0) / 1000);
  const approxDurSec = Math.max(0.1, (lastTsMs - (firstTsMs ?? 0)) / 1000);

  if (isMP3) {
    const parts: BlobPart[] = frames.map(f => f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer);
    const blob = new Blob(parts, { type: 'audio/mpeg' });
    return {
      blobUrl: URL.createObjectURL(blob),
      mimeType: 'audio/mpeg',
      codec: meta.codecId,
      startOffsetSec,
      durationSec: approxDurSec
    };
  }

  if (isFLAC) {
    const parts: BlobPart[] = [];
    if (meta.codecPrivate) {
      parts.push(meta.codecPrivate.buffer.slice(meta.codecPrivate.byteOffset, meta.codecPrivate.byteOffset + meta.codecPrivate.byteLength) as ArrayBuffer);
    }
    for (const f of frames) {
      parts.push(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer);
    }
    const blob = new Blob(parts, { type: 'audio/flac' });
    return {
      blobUrl: URL.createObjectURL(blob),
      mimeType: 'audio/flac',
      codec: meta.codecId,
      startOffsetSec,
      durationSec: approxDurSec
    };
  }

  if (isOpus) {
    const timescale = 48000;
    const avgSamplesPerFrame = approxDurSec > 1
      ? Math.round((approxDurSec * timescale) / Math.max(1, frames.length - 1))
      : 960;
    const sampleDelta = Math.max(120, Math.min(5760, avgSamplesPerFrame));
    const stsd = buildOpusStsd(meta.channels, meta.codecPrivate);
    const blob = buildAudioOnlyMP4(frames, stsd, timescale, sampleDelta);
    return {
      blobUrl: URL.createObjectURL(blob),
      mimeType: 'audio/mp4',
      codec: meta.codecId,
      startOffsetSec,
      durationSec: (frames.length * sampleDelta) / timescale
    };
  }

  // Default: AAC -> MP4
  const timescale = meta.samplingFrequency || 48000;
  let sampleDelta = 1024;
  if (approxDurSec > 2 && frames.length > 50) {
    const measured = (approxDurSec * timescale) / (frames.length - 1);
    // Snap to standard AAC frame sizes (1024 for LC, 2048 for SBR/HE-AAC at output rate, 960 for 960-sample AAC)
    if (Math.abs(measured - 2048) < 120) sampleDelta = 2048;
    else if (Math.abs(measured - 960) < 60) sampleDelta = 960;
    else sampleDelta = 1024;
  }

  const stsd = buildMp4aStsd(timescale, meta.channels, meta.codecPrivate);
  const blob = buildAudioOnlyMP4(frames, stsd, timescale, sampleDelta);
  return {
    blobUrl: URL.createObjectURL(blob),
    mimeType: 'audio/mp4',
    codec: meta.codecId,
    startOffsetSec,
    durationSec: (frames.length * sampleDelta) / timescale
  };
}

// ============================================================================
// MP4 / MOV / M4V Audio Track Extractor (Fast Direct-Slice Copy)
// ============================================================================

async function findMoovBuffer(file: File): Promise<Uint8Array | null> {
  let pos = 0;
  while (pos < file.size - 8) {
    const hdr = new Uint8Array(await file.slice(pos, pos + 16).arrayBuffer());
    const dv = new DataView(hdr.buffer);
    let size = dv.getUint32(0, false);
    const type = String.fromCharCode(hdr[4], hdr[5], hdr[6], hdr[7]);
    let hdrLen = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(8, false));
      hdrLen = 16;
    } else if (size === 0) {
      size = file.size - pos;
    }
    if (type === 'moov') {
      return new Uint8Array(await file.slice(pos + hdrLen, pos + size).arrayBuffer());
    }
    if (size < 8) break;
    pos += size;
  }
  return null;
}

function findChildBox(buf: Uint8Array, start: number, end: number, targetType: string): { start: number; end: number } | null {
  let pos = start;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  while (pos < end - 8) {
    let size = dv.getUint32(pos, false);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    let hdrLen = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(pos + 8, false));
      hdrLen = 16;
    }
    if (size < 8) break;
    const boxEnd = Math.min(end, pos + size);
    if (type === targetType) {
      return { start: pos + hdrLen, end: boxEnd };
    }
    pos = boxEnd;
  }
  return null;
}

async function extractMP4AudioTrack(
  file: File,
  targetTrackId: number,
  signal?: AbortSignal,
  onProgress?: (percent: number) => void
): Promise<ExtractedAudioResult> {
  const moov = await findMoovBuffer(file);
  if (!moov) throw new Error('MP4 moov atom not found.');

  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  let pos = 0;

  while (pos < moov.length - 8) {
    const size = dv.getUint32(pos, false);
    const type = String.fromCharCode(moov[pos + 4], moov[pos + 5], moov[pos + 6], moov[pos + 7]);
    if (size < 8) break;
    const boxEnd = Math.min(moov.length, pos + size);

    if (type === 'trak') {
      const tkhd = findChildBox(moov, pos + 8, boxEnd, 'tkhd');
      if (tkhd) {
        const ver = moov[tkhd.start];
        const trackIdOff = ver === 1 ? tkhd.start + 20 : tkhd.start + 12;
        const trackId = dv.getUint32(trackIdOff, false);

        if (trackId === targetTrackId) {
          const mdia = findChildBox(moov, pos + 8, boxEnd, 'mdia');
          if (!mdia) throw new Error('MP4 mdia missing.');
          const mdhd = findChildBox(moov, mdia.start, mdia.end, 'mdhd');
          const minf = findChildBox(moov, mdia.start, mdia.end, 'minf');
          const stbl = minf ? findChildBox(moov, minf.start, minf.end, 'stbl') : null;
          if (!mdhd || !stbl) throw new Error('MP4 stbl missing.');

          const mdhdVer = moov[mdhd.start];
          const timescale = dv.getUint32(mdhdVer === 1 ? mdhd.start + 20 : mdhd.start + 12, false) || 48000;

          const stsd = findChildBox(moov, stbl.start, stbl.end, 'stsd');
          const stts = findChildBox(moov, stbl.start, stbl.end, 'stts');
          const stsc = findChildBox(moov, stbl.start, stbl.end, 'stsc');
          const stsz = findChildBox(moov, stbl.start, stbl.end, 'stsz');
          const stco = findChildBox(moov, stbl.start, stbl.end, 'stco');
          const co64 = findChildBox(moov, stbl.start, stbl.end, 'co64');

          if (!stsd || !stts || !stsc || !stsz || (!stco && !co64)) {
            throw new Error('Incomplete MP4 sample tables.');
          }

          // Parse chunk offsets
          const chunkOffsets: number[] = [];
          if (stco) {
            const count = dv.getUint32(stco.start + 4, false);
            for (let i = 0; i < count; i++) {
              chunkOffsets.push(dv.getUint32(stco.start + 8 + i * 4, false));
            }
          } else if (co64) {
            const count = dv.getUint32(co64.start + 4, false);
            for (let i = 0; i < count; i++) {
              chunkOffsets.push(Number(dv.getBigUint64(co64.start + 8 + i * 8, false)));
            }
          }

          // Parse sample sizes
          const fixedSampleSize = dv.getUint32(stsz.start + 4, false);
          const sampleCount = dv.getUint32(stsz.start + 8, false);
          const sampleSizes = new Uint32Array(sampleCount);
          if (fixedSampleSize > 0) {
            sampleSizes.fill(fixedSampleSize);
          } else {
            for (let i = 0; i < sampleCount; i++) {
              sampleSizes[i] = dv.getUint32(stsz.start + 12 + i * 4, false);
            }
          }

          // Parse stsc
          const stscCount = dv.getUint32(stsc.start + 4, false);
          const stscEntries: { firstChunk: number; samplesPerChunk: number }[] = [];
          for (let i = 0; i < stscCount; i++) {
            stscEntries.push({
              firstChunk: dv.getUint32(stsc.start + 8 + i * 12, false),
              samplesPerChunk: dv.getUint32(stsc.start + 12 + i * 12, false)
            });
          }

          // Parse stts sample delta (first entry)
          const sttsDelta = dv.getUint32(stts.start + 12, false) || 1024;

          // Read audio chunks directly via file.slice()
          const frames: Uint8Array[] = [];
          let sampleIdx = 0;
          let stscIdx = 0;

          for (let c = 0; c < chunkOffsets.length && sampleIdx < sampleCount; c++) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const chunkNum = c + 1;
            while (stscIdx + 1 < stscEntries.length && chunkNum >= stscEntries[stscIdx + 1].firstChunk) {
              stscIdx++;
            }
            const spc = stscEntries[stscIdx].samplesPerChunk;
            let chunkBytes = 0;
            const countInChunk = Math.min(spc, sampleCount - sampleIdx);
            for (let s = 0; s < countInChunk; s++) {
              chunkBytes += sampleSizes[sampleIdx + s];
            }

            const chunkBuf = new Uint8Array(await file.slice(chunkOffsets[c], chunkOffsets[c] + chunkBytes).arrayBuffer());
            let innerOff = 0;
            for (let s = 0; s < countInChunk; s++) {
              const sLen = sampleSizes[sampleIdx++];
              frames.push(chunkBuf.slice(innerOff, innerOff + sLen));
              innerOff += sLen;
            }

            if (onProgress && c % 25 === 0) {
              onProgress(Math.min(99, Math.floor((sampleIdx / sampleCount) * 100)));
            }
          }

          onProgress?.(100);
          // Re-slice full stsd box (including its 8-byte header)
          const fullStsd = moov.slice(stsd.start - 8, stsd.end);
          const blob = buildAudioOnlyMP4(frames, fullStsd, timescale, sttsDelta);

          return {
            blobUrl: URL.createObjectURL(blob),
            mimeType: 'audio/mp4',
            codec: 'mp4-audio',
            startOffsetSec: 0,
            durationSec: (sampleCount * sttsDelta) / timescale
          };
        }
      }
    }

    pos = boxEnd;
  }

  throw new Error(`Audio track #${targetTrackId} not found in MP4.`);
}

// ============================================================================
// Public Entry Point
// ============================================================================

export async function extractEmbeddedAudioTrack(
  file: Blob,
  trackId: string,
  signal?: AbortSignal,
  onProgress?: (percent: number) => void,
  fileName?: string
): Promise<ExtractedAudioResult> {
  const name = ((file as File).name || fileName || '').toLowerCase();
  let isMKV = trackId.startsWith('audio-mkv-') || name.endsWith('.mkv') || name.endsWith('.webm');
  if (!isMKV && !trackId.startsWith('audio-mp4-') && file.size >= 4) {
    const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (magic[0] === 0x1A && magic[1] === 0x45 && magic[2] === 0xDF && magic[3] === 0xA3) {
      isMKV = true;
    }
  }

  if (isMKV) {
    const match = trackId.match(/audio-mkv-(\d+)/);
    const trackNumber = match ? parseInt(match[1], 10) : 2;
    return extractMKVAudioTrack(file as File, trackNumber, signal, onProgress);
  } else {
    const match = trackId.match(/audio-mp4-(\d+)/);
    const mp4TrackId = match ? parseInt(match[1], 10) : 2;
    return extractMP4AudioTrack(file as File, mp4TrackId, signal, onProgress);
  }
}
