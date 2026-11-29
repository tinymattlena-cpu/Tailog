import exifr from 'exifr';
import {
  EXIFR_GEAR_PARSE_OPTIONS,
  extractCanonCr3Slices,
  findEmbeddedJpegExifOffset,
  formatIsoValue,
  formatLensModel,
  hasGearExifFields,
  mergeExifDicts,
  parseFujifilmRafJpegExtent,
} from './exifContainer';
import {
  FIELD_LIMITS,
  isRawFormat,
  type ExifMetadata,
} from '../types/aviation';

export type NormalizedBox = [number, number, number, number]; // [x1, y1, x2, y2] in [0, 1]

export interface CroppedRegionArtifact {
  base64: string;
  dataUrl: string;
  width: number;
  height: number;
  box: NormalizedBox;
}

export interface ParsedPhotoArtifacts {
  exif: ExifMetadata;
  recognitionBase64: string; // raw base64 without data: prefix (28px-aligned 1008px fast pass)
  alignedWidth: number;
  alignedHeight: number;
  hdRecognitionBase64: string; // raw base64 without data: prefix (1500px HD fallback pass)
  recognitionMimeType: 'image/jpeg';
  hdPreviewDataUrl: string; // data:image/jpeg;base64,... (<= 1500px)
  thumbnailDataUrl: string; // data:image/jpeg;base64,... (guaranteed <= 195KB for Firestore)
  dHash: string; // 64-bit visual perceptual fingerprint (16 hex chars) for burst clustering
  sharpnessScore: number; // Fast center-region Laplacian/gradient sharpness metric (higher = sharper)
  parseMs: number;
  extractionMethod: 'standard' | 'raf-header' | 'embedded-jpeg-scan' | 'exifr-thumbnail' | 'local-fs-preview';
  sourceImage?: HTMLImageElement; // Optional full-resolution decoded image for native-res 1:1 cropping
  preDetectedSmallSubject?: boolean;
  smallRegistrationCandidate?: boolean;
  estimatedSubjectAreaPercent?: number;
}

const STANDARD_BROWSER_FORMATS = new Set(['JPG', 'JPEG', 'PNG', 'WEBP', 'AVIF', 'GIF']);

export function getFileExtension(fileName: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) return 'JPG';
  return fileName.slice(dotIdx + 1).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'JPG';
}

function formatShutterSpeed(exposureTime: unknown): string {
  const val = Number(exposureTime);
  if (!Number.isFinite(val) || val <= 0) return '';
  if (val >= 1) {
    return `${val % 1 === 0 ? val : val.toFixed(1)}s`;
  }
  const denom = Math.round(1 / val);
  return denom > 0 ? `1/${denom}s` : `${val.toFixed(4)}s`;
}

function formatAperture(fNumber: unknown): string {
  const val = Number(fNumber);
  if (!Number.isFinite(val) || val <= 0) return '';
  return `f/${val % 1 === 0 ? val : val.toFixed(1)}`;
}

function formatFocalLength(focal: unknown, focal35: unknown): string {
  const f = Number(focal);
  const f35 = Number(focal35);
  if (Number.isFinite(f) && f > 0) {
    const base = `${Math.round(f)}mm`;
    if (Number.isFinite(f35) && f35 > 0 && Math.abs(f35 - f) >= 5) {
      return `${base} (等效 ${Math.round(f35)}mm)`;
    }
    return base;
  }
  if (Number.isFinite(f35) && f35 > 0) return `${Math.round(f35)}mm`;
  return '';
}

function formatDateLocal(date: Date): { capturedAt: string; capturedDate: string } {
  if (Number.isNaN(date.getTime())) {
    const now = new Date();
    return formatDateLocal(now);
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return {
    capturedAt: `${y}-${m}-${d}T${hh}:${mm}:${ss}`,
    capturedDate: `${y}-${m}-${d}`,
  };
}

function parseExifDate(rawVal: unknown, fallbackMs: number): { capturedAt: string; capturedDate: string } {
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    return formatDateLocal(rawVal);
  }
  if (typeof rawVal === 'string' && rawVal.trim()) {
    const normalized = rawVal.trim().replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T');
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) {
      return formatDateLocal(parsed);
    }
  }
  return formatDateLocal(new Date(fallbackMs || Date.now()));
}

/**
 * Computes a fast 64-bit difference hash (9x8 grayscale horizontal gradient).
 */
export function computeImageDHash(img: HTMLImageElement): string {
  const canvas = document.createElement('canvas');
  canvas.width = 9;
  canvas.height = 8;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, 9, 8);
  const { data } = ctx.getImageData(0, 0, 9, 8);

  const gray = new Float32Array(72);
  for (let i = 0; i < 72; i++) {
    const o = i * 4;
    gray[i] = data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114;
  }

  let hex = '';
  let nibble = 0;
  let bitCount = 0;
  for (let y = 0; y < 8; y++) {
    const row = y * 9;
    for (let x = 0; x < 8; x++) {
      const bit = gray[row + x] > gray[row + x + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bitCount++;
      if (bitCount === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bitCount = 0;
      }
    }
  }
  return hex;
}

