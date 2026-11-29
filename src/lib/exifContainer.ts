export const EXIFR_GEAR_PARSE_OPTIONS = {
  tiff: true,
  exif: true,
  gps: false,
  xmp: false,
  icc: false,
  iptc: false,
  jfif: false,
  makerNote: false,
  translateValues: true,
  reviveValues: true,
} as const;

export function parseFujifilmRafJpegExtent(
  headBytes: Uint8Array
): { offset: number; length: number } | null {
  if (headBytes.byteLength < 96) return null;
  const sig = String.fromCharCode(...headBytes.slice(0, 15));
  if (!sig.startsWith('FUJIFILMCCD-RAW')) return null;

  const view = new DataView(headBytes.buffer, headBytes.byteOffset, headBytes.byteLength);
  const offset = view.getUint32(84, false);
  const length = view.getUint32(88, false);
  if (offset < 96) return null;
  return { offset, length };
}

/**
 * Extracts raw TIFF blocks from Canon .CR3 ISO BMFF containers (`CMT1` = IFD0, `CMT2` = ExifIFD).
 * Also collects PRVW embedded JPEG slices if present.
 */
export function extractCanonCr3Slices(bytes: Uint8Array): {
  cmt1?: Uint8Array;
  cmt2?: Uint8Array;
  prvwJpeg?: Uint8Array;
} {
  if (bytes.byteLength < 24) return {};
  const ftyp = String.fromCharCode(...bytes.slice(4, 8));
  if (ftyp !== 'ftyp') return {};
  const major = String.fromCharCode(...bytes.slice(8, 12));
  if (!major.startsWith('crx')) return {};

  const out: { cmt1?: Uint8Array; cmt2?: Uint8Array; prvwJpeg?: Uint8Array } = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const walkBoxes = (start: number, end: number, depth: number) => {
    if (depth > 4) return;
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos, false);
      const boxType = String.fromCharCode(
        bytes[pos + 4],
        bytes[pos + 5],
        bytes[pos + 6],
        bytes[pos + 7]
      );
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        const hi = view.getUint32(pos + 8, false);
        const lo = view.getUint32(pos + 12, false);
        size = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;

      const payloadStart = pos + headerSize;
      const payloadEnd = pos + size;
      if (boxType === 'CMT1' && !out.cmt1) {
        out.cmt1 = bytes.subarray(payloadStart, payloadEnd);
      } else if (boxType === 'CMT2' && !out.cmt2) {
        out.cmt2 = bytes.subarray(payloadStart, payloadEnd);
      } else if (boxType === 'PRVW' && !out.prvwJpeg) {
        const jpegPos = findEmbeddedJpegExifOffset(bytes, payloadStart, payloadEnd);
        if (jpegPos !== -1) {
          out.prvwJpeg = bytes.subarray(jpegPos, Math.min(payloadEnd, jpegPos + 262_144));
        }
      } else if (
        boxType === 'moov' ||
        boxType === 'uuid' ||
        boxType === 'CNCV' ||
        boxType === 'trak'
      ) {
        // Canon uuid container starts after 16-byte UUID header
        const childStart = boxType === 'uuid' ? Math.min(payloadEnd, payloadStart + 16) : payloadStart;
        walkBoxes(childStart, payloadEnd, depth + 1);
      }
      pos += size;
    }
  };

  walkBoxes(0, bytes.byteLength, 0);
  return out;
}

/**
 * Finds the start offset of an embedded JPEG with APP1 Exif (preferred) or APP0 JFIF inside `bytes`.
 */
export function findEmbeddedJpegExifOffset(
  bytes: Uint8Array,
  startFrom = 0,
  endAt = bytes.byteLength
): number {
  let fallbackJpeg = -1;
  const limit = Math.min(bytes.byteLength, endAt) - 12;
  let pos = Math.max(0, startFrom);
  while (pos < limit) {
    const idx = bytes.indexOf(0xff, pos);
    if (idx === -1 || idx >= limit) break;
    if (bytes[idx + 1] === 0xd8 && bytes[idx + 2] === 0xff) {
      const marker = bytes[idx + 3];
      if (marker === 0xe1) {
        const isExif =
          bytes[idx + 6] === 0x45 &&
          bytes[idx + 7] === 0x78 &&
          bytes[idx + 8] === 0x69 &&
          bytes[idx + 9] === 0x66;
        if (isExif) return idx;
        if (fallbackJpeg === -1) fallbackJpeg = idx;
      } else if (marker === 0xe0 && fallbackJpeg === -1) {
        fallbackJpeg = idx;
      }
    }
    pos = idx + 1;
  }
  return fallbackJpeg;
}

export function hasGearExifFields(rawExif: Record<string, unknown> | null | undefined): boolean {
  if (!rawExif) return false;
  return Boolean(
    rawExif.Model ||
      rawExif.Make ||
      rawExif.LensModel ||
      rawExif.Lens ||
      rawExif.FocalLength ||
      rawExif.FNumber ||
      rawExif.ExposureTime
  );
}

export function mergeExifDicts(
  base: Record<string, unknown> | null,
  incoming: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!incoming) return base;
  if (!base) return { ...incoming };
  const merged: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(incoming)) {
    if (v !== undefined && v !== null && v !== '' && merged[k] === undefined) {
      merged[k] = v;
    }
  }
  return merged;
}

export function formatLensModel(rawExif: Record<string, unknown> | null | undefined): string {
  if (!rawExif) return '';
  const directCandidates = [
    rawExif.LensModel,
    rawExif.Lens,
    rawExif.UniqueLensModel,
    rawExif.LensSpec,
    rawExif.LensID,
  ];
  for (const cand of directCandidates) {
    if (typeof cand === 'string') {
      const clean = cand.replace(/\0/g, '').trim();
      if (clean && clean !== '----' && clean !== 'N/A' && clean !== 'Unknown') {
        return clean;
      }
    }
  }

  const info = rawExif.LensInfo;
  if (Array.isArray(info) && info.length >= 2) {
    const minFl = Number(info[0]);
    const maxFl = Number(info[1]);
    const minAp = info.length >= 3 ? Number(info[2]) : NaN;
    const maxAp = info.length >= 4 ? Number(info[3]) : NaN;
    if (Number.isFinite(minFl) && minFl > 0) {
      const flPart =
        Number.isFinite(maxFl) && maxFl > 0 && Math.abs(maxFl - minFl) >= 0.5
          ? `${Math.round(minFl)}-${Math.round(maxFl)}mm`
          : `${Math.round(minFl)}mm`;
      if (Number.isFinite(minAp) && minAp > 0) {
        const apPart =
          Number.isFinite(maxAp) && maxAp > 0 && Math.abs(maxAp - minAp) >= 0.05
            ? `F${Number(minAp.toFixed(1))}-${Number(maxAp.toFixed(1))}`
            : `F${Number(minAp.toFixed(1))}`;
        return `${flPart} ${apPart}`;
      }
      return flPart;
    }
  }
  return '';
}

export function formatIsoValue(rawExif: Record<string, unknown> | null | undefined): string {
  if (!rawExif) return '';
  const raw =
    rawExif.ISO ??
    rawExif.ISOSpeedRatings ??
    rawExif.PhotographicSensitivity ??
    rawExif.RecommendedExposureIndex;
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  const num = Number(candidate);
  return Number.isFinite(num) && num > 0 ? `ISO ${Math.round(num)}` : '';
}