export function hammingDistance64(hashA: string, hashB: string): number {
  if (!hashA || !hashB || hashA.length !== 16 || hashB.length !== 16) {
    return 64;
  }
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    let xor = parseInt(hashA[i], 16) ^ parseInt(hashB[i], 16);
    while (xor > 0) {
      dist += xor & 1;
      xor >>= 1;
    }
  }
  return dist;
}

/**
 * Extracts filename prefix and trailing numeric sequence for burst-sequence grouping
 * (e.g. "DSC00105.ARW" -> { prefix: "DSC", num: 105 }, "12.jpg" -> { prefix: "", num: 12 }).
 */
export function extractFilenameSequence(fileName: string): { prefix: string; num: number | null } {
  const base = fileName.replace(/\.[^.]+$/, '');
  const match = base.match(/^(.*?)(\d+)$/);
  if (!match) return { prefix: base.toLowerCase(), num: null };
  const num = Number.parseInt(match[2], 10);
  return {
    prefix: match[1].toLowerCase(),
    num: Number.isFinite(num) ? num : null,
  };
}

/**
 * Computes fast focus sharpness score on the center 64% crop (where the aircraft airframe lives),
 * using discrete 4-neighbor Laplacian variance normalized to a clean 0..99999 scale.
 * Takes < 4ms per frame on desktop browsers.
 */
export function computeImageSharpness(img: HTMLImageElement): number {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (srcW < 16 || srcH < 16) return 0;

  // Focus on center 64% region to ignore blurred sky/foreground edges
  const sx = Math.floor(srcW * 0.18);
  const sy = Math.floor(srcH * 0.18);
  const sw = Math.max(16, Math.floor(srcW * 0.64));
  const sh = Math.max(16, Math.floor(srcH * 0.64));

  const maxDim = 280;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(16, Math.round(sw * scale));
  const h = Math.max(16, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;

  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    gray[i] = data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114;
  }

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const lap =
        gray[idx - 1] +
        gray[idx + 1] +
        gray[idx - w] +
        gray[idx + w] -
        4 * gray[idx];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  return Math.min(99999, Math.round(variance * 10) / 10);
}

function alignTo28(val: number, minVal = 56): number {
  return Math.max(minVal, Math.round(val / 28) * 28);
}

/**
 * Renders a 28px-patch-aligned JPEG frame (native Qwen2.5-VL grid) so bbox_2d coordinates
 * returned by Qwen2.5-VL map accurately back onto the original full-resolution image!
 */
export function renderAlignedFrame(
  img: HTMLImageElement,
  maxEdge = 1008,
  quality = 0.82
): { dataUrl: string; base64: string; width: number; height: number } {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const dstW = alignTo28(srcW * scale, 112);
  const dstH = alignTo28(srcH * scale, 112);

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器 Canvas 上下文不可用');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, dstW, dstH);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return {
    dataUrl,
    base64: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
    width: dstW,
    height: dstH,
  };
}

interface SkySubjectDetection {
  cropRect: { cx0: number; cy0: number; cropW: number; cropH: number } | null;
  isSmallSubject: boolean;
  smallRegistrationCandidate: boolean;
  estimatedSubjectAreaPercent?: number;
}

/**
 * Probes a downsampled frame against sky/border background to detect:
 * 1) Genuine <= 10% tiny distant targets (to fast-skip AI recognition at 0 cost)
 * 2) Tight sky-trimmed subject bounding box so primary & HD passes focus pixels on the airframe.
 */
function detectSkySubjectRegion(
  img: HTMLImageElement,
  ignoreSmallSubjectSkip = false
): SkySubjectDetection {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (srcW < 64 || srcH < 64) {
    return { cropRect: null, isSmallSubject: false, smallRegistrationCandidate: false };
  }

  const probeW = 120;
  const probeH = Math.max(24, Math.round((srcH / srcW) * probeW));
  const pCanvas = document.createElement('canvas');
  pCanvas.width = probeW;
  pCanvas.height = probeH;
  const pCtx = pCanvas.getContext('2d', { willReadFrequently: true });
  if (!pCtx) {
    return { cropRect: null, isSmallSubject: false, smallRegistrationCandidate: false };
  }
  pCtx.drawImage(img, 0, 0, probeW, probeH);
  const { data } = pCtx.getImageData(0, 0, probeW, probeH);

  // Sample border sky/background pixels (top row + side top corners) and verify sky uniformity
  const samplesR: number[] = [];
  const samplesG: number[] = [];
  const samplesB: number[] = [];
  for (let x = 0; x < probeW; x += 2) {
    const iTop = x * 4;
    samplesR.push(data[iTop]);
    samplesG.push(data[iTop + 1]);
    samplesB.push(data[iTop + 2]);
  }
  samplesR.sort((a, b) => a - b);
  samplesG.sort((a, b) => a - b);
  samplesB.sort((a, b) => a - b);
  const mid = Math.floor(samplesR.length / 2);
  const bgR = samplesR[mid] ?? 160;
  const bgG = samplesG[mid] ?? 180;
  const bgB = samplesB[mid] ?? 200;

  const rowCounts = new Uint16Array(probeH);
  const colCounts = new Uint16Array(probeW);
  let activePixels = 0;
  for (let y = 1; y < probeH - 1; y++) {
    for (let x = 1; x < probeW - 1; x++) {
      const idx = (y * probeW + x) * 4;
      const dr = Math.abs(data[idx] - bgR);
      const dg = Math.abs(data[idx + 1] - bgG);
      const db = Math.abs(data[idx + 2] - bgB);
      const colorDist = dr + dg + db;
      const rightIdx = idx + 4;
      const downIdx = idx + probeW * 4;
      const edge =
        Math.abs(data[idx] - data[rightIdx]) +
        Math.abs(data[idx + 1] - data[rightIdx + 1]) +
        Math.abs(data[idx] - data[downIdx]) +
        Math.abs(data[idx + 1] - data[downIdx + 1]);
      if (colorDist > 52 || edge > 42) {
        rowCounts[y]++;
        colCounts[x]++;
        activePixels++;
      }
    }
  }

  let minX = probeW;
  let maxX = -1;
  let minY = probeH;
  let maxY = -1;
  for (let x = 0; x < probeW; x++) {
    if (colCounts[x] >= 2) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  for (let y = 0; y < probeH; y++) {
    if (rowCounts[y] >= 2) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX <= minX || maxY <= minY) {
    return { cropRect: null, isSmallSubject: false, smallRegistrationCandidate: false };
  }

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const totalProbePixels = probeW * probeH;
  const areaRatio = (boxW * boxH) / totalProbePixels;
  const activeRatio = activePixels / totalProbePixels;
  const maxSpanRatio = Math.max(boxW / probeW, boxH / probeH);
  const rawSubjectW = (boxW / probeW) * srcW;

  // Truly tiny distant speck (< 220px wide and tiny sky dot) -> fast-skip at 0 cost unless manual re-recognize
  const isSmallSubject =
    !ignoreSmallSubjectSkip &&
    areaRatio > 0 &&
    ((areaRatio <= 0.025 && maxSpanRatio <= 0.22 && activeRatio <= 0.018) ||
      (areaRatio <= 0.045 && maxSpanRatio <= 0.26 && rawSubjectW < 220));

  const estimatedSubjectAreaPercent =
    isSmallSubject || areaRatio <= 0.1
      ? Math.max(1, Math.min(10, Math.round(Math.max(activeRatio, areaRatio * 0.65) * 100)))
      : undefined;

  // Compact / distant aircraft with small tail registration (<= 34% frame or < 1800px crop width):
  // tighten crop padding & escalate directly to highest-precision HD model
  const smallRegistrationCandidate =
    !isSmallSubject &&
    areaRatio > 0 &&
    (areaRatio <= 0.34 || maxSpanRatio <= 0.56 || rawSubjectW < 1800);

  // Only crop when a real bounded subject surrounded by sky/empty space is detected (< 76% of frame)
  if (areaRatio < 0.015 || areaRatio > 0.76) {
    return {
      cropRect: null,
      isSmallSubject,
      smallRegistrationCandidate,
      estimatedSubjectAreaPercent,
    };
  }

  const padFracX = smallRegistrationCandidate ? 0.13 : 0.22;
  const padFracY = smallRegistrationCandidate ? 0.15 : 0.25;
  const padX = Math.max(6, Math.round(boxW * padFracX));
  const padY = Math.max(5, Math.round(boxH * padFracY));
  const cx0 = Math.max(0, Math.floor(((minX - padX) / probeW) * srcW));
  const cy0 = Math.max(0, Math.floor(((minY - padY) / probeH) * srcH));
  const cx1 = Math.min(srcW, Math.ceil(((maxX + 1 + padX) / probeW) * srcW));
  const cy1 = Math.min(srcH, Math.ceil(((maxY + 1 + padY) / probeH) * srcH));
  const cropW = Math.max(64, cx1 - cx0);
  const cropH = Math.max(64, cy1 - cy0);

  return {
    cropRect: { cx0, cy0, cropW, cropH },
    isSmallSubject,
    smallRegistrationCandidate,
    estimatedSubjectAreaPercent,
  };
}

function renderCroppedAlignedFrame(
  img: HTMLImageElement,
  cropRect: { cx0: number; cy0: number; cropW: number; cropH: number },
  maxEdge: number,
  quality: number
): { base64: string; width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(cropRect.cropW, cropRect.cropH));
  const rawW = Math.max(28, Math.round(cropRect.cropW * scale));
  const rawH = Math.max(28, Math.round(cropRect.cropH * scale));
  const dstW = Math.max(28, Math.round(rawW / 28) * 28);
  const dstH = Math.max(28, Math.round(rawH / 28) * 28);

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器 Canvas 上下文不可用');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    img,
    cropRect.cx0,
    cropRect.cy0,
    cropRect.cropW,
    cropRect.cropH,
    0,
    0,
    dstW,
    dstH
  );
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return {
    base64: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
    width: dstW,
    height: dstH,
  };
}

function renderCroppedJpeg(
  img: HTMLImageElement,
  cropRect: { cx0: number; cy0: number; cropW: number; cropH: number },
  maxDim: number,
  quality: number
): string {
  const scale = Math.min(1, maxDim / Math.max(cropRect.cropW, cropRect.cropH));
  const dstW = Math.max(1, Math.round(cropRect.cropW * scale));
  const dstH = Math.max(1, Math.round(cropRect.cropH * scale));
  const outCanvas = document.createElement('canvas');
  outCanvas.width = dstW;
  outCanvas.height = dstH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    return renderResizedJpeg(img, maxDim, quality);
  }
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(
    img,
    cropRect.cx0,
    cropRect.cy0,
    cropRect.cropW,
    cropRect.cropH,
    0,
    0,
    dstW,
    dstH
  );
  return outCanvas.toDataURL('image/jpeg', quality);
}

/**
 * Lightweight Unsharp Mask + adaptive 2%–98% contrast stretch for backlit/hazy aircraft registration crops.
 */
function enhanceCropCanvasForOcr(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const { width, height } = canvas;
  if (width < 8 || height < 8) return;

  const imgData = ctx.getImageData(0, 0, width, height);
  const src = imgData.data;
  const pixelCount = width * height;

  // 1. Histogram-based gentle contrast stretch (2%..98% luminance percentiles)
  const hist = new Uint32Array(256);
  for (let i = 0; i < src.length; i += 4) {
    const lum = Math.round(src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114);
    hist[lum]++;
  }
  const lowTarget = Math.floor(pixelCount * 0.02);
  const highTarget = Math.floor(pixelCount * 0.98);
  let acc = 0;
  let minLum = 0;
  let maxLum = 255;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= lowTarget) {
      minLum = b;
      break;
    }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= highTarget) {
      maxLum = b;
      break;
    }
  }

  const stretched = new Uint8ClampedArray(src.length);
  const range = maxLum - minLum;
  if (range >= 25 && range < 235) {
    // Blend 65% contrast stretch with 35% original to prevent clipping bright white fuselages
    const invRange = 255 / range;
    for (let i = 0; i < src.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const s = (src[i + c] - minLum) * invRange;
        stretched[i + c] = Math.max(0, Math.min(255, src[i + c] * 0.35 + s * 0.65));
      }
      stretched[i + 3] = 255;
    }
  } else {
    stretched.set(src);
  }

  // 2. Mild 3x3 Unsharp Mask (sharpens registration letter edges without adding heavy noise)
  const out = new Uint8ClampedArray(stretched.length);
  out.set(stretched);
  const amount = 0.55;
  const rowStride = width * 4;

  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * rowStride;
    for (let x = 1; x < width - 1; x++) {
      const idx = rowOff + x * 4;
      for (let c = 0; c < 3; c++) {
        const center = stretched[idx + c];
        const avg =
          (stretched[idx - rowStride + c] +
            stretched[idx + rowStride + c] +
            stretched[idx - 4 + c] +
            stretched[idx + 4 + c]) *
          0.25;
        const sharp = center + (center - avg) * amount;
        out[idx + c] = sharp < 0 ? 0 : sharp > 255 ? 255 : sharp;
      }
    }
  }

  imgData.data.set(out);
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Crops a normalized [x1, y1, x2, y2] box directly from the ORIGINAL high-resolution image
 * with generous context padding, upscale floor for tiny registrations, and OCR sharpening.
 */
export function cropAndEnhanceFromOriginal(
  img: HTMLImageElement,
  box: NormalizedBox,
  options?: { paddingRatio?: number; maxEdge?: number; enhance?: boolean }
): CroppedRegionArtifact {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const pad = options?.paddingRatio ?? 0.28;
  const maxEdge = options?.maxEdge ?? 896;

  const [bx1, by1, bx2, by2] = box;
  const bw = Math.max(0.04, bx2 - bx1);
  const bh = Math.max(0.04, by2 - by1);

  const nx1 = Math.max(0, bx1 - bw * pad);
  const ny1 = Math.max(0, by1 - bh * pad);
  const nx2 = Math.min(1, bx2 + bw * pad);
  const ny2 = Math.min(1, by2 + bh * pad);

  const sx = Math.floor(nx1 * srcW);
  const sy = Math.floor(ny1 * srcH);
  const sw = Math.max(24, Math.round((nx2 - nx1) * srcW));
  const sh = Math.max(24, Math.round((ny2 - ny1) * srcH));

  // Scale so tiny crops get upscaled modestly for clear vision tokens, while large crops stay <= maxEdge
  const longest = Math.max(sw, sh);
  const targetLongest = Math.min(maxEdge, Math.max(336, longest));
  const scale = targetLongest / longest;
  const dstW = alignTo28(sw * scale, 112);
  const dstH = alignTo28(sh * scale, 84);

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器 Canvas 上下文不可用');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dstW, dstH);

  if (options?.enhance !== false) {
    enhanceCropCanvasForOcr(canvas);
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  return {
    dataUrl,
    base64: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
    width: dstW,
    height: dstH,
    box: [nx1, ny1, nx2, ny2],
  };
}

/**
 * Generates high-resolution smart fuselage zoom crops when Stage 1 didn't localize a tight reg_bbox
 * (or for three-zone high-precision sweeps on distant/backlit aircraft).
 */
export function buildFallbackFuselageCrops(
  img: HTMLImageElement,
  aircraftBox?: NormalizedBox | null
): CroppedRegionArtifact[] {
  const [ax1, ay1, ax2, ay2] = aircraftBox || [0.06, 0.14, 0.94, 0.86];
  const aw = Math.max(0.2, ax2 - ax1);
  const ah = Math.max(0.15, ay2 - ay1);

  // Zone A: Left half of aircraft (captures rear fuselage & tail if flying right, or nose gear if flying left)
  const leftZone: NormalizedBox = [
    ax1,
    Math.max(0, ay1 + ah * 0.08),
    Math.min(1, ax1 + aw * 0.56),
    Math.min(1, ay2 - ah * 0.05),
  ];

  // Zone B: Right half of aircraft (captures rear fuselage & tail if flying left, or nose gear if flying right)
  const rightZone: NormalizedBox = [
    Math.max(0, ax1 + aw * 0.44),
    Math.max(0, ay1 + ah * 0.08),
    ax2,
    Math.min(1, ay2 - ah * 0.05),
  ];

  // Zone C: Tight aircraft center-fuselage crop
  const centerZone: NormalizedBox = [
    Math.max(0, ax1 + aw * 0.12),
    Math.max(0, ay1 + ah * 0.12),
    Math.min(1, ax2 - aw * 0.12),
    Math.min(1, ay2 - ah * 0.12),
  ];

  return [
    cropAndEnhanceFromOriginal(img, leftZone, { paddingRatio: 0.08, maxEdge: 896 }),
    cropAndEnhanceFromOriginal(img, rightZone, { paddingRatio: 0.08, maxEdge: 896 }),
    cropAndEnhanceFromOriginal(img, centerZone, { paddingRatio: 0.08, maxEdge: 896 }),
  ];
}

async function safeExifrParse(
  input: Blob | Uint8Array | ArrayBuffer,
  includeXmp = false
): Promise<Record<string, unknown> | null> {
  try {
    return (await exifr.parse(input, {
      ...EXIFR_GEAR_PARSE_OPTIONS,
      xmp: includeXmp,
    })) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

export async function extractExifMetadata(
  file: File,
  preset?: Partial<ExifMetadata>
): Promise<ExifMetadata> {
  const fileFormat = preset?.fileFormat || getFileExtension(file.name);
  let rawExif: Record<string, unknown> | null = null;

  const headSlice = file.size > 262_144 ? file.slice(0, 262_144) : file;
  rawExif = await safeExifrParse(headSlice, false);

  if (rawExif && !hasGearExifFields(rawExif)) {
    const xmpExif = await safeExifrParse(headSlice, true);
    rawExif = mergeExifDicts(rawExif, xmpExif);
  }

  // Fallback for non-TIFF RAW containers (Fujifilm .RAF, Canon .CR3, embedded JPEG previews)
  if (!rawExif || !hasGearExifFields(rawExif)) {
    try {
      const tinyHead = new Uint8Array(await file.slice(0, Math.min(file.size, 256)).arrayBuffer());
      const rafExtent = parseFujifilmRafJpegExtent(tinyHead);
      if (rafExtent && rafExtent.offset < file.size) {
        const rafSliceEnd = Math.min(
          file.size,
          rafExtent.offset + Math.min(rafExtent.length || 262_144, 262_144)
        );
        const rafSlice = file.slice(rafExtent.offset, rafSliceEnd);
        rawExif = mergeExifDicts(rawExif, await safeExifrParse(rafSlice, false));
      }
    } catch {
      // Ignore RAF slice read errors
    }
  }

  if ((!rawExif || !hasGearExifFields(rawExif)) && file.size > 256) {
    try {
      const scanCap = Math.min(file.size, 3_145_728);
      const scanBytes = new Uint8Array(await file.slice(0, scanCap).arrayBuffer());

      const cr3Slices = extractCanonCr3Slices(scanBytes);
      if (cr3Slices.cmt1) {
        rawExif = mergeExifDicts(rawExif, await safeExifrParse(cr3Slices.cmt1, false));
      }
      if (cr3Slices.cmt2) {
        rawExif = mergeExifDicts(rawExif, await safeExifrParse(cr3Slices.cmt2, false));
      }
      if (cr3Slices.prvwJpeg && !hasGearExifFields(rawExif)) {
        rawExif = mergeExifDicts(rawExif, await safeExifrParse(cr3Slices.prvwJpeg, false));
      }

      if (!rawExif || !hasGearExifFields(rawExif)) {
        const jpegOffset = findEmbeddedJpegExifOffset(scanBytes, 16);
        if (jpegOffset !== -1) {
          const jpegSub =
            jpegOffset + 262_144 <= scanBytes.byteLength
              ? scanBytes.subarray(jpegOffset, jpegOffset + 262_144)
              : file.slice(jpegOffset, Math.min(file.size, jpegOffset + 262_144));
          rawExif = mergeExifDicts(rawExif, await safeExifrParse(jpegSub, false));
        }
      }
    } catch {
      // Ignore container scan errors
    }
  }

  if (!rawExif && file.size > 262_144 && file.size <= 12_000_000) {
    rawExif = mergeExifDicts(rawExif, await safeExifrParse(file, true));
  }

  const dateSource =
    rawExif?.DateTimeOriginal ?? rawExif?.CreateDate ?? rawExif?.ModifyDate ?? preset?.capturedAt;
  const { capturedAt, capturedDate } = parseExifDate(dateSource, file.lastModified);

  const make = String(rawExif?.Make ?? preset?.cameraMake ?? '').trim();
  let model = String(rawExif?.Model ?? preset?.cameraModel ?? '').trim();
  if (make && model.toLowerCase().startsWith(make.toLowerCase())) {
    model = model.trim();
  }

  const lensModel = formatLensModel(rawExif) || preset?.lensModel || '';
  const focalLength =
    formatFocalLength(rawExif?.FocalLength, rawExif?.FocalLengthIn35mmFormat) ||
    preset?.focalLength ||
    '';
  const aperture = formatAperture(rawExif?.FNumber) || preset?.aperture || '';
  const shutterSpeed =
    formatShutterSpeed(rawExif?.ExposureTime) || preset?.shutterSpeed || '';
  const iso = formatIsoValue(rawExif) || preset?.iso || '';

  return {
    capturedAt: preset?.capturedAt || capturedAt,
    capturedDate: preset?.capturedDate || capturedDate,
    fileName: file.name,
    fileFormat,
    fileSizeBytes: preset?.fileSizeBytes ?? file.size,
    cameraMake: make,
    cameraModel: model,
    lensModel,
    focalLength,
    aperture,
    shutterSpeed,
    iso,
  };
}

async function tryExtractFujifilmRafPreview(file: File): Promise<Blob | null> {
  if (file.size < 128) return null;
  const headerBuf = await file.slice(0, 128).arrayBuffer();
  const bytes = new Uint8Array(headerBuf);
  const magic = String.fromCharCode(...bytes.slice(0, 15));
  if (!magic.startsWith('FUJIFILMCCD-RAW')) return null;

  const view = new DataView(headerBuf);
  const jpegOffset = view.getUint32(84, false);
  const jpegLength = view.getUint32(88, false);
  if (jpegOffset > 0 && jpegLength > 10_000 && jpegOffset + jpegLength <= file.size) {
    return file.slice(jpegOffset, jpegOffset + jpegLength, 'image/jpeg');
  }
  return null;
}

function inspectJpegFrameDimensions(bytes: Uint8Array, start: number, end: number): { width: number; height: number } {
  let i = start + 2;
  const limit = Math.min(end, start + 65536);
  while (i + 8 < limit) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    while (i < limit && bytes[i] === 0xff) i++;
    if (i >= limit) break;
    const marker = bytes[i++];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (i + 2 > limit) break;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2) break;
    if ((marker === 0xc0 || marker === 0xc2) && i + 7 < limit) {
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      return { width, height };
    }
    if (marker === 0xda) break;
    i += segLen;
  }
  return { width: 0, height: 0 };
}

async function scanLargestEmbeddedJpeg(file: File): Promise<Blob | null> {
  const maxScanBytes = Math.min(file.size, 36 * 1024 * 1024);
  const buffer = await file.slice(0, maxScanBytes).arrayBuffer();
  const bytes = new Uint8Array(buffer);

  interface Candidate {
    start: number;
    end: number;
    size: number;
    pixels: number;
  }

  const candidates: Candidate[] = [];
  const len = bytes.length;

  let i = 0;
  while (i < len - 4) {
    if (
      bytes[i] === 0xff &&
      bytes[i + 1] === 0xd8 &&
      bytes[i + 2] === 0xff &&
      (bytes[i + 3] === 0xe0 ||
        bytes[i + 3] === 0xe1 ||
        bytes[i + 3] === 0xdb ||
        bytes[i + 3] === 0xc0 ||
        bytes[i + 3] === 0xc4 ||
        bytes[i + 3] === 0xfe)
    ) {
      const start = i;
      let pos = start + 2;
      let foundSos = false;
      let end = -1;

      while (pos < len - 1) {
        if (!foundSos) {
          if (bytes[pos] !== 0xff) break;
          while (pos < len - 1 && bytes[pos] === 0xff) pos++;
          const marker = bytes[pos++];
          if (marker === 0xd9) {
            end = pos;
            break;
          }
          if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
          }
          if (pos + 2 > len) break;
          const segLen = (bytes[pos] << 8) | bytes[pos + 1];
          if (segLen < 2 || pos + segLen > len) break;
          pos += segLen;
          if (marker === 0xda) foundSos = true;
        } else {
          if (bytes[pos] === 0xff) {
            const next = bytes[pos + 1];
            if (next === 0xd9) {
              end = pos + 2;
              break;
            }
            if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
              pos += 2;
              continue;
            }
          }
          pos++;
          if (pos - start > 16 * 1024 * 1024) break;
        }
      }

      if (end > start) {
        const size = end - start;
        if (size >= 12_000) {
          const { width, height } = inspectJpegFrameDimensions(bytes, start, end);
          const pixels = width * height;
          if (width >= 240 && height >= 160) {
            candidates.push({ start, end, size, pixels });
          } else if (size >= 50_000) {
            candidates.push({ start, end, size, pixels: size });
          }
        }
        i = end;
        continue;
      }
    }
    i++;
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.pixels - a.pixels || b.size - a.size);
  const best = candidates[0];
  return new Blob([bytes.subarray(best.start, best.end)], { type: 'image/jpeg' });
}

export async function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解码提取的图像预览'));
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderResizedJpeg(
  img: HTMLImageElement,
  maxEdge: number,
  quality: number
): string {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器 Canvas 上下文不可用');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, dstW, dstH);
  return canvas.toDataURL('image/jpeg', quality);
}

function buildCloudSafeThumbnail(img: HTMLImageElement): string {
  const targetMaxLength = Math.min(195_000, FIELD_LIMITS.thumbnailDataUrl - 5000);
  const attempts: Array<{ maxEdge: number; quality: number }> = [
    { maxEdge: 760, quality: 0.76 },
    { maxEdge: 640, quality: 0.70 },
    { maxEdge: 520, quality: 0.62 },
    { maxEdge: 420, quality: 0.55 },
  ];

  for (const { maxEdge, quality } of attempts) {
    const dataUrl = renderResizedJpeg(img, maxEdge, quality);
    if (dataUrl.length <= targetMaxLength) {
      return dataUrl;
    }
  }
  return renderResizedJpeg(img, 360, 0.5);
}

export async function parsePreviewBlobToArtifacts(
  previewBlob: Blob,
  exif: ExifMetadata,
  extractionMethod: ParsedPhotoArtifacts['extractionMethod'],
  options?: {
    skipHdPreview?: boolean;
    skipRecognitionFrame?: boolean;
    keepSourceImage?: boolean;
    ignoreSmallSubjectSkip?: boolean;
    startedAt?: number;
  }
): Promise<ParsedPhotoArtifacts> {
  const startedAt = options?.startedAt ?? performance.now();
  const img = await decodeBlobToImage(previewBlob);

  const dHash = computeImageDHash(img);
  const sharpnessScore = computeImageSharpness(img);
  const skySubject = options?.skipRecognitionFrame
    ? null
    : detectSkySubjectRegion(img, Boolean(options?.ignoreSmallSubjectSkip));

  const isSmallReg = Boolean(skySubject?.smallRegistrationCandidate);
  const aligned = options?.skipRecognitionFrame || skySubject?.isSmallSubject
    ? { base64: '', width: 0, height: 0 }
    : skySubject?.cropRect
      ? renderCroppedAlignedFrame(
          img,
          skySubject.cropRect,
          isSmallReg ? 3200 : 2400,
          isSmallReg ? 0.93 : 0.88
        )
      : renderAlignedFrame(img, isSmallReg ? 3400 : 3000, isSmallReg ? 0.92 : 0.88);

  const hdPreviewDataUrl =
    options?.skipHdPreview || skySubject?.isSmallSubject
      ? ''
      : skySubject?.cropRect
        ? renderCroppedJpeg(img, skySubject.cropRect, 4500, isSmallReg ? 0.94 : 0.92)
        : renderResizedJpeg(img, 4500, 0.92);
  const hdRecognitionBase64 = hdPreviewDataUrl
    ? hdPreviewDataUrl.replace(/^data:image\/jpeg;base64,/, '')
    : aligned.base64;

  const thumbnailDataUrl = buildCloudSafeThumbnail(img);

  return {
    exif,
    recognitionBase64: aligned.base64,
    alignedWidth: aligned.width,
    alignedHeight: aligned.height,
    hdRecognitionBase64,
    recognitionMimeType: 'image/jpeg',
    hdPreviewDataUrl,
    thumbnailDataUrl,
    dHash,
    sharpnessScore,
    parseMs: Math.max(1, Math.round(performance.now() - startedAt)),
    extractionMethod,
    sourceImage: options?.keepSourceImage ? img : undefined,
    preDetectedSmallSubject: skySubject?.isSmallSubject || undefined,
    smallRegistrationCandidate: skySubject?.smallRegistrationCandidate || undefined,
    estimatedSubjectAreaPercent: skySubject?.estimatedSubjectAreaPercent,
  };
}

export async function parseAviationPhotoFile(
  file: File,
  preset?: Partial<ExifMetadata>,
  options?: {
    preExtractedExif?: ExifMetadata;
    skipHdPreview?: boolean;
    skipRecognitionFrame?: boolean;
    keepSourceImage?: boolean;
    ignoreSmallSubjectSkip?: boolean;
  }
): Promise<ParsedPhotoArtifacts> {
  const startedAt = performance.now();
  const ext = options?.preExtractedExif?.fileFormat || preset?.fileFormat || getFileExtension(file.name);
  const exif = options?.preExtractedExif || (await extractExifMetadata(file, preset));

  let previewBlob: Blob | null = null;
  let extractionMethod: ParsedPhotoArtifacts['extractionMethod'] = 'standard';

  if (STANDARD_BROWSER_FORMATS.has(ext) && !isRawFormat(ext)) {
    previewBlob = file;
    extractionMethod = 'standard';
  } else {
    if (ext === 'RAF') {
      previewBlob = await tryExtractFujifilmRafPreview(file);
      if (previewBlob) extractionMethod = 'raf-header';
    }

    if (!previewBlob) {
      previewBlob = await scanLargestEmbeddedJpeg(file);
      if (previewBlob) extractionMethod = 'embedded-jpeg-scan';
    }

    if (!previewBlob) {
      try {
        const thumbBuffer = await exifr.thumbnail(file);
        if (thumbBuffer && thumbBuffer.byteLength > 2000) {
          const safeCopy = new Uint8Array(thumbBuffer.byteLength);
          safeCopy.set(thumbBuffer);
          previewBlob = new Blob([safeCopy], { type: 'image/jpeg' });
          extractionMethod = 'exifr-thumbnail';
        }
      } catch {
        previewBlob = null;
      }
    }

    if (!previewBlob) {
      previewBlob = file;
      extractionMethod = 'standard';
    }
  }

  if (previewBlob && previewBlob !== file && (!exif.cameraModel || !exif.lensModel || !exif.focalLength)) {
    try {
      const previewExif = await safeExifrParse(
        previewBlob.size > 262_144 ? previewBlob.slice(0, 262_144) : previewBlob,
        true
      );
      if (previewExif) {
        if (!exif.cameraMake && previewExif.Make) {
          exif.cameraMake = String(previewExif.Make).trim();
        }
        if (!exif.cameraModel && previewExif.Model) {
          exif.cameraModel = String(previewExif.Model).trim();
        }
        if (!exif.lensModel) {
          exif.lensModel = formatLensModel(previewExif) || exif.lensModel;
        }
        if (!exif.focalLength) {
          exif.focalLength =
            formatFocalLength(previewExif.FocalLength, previewExif.FocalLengthIn35mmFormat) ||
            exif.focalLength;
        }
        if (!exif.aperture) {
          exif.aperture = formatAperture(previewExif.FNumber) || exif.aperture;
        }
        if (!exif.shutterSpeed) {
          exif.shutterSpeed = formatShutterSpeed(previewExif.ExposureTime) || exif.shutterSpeed;
        }
        if (!exif.iso) {
          exif.iso = formatIsoValue(previewExif) || exif.iso;
        }
      }
    } catch {
      // Non-fatal preview EXIF backfill
    }
  }

  try {
    return await parsePreviewBlobToArtifacts(previewBlob, exif, extractionMethod, {
      skipHdPreview: options?.skipHdPreview,
      skipRecognitionFrame: options?.skipRecognitionFrame,
      keepSourceImage: options?.keepSourceImage,
      ignoreSmallSubjectSkip: options?.ignoreSmallSubjectSkip,
      startedAt,
    });
  } catch {
    throw new Error(
      `无法从 ${ext} 文件中提取有效预览图（部分无内嵌预览的特殊 RAW 格式需先导出 JPG/DNG）。`
    );
  }
}
