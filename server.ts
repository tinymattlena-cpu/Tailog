import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import exifr from 'exifr';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  deriveAircraftFamilyFromText,
  getFleetDbStatus,
  importCustomFleetCsv,
  initFleetDatabase,
  normalizeReg,
  setAutoDailyUpdateEnabled,
  startDailyFleetSyncScheduler,
  syncGlobalFleetDb,
  verifyFleetZeroAiQuota,
  type FleetVerifyResult,
} from './server/fleetDb.ts';
import {
  getLiveryHistoryStatus,
  importLiveryHistoryCsv,
  initLiveryHistoryDb,
  lookupHistoricalLivery,
  recordVerifiedLiverySighting,
} from './server/liveryHistoryDb.ts';
import { validateAircraftRegistration } from './src/lib/registrationRules.ts';
import {
  EXIFR_GEAR_PARSE_OPTIONS,
  extractCanonCr3Slices,
  findEmbeddedJpegExifOffset,
  formatIsoValue,
  formatLensModel,
  hasGearExifFields,
  mergeExifDicts,
  parseFujifilmRafJpegExtent,
} from './src/lib/exifContainer.ts';
import { normalizeAircraftFamily } from './src/types/aviation.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
let FAST_GEMINI_MODEL = process.env.GEMINI_FAST_MODEL || 'gemini-3.1-flash-lite';
let ACCURATE_GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
let activeLocalVlmBaseUrl = '';
let activeLocalVlmModel = '';
let activeLocalVlmHdModel = '';
let LOCAL_VLM_API_KEY = '';
let ZHIPU_API_KEY = (process.env.ZHIPU_API_KEY || process.env.CLOUD_VLM_API_KEY || '').trim();
let ZHIPU_BASE_URL = (
  process.env.ZHIPU_BASE_URL ||
  process.env.CLOUD_VLM_BASE_URL ||
  'https://open.bigmodel.cn/api/paas/v4'
)
  .trim()
  .replace(/\/+$/, '');
let ZHIPU_MODEL = (process.env.ZHIPU_MODEL || process.env.CLOUD_VLM_MODEL || 'glm-4.1v-thinking-flash').trim();
let ZHIPU_HD_MODEL = (
  process.env.ZHIPU_HD_MODEL ||
  process.env.CLOUD_VLM_HD_MODEL ||
  ZHIPU_MODEL
).trim();
const ENABLE_LOCAL_FS_SCAN = process.env.ENABLE_LOCAL_FS_SCAN === 'true';
const LOCAL_SCAN_ROOT = (process.env.LOCAL_SCAN_ROOT || '').trim();
let lastScannedLocalDir = '';
const LOCAL_ROOTS_FILE = path.join(__dirname, 'data', 'local-roots.json');
let rememberedLocalRoots: string[] = [];
let localRootsLoaded = false;

async function ensureLocalRootsLoaded(): Promise<string[]> {
  if (!localRootsLoaded) {
    localRootsLoaded = true;
    try {
      const raw = await fs.readFile(LOCAL_ROOTS_FILE, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        rememberedLocalRoots = parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 30);
      }
    } catch {
      rememberedLocalRoots = [];
    }
  }
  return rememberedLocalRoots;
}

async function rememberLocalRoot(dirPath: string): Promise<void> {
  const clean = dirPath.trim();
  if (!clean) return;
  await ensureLocalRootsLoaded();
  const normalized = path.resolve(clean);
  if (!rememberedLocalRoots.includes(normalized)) {
    rememberedLocalRoots = [normalized, ...rememberedLocalRoots].slice(0, 30);
    try {
      await fs.mkdir(path.dirname(LOCAL_ROOTS_FILE), { recursive: true });
      await fs.writeFile(LOCAL_ROOTS_FILE, JSON.stringify(rememberedLocalRoots, null, 2), 'utf8');
    } catch {
      // Non-fatal
    }
  }
}

type StageApiProvider = 'auto-gemini-first' | 'gemini' | 'zhipu' | 'local';
const VALID_STAGE_PROVIDERS = new Set<StageApiProvider>([
  'auto-gemini-first',
  'gemini',
  'zhipu',
  'local',
]);
function sanitizeStageProvider(val: unknown, fallback: StageApiProvider): StageApiProvider {
  return typeof val === 'string' && VALID_STAGE_PROVIDERS.has(val as StageApiProvider)
    ? (val as StageApiProvider)
    : fallback;
}
let stagePrimaryProvider: StageApiProvider = sanitizeStageProvider(
  process.env.STAGE_PRIMARY_PROVIDER,
  'zhipu'
);
let stageCropProvider: StageApiProvider = sanitizeStageProvider(
  process.env.STAGE_CROP_PROVIDER,
  'zhipu'
);
let stageHdProvider: StageApiProvider = sanitizeStageProvider(
  process.env.STAGE_HD_PROVIDER,
  'zhipu'
);

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 16_000_000;
const MAX_CSV_IMPORT_LENGTH = 15_000_000;
const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._:/-]{1,120}$/;

const ALLOWED_PHOTO_EXTENSIONS = new Set([
  '.cr2',
  '.cr3',
  '.crw',
  '.nef',
  '.nrw',
  '.arw',
  '.sr2',
  '.raf',
  '.rw2',
  '.orf',
  '.dng',
  '.pef',
  '.srw',
  '.3fr',
  '.x3f',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);

const STANDARD_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MAX_LOCAL_SCAN_FILES = 20_000;

type EngineMode = 'hybrid' | 'local-zero-quota' | 'local-offline' | 'cloud-fast';

interface RecognizeRequestBody {
  imageBase64?: unknown;
  hdImageBase64?: unknown;
  cropImageBase64?: unknown;
  mimeType?: unknown;
  fileName?: unknown;
  capturedDate?: unknown;
  exifSummary?: unknown;
  engineMode?: unknown;
  useRegistryLookup?: unknown;
  autoVerifyOnRegistryMiss?: unknown;
  forceHdReview?: unknown;
  smallRegistration?: unknown;
  localModelOverride?: unknown;
}

interface AviationRecognitionOutput {
  registration: string;
  aircraftModel: string;
  aircraftFamily: string;
  icaoTypeCode: string;
  manufacturer: string;
  airline: string;
  livery: string;
  confidence: 'high' | 'medium' | 'low';
  recognitionNotes: string;
  builtDate?: string;
  firstFlightDate?: string;
  aircraftAgeText?: string;
  msn?: string;
  lineNumber?: string;
  icaoHex?: string;
  engines?: string;
  operatorIcao?: string;
  fleetVerified?: boolean;
  fleetConflict?: boolean;
  fleetConflictType?: 'family-mismatch' | 'historical-reuse';
  fleetConflictDetail?: string;
  isSmallSubject?: boolean;
  subjectAreaPercent?: number;
  unreadableRegistration?: boolean;
  unreadableReason?: string;
  registrationSize?: 'tiny' | 'normal';
  invalidRegistrationFormat?: boolean;
  invalidRegistrationReason?: string;
}

const ANTI_HALLUCINATION_POLICY = `Strict Anti-Hallucination Policy:
- ONLY output a registration if you can actually see the characters painted on the aircraft fuselage, tail fin, underwing, or nose gear door in THIS image.
- STRICTLY FORBIDDEN to guess, invent, or fabricate a registration from the airline livery, aircraft model, or memory when no registration text is clearly visible.
- If the photo has NO visible registration text (e.g. head-on view, pure sky/background, distant silhouette, obscured or blurred text), you MUST return registration="未识别", unreadableRegistration=true, confidence="low".
- NEVER output partial prefixes or placeholder masks.`;

const FAST_SYSTEM_INSTRUCTION = `You are an expert aviation spotting registration reader.
Read the aircraft registration (tail number) and aircraft details from the photo accurately without guessing.
${ANTI_HALLUCINATION_POLICY}
Rules:
1. registration: Inspect rear fuselage, underwing, nose gear door, tail, and upper fin carefully. Uppercase ASCII letters/digits/hyphens only. Watch out for similar glyphs (0 vs O, 8 vs B, 5 vs S, I vs 1, 7 vs 9, 3 vs 9, 5 vs 6). If the characters are genuinely visible and readable, output the full registration; if no registration is visible or characters cannot be read, return "未识别" with confidence "low".
2. aircraftModel, aircraftFamily, icaoTypeCode, manufacturer: Best concise commercial/military/GA ID based on the visible airframe (engines count, winglets, upper deck hump, nose/tail shape).
3. airline, livery: Identify the airline operator name in THIS photo; leave livery as "" (official livery is populated from local database).
4. confidence: "high" (sharp and clear), "medium" (slightly small/soft/angled but all characters legible), or "low" (uncertain or "未识别").
5. recognitionNotes: 1 brief Chinese phrase (<80 chars) stating where the registration was read (or why none is visible).
6. subjectAreaPercent & isSmallSubject: Estimate integer subjectAreaPercent (1-100) for how much of the image frame area the main aircraft occupies. ONLY set isSmallSubject=true when the aircraft is truly a tiny distant dot (<= 8% of the image area) AND completely unreadable.
7. unreadableRegistration & unreadableReason: Set unreadableRegistration=true and registration="未识别" whenever no registration text is visible or characters cannot be read.
8. registrationSize: Return "tiny" if registration characters occupy very few pixels so an HD close-up pass would help confirm them; otherwise "normal".`;

const HD_VERIFY_SYSTEM_INSTRUCTION = `You are a senior aviation spotting verifier performing a high-resolution verification pass.
Carefully inspect the rear fuselage, underwing, nose gear doors, tail fin, engine cowling, and cockpit window frame.
${ANTI_HALLUCINATION_POLICY}
Pay close attention to easily confused characters (B/8, D/0/O, F/E, H/N, K/X, S/5, Z/2, 1/I, G/6, 7/9, 3/9, 5/6) and verify exact aircraft subtype from visible airframe cues.
Rules:
1. registration: Output the full registration actually visible on the airframe in THIS high-res image (uppercase ASCII letters/digits/hyphens only). NEVER invent a registration from airline livery. If no registration is visible or characters are unreadable, return "未识别" and unreadableRegistration=true.
2. aircraftModel, aircraftFamily, icaoTypeCode, manufacturer: Exact variant.
3. airline, livery: Exact operator name; leave livery as "".
4. confidence: "high", "medium", or "low".
5. recognitionNotes: 1 brief Chinese phrase (<80 chars) describing the exact location and visual verification cues.
6. subjectAreaPercent & isSmallSubject: Integer 1-100; ONLY set isSmallSubject=true if aircraft <= 8% frame area AND unreadable.
7. unreadableRegistration & unreadableReason: Set unreadableRegistration=true and registration="未识别" when no registration is visible or characters cannot be read even in this high-resolution image.
8. registrationSize: "tiny" or "normal".`;

const PLACEHOLDER_OR_UNCERTAIN_REG_RE =
  /[?*？_]|^[-A-Z0-9]{1,3}-$|^[A-Z0-9]{1,3}-?X{2,}$|^(?:UNKNOWN|NONE|NULL|NA|UNREADABLE|ILLEGIBLE|PENDING|TBC|TBD)$/i;
const SELF_ADMITTED_UNREADABLE_NOTE_RE =
  /仅可见.{0,10}(?:开头|前缀|首字母|部分|片段)|只能看清.{0,10}(?:开头|前缀|首字母|部分)|开头带数字组合|难以辨认|无法(?:清晰|逐字|完全)?辨认|看不清.{0,8}注册号|无法确定.{0,6}(?:具体)?注册号|按.{0,6}推测|根据(?:涂装|航司).{0,6}推测/;

function hasUncertainRegistrationText(rawReg: string): boolean {
  const trimmed = rawReg.trim();
  if (!trimmed) return true;
  if (/未识别|无法|看不清|未知|待核|不明|模糊/.test(trimmed)) return true;
  const compact = trimmed.replace(/\s+/g, '');
  if (PLACEHOLDER_OR_UNCERTAIN_REG_RE.test(compact)) return true;
  // Single prefix letter like "F" or "B" alone is never a complete aircraft registration
  if (/^[A-Z]{1,2}-?$/.test(compact)) return true;
  return false;
}

function clampStr(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function normalizeRecognitionOutput(raw: Record<string, unknown>): AviationRecognitionOutput {
  const regRaw = clampStr(raw.registration, 32, '未识别');
  const rawNotes = clampStr(raw.recognitionNotes, 500, '');
  const selfContradictedNotes = SELF_ADMITTED_UNREADABLE_NOTE_RE.test(rawNotes);
  const regUncertain = hasUncertainRegistrationText(regRaw);
  const regNormalized = regUncertain ? '未识别' : normalizeReg(regRaw);

  const confRaw = typeof raw.confidence === 'string' ? raw.confidence.toLowerCase().trim() : 'low';
  const confidence: 'high' | 'medium' | 'low' =
    confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'low';

  const rawPct = typeof raw.subjectAreaPercent === 'number'
    ? raw.subjectAreaPercent
    : typeof raw.subjectAreaPercent === 'string'
      ? Number(raw.subjectAreaPercent)
      : NaN;
  const subjectAreaPercent =
    Number.isFinite(rawPct) && rawPct > 0 && rawPct <= 100 ? Math.round(rawPct) : undefined;
  const hasLegibleReg = !regUncertain && regNormalized !== '未识别';
  const explicitUnreadable = raw.unreadableRegistration === true;
  // Never treat an aircraft occupying >10% of the frame (or with a clearly read registration) as a <=10% tiny target
  const isSmallSubject =
    !hasLegibleReg &&
    subjectAreaPercent !== undefined &&
    subjectAreaPercent <= 10 &&
    (raw.isSmallSubject === true || subjectAreaPercent <= 8);
  const unreadableRegistration =
    explicitUnreadable || isSmallSubject || selfContradictedNotes || (regUncertain && /[?*？_]/.test(regRaw));
  const unreadableReason = clampStr(
    raw.unreadableReason,
    80,
    isSmallSubject
      ? `飞机占比约 ${subjectAreaPercent ?? '≤10'}%`
      : selfContradictedNotes
        ? '仅见模糊局部字符，禁止推测补全'
        : '注册号过小或模糊，无法逐字确认'
  );

  const finalReg = unreadableRegistration ? '未识别' : regNormalized;

  return {
    registration: finalReg,
    aircraftModel: clampStr(raw.aircraftModel, 120, '未知机型'),
    aircraftFamily: normalizeAircraftFamily(
      clampStr(raw.aircraftFamily, 64, ''),
      clampStr(raw.aircraftModel, 120, ''),
      clampStr(raw.icaoTypeCode, 16, ''),
      clampStr(raw.manufacturer, 64, '')
    ),
    icaoTypeCode: clampStr(raw.icaoTypeCode, 16, '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
    manufacturer: clampStr(raw.manufacturer, 64, '未知'),
    airline: clampStr(raw.airline, 100, '未知航司'),
    livery: '',
    confidence:
      unreadableRegistration || (finalReg === '未识别' && confidence === 'high') ? 'low' : confidence,
    recognitionNotes: isSmallSubject
      ? `飞机画面占比约 ${subjectAreaPercent ?? '≤10'}%（≤1/10），已单独标记并跳过识别`
      : unreadableRegistration
        ? `${unreadableReason}（宁缺毋滥，已标为未识别）`
        : rawNotes || '视觉识别完成。',
    isSmallSubject: isSmallSubject || undefined,
    subjectAreaPercent,
    unreadableRegistration: unreadableRegistration || undefined,
    unreadableReason: unreadableRegistration ? unreadableReason : undefined,
    registrationSize:
      typeof raw.registrationSize === 'string' && raw.registrationSize.toLowerCase().trim() === 'tiny'
        ? 'tiny'
        : undefined,
  };
}

function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|begin_of_box\|>|<\|end_of_box\|>/g, '')
    .trim();
  const unfenced = cleaned
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as Record<string, unknown>;
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    const slice = start >= 0 && end > start ? unfenced.slice(start, end + 1) : unfenced;
    try {
      return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1')) as Record<string, unknown>;
    } catch {
      // Resilient field-level fallback when VLM puts unescaped quotes inside string values
      const out: Record<string, unknown> = {};
      const strKeys = [
        'registration',
        'aircraftModel',
        'aircraftFamily',
        'icaoTypeCode',
        'manufacturer',
        'airline',
        'livery',
        'confidence',
        'recognitionNotes',
        'unreadableReason',
      ];
      for (const k of strKeys) {
        const m = slice.match(new RegExp(`"${k}"\\s*:\\s*"([^"\\r\\n]*)"`, 'i'));
        if (m) out[k] = m[1];
      }
      const boolKeys = ['isSmallSubject', 'unreadableRegistration'];
      for (const k of boolKeys) {
        const m = slice.match(new RegExp(`"${k}"\\s*:\\s*(true|false)`, 'i'));
        if (m) out[k] = m[1].toLowerCase() === 'true';
      }
      const numMatch = slice.match(/"subjectAreaPercent"\s*:\s*(\d+)/i);
      if (numMatch) out.subjectAreaPercent = Number(numMatch[1]);
      if (Object.keys(out).length > 0) return out;
      throw new Error('模型返回的 JSON 格式无法解析');
    }
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 2400): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'TailogAviation/2.0 (+https://taillog.app/contact)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function mergeVisionWithFleetVerify(
  vision: AviationRecognitionOutput,
  verified: FleetVerifyResult | null,
  capturedDate?: string
): AviationRecognitionOutput {
  // On family-mismatch conflict (non-historical-reuse), prefer the registry's aircraft metadata on the photo page
  // while keeping fleetConflict=true + confidence='low' so the user can review/confirm in 1 click.
  if (verified && !verified.found && verified.conflictDetected) {
    const conflictPrefix =
      verified.conflictType === 'historical-reuse'
        ? '[历史注册号重用冲突·待复核]'
        : '[机型冲突·待复核]';
    const detail = verified.conflictDetail || verified.resolutionTrace;
    const conflictNote = `${conflictPrefix} ${detail}`;
    const mergedNotes = vision.recognitionNotes
      ? `${conflictNote} · ${vision.recognitionNotes}`.slice(0, 500)
      : conflictNote.slice(0, 500);
    const preferDbFields =
      verified.conflictType !== 'historical-reuse' &&
      Boolean(verified.aircraftModel || verified.aircraftFamily || verified.airline || verified.icaoHex);
    const dbModel = preferDbFields ? verified.aircraftModel || vision.aircraftModel : vision.aircraftModel;
    const dbMfg = preferDbFields ? verified.manufacturer || vision.manufacturer : vision.manufacturer;
    const dbIcao = preferDbFields ? verified.icaoTypeCode || vision.icaoTypeCode : vision.icaoTypeCode;
    const dbFamily = preferDbFields
      ? normalizeAircraftFamily(
          verified.aircraftFamily || vision.aircraftFamily,
          dbModel,
          dbIcao,
          dbMfg
        )
      : vision.aircraftFamily;

    return {
      ...vision,
      registration: preferDbFields
        ? clampStr(verified.registration, 32, vision.registration)
        : vision.registration,
      aircraftModel: clampStr(dbModel, 120, vision.aircraftModel),
      aircraftFamily: clampStr(dbFamily, 64, vision.aircraftFamily),
      icaoTypeCode: clampStr(dbIcao, 16, vision.icaoTypeCode),
      manufacturer: clampStr(dbMfg, 64, vision.manufacturer),
      airline:
        preferDbFields && verified.airline
          ? clampStr(verified.airline, 100, vision.airline)
          : vision.airline,
      builtDate:
        preferDbFields && verified.builtDate ? clampStr(verified.builtDate, 32) : vision.builtDate,
      firstFlightDate:
        preferDbFields && verified.firstFlightDate
          ? clampStr(verified.firstFlightDate, 32)
          : vision.firstFlightDate,
      aircraftAgeText:
        preferDbFields && verified.aircraftAgeText
          ? clampStr(verified.aircraftAgeText, 32)
          : vision.aircraftAgeText,
      msn: preferDbFields && (verified.msn || verified.cn) ? clampStr(verified.msn || verified.cn, 32) : vision.msn,
      lineNumber:
        preferDbFields && verified.lineNumber ? clampStr(verified.lineNumber, 24) : vision.lineNumber,
      icaoHex: preferDbFields && verified.icaoHex ? clampStr(verified.icaoHex, 16) : vision.icaoHex,
      engines: preferDbFields && verified.engines ? clampStr(verified.engines, 64) : vision.engines,
      operatorIcao:
        preferDbFields && verified.operatorIcao
          ? clampStr(verified.operatorIcao, 16)
          : vision.operatorIcao,
      confidence: 'low',
      fleetConflict: true,
      fleetConflictType: verified.conflictType || 'family-mismatch',
      fleetConflictDetail: detail.slice(0, 260),
      recognitionNotes: mergedNotes,
    };
  }

  const mergedReg = verified?.found ? verified.registration || vision.registration : vision.registration;
  const histLivery =
    mergedReg && mergedReg !== '未识别' && capturedDate
      ? lookupHistoricalLivery(mergedReg, capturedDate)
      : null;

  if (!verified || !verified.found) {
    if (!histLivery) {
      return { ...vision, livery: '' };
    }
    return {
      ...vision,
      airline:
        histLivery.airline && (!vision.airline || vision.airline === '未知航司')
          ? histLivery.airline
          : vision.airline,
      livery: histLivery.livery,
      recognitionNotes: `${vision.recognitionNotes} · 本地官方涂装库按 ${capturedDate} 匹配 (${histLivery.periodLabel})`.slice(
        0,
        500
      ),
    };
  }

  const mergedModel = verified.aircraftModel || vision.aircraftModel;
  const mergedManufacturer = verified.manufacturer || vision.manufacturer;
  const mergedFamily = normalizeAircraftFamily(
    verified.aircraftFamily || vision.aircraftFamily,
    mergedModel,
    verified.icaoTypeCode || vision.icaoTypeCode,
    mergedManufacturer
  );
  const mergedIcao = verified.icaoTypeCode || vision.icaoTypeCode;

  let mergedAirline = histLivery?.airline || vision.airline;
  if (!mergedAirline || mergedAirline === '未知航司') {
    mergedAirline = verified.airline || '未知航司';
  } else if (
    !histLivery?.airline &&
    verified.airline &&
    !mergedAirline.toLowerCase().includes(verified.airline.toLowerCase()) &&
    mergedAirline.length + verified.airline.length + 3 <= 100
  ) {
    if (!mergedAirline.includes('(')) {
      mergedAirline = `${mergedAirline} (${verified.airline})`;
    }
  }

  // Strictly use official livery from local DB when matched; otherwise leave empty (no descriptive text)
  const mergedLivery = histLivery?.livery || '';

  const liveryNote = histLivery
    ? ` · 本地官方涂装库按 ${capturedDate} 匹配 (${histLivery.periodLabel})`
    : '';
  const tag = `${verified.resolutionTrace}${verified.msn || verified.cn ? ` (MSN ${verified.msn || verified.cn})` : ''}${liveryNote}`;
  const notes = vision.recognitionNotes
    ? `${vision.recognitionNotes} · ${tag}`.slice(0, 500)
    : tag;

  return {
    ...vision,
    registration: clampStr(mergedReg, 32, vision.registration),
    aircraftModel: clampStr(mergedModel, 120, vision.aircraftModel),
    aircraftFamily: clampStr(mergedFamily, 64, vision.aircraftFamily),
    icaoTypeCode: clampStr(mergedIcao, 16, vision.icaoTypeCode),
    manufacturer: clampStr(mergedManufacturer, 64, vision.manufacturer),
    airline: clampStr(mergedAirline, 100, vision.airline),
    livery: mergedLivery ? clampStr(mergedLivery, 120, '') : '',
    confidence: verified.found ? 'high' : vision.confidence,
    recognitionNotes: notes,
    fleetVerified: Boolean(verified.found && !verified.conflictDetected && verified.visualCorresponds !== false),
    fleetConflict: false,
    fleetConflictType: undefined,
    fleetConflictDetail: undefined,
    invalidRegistrationFormat: false,
    invalidRegistrationReason: undefined,
    builtDate: verified.builtDate ? clampStr(verified.builtDate, 32) : vision.builtDate,
    firstFlightDate: verified.firstFlightDate
      ? clampStr(verified.firstFlightDate, 32)
      : vision.firstFlightDate,
    aircraftAgeText: verified.aircraftAgeText
      ? clampStr(verified.aircraftAgeText, 40)
      : vision.aircraftAgeText,
    msn: verified.msn || verified.cn ? clampStr(verified.msn || verified.cn, 40) : vision.msn,
    lineNumber: verified.lineNumber ? clampStr(verified.lineNumber, 32) : vision.lineNumber,
    icaoHex: verified.icaoHex ? clampStr(verified.icaoHex, 16).toUpperCase() : vision.icaoHex,
    engines: verified.engines ? clampStr(verified.engines, 120) : vision.engines,
    operatorIcao: verified.operatorIcao
      ? clampStr(verified.operatorIcao, 16).toUpperCase()
      : vision.operatorIcao,
  };
}

function hasValidGeminiKey(): boolean {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

function hasValidCloudVlmKey(): boolean {
  return Boolean(ZHIPU_API_KEY && ZHIPU_API_KEY !== 'MY_ZHIPU_API_KEY');
}

function hasAnyCloudAiKey(): boolean {
  return hasValidGeminiKey() || hasValidCloudVlmKey();
}

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('MISSING_GEMINI_API_KEY');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

class GeminiRateLimitError extends Error {
  retryAfterMs: number;
  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.name = 'GeminiRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

function isGeminiRateLimitMessage(msg: string): boolean {
  return /429|1302|1305|速率限制|访问量过大|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(msg);
}

const RATE_LIMIT_COOLDOWN_MS = 10_000;

function parseRetryAfterMsFromError(_err: unknown, _streak: number): number {
  return RATE_LIMIT_COOLDOWN_MS;
}

class GeminiGlobalRateLimiter {
  private active = 0;
  private lastDispatchAt = 0;
  private cooldownUntil = 0;
  private consecutive429 = 0;
  private readonly maxConcurrent: number;
  private readonly minSpacingMs: number;
  private readonly waiters: Array<() => void> = [];

  constructor(maxConcurrent: number, minSpacingMs: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.minSpacingMs = Math.max(0, minSpacingMs);
  }

  getCooldownRemainingMs(): number {
    return Math.max(0, this.cooldownUntil - Date.now());
  }

  async acquire(): Promise<void> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    this.active += 1;

    try {
      const now = Date.now();
      const cooldownWait = Math.max(0, this.cooldownUntil - now);
      const spacingWait = Math.max(0, this.lastDispatchAt + this.minSpacingMs - now);
      const waitMs = Math.max(cooldownWait, spacingWait);
      if (waitMs > 0) {
        // Reserve our slot ahead so queued workers stagger smoothly instead of bursting together
        this.lastDispatchAt = now + waitMs;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      } else {
        this.lastDispatchAt = now;
      }
    } catch (err) {
      this.release();
      throw err;
    }
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }

  reportSuccess(): void {
    this.consecutive429 = 0;
  }

  reportRateLimit(err: unknown): number {
    this.consecutive429 += 1;
    const retryAfterMs = parseRetryAfterMsFromError(err, this.consecutive429);
    const targetUntil = Date.now() + retryAfterMs;
    if (targetUntil > this.cooldownUntil) {
      this.cooldownUntil = targetUntil;
    }
    return retryAfterMs;
  }
}

const GEMINI_MAX_CONCURRENCY = Math.min(
  6,
  Math.max(1, Number(process.env.GEMINI_MAX_CONCURRENCY) || 4)
);
const geminiRateLimiter = new GeminiGlobalRateLimiter(GEMINI_MAX_CONCURRENCY, 260);

async function recognizeWithGemini(
  imageBase64: string,
  mimeType: string,
  userPrompt: string,
  tier: 'fast' | 'hd-verify'
): Promise<{ output: AviationRecognitionOutput; modelUsed: string }> {
  const ai = createGeminiClient();
  const modelName = tier === 'hd-verify' ? ACCURATE_GEMINI_MODEL : FAST_GEMINI_MODEL;
  const thinkingLevel = tier === 'hd-verify' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
  const systemInstruction =
    tier === 'hd-verify' ? HD_VERIFY_SYSTEM_INSTRUCTION : FAST_SYSTEM_INSTRUCTION;

  const maxAttempts = 2;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await geminiRateLimiter.acquire();
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: imageBase64,
              },
            },
            {
              text: userPrompt,
            },
          ],
        },
        config: {
          systemInstruction,
          thinkingConfig: {
            thinkingLevel,
          },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              registration: { type: Type.STRING },
              aircraftModel: { type: Type.STRING },
              aircraftFamily: { type: Type.STRING },
              icaoTypeCode: { type: Type.STRING },
              manufacturer: { type: Type.STRING },
              airline: { type: Type.STRING },
              livery: { type: Type.STRING },
              confidence: { type: Type.STRING },
              recognitionNotes: { type: Type.STRING },
              isSmallSubject: { type: Type.BOOLEAN },
              subjectAreaPercent: { type: Type.INTEGER },
              unreadableRegistration: { type: Type.BOOLEAN },
              unreadableReason: { type: Type.STRING },
              registrationSize: { type: Type.STRING },
            },
            required: [
              'registration',
              'aircraftModel',
              'aircraftFamily',
              'icaoTypeCode',
              'manufacturer',
              'airline',
              'livery',
              'confidence',
              'recognitionNotes',
            ],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('模型返回为空');
      }
      const parsed = extractJsonObject(rawText);
      geminiRateLimiter.reportSuccess();
      return { output: normalizeRecognitionOutput(parsed), modelUsed: modelName };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);

      if (isGeminiRateLimitMessage(msg)) {
        const retryAfterMs = geminiRateLimiter.reportRateLimit(err);
        // Only perform one brief inline retry if wait is very short; otherwise return 429 + retryAfterMs
        // so the frontend adaptive queue backs off cleanly without tying up concurrent HTTP slots.
        if (attempt < maxAttempts && retryAfterMs <= 3_500) {
          await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
          continue;
        }
        throw new GeminiRateLimitError(
          '当前在线识别请求频率受限，队列已自动降速并将排队重试。',
          retryAfterMs
        );
      }

      const isTransient = msg.includes('503') || msg.includes('UNAVAILABLE');
      if (isTransient && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 900 * attempt));
        continue;
      }
      throw err;
    } finally {
      geminiRateLimiter.release();
    }
  }

  throw lastError instanceof Error ? lastError : new Error('视觉识别失败');
}

async function autoDetectLocalOllama(): Promise<void> {
  // 本地模型功能已精简剔除，不再探测 11434 端口
  return;
}

async function recognizeWithOpenAiVlm(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  label: string;
  imageBase64: string;
  mimeType: string;
  userPrompt: string;
  customSystemPrompt?: string;
}): Promise<{ output: AviationRecognitionOutput; candidates: string[]; modelUsed: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150_000);
  const isZhipu = params.baseUrl.includes('open.bigmodel.cn');
  const isAnthropic = params.baseUrl.includes('anthropic.com');
  const isOllamaLocal =
    /^https?:\/\/(127\.0\.0\.1|localhost):11434(\/v1)?$/i.test(params.baseUrl);
  const systemText =
    params.customSystemPrompt ||
    `${FAST_SYSTEM_INSTRUCTION}\nAlso include a "candidates" array with up to 2 alternative registration readings if any character is ambiguous. Respond ONLY with a valid JSON object.`;

  try {
    let content = '';
    if (isOllamaLocal) {
      const ollamaRoot = params.baseUrl.replace(/\/v1$/i, '');
      const response = await fetch(`${ollamaRoot}/api/chat`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: params.model,
          stream: false,
          think: false,
          format: 'json',
          options: { num_ctx: 10240, temperature: 0, top_p: 0.8 },
          messages: [
            { role: 'system', content: systemText },
            { role: 'user', content: params.userPrompt, images: [params.imageBase64] },
          ],
        }),
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`${params.label}请求失败 (${response.status}): ${errText.slice(0, 200)}`);
      }
      const data = (await response.json()) as { message?: { content?: string } };
      content = data.message?.content?.trim() || '';
    } else if (isAnthropic) {
      const endpoint = params.baseUrl.endsWith('/v1')
        ? `${params.baseUrl}/messages`
        : `${params.baseUrl}/v1/messages`;
      const response = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': params.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: 1024,
          temperature: 0,
          system: systemText,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: params.mimeType,
                    data: params.imageBase64,
                  },
                },
                { type: 'text', text: params.userPrompt },
              ],
            },
          ],
        }),
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`${params.label}请求失败 (${response.status}): ${errText.slice(0, 200)}`);
      }
      const data = (await response.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      content = data.content?.find((b) => b.type === 'text')?.text?.trim() || '';
    } else {
      const endpoint = `${params.baseUrl}/chat/completions`;
      const payload: Record<string, unknown> = {
        model: params.model,
        temperature: isZhipu ? 0.01 : 0,
        top_p: 0.8,
        messages: [
          { role: 'system', content: systemText },
          {
            role: 'user',
            content: [
              { type: 'text', text: params.userPrompt },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${params.mimeType};base64,${params.imageBase64}`,
                },
              },
            ],
          },
        ],
      };
      if (!isZhipu) {
        payload.response_format = { type: 'json_object' };
      }

      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${params.apiKey}`,
              Connection: 'close',
            },
            body: JSON.stringify(payload),
          });

          if (!response.ok) {
            const errText = await response.text().catch(() => '');
            const errMsg = `${params.label}请求失败 (${response.status}): ${errText.slice(0, 200)}`;
            if (response.status === 429 || /1302|1305/.test(errText)) {
              if (attempt < 2) {
                lastErr = new GeminiRateLimitError(errMsg, RATE_LIMIT_COOLDOWN_MS);
                await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
                continue;
              }
              throw new GeminiRateLimitError(errMsg, RATE_LIMIT_COOLDOWN_MS);
            }
            if (attempt < 2 && response.status >= 500) {
              lastErr = new Error(errMsg);
              await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
              continue;
            }
            throw new Error(errMsg);
          }

          const data = (await response.json()) as {
            choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
          };
          const msgObj = data.choices?.[0]?.message;
          content = msgObj?.content?.trim() || msgObj?.reasoning_content?.trim() || '';
          lastErr = null;
          break;
        } catch (err) {
          const baseMsg = err instanceof Error ? err.message : String(err);
          const causeObj = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
          const causeMsg =
            causeObj instanceof Error
              ? `${causeObj.message}${(causeObj as Error & { code?: string }).code ? ` (${(causeObj as Error & { code?: string }).code})` : ''}`
              : causeObj
                ? String(causeObj)
                : '';
          const detailedMsg = causeMsg && !baseMsg.includes(causeMsg) ? `${baseMsg}: ${causeMsg}` : baseMsg;
          const wrappedErr = err instanceof GeminiRateLimitError ? err : new Error(detailedMsg);
          lastErr = wrappedErr;

          if (
            attempt < 2 &&
            /fetch failed|ECONNRESET|ETIMEDOUT|UND_ERR|socket|network|other side closed/i.test(detailedMsg)
          ) {
            await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
            continue;
          }
          throw wrappedErr;
        }
      }
      if (lastErr) throw lastErr;
    }

    const parsed = extractJsonObject(content);
    const normalizedOut = normalizeRecognitionOutput(parsed);
    const candidates = normalizedOut.unreadableRegistration
      ? []
      : Array.isArray(parsed.candidates)
        ? parsed.candidates
            .filter((c): c is string => typeof c === 'string' && !hasUncertainRegistrationText(c))
            .map((c) => normalizeReg(c))
            .filter((c) => c !== '未识别')
            .slice(0, 3)
        : [];
    return {
      output: normalizedOut,
      candidates,
      modelUsed: `${params.label} (${params.model})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function recognizeWithLocalVlm(
  imageBase64: string,
  mimeType: string,
  userPrompt: string,
  modelOverride?: string,
  customSystemPrompt?: string
): Promise<{ output: AviationRecognitionOutput; candidates: string[]; modelUsed: string }> {
  if (!activeLocalVlmBaseUrl) {
    throw new Error('MISSING_LOCAL_VLM_CONFIG');
  }
  const activeModel =
    modelOverride && MODEL_NAME_PATTERN.test(modelOverride) ? modelOverride : activeLocalVlmModel;
  return recognizeWithOpenAiVlm({
    baseUrl: activeLocalVlmBaseUrl,
    apiKey: LOCAL_VLM_API_KEY,
    model: activeModel,
    label: 'Local VLM',
    imageBase64,
    mimeType,
    userPrompt,
    customSystemPrompt,
  });
}

const GEMINI_FREE_FAST_DAILY_CAP = Number(process.env.GEMINI_FREE_FAST_DAILY_CAP) || 450;
const GEMINI_FREE_HD_DAILY_CAP = Number(process.env.GEMINI_FREE_HD_DAILY_CAP) || 18;
const GEMINI_USAGE_FILE = path.join(__dirname, 'data', 'gemini-usage.json');
let geminiUsageDay = '';
let geminiFastCallsToday = 0;
let geminiHdCallsToday = 0;
let geminiCooldownUntil = 0;
let geminiUsageLoaded = false;

function getTodayDateKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function ensureGeminiUsageLoaded() {
  const today = getTodayDateKey();
  if (!geminiUsageLoaded) {
    geminiUsageLoaded = true;
    try {
      const raw = await fs.readFile(GEMINI_USAGE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as { day?: string; fastUsed?: number; hdUsed?: number };
      if (parsed.day === today) {
        geminiUsageDay = today;
        geminiFastCallsToday = Number(parsed.fastUsed) || 0;
        geminiHdCallsToday = Number(parsed.hdUsed) || 0;
        return;
      }
    } catch {
      // Fresh file will be created on first call
    }
  }
  if (geminiUsageDay !== today) {
    geminiUsageDay = today;
    geminiFastCallsToday = 0;
    geminiHdCallsToday = 0;
  }
}

async function persistGeminiUsage() {
  try {
    await fs.mkdir(path.dirname(GEMINI_USAGE_FILE), { recursive: true });
    await fs.writeFile(
      GEMINI_USAGE_FILE,
      JSON.stringify({
        day: geminiUsageDay || getTodayDateKey(),
        fastUsed: geminiFastCallsToday,
        hdUsed: geminiHdCallsToday,
      }),
      'utf8'
    );
  } catch {
    // Non-fatal
  }
}

function resetGeminiDailyCountersIfNeeded() {
  const today = getTodayDateKey();
  if (geminiUsageDay !== today) {
    geminiUsageDay = today;
    geminiFastCallsToday = 0;
    geminiHdCallsToday = 0;
  }
}

function canUseGeminiFreeTier(tier: 'fast' | 'hd-verify'): boolean {
  if (!hasValidGeminiKey()) return false;
  resetGeminiDailyCountersIfNeeded();
  if (Date.now() < geminiCooldownUntil) return false;
  if (tier === 'hd-verify') {
    return geminiHdCallsToday < GEMINI_FREE_HD_DAILY_CAP;
  }
  return geminiFastCallsToday < GEMINI_FREE_FAST_DAILY_CAP;
}

async function recognizeWithZhipuOnly(
  imageBase64: string,
  mimeType: string,
  userPrompt: string,
  tier: 'fast' | 'hd-verify' = 'fast',
  customSystemPrompt?: string
): Promise<{ output: AviationRecognitionOutput; candidates?: string[]; modelUsed: string }> {
  if (!hasValidCloudVlmKey()) {
    throw new Error('未配置智谱 API Key，请先在「本地模型」界面导入 ZHIPU_API_KEY。');
  }
  const cloudModel = tier === 'hd-verify' ? ZHIPU_HD_MODEL : ZHIPU_MODEL;
  const label = ZHIPU_BASE_URL.includes('open.bigmodel.cn') ? 'Zhipu AI' : 'Cloud VLM';
  const hdSysPrompt =
    customSystemPrompt ||
    (tier === 'hd-verify'
      ? `${HD_VERIFY_SYSTEM_INSTRUCTION}\nRespond ONLY with a valid JSON object.`
      : undefined);
  try {
    return await recognizeWithOpenAiVlm({
      baseUrl: ZHIPU_BASE_URL,
      apiKey: ZHIPU_API_KEY,
      model: cloudModel,
      label,
      imageBase64,
      mimeType,
      userPrompt,
      customSystemPrompt: hdSysPrompt,
    });
  } catch (zhipuErr) {
    const zMsg = zhipuErr instanceof Error ? zhipuErr.message : String(zhipuErr);
    if (cloudModel !== ZHIPU_MODEL && /429|1302|1305/.test(zMsg)) {
      return recognizeWithOpenAiVlm({
        baseUrl: ZHIPU_BASE_URL,
        apiKey: ZHIPU_API_KEY,
        model: ZHIPU_MODEL,
        label,
        imageBase64,
        mimeType,
        userPrompt,
        customSystemPrompt: hdSysPrompt,
      });
    }
    throw zhipuErr;
  }
}

async function recognizeWithCloudAi(
  imageBase64: string,
  mimeType: string,
  userPrompt: string,
  tier: 'fast' | 'hd-verify' = 'fast',
  customSystemPrompt?: string
): Promise<{ output: AviationRecognitionOutput; candidates?: string[]; modelUsed: string }> {
  await ensureGeminiUsageLoaded();
  if (canUseGeminiFreeTier(tier)) {
    try {
      if (tier === 'hd-verify') geminiHdCallsToday += 1;
      else geminiFastCallsToday += 1;
      void persistGeminiUsage();
      return await recognizeWithGemini(imageBase64, mimeType, userPrompt, tier);
    } catch (geminiErr) {
      const msg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
      if (/429|503|UNAVAILABLE|RESOURCE_EXHAUSTED|quota|rate limit|频率受限|fetch failed|高负载/i.test(msg)) {
        geminiCooldownUntil = Date.now() + 5 * 60_000;
        console.warn('[Tailog Gemini quota/rate-limit -> 5m cooldown, switching to Zhipu]', msg.slice(0, 120));
      } else {
        console.warn('[Tailog Gemini fallback -> Cloud VLM]', msg.slice(0, 120));
      }
      if (!hasValidCloudVlmKey()) throw geminiErr;
    }
  }
  if (hasValidCloudVlmKey()) {
    return recognizeWithZhipuOnly(imageBase64, mimeType, userPrompt, tier, customSystemPrompt);
  }
  throw new Error('MISSING_GEMINI_API_KEY');
}

/**
 * Security helper: local filesystem read-only scan is strictly restricted to loopback requests
 * with explicit ENABLE_LOCAL_FS_SCAN=true opt-in and zero proxy forwarding headers.
 */
function isLoopbackLocalRequest(req: Request): boolean {
  if (req.headers['x-forwarded-for']) return false;
  const remoteAddr = req.socket.remoteAddress || '';
  return (
    remoteAddr === '127.0.0.1' ||
    remoteAddr === '::1' ||
    remoteAddr === '::ffff:127.0.0.1'
  );
}

async function resolveConfinedLocalPath(rawPath: string): Promise<string> {
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('路径格式无效');
  }
  const resolved = path.resolve(cleaned);
  const realTarget = await fs.realpath(resolved);

  if (LOCAL_SCAN_ROOT) {
    const realRoot = await fs.realpath(path.resolve(LOCAL_SCAN_ROOT));
    const withinRoot =
      realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
    if (!withinRoot) {
      throw new Error('所选路径超出 LOCAL_SCAN_ROOT 允许范围');
    }
  }
  return realTarget;
}

async function resolveLocalPhotoPathCandidates(input: {
  filePath?: string;
  relativePath?: string;
  fileName?: string;
  fileSizeBytes?: number;
}): Promise<{ resolved: string; stat: Awaited<ReturnType<typeof fs.stat>> } | null> {
  const rawPath = (input.filePath || '').trim();
  const relPath = (input.relativePath || '').trim();
  const fileName = (input.fileName || '').trim();
  const expectedSize = Number(input.fileSizeBytes) || 0;

  await ensureLocalRootsLoaded();
  const roots: string[] = [];
  const pushRoot = (r?: string) => {
    const clean = (r || '').trim();
    if (!clean) return;
    const abs = path.resolve(clean);
    if (!roots.includes(abs)) roots.push(abs);
  };

  pushRoot(lastScannedLocalDir);
  if (lastScannedLocalDir) pushRoot(path.dirname(lastScannedLocalDir));
  pushRoot(LOCAL_SCAN_ROOT);
  for (const r of rememberedLocalRoots) pushRoot(r);

  const home = os.homedir();
  for (const sub of ['Pictures', 'Desktop', 'Downloads', 'Documents', 'OneDrive/Pictures']) {
    pushRoot(path.join(home, sub));
  }

  const cleanRel = relPath.replace(/^[/\\]+/, '');
  const relSegments = cleanRel ? cleanRel.split(/[/\\]+/).filter(Boolean) : [];
  const relVariants: string[] = [];
  if (relSegments.length > 0) {
    relVariants.push(path.join(...relSegments));
    if (relSegments.length > 1) {
      relVariants.push(path.join(...relSegments.slice(1)));
    }
  }
  if (fileName && !relVariants.includes(fileName)) {
    relVariants.push(fileName);
  }

  const candidates: string[] = [];
  const addCandidate = (p: string) => {
    const abs = path.resolve(p);
    if (!candidates.includes(abs)) candidates.push(abs);
  };

  if (rawPath) addCandidate(rawPath);
  for (const root of roots) {
    for (const rv of relVariants) {
      addCandidate(path.join(root, rv));
    }
  }

  const testCandidate = async (
    cand: string
  ): Promise<{ resolved: string; stat: Awaited<ReturnType<typeof fs.stat>>; exactSize: boolean } | null> => {
    if (LOCAL_SCAN_ROOT) {
      const rootResolved = path.resolve(LOCAL_SCAN_ROOT);
      const rel = path.relative(rootResolved, cand);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    }
    const s = await fs.stat(cand).catch(() => null);
    if (!s || !s.isFile()) return null;
    const exactSize = expectedSize > 0 ? s.size === expectedSize : true;
    return { resolved: cand, stat: s, exactSize };
  };

  let sizeFallbackHit: { resolved: string; stat: Awaited<ReturnType<typeof fs.stat>> } | null = null;
  for (const cand of candidates) {
    const hit = await testCandidate(cand);
    if (!hit) continue;
    if (hit.exactSize) {
      if (cleanRel) {
        const parentDepth = Math.max(1, relSegments.length);
        let rootDir = path.dirname(hit.resolved);
        for (let d = 1; d < parentDepth; d++) rootDir = path.dirname(rootDir);
        void rememberLocalRoot(rootDir);
      }
      return { resolved: hit.resolved, stat: hit.stat };
    }
    if (!sizeFallbackHit) sizeFallbackHit = { resolved: hit.resolved, stat: hit.stat };
  }

  // On Windows, probe removable SD cards / data drives (D..Z, C) + up to 2-level child folders
  const driveProbeVariants = relVariants.length > 0 ? relVariants : fileName ? [fileName] : [];
  if (process.platform === 'win32' && !LOCAL_SCAN_ROOT && driveProbeVariants.length > 0) {
    const driveLetters = 'DEFGHIJKLMNOPQRSTUVWXYZC'.split('');
    const primaryVariant = driveProbeVariants[0];
    const extraVariants = driveProbeVariants.slice(1);
    const checkVariantsUnder = async (
      baseDir: string,
      requireExactSizeForSingleSeg: boolean
    ): Promise<{ resolved: string; stat: Awaited<ReturnType<typeof fs.stat>> } | null> => {
      for (const variant of [primaryVariant, ...extraVariants]) {
        const isSingleSegment = !variant.includes(path.sep) && !variant.includes('/');
        const hit = await testCandidate(path.join(baseDir, variant));
        if (!hit) continue;
        if (hit.exactSize && (!isSingleSegment || expectedSize > 0 || !requireExactSizeForSingleSeg)) {
          return { resolved: hit.resolved, stat: hit.stat };
        }
        if (!isSingleSegment && !sizeFallbackHit) {
          sizeFallbackHit = { resolved: hit.resolved, stat: hit.stat };
        }
      }
      return null;
    };

    for (const letter of driveLetters) {
      const driveRoot = `${letter}:\\`;
      const driveStat = await fs.stat(driveRoot).catch(() => null);
      if (!driveStat) continue;

      const rootHit = await checkVariantsUnder(driveRoot, true);
      if (rootHit) {
        void rememberLocalRoot(driveRoot);
        return rootHit;
      }

      let entries: Array<import('node:fs').Dirent> = [];
      try {
        entries = await fs.readdir(driveRoot, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('$') || ent.name.startsWith('.')) continue;
        const level1 = path.join(driveRoot, ent.name);
        const level1Hit = await checkVariantsUnder(level1, expectedSize === 0);
        if (level1Hit) {
          void rememberLocalRoot(level1);
          return level1Hit;
        }

        // Level-2 directory probe (e.g. E:\DCIM\209_FUJI\DSCF1461.RAF or E:\Photos\2026\...)
        let subEntries: Array<import('node:fs').Dirent> = [];
        try {
          subEntries = await fs.readdir(level1, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const subEnt of subEntries) {
          if (!subEnt.isDirectory() || subEnt.name.startsWith('$') || subEnt.name.startsWith('.')) continue;
          const level2 = path.join(level1, subEnt.name);
          const level2Hit = await checkVariantsUnder(level2, expectedSize === 0);
          if (level2Hit) {
            void rememberLocalRoot(level2);
            return level2Hit;
          }
        }
      }
    }
  }

  return sizeFallbackHit;
}

function formatShutterSpeed(exposureTime: unknown): string {
  const val = Number(exposureTime);
  if (!Number.isFinite(val) || val <= 0) return '';
  if (val >= 1) return `${val % 1 === 0 ? val : val.toFixed(1)}s`;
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
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const y = safe.getFullYear();
  const m = String(safe.getMonth() + 1).padStart(2, '0');
  const d = String(safe.getDate()).padStart(2, '0');
  const hh = String(safe.getHours()).padStart(2, '0');
  const mm = String(safe.getMinutes()).padStart(2, '0');
  const ss = String(safe.getSeconds()).padStart(2, '0');
  return {
    capturedAt: `${y}-${m}-${d}T${hh}:${mm}:${ss}`,
    capturedDate: `${y}-${m}-${d}`,
  };
}

async function safeServerExifrParse(
  input: Buffer | Uint8Array,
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

async function readExifHeaderReadOnly(
  filePath: string,
  fileName: string,
  fileSizeBytes: number,
  mtimeMs: number
) {
  const ext = path.extname(fileName).slice(1).toUpperCase() || 'JPG';
  let rawExif: Record<string, unknown> | null = null;
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, 'r');
    const headerLen = Math.min(fileSizeBytes, 262_144);
    const buf = Buffer.alloc(headerLen);
    await handle.read(buf, 0, headerLen, 0);
    rawExif = await safeServerExifrParse(buf, false);

    if (rawExif && !hasGearExifFields(rawExif)) {
      rawExif = mergeExifDicts(rawExif, await safeServerExifrParse(buf, true));
    }

    // Fujifilm .RAF container: EXIF lives inside embedded JPEG starting at byte 84 offset
    if (!rawExif || !hasGearExifFields(rawExif)) {
      const rafExtent = parseFujifilmRafJpegExtent(buf);
      if (rafExtent && rafExtent.offset < fileSizeBytes) {
        const rafReadLen = Math.min(
          fileSizeBytes - rafExtent.offset,
          Math.min(rafExtent.length || 262_144, 262_144)
        );
        if (rafReadLen > 64) {
          const rafBuf = Buffer.alloc(rafReadLen);
          await handle.read(rafBuf, 0, rafReadLen, rafExtent.offset);
          rawExif = mergeExifDicts(rawExif, await safeServerExifrParse(rafBuf, false));
        }
      }
    }

    // Fallback for Canon .CR3 (`CMT1`/`CMT2`/`PRVW`) & generic RAW embedded JPEG EXIF
    if ((!rawExif || !hasGearExifFields(rawExif)) && fileSizeBytes > 256) {
      const scanCap = Math.min(fileSizeBytes, 3_145_728);
      const scanBuf = Buffer.alloc(scanCap);
      await handle.read(scanBuf, 0, scanCap, 0);

      const cr3Slices = extractCanonCr3Slices(scanBuf);
      if (cr3Slices.cmt1) {
        rawExif = mergeExifDicts(rawExif, await safeServerExifrParse(cr3Slices.cmt1, false));
      }
      if (cr3Slices.cmt2) {
        rawExif = mergeExifDicts(rawExif, await safeServerExifrParse(cr3Slices.cmt2, false));
      }
      if (cr3Slices.prvwJpeg && !hasGearExifFields(rawExif)) {
        rawExif = mergeExifDicts(rawExif, await safeServerExifrParse(cr3Slices.prvwJpeg, false));
      }

      if (!rawExif || !hasGearExifFields(rawExif)) {
        const jpegOffset = findEmbeddedJpegExifOffset(scanBuf, 16);
        if (jpegOffset !== -1) {
          const sliceLen = Math.min(fileSizeBytes - jpegOffset, 262_144);
          if (sliceLen > 64) {
            const subBuf =
              jpegOffset + sliceLen <= scanBuf.length
                ? scanBuf.subarray(jpegOffset, jpegOffset + sliceLen)
                : await (async () => {
                    const tmp = Buffer.alloc(sliceLen);
                    await handle!.read(tmp, 0, sliceLen, jpegOffset);
                    return tmp;
                  })();
            rawExif = mergeExifDicts(rawExif, await safeServerExifrParse(subBuf, false));
          }
        }
      }
    }
  } catch {
    rawExif = null;
  } finally {
    if (handle) await handle.close();
  }

  const dateSource = rawExif?.DateTimeOriginal ?? rawExif?.CreateDate ?? rawExif?.ModifyDate;
  let capturedDateObj = new Date(mtimeMs || Date.now());
  if (dateSource instanceof Date && !Number.isNaN(dateSource.getTime())) {
    capturedDateObj = dateSource;
  } else if (typeof dateSource === 'string' && dateSource.trim()) {
    const normalized = dateSource
      .trim()
      .replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3')
      .replace(' ', 'T');
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) capturedDateObj = parsed;
  }
  const { capturedAt, capturedDate } = formatDateLocal(capturedDateObj);

  return {
    capturedAt,
    capturedDate,
    fileName,
    fileFormat: ext,
    fileSizeBytes,
    cameraMake: String(rawExif?.Make ?? '').trim().slice(0, 80),
    cameraModel: String(rawExif?.Model ?? '').trim().slice(0, 100),
    lensModel: formatLensModel(rawExif).slice(0, 120),
    focalLength: formatFocalLength(rawExif?.FocalLength, rawExif?.FocalLengthIn35mmFormat),
    aperture: formatAperture(rawExif?.FNumber),
    shutterSpeed: formatShutterSpeed(rawExif?.ExposureTime),
    iso: formatIsoValue(rawExif),
  };
}

function inspectJpegDimensionsServer(
  bytes: Uint8Array,
  start: number,
  end: number
): { width: number; height: number } {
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

async function extractPreviewBufferReadOnly(
  filePath: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  const ext = path.extname(filePath).toLowerCase();
  if (STANDARD_IMAGE_EXTENSIONS.has(ext)) {
    const stat = await fs.stat(filePath);
    if (stat.size > 40 * 1024 * 1024) {
      throw new Error('单张标准图片超过 40MB 预览读取上限');
    }
    const buf = await fs.readFile(filePath);
    const mimeType =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return { buffer: buf, mimeType };
  }

  const stat = await fs.stat(filePath);
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, 'r');

    if (ext === '.raf' && stat.size >= 128) {
      const hdr = Buffer.alloc(128);
      await handle.read(hdr, 0, 128, 0);
      if (hdr.subarray(0, 15).toString('ascii').startsWith('FUJIFILMCCD-RAW')) {
        const jpegOffset = hdr.readUInt32BE(84);
        const jpegLength = hdr.readUInt32BE(88);
        if (jpegOffset > 0 && jpegLength > 10_000 && jpegOffset + jpegLength <= stat.size) {
          const out = Buffer.alloc(jpegLength);
          await handle.read(out, 0, jpegLength, jpegOffset);
          return { buffer: out, mimeType: 'image/jpeg' };
        }
      }
    }

    const maxRead = Math.min(stat.size, 36 * 1024 * 1024);
    const bytes = Buffer.alloc(maxRead);
    await handle.read(bytes, 0, maxRead, 0);

    const candidates: Array<{ start: number; end: number; size: number; pixels: number }> = [];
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
            if (
              marker === 0xd8 ||
              marker === 0x01 ||
              (marker >= 0xd0 && marker <= 0xd7)
            ) {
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
            const { width, height } = inspectJpegDimensionsServer(bytes, start, end);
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

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.pixels - a.pixels || b.size - a.size);
      const best = candidates[0];
      return {
        buffer: Buffer.from(bytes.subarray(best.start, best.end)),
        mimeType: 'image/jpeg',
      };
    }

    throw new Error('未能从该 RAW 文件中定位到内嵌 JPEG 预览图');
  } finally {
    if (handle) await handle.close();
  }
}

const SKIPPED_SYSTEM_DIR_NAMES = new Set([
  '$recycle.bin',
  'system volume information',
  'recovery',
  'config.msi',
  'msocache',
  'node_modules',
  '.trash',
  '.trashes',
  '.spotlight-v100',
  '.fseventsd',
]);

async function walkPhotoDirectoryReadOnly(
  rootDir: string,
  recursive: boolean
): Promise<Array<{ fullPath: string; fileName: string; fileSizeBytes: number; mtimeMs: number }>> {
  const results: Array<{
    fullPath: string;
    fileName: string;
    fileSizeBytes: number;
    mtimeMs: number;
  }> = [];

  async function visit(dir: string) {
    if (results.length >= MAX_LOCAL_SCAN_FILES) return;
    let entries: Array<import('node:fs').Dirent>;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      // Skip unreadable protected OS subdirectories (e.g. $RECYCLE.BIN, System Volume Information)
      if (dir !== rootDir) return;
      throw err;
    }
    for (const entry of entries) {
      if (results.length >= MAX_LOCAL_SCAN_FILES) break;
      const lowerName = entry.name.toLowerCase();
      if (entry.name.startsWith('.') || entry.name.startsWith('$') || SKIPPED_SYSTEM_DIR_NAMES.has(lowerName)) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) {
          await visit(fullPath);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_PHOTO_EXTENSIONS.has(ext)) continue;
      try {
        const st = await fs.stat(fullPath);
        if (st.size > 0) {
          results.push({
            fullPath,
            fileName: entry.name,
            fileSizeBytes: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        // Skip unreadable entries cleanly
      }
    }
  }

  await visit(rootDir);
  return results;
}

async function startServer() {
  await Promise.all([initFleetDatabase(), initLiveryHistoryDb()]);
  await autoDetectLocalOllama();

  // Daily automatic global fleet DB refresh (runs non-blocking on startup if >24h stale, then every 24h)
  await ensureGeminiUsageLoaded();
  startDailyFleetSyncScheduler();

  const app = express();
  app.use(express.json({ limit: '32mb' }));
  app.use((err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (!err) {
      next();
      return;
    }
    const errObj = err as { type?: string; status?: number; message?: string };
    if (errObj.type === 'entity.too.large' || errObj.status === 413) {
      res.status(413).json({ error: '请求数据体积超过 32MB 上限，请减少单批提交内容。' });
      return;
    }
    if (errObj.type === 'entity.parse.failed' || errObj.status === 400) {
      res.status(400).json({ error: '请求 JSON 格式无效。' });
      return;
    }
    res.status(errObj.status || 500).json({
      error: errObj.message || '服务端请求处理失败',
    });
  });

  app.get('/api/config', async (req: Request, res: Response) => {
    await ensureGeminiUsageLoaded();
    const usingLocalVlm = Boolean(activeLocalVlmBaseUrl);
    const hasGemini = hasValidGeminiKey();
    const hasCloudVlm = hasValidCloudVlmKey();
    const hasCloudAi = hasGemini || hasCloudVlm;
    const localScanAllowed = ENABLE_LOCAL_FS_SCAN && isLoopbackLocalRequest(req);
    const fleetStatus = getFleetDbStatus();
    const hdModel = activeLocalVlmHdModel || activeLocalVlmModel;
    const cooldownRemainingSec =
      geminiCooldownUntil > Date.now()
        ? Math.ceil((geminiCooldownUntil - Date.now()) / 1000)
        : 0;
    res.json({
      visionEngine: usingLocalVlm ? 'local-vlm' : hasCloudVlm && !hasGemini ? 'cloud-vlm' : 'gemini',
      modelName: usingLocalVlm
        ? hdModel !== activeLocalVlmModel
          ? `${activeLocalVlmModel} + ${hdModel} (本地视觉引擎)`
          : `${activeLocalVlmModel} (本地视觉引擎)`
        : hasCloudVlm && !hasGemini
          ? `${ZHIPU_MODEL} (智谱云端视觉引擎)`
          : `${FAST_GEMINI_MODEL} + 全球机队库/P网`,
      fastModel: hasGemini ? FAST_GEMINI_MODEL : ZHIPU_MODEL,
      accurateModel: hasGemini ? ACCURATE_GEMINI_MODEL : ZHIPU_HD_MODEL,
      localVlmConfigured: usingLocalVlm,
      localVlmBaseUrl: activeLocalVlmBaseUrl,
      localVlmModel: activeLocalVlmModel,
      localVlmHdModel: hdModel,
      hasGeminiKey: hasCloudAi,
      hasDirectGeminiKey: hasGemini,
      hasCloudVlmKey: hasCloudVlm,
      cloudVlmModel: ZHIPU_MODEL,
      cloudVlmHdModel: ZHIPU_HD_MODEL,
      cloudVlmBaseUrl: ZHIPU_BASE_URL,
      geminiKeyMasked: hasGemini ? `...${(process.env.GEMINI_API_KEY || '').slice(-4)}` : '',
      zhipuKeyMasked: hasCloudVlm ? `...${ZHIPU_API_KEY.slice(-4)}` : '',
      geminiQuota: {
        day: geminiUsageDay || getTodayDateKey(),
        fastUsed: geminiFastCallsToday,
        fastCap: GEMINI_FREE_FAST_DAILY_CAP,
        fastRpdRef: 500,
        hdUsed: geminiHdCallsToday,
        hdCap: GEMINI_FREE_HD_DAILY_CAP,
        hdRpdRef: 20,
        cooldownRemainingSec,
      },
      stageProviders: {
        primary: stagePrimaryProvider,
        crop: stageCropProvider,
        hd: stageHdProvider,
      },
      localScanEnabled: localScanAllowed,
      fleetDbStatus: fleetStatus,
      ready: usingLocalVlm || hasCloudAi,
    });
  });

  app.post('/api/env/ai-config', async (req: Request, res: Response) => {
    if (!isLoopbackLocalRequest(req)) {
      res.status(403).json({ error: '仅允许本机回环请求修改 AI API 配置。' });
      return;
    }
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const updates: Record<string, string> = {};
      const strVal = (k: string) => (typeof body[k] === 'string' ? body[k].trim() : undefined);

      const geminiKey = strVal('geminiApiKey');
      const geminiFastModel = strVal('geminiFastModel');
      const geminiModel = strVal('geminiModel');
      const zhipuKey = strVal('zhipuApiKey');
      const zhipuBaseUrl = strVal('zhipuBaseUrl');
      const zhipuModel = strVal('zhipuModel');
      const zhipuHdModel = strVal('zhipuHdModel');
      const localVlmBaseUrl = strVal('localVlmBaseUrl');
      const localVlmApiKey = strVal('localVlmApiKey');
      const localVlmModel = strVal('localVlmModel');
      const localVlmHdModel = strVal('localVlmHdModel');
      const pPrimary = strVal('stagePrimaryProvider');
      const pCrop = strVal('stageCropProvider');
      const pHd = strVal('stageHdProvider');

      if (geminiKey !== undefined && geminiKey !== '') {
        process.env.GEMINI_API_KEY = geminiKey;
        updates.GEMINI_API_KEY = geminiKey;
        geminiCooldownUntil = 0;
      }
      if (geminiFastModel) {
        FAST_GEMINI_MODEL = geminiFastModel;
        process.env.GEMINI_FAST_MODEL = geminiFastModel;
        updates.GEMINI_FAST_MODEL = geminiFastModel;
      }
      if (geminiModel) {
        ACCURATE_GEMINI_MODEL = geminiModel;
        process.env.GEMINI_MODEL = geminiModel;
        updates.GEMINI_MODEL = geminiModel;
      }
      if (zhipuKey !== undefined && zhipuKey !== '') {
        ZHIPU_API_KEY = zhipuKey;
        process.env.ZHIPU_API_KEY = zhipuKey;
        updates.ZHIPU_API_KEY = zhipuKey;
      }
      if (zhipuBaseUrl) {
        ZHIPU_BASE_URL = zhipuBaseUrl.replace(/\/+$/, '');
        process.env.ZHIPU_BASE_URL = ZHIPU_BASE_URL;
        updates.ZHIPU_BASE_URL = ZHIPU_BASE_URL;
      }
      if (zhipuModel) {
        ZHIPU_MODEL = zhipuModel;
        process.env.ZHIPU_MODEL = zhipuModel;
        updates.ZHIPU_MODEL = zhipuModel;
      }
      if (zhipuHdModel) {
        ZHIPU_HD_MODEL = zhipuHdModel;
        process.env.ZHIPU_HD_MODEL = zhipuHdModel;
        updates.ZHIPU_HD_MODEL = zhipuHdModel;
      }
      // Local VLM and standalone Gemini configs are deprecated; keep activeLocalVlmBaseUrl cleared.
      activeLocalVlmBaseUrl = '';
      activeLocalVlmModel = '';
      activeLocalVlmHdModel = '';
      delete process.env.LOCAL_VLM_BASE_URL;
      delete process.env.LOCAL_VLM_MODEL;
      delete process.env.LOCAL_VLM_HD_MODEL;
      delete process.env.LOCAL_VLM_API_KEY;
      if (pPrimary && VALID_STAGE_PROVIDERS.has(pPrimary as StageApiProvider)) {
        stagePrimaryProvider = pPrimary as StageApiProvider;
        process.env.STAGE_PRIMARY_PROVIDER = stagePrimaryProvider;
        updates.STAGE_PRIMARY_PROVIDER = stagePrimaryProvider;
      }
      if (pCrop && VALID_STAGE_PROVIDERS.has(pCrop as StageApiProvider)) {
        stageCropProvider = pCrop as StageApiProvider;
        process.env.STAGE_CROP_PROVIDER = stageCropProvider;
        updates.STAGE_CROP_PROVIDER = stageCropProvider;
      }
      if (pHd && VALID_STAGE_PROVIDERS.has(pHd as StageApiProvider)) {
        stageHdProvider = pHd as StageApiProvider;
        process.env.STAGE_HD_PROVIDER = stageHdProvider;
        updates.STAGE_HD_PROVIDER = stageHdProvider;
      }

      const envFilePath = path.join(__dirname, '.env');
      let envContent = '';
      try {
        envContent = await fs.readFile(envFilePath, 'utf8');
      } catch {
        envContent = '';
      }
      const lines = envContent ? envContent.split(/\r?\n/) : [];
      for (const [k, v] of Object.entries(updates)) {
        const escaped = v.replace(/"/g, '\\"');
        const idx = lines.findIndex((line) => new RegExp(`^#?\\s*${k}\\s*=`).test(line));
        const newLine = `${k}="${escaped}"`;
        if (idx >= 0) {
          lines[idx] = newLine;
        } else {
          lines.push(newLine);
        }
      }
      await fs.writeFile(envFilePath, lines.join('\n'), 'utf8');
      res.json({ ok: true, updatedKeys: Object.keys(updates) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '保存 API 配置失败',
      });
    }
  });

  app.get('/api/local/roots', async (req: Request, res: Response) => {
    if (!ENABLE_LOCAL_FS_SCAN || !isLoopbackLocalRequest(req)) {
      res.status(403).json({ error: '仅本机回环环境支持查询本地原片目录。' });
      return;
    }
    const roots = await ensureLocalRootsLoaded();
    res.json({ roots, lastScannedLocalDir });
  });

  app.post('/api/local/roots', async (req: Request, res: Response) => {
    if (!ENABLE_LOCAL_FS_SCAN || !isLoopbackLocalRequest(req)) {
      res.status(403).json({ error: '仅本机回环环境支持登记本地原片目录。' });
      return;
    }
    try {
      const folderPath = typeof req.body?.folderPath === 'string' ? req.body.folderPath.trim() : '';
      if (!folderPath) {
        res.status(400).json({ error: '请填写有效的本地文件夹路径' });
        return;
      }
      const resolved = await resolveConfinedLocalPath(folderPath);
      const st = await fs.stat(resolved);
      if (!st.isDirectory()) {
        res.status(400).json({ error: '所填路径不是目录' });
        return;
      }
      await rememberLocalRoot(resolved);
      lastScannedLocalDir = resolved;
      res.json({ ok: true, resolved, roots: await ensureLocalRootsLoaded() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '目录无效' });
    }
  });

  app.post('/api/local/reveal', async (req: Request, res: Response) => {
    if (!ENABLE_LOCAL_FS_SCAN || !isLoopbackLocalRequest(req)) {
      res.status(403).json({ error: '仅本机回环环境支持打开本地文件目录。' });
      return;
    }
    const rawPath = typeof req.body?.filePath === 'string' ? req.body.filePath.trim() : '';
    const relPath = typeof req.body?.relativePath === 'string' ? req.body.relativePath.trim() : '';
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
    const fileSizeBytes = Number(req.body?.fileSizeBytes) || 0;

    if (!rawPath && !relPath && !fileName) {
      res.status(400).json({ error: '缺少文件路径' });
      return;
    }
    try {
      const found = await resolveLocalPhotoPathCandidates({
        filePath: rawPath,
        relativePath: relPath,
        fileName,
        fileSizeBytes,
      });

      if (!found) {
        res.status(404).json({
          error: rawPath
            ? '原文件不存在或已被移动'
            : '未能自动定位该原片所在盘符，请在「本地模型 → 原片源目录」绑定一次盘符根路径（或用「本机路径直扫」导入）',
        });
        return;
      }

      const { resolved, stat } = found;
      const { spawn } = await import('node:child_process');
      if (process.platform === 'win32') {
        const normalizedWinPath = path.win32.normalize(resolved);
        const arg = stat.isDirectory() ? `"${normalizedWinPath}"` : `/select,"${normalizedWinPath}"`;
        const child = spawn('explorer.exe', [arg], {
          detached: true,
          stdio: 'ignore',
          windowsVerbatimArguments: true,
        });
        child.unref();
      } else if (process.platform === 'darwin') {
        const args = stat.isDirectory() ? [resolved] : ['-R', resolved];
        const child = spawn('open', args, { detached: true, stdio: 'ignore' });
        child.unref();
      } else {
        const target = stat.isDirectory() ? resolved : path.dirname(resolved);
        const child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      res.json({ ok: true, resolved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '打开路径失败' });
    }
  });

  // Environment self-check endpoint for automatic component readiness inspection
  app.get('/api/env/check', async (req: Request, res: Response) => {
    if (!activeLocalVlmBaseUrl) {
      await autoDetectLocalOllama();
    }
    const fleetStatus = getFleetDbStatus();
    const localScanAllowed = ENABLE_LOCAL_FS_SCAN && isLoopbackLocalRequest(req);
    let ollamaReachable = false;
    const installedVisionModels: string[] = [];

    const checkBase = activeLocalVlmBaseUrl
      ? activeLocalVlmBaseUrl.replace(/\/v1$/i, '')
      : 'http://127.0.0.1:11434';
    const tagsResp = (await fetchJsonWithTimeout(`${checkBase}/api/tags`, 1500)) as {
      models?: Array<{ name?: string }>;
    } | null;
    if (tagsResp && Array.isArray(tagsResp.models)) {
      ollamaReachable = true;
      for (const m of tagsResp.models) {
        const name = typeof m.name === 'string' ? m.name.trim() : '';
        if (
          name &&
          /qwen2\.5vl|qwen2\.5-vl|qwen3-vl|llava|minicpm-v|llama3\.2-vision|gemma3|internvl|\bvl\b|taillog/i.test(
            name
          )
        ) {
          installedVisionModels.push(name);
        }
      }
    } else if (activeLocalVlmBaseUrl) {
      const modelsResp = (await fetchJsonWithTimeout(`${activeLocalVlmBaseUrl}/models`, 1500)) as {
        data?: Array<{ id?: string }>;
      } | null;
      if (modelsResp && Array.isArray(modelsResp.data)) {
        ollamaReachable = true;
        for (const item of modelsResp.data) {
          if (typeof item.id === 'string' && item.id.trim()) {
            installedVisionModels.push(item.id.trim());
          }
        }
      }
    }

    res.json({
      nodeVersion: process.version,
      localScanEnabled: localScanAllowed,
      ollamaConfigured: Boolean(activeLocalVlmBaseUrl),
      ollamaReachable,
      localVlmBaseUrl: activeLocalVlmBaseUrl,
      ollamaPrimaryModel: activeLocalVlmModel,
      ollamaHdModel: activeLocalVlmHdModel || activeLocalVlmModel,
      installedVisionModels,
      fleetDbReady: fleetStatus.tar1090Loaded,
      richFleetDbReady: fleetStatus.richDbLoaded,
      fleetDbLoadedCount: fleetStatus.loadedCount,
      fleetDbDiskMb: Number((fleetStatus.diskSizeBytes / 1024 / 1024).toFixed(1)),
      hasGeminiKey: hasValidGeminiKey(),
    });
  });

  // Deep live self-check verifying completeness & connectivity across cloud vision API, fleet DB, and routing
  app.post('/api/env/self-check', async (req: Request, res: Response) => {
    type SelfCheckItem = {
      id: string;
      title: string;
      status: 'ok' | 'warn' | 'error';
      summary: string;
      detail?: string;
      latencyMs?: number;
    };
    const items: SelfCheckItem[] = [];

    // 1. Cloud OpenAI-Compatible / Anthropic Vision API Check
    if (!hasValidCloudVlmKey()) {
      items.push({
        id: 'cloud-vlm',
        title: '云端视觉 API（智谱 / Gemini / 百炼 / OpenAI / Claude）',
        status: 'error',
        summary: '未配置云端视觉 API Key',
        detail: '可在下方选择任意主流视觉服务商预设并粘贴 API Key，即可开箱即用。',
      });
    } else {
      const cloudStarted = Date.now();
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      try {
        const isAnthropic = ZHIPU_BASE_URL.includes('anthropic.com');
        const endpoint = isAnthropic
          ? ZHIPU_BASE_URL.endsWith('/v1')
            ? `${ZHIPU_BASE_URL}/messages`
            : `${ZHIPU_BASE_URL}/v1/messages`
          : `${ZHIPU_BASE_URL}/chat/completions`;
        const resp = await fetch(endpoint, {
          method: 'POST',
          signal: ctrl.signal,
          headers: isAnthropic
            ? {
                'Content-Type': 'application/json',
                'x-api-key': ZHIPU_API_KEY,
                'anthropic-version': '2023-06-01',
              }
            : {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${ZHIPU_API_KEY}`,
              },
          body: JSON.stringify(
            isAnthropic
              ? {
                  model: ZHIPU_MODEL,
                  max_tokens: 4,
                  messages: [{ role: 'user', content: 'ping' }],
                }
              : {
                  model: ZHIPU_MODEL,
                  max_tokens: 4,
                  temperature: 0,
                  messages: [{ role: 'user', content: 'Reply OK' }],
                }
          ),
        });
        const lat = Date.now() - cloudStarted;
        if (resp.ok) {
          items.push({
            id: 'cloud-vlm',
            title: '通用云端视觉 API',
            status: 'ok',
            summary: `接口与密钥有效，模型 ${ZHIPU_MODEL} 响应正常`,
            detail: `Base URL: ${ZHIPU_BASE_URL}${ZHIPU_HD_MODEL && ZHIPU_HD_MODEL !== ZHIPU_MODEL ? ` · 高清模型: ${ZHIPU_HD_MODEL}` : ''}`,
            latencyMs: lat,
          });
        } else {
          const errText = await resp.text().catch(() => '');
          items.push({
            id: 'cloud-vlm',
            title: '通用云端视觉 API',
            status: 'error',
            summary: `接口返回错误 HTTP ${resp.status}`,
            detail: `请检查 API Key 权限或模型名称 "${ZHIPU_MODEL}"：${errText.slice(0, 140)}`,
            latencyMs: lat,
          });
        }
      } catch (err) {
        items.push({
          id: 'cloud-vlm',
          title: '通用云端视觉 API',
          status: 'error',
          summary: '无法连接云端 API 地址',
          detail: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - cloudStarted,
        });
      } finally {
        clearTimeout(t);
      }
    }

    // 2. Global Fleet DB & Livery DB Completeness
    const fleetStatus = getFleetDbStatus();
    const liveryStatus = getLiveryHistoryStatus();
    if (fleetStatus.tar1090Loaded && fleetStatus.richDbLoaded) {
      items.push({
        id: 'fleet-db',
        title: '全球机队双库与历史涂装库',
        status: 'ok',
        summary: `完整就绪（${fleetStatus.loadedCount.toLocaleString()} 架飞机 · ${liveryStatus.totalEntries} 条涂装线）`,
        detail: `含出厂年份/机龄档案 ${fleetStatus.richDbWithYearCount.toLocaleString()} 条`,
      });
    } else {
      items.push({
        id: 'fleet-db',
        title: '全球机队双库与历史涂装库',
        status: 'warn',
        summary: '本地全球机队双库尚未完整同步',
        detail: `tar1090: ${fleetStatus.tar1090Loaded ? '已就绪' : '未同步'} · richDb: ${fleetStatus.richDbLoaded ? '已就绪' : '未同步'}，建议点击下方「一键同步全球机队与机龄库」。`,
      });
    }

    // 3. Cloud Routing & Local File Jump Readiness
    const routeProblems: string[] = [];
    if (!hasValidCloudVlmKey()) {
      routeProblems.push('未配置云端视觉 API Key');
    }
    const localScanAllowed = ENABLE_LOCAL_FS_SCAN && isLoopbackLocalRequest(req);
    items.push({
      id: 'stage-routing',
      title: '识别通道与原片定位就绪度',
      status: routeProblems.length > 0 ? 'error' : localScanAllowed ? 'ok' : 'warn',
      summary:
        routeProblems.length > 0
          ? `未就绪：${routeProblems.join('；')}`
          : localScanAllowed
            ? '云端识别通道与本机原片跳转均已就绪'
            : '云端识别通道就绪（未启用 ENABLE_LOCAL_FS_SCAN 本地文件定位）',
      detail: `当前模型：初筛=${ZHIPU_MODEL}${ZHIPU_HD_MODEL && ZHIPU_HD_MODEL !== ZHIPU_MODEL ? ` · 高清=${ZHIPU_HD_MODEL}` : ''}`,
    });

    const overallReady =
      hasValidCloudVlmKey() && routeProblems.length === 0 && items.every((item) => item.status !== 'error');
    res.json({
      checkedAt: new Date().toISOString(),
      overallReady,
      items,
    });
  });

  // --- Global Civil Aircraft Fleet Database Routes ---
  app.get('/api/fleet-db/status', (_req: Request, res: Response) => {
    res.json(getFleetDbStatus());
  });

  app.post('/api/fleet-db/sync', async (_req: Request, res: Response) => {
    try {
      const status = await syncGlobalFleetDb();
      res.json({
        ok: true,
        status,
        message: `已同步全球 ${status.loadedCount.toLocaleString()} 架民航档案（含 ${status.richDbWithYearCount.toLocaleString()} 条机龄/年份记录，总缓存 ${(status.diskSizeBytes / 1024 / 1024).toFixed(1)} MB）。`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `同步全球民航库失败：${msg.slice(0, 180)}` });
    }
  });

  app.post('/api/fleet-db/auto-sync', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { enabled?: unknown };
      if (typeof body.enabled !== 'boolean') {
        res.status(400).json({ error: '参数 enabled 必须为布尔值。' });
        return;
      }
      const status = await setAutoDailyUpdateEnabled(body.enabled);
      res.json({ ok: true, status });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: `更新每日自动同步开关失败：${msg.slice(0, 180)}` });
    }
  });

  app.post('/api/fleet-db/import', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { csvText?: unknown };
      const csvText = typeof body.csvText === 'string' ? body.csvText : '';
      if (!csvText.trim()) {
        res.status(400).json({ error: '请提供有效的 CSV 文本内容。' });
        return;
      }
      if (csvText.length > MAX_CSV_IMPORT_LENGTH) {
        res.status(413).json({ error: '单次导入 CSV 超出 15MB 上限，请拆分后导入。' });
        return;
      }
      const result = await importCustomFleetCsv(csvText);
      res.json({
        ok: true,
        imported: result.imported,
        status: result.status,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: `导入 CSV 失败：${msg.slice(0, 180)}` });
    }
  });

  // --- Local Historical Livery Timeline Routes (Offline, Date-Window Matching) ---
  app.get('/api/livery-history/status', (_req: Request, res: Response) => {
    res.json(getLiveryHistoryStatus());
  });

  app.post('/api/livery-history/record', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        registration?: unknown;
        capturedDate?: unknown;
        airline?: unknown;
        livery?: unknown;
      };
      const registration = typeof body.registration === 'string' ? body.registration : '';
      const capturedDate = typeof body.capturedDate === 'string' ? body.capturedDate : '';
      const airline = typeof body.airline === 'string' ? body.airline : '';
      const livery = typeof body.livery === 'string' ? body.livery : '';
      const status = await recordVerifiedLiverySighting({
        registration,
        capturedDate,
        airline,
        livery,
      });
      res.json({ ok: true, status });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: `保存历史涂装记录失败：${msg.slice(0, 160)}` });
    }
  });

  app.post('/api/livery-history/import', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { csvText?: unknown };
      const csvText = typeof body.csvText === 'string' ? body.csvText : '';
      if (!csvText.trim()) {
        res.status(400).json({ error: '请提供有效的历史涂装 CSV 内容。' });
        return;
      }
      if (csvText.length > MAX_CSV_IMPORT_LENGTH) {
        res.status(413).json({ error: 'CSV 体积超出限制。' });
        return;
      }
      const result = await importLiveryHistoryCsv(csvText);
      res.json({ ok: true, imported: result.imported, status: result.status });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: `导入历史涂装 CSV 失败：${msg.slice(0, 180)}` });
    }
  });

  // Zero-AI-Quota 2-Layer Verification & Conflict Resolution Endpoint
  app.post('/api/verify-fleet', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        registration?: unknown;
        candidates?: unknown;
        visualModel?: unknown;
        visualFamily?: unknown;
        visualAirline?: unknown;
        capturedDate?: unknown;
        allowOnlineFallback?: unknown;
      };
      const registration = typeof body.registration === 'string' ? body.registration : '';
      const candidates = Array.isArray(body.candidates)
        ? body.candidates.filter((c): c is string => typeof c === 'string').slice(0, 6)
        : [];
      const visualModel = typeof body.visualModel === 'string' ? body.visualModel.slice(0, 120) : '';
      const visualFamily =
        typeof body.visualFamily === 'string' ? body.visualFamily.slice(0, 64) : '';
      const visualAirline =
        typeof body.visualAirline === 'string' ? body.visualAirline.slice(0, 100) : '';
      const capturedDate =
        typeof body.capturedDate === 'string' ? body.capturedDate.slice(0, 16) : undefined;
      const allowOnlineFallback = body.allowOnlineFallback !== false;

      const verified = await verifyFleetZeroAiQuota({
        registration,
        candidates,
        visualModel,
        visualFamily,
        visualAirline,
        capturedDate,
        allowOnlineFallback,
      });

      const histLivery =
        !verified.conflictDetected &&
        verified.registration &&
        verified.registration !== '未识别' &&
        capturedDate
          ? lookupHistoricalLivery(verified.registration, capturedDate)
          : null;

      res.json({
        ...verified,
        ...(histLivery
          ? {
              livery: histLivery.livery,
              liverySource: '本地历史涂装库',
              liveryPeriod: histLivery.periodLabel,
              airline: histLivery.airline || verified.airline,
            }
          : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: `机队核验失败：${msg.slice(0, 180)}` });
    }
  });

  // Fetch available models from Cloud VLM API (e.g. Zhipu / OpenAI-compatible /models)
  app.post('/api/cloud-vlm/models', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const rawKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const rawBaseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      const effectiveKey = rawKey || ZHIPU_API_KEY;
      const effectiveBaseUrl = (rawBaseUrl || ZHIPU_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4')
        .trim()
        .replace(/\/+$/, '');

      if (!effectiveKey || effectiveKey === 'MY_ZHIPU_API_KEY') {
        res.status(400).json({ ok: false, models: [], error: '请先输入或保存 API Key 后再拉取模型列表' });
        return;
      }
      if (!/^https?:\/\/[^/\s]+/i.test(effectiveBaseUrl)) {
        res.status(400).json({ ok: false, models: [], error: '接口地址格式无效' });
        return;
      }

      const isZhipu = effectiveBaseUrl.includes('open.bigmodel.cn');
      const isGeminiOpenAi = effectiveBaseUrl.includes('generativelanguage.googleapis.com');
      const zhipuFallbackVisionModels = [
        'glm-4.1v-thinking-flash',
        'glm-4.6v-flash',
        'glm-4v-flash',
        'glm-4.5v',
        'glm-4v-plus-0111',
        'glm-4v-plus',
        'glm-4.1v-thinking-flashx',
      ];
      const geminiFallbackVisionModels = [
        'gemini-2.5-flash',
        'gemini-2.5-pro',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash',
      ];

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let fetchedModels: string[] = [];
      let remoteError = '';

      try {
        const resp = await fetch(`${effectiveBaseUrl}/models`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${effectiveKey}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        const text = await resp.text();
        if (resp.ok) {
          const parsed = JSON.parse(text) as {
            data?: Array<{ id?: string; name?: string }>;
            models?: Array<{ id?: string; name?: string }>;
          };
          const list = Array.isArray(parsed.data)
            ? parsed.data
            : Array.isArray(parsed.models)
              ? parsed.models
              : [];
          const seen = new Set<string>();
          for (const item of list) {
            let id = (typeof item.id === 'string' ? item.id : typeof item.name === 'string' ? item.name : '').trim();
            if (isGeminiOpenAi && id.startsWith('models/')) {
              id = id.slice('models/'.length);
            }
            if (id && !seen.has(id)) {
              seen.add(id);
              fetchedModels.push(id);
            }
          }
        } else {
          remoteError = `HTTP ${resp.status}`;
        }
      } catch (err) {
        remoteError = err instanceof Error ? err.message : String(err);
      } finally {
        clearTimeout(timer);
      }

      // 将视觉模型（含 v / vl / vision / omni）优先排在前面；智谱平台直接过滤纯文本模型，防止误选 glm-4.6 等非视觉模型导致识图失败
      const zhipuFreeVisionOrder = ['glm-4.6v-flash', 'glm-4.1v-thinking-flash', 'glm-4v-flash'];
      const isVisionModel = (id: string) =>
        /(?:^|[-_.])(?:4v|4\.1v|4\.5v|4\.6v|vl|vision|omni|gpt-4o|claude-3|claude-4|gemini)/i.test(id) ||
        /v-flash|v-plus|v-thinking|glm-5\.3-flash/i.test(id);
      if (fetchedModels.length > 0) {
        if (isZhipu) {
          fetchedModels = fetchedModels.filter((m) => isVisionModel(m));
          const seenSet = new Set(fetchedModels.map((m) => m.toLowerCase()));
          for (const freeM of zhipuFreeVisionOrder) {
            if (!seenSet.has(freeM)) {
              fetchedModels.push(freeM);
              seenSet.add(freeM);
            }
          }
        } else if (isGeminiOpenAi) {
          fetchedModels = fetchedModels.filter(
            (m) =>
              /^gemini-/i.test(m) &&
              !/embedding|aqa|imagen|veo|tts|audio|robotics|computer-use/i.test(m)
          );
        }
        fetchedModels.sort((a, b) => {
          const ai = zhipuFreeVisionOrder.indexOf(a.toLowerCase());
          const bi = zhipuFreeVisionOrder.indexOf(b.toLowerCase());
          if (ai !== -1 || bi !== -1) {
            if (ai === -1) return 1;
            if (bi === -1) return -1;
            return ai - bi;
          }
          const av = isVisionModel(a) ? 0 : 1;
          const bv = isVisionModel(b) ? 0 : 1;
          if (av !== bv) return av - bv;
          return a.localeCompare(b);
        });
        res.json({
          ok: true,
          models: fetchedModels,
          fallback: false,
          message: `已拉取 ${fetchedModels.length} 个可用模型`,
        });
        return;
      }

      if (isZhipu) {
        res.json({
          ok: true,
          models: zhipuFallbackVisionModels,
          fallback: true,
          message: remoteError
            ? `远端接口暂未返回列表（${remoteError}），已加载智谱常用视觉模型列表`
            : '已加载智谱常用视觉模型列表',
        });
        return;
      }

      if (isGeminiOpenAi) {
        res.json({
          ok: true,
          models: geminiFallbackVisionModels,
          fallback: true,
          message: remoteError
            ? `远端接口暂未返回列表（${remoteError}），已加载 Google Gemini 常用视觉模型列表`
            : '已加载 Google Gemini 常用视觉模型列表',
        });
        return;
      }

      res.status(502).json({
        ok: false,
        models: [],
        error: `未能拉取模型列表（${remoteError || '接口未返回模型数据'}），请检查 Key/地址或手动输入模型 ID`,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        models: [],
        error: err instanceof Error ? err.message : '拉取模型列表失败',
      });
    }
  });

  // Server-configured Local VLM / Ollama health & model discovery (zero user-supplied URL -> no SSRF)
  app.get('/api/local-vlm/health', async (_req: Request, res: Response) => {
    if (!activeLocalVlmBaseUrl) {
      await autoDetectLocalOllama();
    }
    const fleetStatus = getFleetDbStatus();
    if (!activeLocalVlmBaseUrl) {
      res.json({
        configured: false,
        reachable: false,
        configuredModel: activeLocalVlmModel,
        configuredHdModel: activeLocalVlmHdModel || activeLocalVlmModel,
        availableModels: [],
        fleetDbCount: fleetStatus.loadedCount,
        message: '未检测到本机 Ollama 服务（本地下载运行启动脚本会自动配置，或直接在下方连接 127.0.0.1）。',
      });
      return;
    }

    const startedAt = Date.now();
    const availableModels: string[] = [];
    let reachable = false;

    const modelsResp = (await fetchJsonWithTimeout(`${activeLocalVlmBaseUrl}/models`, 2500)) as {
      data?: Array<{ id?: string }>;
    } | null;

    if (modelsResp && Array.isArray(modelsResp.data)) {
      reachable = true;
      for (const item of modelsResp.data) {
        if (typeof item.id === 'string' && item.id.trim()) {
          availableModels.push(item.id.trim());
        }
      }
    } else {
      const ollamaRoot = activeLocalVlmBaseUrl.replace(/\/v1$/i, '');
      const tagsResp = (await fetchJsonWithTimeout(`${ollamaRoot}/api/tags`, 2500)) as {
        models?: Array<{ name?: string }>;
      } | null;
      if (tagsResp && Array.isArray(tagsResp.models)) {
        reachable = true;
        for (const m of tagsResp.models) {
          if (typeof m.name === 'string' && m.name.trim()) {
            availableModels.push(m.name.trim());
          }
        }
      }
    }

    res.json({
      configured: true,
      reachable,
      latencyMs: Date.now() - startedAt,
      configuredModel: activeLocalVlmModel,
      configuredHdModel: activeLocalVlmHdModel || activeLocalVlmModel,
      availableModels,
      fleetDbCount: fleetStatus.loadedCount,
      message: reachable
        ? `已连接本地视觉引擎，检测到 ${availableModels.length} 个模型`
        : '无法连接本地视觉引擎，请确认本机 Ollama 或 vLLM 服务已启动。',
    });
  });

  // Zero-AI-quota registration lookup (uses local 566k DB first, then P网 + ADSBdb + HexDB)
  app.get('/api/lookup-reg', async (req: Request, res: Response) => {
    const regParam = typeof req.query.reg === 'string' ? req.query.reg : '';
    const capturedDate =
      typeof req.query.capturedDate === 'string' ? req.query.capturedDate.slice(0, 16) : undefined;
    const reg = normalizeReg(regParam);
    if (reg === '未识别') {
      res.status(400).json({ error: '请提供有效的飞机注册号（例如 B-209M、JA873A）。' });
      return;
    }

    const result = await verifyFleetZeroAiQuota({
      registration: reg,
      capturedDate,
      allowOnlineFallback: true,
      forceOnlineRefresh: true,
    });
    const histLivery =
      !result.conflictDetected && capturedDate
        ? lookupHistoricalLivery(result.registration || reg, capturedDate)
        : null;
    res.json({
      ...result,
      ...(histLivery
        ? {
            livery: histLivery.livery,
            liverySource: '本地历史涂装库',
            liveryPeriod: histLivery.periodLabel,
            airline: histLivery.airline || result.airline,
          }
        : {}),
    });
  });

  // One-click incremental sync of newly archived photos to Google Sheets
  // Fast local 630k+ FleetDB batch auto-audit for archived photos (zero AI quota, <1s for thousands)
  app.post('/api/audit-fleet-batch', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        items?: Array<{
          id?: string;
          registration?: string;
          aircraftModel?: string;
          aircraftFamily?: string;
          icaoTypeCode?: string;
          manufacturer?: string;
          airline?: string;
          confidence?: string;
          capturedDate?: string;
        }>;
      };
      const items = Array.isArray(body.items) ? body.items.slice(0, 600) : [];
      if (items.length === 0) {
        res.json({ ok: true, results: [] });
        return;
      }

      await initFleetDatabase();
      const fleetLoaded = getFleetDbStatus().loadedCount > 10000;

      const results = await Promise.all(
        items.map(async (item) => {
          const id = String(item.id || '');
          const rawReg = String(item.registration || '').trim();
          const curModel = String(item.aircraftModel || '').trim();
          const curFamily = String(item.aircraftFamily || '').trim();
          const curIcao = String(item.icaoTypeCode || '').trim().toUpperCase();
          const curMfg = String(item.manufacturer || '').trim();
          const curAirline = String(item.airline || '').trim();
          const curConf = String(item.confidence || '').trim();
          const capturedDate = String(item.capturedDate || '').trim();

          if (!rawReg || rawReg === '未识别' || rawReg.toUpperCase() === 'UNKNOWN') {
            return {
              id,
              status: 'flag' as const,
              category: 'unidentified' as const,
              reason: '注册号未识别，建议人工补录或重新识别',
            };
          }

          const verified = await verifyFleetZeroAiQuota({
            registration: rawReg,
            candidates: [],
            visualModel: curModel,
            visualFamily: curFamily,
            visualAirline: curAirline,
            capturedDate: capturedDate || undefined,
            allowOnlineFallback: false,
          });

          if (verified.conflictDetected) {
            return {
              id,
              status: 'flag' as const,
              category: 'conflict' as const,
              conflictType: verified.conflictType || 'family-mismatch',
              reason:
                verified.resolutionTrace ||
                `与全球机队库严重冲突（库内登记为 ${verified.aircraftModel || verified.aircraftFamily || '其他机型'}），疑似注册号误读`,
            };
          }

          if (!verified.found) {
            if (fleetLoaded) {
              return {
                id,
                status: 'flag' as const,
                category: 'not-found' as const,
                reason:
                  curConf === 'low'
                    ? '低置信度且 63 万全球机队库查无此号，疑似 AI 误读'
                    : '63 万全球机队库查无此注册号，疑似 AI 误读或新交付机，建议复核',
              };
            }
            return {
              id,
              status: curConf === 'low' ? ('flag' as const) : ('pass' as const),
              category: curConf === 'low' ? ('low-confidence' as const) : ('ok' as const),
              reason: curConf === 'low' ? '识别置信度较低，建议人工复核' : '',
            };
          }

          // Matched global fleet DB without conflict -> check if authoritative metadata should autofix missing/noisy fields
          const patch: Record<string, string> = {};
          const isUnknown = (v: string) =>
            !v || /^(?:未知|未分类|未知机型|未知航司|unknown|n\/a)$/i.test(v);

          if (verified.registration && verified.registration !== '未识别' && verified.registration !== rawReg) {
            patch.registration = verified.registration;
          }
          if (verified.aircraftModel && (isUnknown(curModel) || curModel === '远距小目标')) {
            patch.aircraftModel = verified.aircraftModel;
          }
          if (verified.aircraftFamily && isUnknown(curFamily)) {
            patch.aircraftFamily = verified.aircraftFamily;
          }
          if (verified.icaoTypeCode && !curIcao) {
            patch.icaoTypeCode = verified.icaoTypeCode;
          }
          if (verified.manufacturer && isUnknown(curMfg)) {
            patch.manufacturer = verified.manufacturer;
          }
          if (verified.airline && isUnknown(curAirline)) {
            patch.airline = verified.airline;
          }
          if (verified.builtDate) {
            patch.builtDate = verified.builtDate;
          }
          if (verified.msn) {
            patch.msn = verified.msn;
          }

          const hasMeaningfulFix = Boolean(
            patch.registration ||
              patch.aircraftModel ||
              patch.aircraftFamily ||
              patch.icaoTypeCode ||
              patch.manufacturer ||
              patch.airline
          );

          if (hasMeaningfulFix) {
            return {
              id,
              status: 'autofix' as const,
              category: 'autofix' as const,
              reason: '已按 63 万全球机队库自动补全/规范化机型或航司信息',
              patch,
            };
          }

          return {
            id,
            status: 'pass' as const,
            category: 'ok' as const,
            reason: '',
          };
        })
      );

      res.json({ ok: true, results });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '批量自动审核失败',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Mobile Read-Only Gallery (Envelope AES-256-GCM + Incremental Dedupe Shards)
  // ---------------------------------------------------------------------------
  const mobileGalleryDir = path.join(__dirname, 'mobile-gallery');
  const mobileManifestPath = path.join(__dirname, 'data', 'mobile-gallery-manifest.json');
  app.use('/mobile-preview', express.static(mobileGalleryDir));
  const mobileGalleryStaging = new Map<string, Array<Record<string, unknown>>>();

  interface MobileGalleryManifest {
    version: number;
    dekBase64: string;
    nextShardIdx: number;
    publishedAt: string;
    uploadedIds: string[];
    indexPhotos: Array<Record<string, unknown>>;
  }

  const getDefaultFirebaseProjectId = async (): Promise<string> => {
    const fromEnv = (process.env.FIREBASE_HOSTING_PROJECT_ID || '').trim();
    if (fromEnv) return fromEnv;
    try {
      const raw = await fs.readFile(path.join(__dirname, 'firebase-applet-config.json'), 'utf8');
      const parsed = JSON.parse(raw) as { projectId?: string };
      if (parsed.projectId && parsed.projectId.trim()) return parsed.projectId.trim();
    } catch {
      // Ignore missing config
    }
    return '';
  };

  const persistEnvKeyValues = async (envUpdates: Record<string, string>) => {
    if (Object.keys(envUpdates).length === 0) return;
    const envFilePath = path.join(__dirname, '.env');
    let envContent = '';
    try {
      envContent = await fs.readFile(envFilePath, 'utf8');
    } catch {
      envContent = '';
    }
    const lines = envContent ? envContent.split(/\r?\n/) : [];
    for (const [k, v] of Object.entries(envUpdates)) {
      const escaped = v.replace(/"/g, '\\"');
      const idx = lines.findIndex((line) => new RegExp(`^#?\\s*${k}\\s*=`).test(line));
      const newLine = `${k}="${escaped}"`;
      if (idx >= 0) lines[idx] = newLine;
      else lines.push(newLine);
    }
    await fs.writeFile(envFilePath, lines.join('\n'), 'utf8');
  };

  const loadMobileManifest = async (): Promise<MobileGalleryManifest | null> => {
    try {
      const raw = await fs.readFile(mobileManifestPath, 'utf8');
      const parsed = JSON.parse(raw) as MobileGalleryManifest;
      if (parsed && parsed.dekBase64 && Array.isArray(parsed.uploadedIds)) {
        return parsed;
      }
    } catch {
      // Not initialized yet — migrate seamlessly from existing gallery-index.enc.json if present!
    }
    try {
      const pass = (process.env.MOBILE_GALLERY_PASSCODE || '').trim();
      if (!pass) return null;
      const encRaw = await fs.readFile(path.join(mobileGalleryDir, 'gallery-index.enc.json'), 'utf8');
      const bundle = JSON.parse(encRaw) as {
        salt?: string;
        iterations?: number;
        iv?: string;
        ciphertext?: string;
        publishedAt?: string;
        shardCount?: number;
      };
      if (!bundle.salt || !bundle.iv || !bundle.ciphertext) return null;
      const { pbkdf2Sync, createDecipheriv } = await import('node:crypto');
      const dek = pbkdf2Sync(pass, Buffer.from(bundle.salt, 'base64'), bundle.iterations || 120000, 32, 'sha256');
      const combined = Buffer.from(bundle.ciphertext, 'base64');
      const dataPart = combined.subarray(0, combined.length - 16);
      const authTag = combined.subarray(combined.length - 16);
      const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(bundle.iv, 'base64'));
      decipher.setAuthTag(authTag);
      const plain = Buffer.concat([decipher.update(dataPart), decipher.final()]).toString('utf8');
      const decoded = JSON.parse(plain) as {
        publishedAt?: string;
        shardCount?: number;
        photos?: Array<Record<string, unknown>>;
      };
      const photos = Array.isArray(decoded.photos) ? decoded.photos : [];
      const manifest: MobileGalleryManifest = {
        version: 3,
        dekBase64: dek.toString('base64'),
        nextShardIdx: Number(decoded.shardCount || bundle.shardCount || 0),
        publishedAt: decoded.publishedAt || bundle.publishedAt || new Date().toISOString(),
        uploadedIds: photos.map((p) => String(p.id || '')).filter(Boolean),
        indexPhotos: photos,
      };
      await fs.mkdir(path.dirname(mobileManifestPath), { recursive: true });
      await fs.writeFile(mobileManifestPath, JSON.stringify(manifest), 'utf8');
      return manifest;
    } catch {
      return null;
    }
  };

  const saveMobileManifest = async (manifest: MobileGalleryManifest) => {
    await fs.mkdir(path.dirname(mobileManifestPath), { recursive: true });
    await fs.writeFile(mobileManifestPath, JSON.stringify(manifest), 'utf8');
  };

  const writeAuthEnvelopeFile = async (dek: Buffer, passcode: string) => {
    const { pbkdf2Sync, randomBytes, createCipheriv } = await import('node:crypto');
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const iterations = 120000;
    const kek = pbkdf2Sync(passcode, salt, iterations, 32, 'sha256');
    const cipher = createCipheriv('aes-256-gcm', kek, iv);
    const wrapped = Buffer.concat([cipher.update(dek), cipher.final(), cipher.getAuthTag()]);
    await fs.mkdir(mobileGalleryDir, { recursive: true });
    await fs.writeFile(
      path.join(mobileGalleryDir, 'auth.enc.json'),
      JSON.stringify({
        version: 3,
        algorithm: 'AES-256-GCM',
        iterations,
        updatedAt: new Date().toISOString(),
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        wrappedDek: wrapped.toString('base64'),
      }),
      'utf8'
    );
  };

  const stripAnsiCodes = (text: string) => text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');

  const extractFirebaseDeployError = (rawText: string) => {
    const clean = stripAnsiCodes(rawText).replace(/\r\n/g, '\n').trim();
    const lines = clean
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const errorLines = lines.filter((l) =>
      /(?:^Error:|HTTP Error|ECONNRESET|ETIMEDOUT|ENOTFOUND|quota|permission|forbidden|unauthorized|failed|timed out)/i.test(
        l
      )
    );
    if (errorLines.length > 0) {
      return errorLines.slice(-3).join(' | ').slice(0, 320);
    }
    return lines.slice(-4).join(' | ').slice(-320);
  };

  const deployMobileHosting = async (projectId: string) => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const { stdout, stderr } = await execFileAsync(
          'npx',
          [
            '-y',
            'firebase-tools@latest',
            'deploy',
            '--only',
            'hosting',
            '--project',
            projectId,
            '--non-interactive',
          ],
          {
            cwd: __dirname,
            shell: true,
            maxBuffer: 24 * 1024 * 1024,
            timeout: 480_000,
            env: {
              ...process.env,
              NO_COLOR: '1',
              FORCE_COLOR: '0',
            },
          }
        );
        const combinedLog = stripAnsiCodes(`${stdout}\n${stderr}`);
        const urlMatch = combinedLog.match(/Hosting URL:\s*(https:\/\/[^\s]+)/i);
        return urlMatch ? urlMatch[1].trim() : `https://${projectId}.web.app`;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isAuthErr = /not logged in|authentication error|Failed to authenticate|login/i.test(
          msg
        );
        if (isAuthErr || attempt >= 2) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    throw lastErr;
  };

  app.get('/api/mobile-gallery/status', async (_req: Request, res: Response) => {
    try {
      const projectId = await getDefaultFirebaseProjectId();
      const hasPasscode = Boolean((process.env.MOBILE_GALLERY_PASSCODE || '').trim());
      const manifest = await loadMobileManifest();
      let publishedAt = manifest?.publishedAt || '';
      let photoCount = manifest?.uploadedIds.length || 0;
      if (!manifest) {
        for (const fname of ['gallery-index.enc.json', 'gallery.enc.json']) {
          try {
            const encRaw = await fs.readFile(path.join(mobileGalleryDir, fname), 'utf8');
            const meta = JSON.parse(encRaw) as { publishedAt?: string; photoCount?: number };
            publishedAt = meta.publishedAt || '';
            photoCount = Number(meta.photoCount || 0);
            break;
          } catch {
            // Try next filename
          }
        }
      }
      res.json({
        projectId,
        hasPasscode,
        publishedAt,
        photoCount,
        uploadedIds: manifest?.uploadedIds || [],
        liveUrl: projectId ? `https://${projectId}.web.app` : '',
        localPreviewUrl: '/mobile-preview/',
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取手机图库状态失败' });
    }
  });

  const listUserFirebaseProjects = async (): Promise<Array<{ projectId: string; displayName: string }>> => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync(
      'npx',
      ['-y', 'firebase-tools@latest', 'projects:list', '--json', '--non-interactive'],
      {
        cwd: __dirname,
        shell: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: 45_000,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      }
    );
    const parsed = JSON.parse(stripAnsiCodes(stdout || '{}')) as {
      result?: Array<{ projectId?: string; displayName?: string }>;
    };
    const list = Array.isArray(parsed.result) ? parsed.result : [];
    return list
      .filter((p) => typeof p.projectId === 'string' && p.projectId.trim())
      .map((p) => ({
        projectId: p.projectId!.trim(),
        displayName: (p.displayName || p.projectId || '').trim(),
      }));
  };

  const createFirebaseProject = async (projectId: string): Promise<void> => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    await execFileAsync(
      'npx',
      [
        '-y',
        'firebase-tools@latest',
        'projects:create',
        projectId,
        '--display-name',
        'Tailog Gallery',
        '--non-interactive',
      ],
      {
        cwd: __dirname,
        shell: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: 90_000,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      }
    );
  };

  app.get('/api/mobile-gallery/firebase-projects', async (_req: Request, res: Response) => {
    try {
      const projects = await listUserFirebaseProjects();
      res.json({ ok: true, projects });
    } catch (err) {
      const msg = extractFirebaseDeployError(err instanceof Error ? err.message : String(err));
      res.status(500).json({ ok: false, projects: [], error: msg || '无法获取 Firebase 项目列表' });
    }
  });

  // Update Firebase Hosting Project ID: auto-creates project if needed, deploys first, and ONLY persists to .env after success
  app.post('/api/mobile-gallery/change-project-id', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        projectId?: string;
        createIfMissing?: boolean;
        deployNow?: boolean;
      };
      const nextProjectId = (typeof body.projectId === 'string' ? body.projectId : '')
        .trim()
        .toLowerCase();

      if (!nextProjectId) {
        res.status(400).json({ error: '请输入新的 Firebase Project ID。' });
        return;
      }
      if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(nextProjectId)) {
        res.status(400).json({
          error:
            'Firebase Project ID 格式无效：需 6–30 位，仅含小写字母、数字和连字符 (-)，必须以小写字母开头且不能以连字符结尾。',
        });
        return;
      }

      const prevProjectId = await getDefaultFirebaseProjectId();
      let existingProjects: Array<{ projectId: string; displayName: string }> = [];
      let cliLoggedIn = true;
      try {
        existingProjects = await listUserFirebaseProjects();
      } catch (listErr) {
        const listMsg = listErr instanceof Error ? listErr.message : String(listErr);
        if (/not logged in|authentication error|Failed to authenticate|login/i.test(listMsg)) {
          cliLoggedIn = false;
        }
      }

      if (!cliLoggedIn) {
        res.status(401).json({
          ok: false,
          projectId: prevProjectId,
          error:
            '本机尚未登录 Firebase CLI，无法校验或创建云端项目。请先运行 `npx -y firebase-tools@latest login` 完成授权。',
        });
        return;
      }

      const alreadyOwned = existingProjects.some((p) => p.projectId === nextProjectId);
      let createdNew = false;

      if (!alreadyOwned) {
        if (!body.createIfMissing && !body.deployNow) {
          res.status(400).json({
            ok: false,
            projectId: prevProjectId,
            needsCreate: true,
            error: `您的 Firebase 账号下尚未创建项目 ${nextProjectId}，因此不能直接切换保存（否则新网址打不开）。请点击「自动创建新项目并部署上线」一键创建并部署。`,
          });
          return;
        }

        try {
          await createFirebaseProject(nextProjectId);
          createdNew = true;
          // Give Firebase Hosting default site a brief moment to provision after project creation
          await new Promise((r) => setTimeout(r, 4000));
        } catch (createErr) {
          const errOut =
            createErr instanceof Error
              ? `${createErr.message}\n${((createErr as Error & { stdout?: string; stderr?: string }).stdout || '')}\n${((createErr as Error & { stdout?: string; stderr?: string }).stderr || '')}`
              : String(createErr);
          const cleanErr = extractFirebaseDeployError(errOut);
          const isCollision = /already exists|ALREADY_EXISTS|already in use|not available|requested entity already exists/i.test(
            cleanErr || errOut
          );
          const isQuotaOrTos = /quota|limit|terms of service|billing|maximum number of projects/i.test(
            cleanErr || errOut
          );
          res.status(isCollision ? 409 : 500).json({
            ok: false,
            projectId: prevProjectId,
            error: isCollision
              ? `Project ID「${nextProjectId}」已被全球其他用户占用（撞车），原配置未改动。请再点一次「随机生成防撞车 ID」重试。`
              : isQuotaOrTos
                ? `无法自动创建新 Firebase 项目（可能已达账号项目数量上限或需先在控制台同意服务条款），原配置未改动。详情：${cleanErr}`
                : `自动创建 Firebase 项目失败（原配置未改动）：${cleanErr || '请检查网络或 Firebase 控制台权限'}`,
          });
          return;
        }
      }

      const liveUrl = `https://${nextProjectId}.web.app`;

      if (body.deployNow) {
        try {
          const deployedUrl = await deployMobileHosting(nextProjectId);
          // ONLY persist to .env AFTER deployment actually succeeds!
          process.env.FIREBASE_HOSTING_PROJECT_ID = nextProjectId;
          await persistEnvKeyValues({ FIREBASE_HOSTING_PROJECT_ID: nextProjectId });

          res.json({
            ok: true,
            projectId: nextProjectId,
            liveUrl: deployedUrl || liveUrl,
            deployed: true,
            createdNew,
            message: createdNew
              ? `已自动创建新 Firebase 项目 ${nextProjectId} 并成功部署上线！新网址：${deployedUrl || liveUrl}`
              : `已切换至 ${nextProjectId} 并成功部署上线！`,
          });
          return;
        } catch (deployErr) {
          const errOut =
            deployErr instanceof Error
              ? `${deployErr.message}\n${((deployErr as Error & { stdout?: string; stderr?: string }).stdout || '')}\n${((deployErr as Error & { stdout?: string; stderr?: string }).stderr || '')}`
              : String(deployErr);
          const cleanErr = extractFirebaseDeployError(errOut);
          res.status(500).json({
            ok: false,
            projectId: prevProjectId,
            deployed: false,
            error: `部署至 ${nextProjectId} 失败（已保留原可用配置 ${prevProjectId || '不变'}）：${cleanErr || '请检查网络后重试'}`,
          });
          return;
        }
      }

      // Project confirmed owned by user -> safe to switch .env
      process.env.FIREBASE_HOSTING_PROJECT_ID = nextProjectId;
      await persistEnvKeyValues({ FIREBASE_HOSTING_PROJECT_ID: nextProjectId });

      res.json({
        ok: true,
        projectId: nextProjectId,
        liveUrl,
        deployed: false,
        createdNew,
        message: `已切换并保存为已有 Firebase 项目 ${nextProjectId}（${liveUrl}）。`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '更改 Firebase Project ID 失败',
      });
    }
  });

  // 单独更改手机图库访问口令（信封加密：仅重新加密 300 字节的 auth.enc.json，不重传任何图片分片！）
  app.post('/api/mobile-gallery/change-passcode', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        newPasscode?: string;
        projectId?: string;
        localOnly?: boolean;
      };
      const newPasscode = typeof body.newPasscode === 'string' ? body.newPasscode.trim() : '';
      if (!newPasscode || newPasscode.length < 4) {
        res.status(400).json({ error: '新访问口令至少需要 4 位字符。' });
        return;
      }

      const manifest = await loadMobileManifest();
      if (!manifest) {
        res.status(400).json({ error: '尚未发布过手机图库，请先执行一次发布后再更改口令。' });
        return;
      }

      const requestedProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const effectiveProjectId = requestedProjectId || (await getDefaultFirebaseProjectId());
      if (!body.localOnly && !effectiveProjectId) {
        res.status(400).json({ error: '请先填写 Firebase Project ID。' });
        return;
      }

      const dek = Buffer.from(manifest.dekBase64, 'base64');
      await writeAuthEnvelopeFile(dek, newPasscode);

      process.env.MOBILE_GALLERY_PASSCODE = newPasscode;
      const envUpdates: Record<string, string> = { MOBILE_GALLERY_PASSCODE: newPasscode };
      if (requestedProjectId) {
        process.env.FIREBASE_HOSTING_PROJECT_ID = requestedProjectId;
        envUpdates.FIREBASE_HOSTING_PROJECT_ID = requestedProjectId;
      }
      await persistEnvKeyValues(envUpdates);

      if (body.localOnly) {
        res.json({
          ok: true,
          localOnly: true,
          liveUrl: effectiveProjectId ? `https://${effectiveProjectId}.web.app` : '',
          message: '本机口令信封已更新（未重传任何图片）。',
        });
        return;
      }

      try {
        const liveUrl = await deployMobileHosting(effectiveProjectId);
        res.json({
          ok: true,
          liveUrl,
          message: '访问口令已更新并秒级同步至 Firebase（0 张图片重传）！',
        });
      } catch (deployErr) {
        const errOut =
          deployErr instanceof Error
            ? `${deployErr.message} ${((deployErr as Error & { stdout?: string; stderr?: string }).stdout || '')} ${((deployErr as Error & { stdout?: string; stderr?: string }).stderr || '')}`
            : String(deployErr);
        res.status(500).json({ ok: false, error: `口令部署失败：${errOut.slice(0, 220)}` });
      }
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更改口令失败' });
    }
  });

  // 拉取手机端提交的加密修改补丁（Firestore mobile_edits），自动用本机 63 万+ 机队库校核补全，
  // 并把准确数据加密回写到云端供手机端即时更新，同时返回给电脑端写回本地归档库
  app.post('/api/mobile-gallery/pull-edits', async (_req: Request, res: Response) => {
    try {
      const manifest = await loadMobileManifest();
      if (!manifest) {
        res.status(400).json({ error: '本机尚未发布过手机图库，无可用解密密钥。' });
        return;
      }
      let webCfg: { projectId?: string; apiKey?: string } = {};
      try {
        const cfgRaw = await fs.readFile(path.join(mobileGalleryDir, 'firebase-web-config.json'), 'utf8');
        webCfg = JSON.parse(cfgRaw) as { projectId?: string; apiKey?: string };
      } catch {
        res.status(400).json({ error: '缺少 mobile-gallery/firebase-web-config.json，无法拉取手机端修改。' });
        return;
      }
      if (!webCfg.projectId || !webCfg.apiKey) {
        res.status(400).json({ error: 'Firebase Web 配置不完整。' });
        return;
      }

      const url = `https://firestore.googleapis.com/v1/projects/${webCfg.projectId}/databases/(default)/documents/mobile_edits?pageSize=300&key=${encodeURIComponent(webCfg.apiKey)}`;
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) {
        const errTxt = await resp.text();
        res.status(resp.status).json({ error: `拉取 Firestore 修改记录失败 (${resp.status}): ${errTxt.slice(0, 180)}` });
        return;
      }
      const json = (await resp.json()) as {
        documents?: Array<{
          fields?: {
            photoId?: { stringValue?: string };
            iv?: { stringValue?: string };
            ciphertext?: { stringValue?: string };
            updatedAtMs?: { integerValue?: string };
          };
        }>;
      };
      const docs = Array.isArray(json.documents) ? json.documents : [];
      const dek = Buffer.from(manifest.dekBase64, 'base64');
      const { createCipheriv, createDecipheriv, createHash, randomBytes } = await import('node:crypto');
      const editToken = createHash('sha256')
        .update(Buffer.concat([Buffer.from('tailog-mobile-edit-v1:'), dek]))
        .digest('hex');

      const edits: Array<{
        photoId: string;
        registration?: string;
        airline?: string;
        aircraftModel?: string;
        aircraftFamily?: string;
        icaoTypeCode?: string;
        manufacturer?: string;
        builtDate?: string;
        aircraftAgeText?: string;
        deleted?: boolean;
        enrichedByDesktop?: boolean;
        updatedAtMs: number;
      }> = [];
      let enrichedCount = 0;

      for (const doc of docs) {
        const f = doc.fields || {};
        const photoId = f.photoId?.stringValue || '';
        const ivB64 = f.iv?.stringValue || '';
        const ctB64 = f.ciphertext?.stringValue || '';
        if (!photoId || !ivB64 || !ctB64) continue;
        try {
          const combined = Buffer.from(ctB64, 'base64');
          const dataPart = combined.subarray(0, combined.length - 16);
          const authTag = combined.subarray(combined.length - 16);
          const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(ivB64, 'base64'));
          decipher.setAuthTag(authTag);
          const plain = Buffer.concat([decipher.update(dataPart), decipher.final()]).toString('utf8');
          const patch = JSON.parse(plain) as Record<string, unknown>;

          let editItem: (typeof edits)[number] = {
            photoId,
            registration: typeof patch.registration === 'string' ? patch.registration : undefined,
            airline: typeof patch.airline === 'string' ? patch.airline : undefined,
            aircraftModel: typeof patch.aircraftModel === 'string' ? patch.aircraftModel : undefined,
            aircraftFamily: typeof patch.aircraftFamily === 'string' ? patch.aircraftFamily : undefined,
            icaoTypeCode: typeof patch.icaoTypeCode === 'string' ? patch.icaoTypeCode : undefined,
            manufacturer: typeof patch.manufacturer === 'string' ? patch.manufacturer : undefined,
            builtDate: typeof patch.builtDate === 'string' ? patch.builtDate : undefined,
            aircraftAgeText: typeof patch.aircraftAgeText === 'string' ? patch.aircraftAgeText : undefined,
            deleted: Boolean(patch.deleted),
            enrichedByDesktop: Boolean(patch.enrichedByDesktop),
            updatedAtMs: Number(patch.updatedAtMs || f.updatedAtMs?.integerValue || Date.now()),
          };

          // 若手机端提交了有效注册号且尚未由电脑机队库校核，则查 63 万+ 全球机队库补全准确数据并加密回传云端
          const cleanReg = (editItem.registration || '').trim().toUpperCase();
          if (!editItem.deleted && !editItem.enrichedByDesktop && cleanReg && cleanReg !== '未识别') {
            try {
              const verified = await verifyFleetZeroAiQuota({
                registration: cleanReg,
                candidates: [],
                visualModel: editItem.aircraftModel || '',
                visualFamily: editItem.aircraftFamily || '',
                visualAirline: editItem.airline || '',
                allowOnlineFallback: true,
              });
              if (verified && (verified.found || verified.aircraftModel || verified.airline)) {
                const dbModel = verified.aircraftModel || editItem.aircraftModel || '';
                const dbMfg = verified.manufacturer || editItem.manufacturer || '';
                const dbIcao = verified.icaoTypeCode || editItem.icaoTypeCode || '';
                const dbFamily = normalizeAircraftFamily(
                  verified.aircraftFamily || editItem.aircraftFamily || '',
                  dbModel,
                  dbIcao,
                  dbMfg
                );
                const dbAirline = verified.airline || editItem.airline || '';
                const dbBuilt = verified.builtDate || verified.firstFlightDate || editItem.builtDate || '';
                let dbAgeText = editItem.aircraftAgeText || '';
                if (dbBuilt && /^\d{4}/.test(dbBuilt)) {
                  const yr = Number(dbBuilt.slice(0, 4));
                  const nowYr = new Date().getFullYear();
                  if (yr >= 1950 && yr <= nowYr) {
                    dbAgeText = `${Math.max(0, nowYr - yr)} 年`;
                  }
                }

                editItem = {
                  ...editItem,
                  registration: verified.registration || cleanReg,
                  airline: dbAirline,
                  aircraftModel: dbModel,
                  aircraftFamily: dbFamily,
                  icaoTypeCode: dbIcao,
                  manufacturer: dbMfg,
                  builtDate: dbBuilt,
                  aircraftAgeText: dbAgeText,
                  enrichedByDesktop: true,
                  updatedAtMs: Date.now(),
                };

                // 将机队库校准后的准确数据加密回写到 Firestore，手机端点击刷新即可立刻获取！
                const nextIv = randomBytes(12);
                const cipher = createCipheriv('aes-256-gcm', dek, nextIv);
                const nextCt = Buffer.concat([
                  cipher.update(JSON.stringify(editItem), 'utf8'),
                  cipher.final(),
                  cipher.getAuthTag(),
                ]);
                const docUrl = `https://firestore.googleapis.com/v1/projects/${webCfg.projectId}/databases/(default)/documents/mobile_edits/${encodeURIComponent(photoId)}?key=${encodeURIComponent(webCfg.apiKey)}`;
                const pushResp = await fetch(docUrl, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    fields: {
                      photoId: { stringValue: photoId },
                      iv: { stringValue: nextIv.toString('base64') },
                      ciphertext: { stringValue: nextCt.toString('base64') },
                      updatedAtMs: { integerValue: String(editItem.updatedAtMs) },
                      editToken: { stringValue: editToken },
                    },
                  }),
                });
                if (pushResp.ok) {
                  enrichedCount += 1;
                }
              }
            } catch {
              // Non-fatal fleet DB enrichment error
            }
          }

          edits.push(editItem);
        } catch {
          // Skip corrupted or mismatched-key patch
        }
      }

      res.json({ ok: true, count: edits.length, enrichedCount, edits });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '拉取手机端修改失败' });
    }
  });

  app.post('/api/mobile-gallery/stage-chunk', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        sessionId?: string;
        reset?: boolean;
        photos?: Array<Record<string, unknown>>;
      };
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!sessionId) {
        res.status(400).json({ error: '缺少分片上传 sessionId' });
        return;
      }
      if (body.reset || !mobileGalleryStaging.has(sessionId)) {
        if (mobileGalleryStaging.size >= 3) {
          const oldestKey = mobileGalleryStaging.keys().next().value;
          if (oldestKey) mobileGalleryStaging.delete(oldestKey);
        }
        mobileGalleryStaging.set(sessionId, []);
      }
      const list = mobileGalleryStaging.get(sessionId)!;
      if (Array.isArray(body.photos) && body.photos.length > 0) {
        list.push(...body.photos);
      }
      res.json({ ok: true, stagedCount: list.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '接收分片失败' });
    }
  });

  app.post('/api/mobile-gallery/publish', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        sessionId?: string;
        photos?: Array<Record<string, unknown>>;
        passcode?: string;
        projectId?: string;
        localOnly?: boolean;
      };
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      const incomingPhotos = sessionId
        ? mobileGalleryStaging.get(sessionId) || []
        : Array.isArray(body.photos)
          ? body.photos
          : [];
      if (sessionId) {
        mobileGalleryStaging.delete(sessionId);
      }

      const rawPasscode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
      const effectivePasscode = rawPasscode || (process.env.MOBILE_GALLERY_PASSCODE || '').trim();
      if (!effectivePasscode || effectivePasscode.length < 4) {
        res.status(400).json({ error: '请设置至少 4 位的访问口令（用于 AES-256 加密保护隐私）。' });
        return;
      }

      const requestedProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const effectiveProjectId = requestedProjectId || (await getDefaultFirebaseProjectId());
      if (!body.localOnly && !effectiveProjectId) {
        res.status(400).json({ error: '请先填写 Firebase Project ID。' });
        return;
      }

      const envUpdates: Record<string, string> = {};
      if (rawPasscode) {
        process.env.MOBILE_GALLERY_PASSCODE = rawPasscode;
        envUpdates.MOBILE_GALLERY_PASSCODE = rawPasscode;
      }
      if (requestedProjectId) {
        process.env.FIREBASE_HOSTING_PROJECT_ID = requestedProjectId;
        envUpdates.FIREBASE_HOSTING_PROJECT_ID = requestedProjectId;
      }
      await persistEnvKeyValues(envUpdates);

      const { randomBytes, createCipheriv } = await import('node:crypto');
      let manifest = await loadMobileManifest();
      const dek = manifest ? Buffer.from(manifest.dekBase64, 'base64') : randomBytes(32);
      const uploadedSet = new Set<string>(manifest?.uploadedIds || []);
      const existingIndexPhotos = manifest ? [...manifest.indexPhotos] : [];
      let nextShardIdx = manifest ? manifest.nextShardIdx : 0;

      // 严格防重复上传：过滤掉所有已经上传过的照片 ID
      const newPhotos = incomingPhotos.filter((p) => {
        const id = String(p.id || '').trim();
        return id && !uploadedSet.has(id);
      });
      const skippedCount = incomingPhotos.length - newPhotos.length;

      if (newPhotos.length === 0 && existingIndexPhotos.length === 0) {
        res.status(400).json({ error: '当前图库暂无可发布的照片记录。' });
        return;
      }

      // 确保 auth.enc.json 始终与当前口令同步（信封加密）
      await writeAuthEnvelopeFile(dek, effectivePasscode);

      const encryptWithDek = (obj: unknown) => {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', dek, iv);
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
        const combined = Buffer.concat([encrypted, cipher.getAuthTag()]);
        return {
          iv: iv.toString('base64'),
          ciphertext: combined.toString('base64'),
        };
      };

      const publishedAt = new Date().toISOString();
      const SHARD_SIZE = 150;

      if (newPhotos.length > 0) {
        const newShardMaps: Array<{ shardIdx: number; map: Record<string, string> }> = [];
        for (let i = 0; i < newPhotos.length; i++) {
          const p = newPhotos[i];
          const localBatchIdx = Math.floor(i / SHARD_SIZE);
          const shardIdx = nextShardIdx + localBatchIdx;
          const id = String(p.id || `p_${Date.now()}_${i}`);
          uploadedSet.add(id);

          if (!newShardMaps[localBatchIdx]) {
            newShardMaps[localBatchIdx] = { shardIdx, map: {} };
          }
          if (typeof p.thumbnailDataUrl === 'string' && p.thumbnailDataUrl) {
            newShardMaps[localBatchIdx].map[id] = p.thumbnailDataUrl;
          }
          existingIndexPhotos.unshift({
            id,
            s: shardIdx,
            registration: p.registration || '未识别',
            aircraftModel: p.aircraftModel || '',
            aircraftFamily: p.aircraftFamily || '',
            icaoTypeCode: p.icaoTypeCode || '',
            manufacturer: p.manufacturer || '',
            airline: p.airline || '',
            aircraftAgeText: p.aircraftAgeText || '',
            builtDate: p.builtDate || '',
            capturedDate: p.capturedDate || '',
            capturedAt: p.capturedAt || '',
            cameraModel: p.cameraModel || '',
            lensModel: p.lensModel || '',
            focalLength: p.focalLength || '',
            aperture: p.aperture || '',
            shutterSpeed: p.shutterSpeed || '',
            iso: p.iso || '',
            fileName: p.fileName || '',
            burstCount: p.burstCount || 1,
          });
        }

        nextShardIdx += newShardMaps.length;
        for (const item of newShardMaps) {
          const encShard = encryptWithDek(item.map);
          await fs.writeFile(
            path.join(mobileGalleryDir, `thumbs-${item.shardIdx}.enc.json`),
            JSON.stringify({
              version: 3,
              shard: item.shardIdx,
              iv: encShard.iv,
              ciphertext: encShard.ciphertext,
            }),
            'utf8'
          );
        }

        const encIndex = encryptWithDek({
          publishedAt,
          shardCount: nextShardIdx,
          photos: existingIndexPhotos,
        });
        await fs.writeFile(
          path.join(mobileGalleryDir, 'gallery-index.enc.json'),
          JSON.stringify({
            version: 3,
            encrypted: true,
            sharded: true,
            envelope: true,
            algorithm: 'AES-256-GCM',
            publishedAt,
            photoCount: existingIndexPhotos.length,
            shardCount: nextShardIdx,
            iv: encIndex.iv,
            ciphertext: encIndex.ciphertext,
          }),
          'utf8'
        );

        manifest = {
          version: 3,
          dekBase64: dek.toString('base64'),
          nextShardIdx,
          publishedAt,
          uploadedIds: Array.from(uploadedSet),
          indexPhotos: existingIndexPhotos,
        };
        await saveMobileManifest(manifest);
      }

      if (body.localOnly) {
        res.json({
          ok: true,
          localOnly: true,
          addedCount: newPhotos.length,
          skippedCount,
          photoCount: existingIndexPhotos.length,
          shardCount: nextShardIdx,
          publishedAt,
          localPreviewUrl: '/mobile-preview/',
          liveUrl: effectiveProjectId ? `https://${effectiveProjectId}.web.app` : '',
        });
        return;
      }

      try {
        const liveUrl = await deployMobileHosting(effectiveProjectId);
        res.json({
          ok: true,
          addedCount: newPhotos.length,
          skippedCount,
          photoCount: existingIndexPhotos.length,
          shardCount: nextShardIdx,
          publishedAt,
          projectId: effectiveProjectId,
          liveUrl,
          localPreviewUrl: '/mobile-preview/',
        });
      } catch (deployErr) {
        const errOut =
          deployErr instanceof Error
            ? `${deployErr.message}\n${((deployErr as Error & { stdout?: string; stderr?: string }).stdout || '')}\n${((deployErr as Error & { stdout?: string; stderr?: string }).stderr || '')}`
            : String(deployErr);
        const cleanErr = extractFirebaseDeployError(errOut);
        const needsLogin = /not logged in|authentication error|Failed to authenticate|login/i.test(
          cleanErr || errOut
        );
        res.status(needsLogin ? 401 : 500).json({
          ok: false,
          needsLogin,
          localPreviewUrl: '/mobile-preview/',
          error: needsLogin
            ? '本地加密打包已完成，但本机尚未登录 Firebase CLI。请在终端运行 `npx -y firebase-tools@latest login` 完成 Google 账号授权后，再点一次发布即可上线。'
            : `Firebase 部署失败：${cleanErr || '部署进程异常退出，请检查网络连接后重试'}`,
        });
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '发布手机只读图库失败',
      });
    }
  });

  /**
   * Read-only local folder scanner (strictly local self-hosted loopback + ENABLE_LOCAL_FS_SCAN=true).
   */
  app.post('/api/local-scan/inspect', async (req: Request, res: Response) => {
    if (!ENABLE_LOCAL_FS_SCAN || !isLoopbackLocalRequest(req)) {
      res.status(403).json({
        error:
          '当前环境未启用本机路径直扫（云端预览无法访问您的电脑磁盘；本地部署时请设置 ENABLE_LOCAL_FS_SCAN=true 后从本机 127.0.0.1 访问）。',
      });
      return;
    }

    try {
      const body = (req.body || {}) as { folderPath?: unknown; recursive?: unknown };
      const rawFolderPath = typeof body.folderPath === 'string' ? body.folderPath : '';
      const recursive = body.recursive !== false;

      if (!rawFolderPath.trim()) {
        res.status(400).json({ error: '请粘贴本地照片文件夹路径。' });
        return;
      }

      const resolvedDir = await resolveConfinedLocalPath(rawFolderPath);
      const stat = await fs.stat(resolvedDir);
      if (!stat.isDirectory()) {
        res.status(400).json({ error: '指定路径不是文件夹，请粘贴包含照片的目录路径。' });
        return;
      }
      lastScannedLocalDir = resolvedDir;
      void rememberLocalRoot(resolvedDir);
      void rememberLocalRoot(path.dirname(resolvedDir));

      const discovered = await walkPhotoDirectoryReadOnly(resolvedDir, recursive);
      const files: Array<{
        fullPath: string;
        relativePath: string;
        folderKey: string;
        fileName: string;
        fileFormat: string;
        fileSizeBytes: number;
        exif: Awaited<ReturnType<typeof readExifHeaderReadOnly>>;
      }> = [];

      const CHUNK = 20;
      for (let i = 0; i < discovered.length; i += CHUNK) {
        const slice = discovered.slice(i, i + CHUNK);
        const exifs = await Promise.all(
          slice.map((item) =>
            readExifHeaderReadOnly(item.fullPath, item.fileName, item.fileSizeBytes, item.mtimeMs)
          )
        );
        for (let j = 0; j < slice.length; j++) {
          const relPosix = path.relative(resolvedDir, slice[j].fullPath).split(path.sep).join('/');
          const dirPart = path.posix.dirname(relPosix);
          files.push({
            fullPath: slice[j].fullPath,
            relativePath: relPosix,
            folderKey: dirPart === '.' ? '' : dirPart,
            fileName: slice[j].fileName,
            fileFormat: exifs[j].fileFormat,
            fileSizeBytes: slice[j].fileSizeBytes,
            exif: exifs[j],
          });
        }
      }

      res.json({
        folderPath: resolvedDir,
        totalFound: files.length,
        truncated: discovered.length >= MAX_LOCAL_SCAN_FILES,
        files,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: `读取本地目录失败：${msg.slice(0, 180)}` });
    }
  });

  app.post('/api/local-scan/preview', async (req: Request, res: Response) => {
    if (!ENABLE_LOCAL_FS_SCAN || !isLoopbackLocalRequest(req)) {
      res.status(403).json({ error: '当前环境未启用本机路径只读预览。' });
      return;
    }

    try {
      const body = (req.body || {}) as {
        filePath?: unknown;
        relativePath?: unknown;
        fileName?: unknown;
        fileSizeBytes?: unknown;
      };
      const rawFilePath = typeof body.filePath === 'string' ? body.filePath : '';
      const relPath = typeof body.relativePath === 'string' ? body.relativePath : '';
      const fileName = typeof body.fileName === 'string' ? body.fileName : '';
      const fileSizeBytes = Number(body.fileSizeBytes) || 0;
      if (!rawFilePath.trim() && !relPath.trim() && !fileName.trim()) {
        res.status(400).json({ error: '缺少本地文件路径。' });
        return;
      }

      const found = await resolveLocalPhotoPathCandidates({
        filePath: rawFilePath,
        relativePath: relPath,
        fileName,
        fileSizeBytes,
      });
      const resolvedFile = found
        ? await resolveConfinedLocalPath(found.resolved)
        : await resolveConfinedLocalPath(rawFilePath);
      const ext = path.extname(resolvedFile).toLowerCase();
      if (!ALLOWED_PHOTO_EXTENSIONS.has(ext)) {
        res.status(400).json({ error: '不支持该扩展名，仅允许读取航拍 RAW / JPG / PNG / WebP 图像。' });
        return;
      }

      const stat = await fs.stat(resolvedFile);
      const [{ buffer, mimeType }, exif] = await Promise.all([
        extractPreviewBufferReadOnly(resolvedFile),
        readExifHeaderReadOnly(
          resolvedFile,
          path.basename(resolvedFile),
          stat.size,
          stat.mtimeMs
        ).catch(() => null),
      ]);
      res.json({
        mimeType,
        previewBase64: buffer.toString('base64'),
        resolvedPath: resolvedFile,
        ...(exif ? { exif } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: `只读提取预览失败：${msg.slice(0, 180)}` });
    }
  });

  app.post('/api/local-scan/exif', async (req: Request, res: Response) => {
    if (!ENABLE_LOCAL_FS_SCAN || !isLoopbackLocalRequest(req)) {
      res.status(403).json({ error: '当前环境未启用本机路径只读读取。' });
      return;
    }

    try {
      const body = (req.body || {}) as {
        filePath?: unknown;
        relativePath?: unknown;
        fileName?: unknown;
        fileSizeBytes?: unknown;
      };
      const rawFilePath = typeof body.filePath === 'string' ? body.filePath : '';
      const relPath = typeof body.relativePath === 'string' ? body.relativePath : '';
      const fileName = typeof body.fileName === 'string' ? body.fileName : '';
      const fileSizeBytes = Number(body.fileSizeBytes) || 0;
      if (!rawFilePath.trim() && !relPath.trim() && !fileName.trim()) {
        res.status(400).json({ error: '缺少本地文件路径。' });
        return;
      }

      const found = await resolveLocalPhotoPathCandidates({
        filePath: rawFilePath,
        relativePath: relPath,
        fileName,
        fileSizeBytes,
      });
      const resolvedFile = found
        ? await resolveConfinedLocalPath(found.resolved)
        : await resolveConfinedLocalPath(rawFilePath);
      const ext = path.extname(resolvedFile).toLowerCase();
      if (!ALLOWED_PHOTO_EXTENSIONS.has(ext)) {
        res.status(400).json({ error: '不支持该扩展名，仅允许读取航拍 RAW / JPG / PNG / WebP 图像。' });
        return;
      }

      const stat = await fs.stat(resolvedFile);
      const exif = await readExifHeaderReadOnly(
        resolvedFile,
        path.basename(resolvedFile),
        stat.size,
        stat.mtimeMs
      );
      res.json({
        resolvedPath: resolvedFile,
        exif,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: `读取原片 EXIF 失败：${msg.slice(0, 180)}` });
    }
  });

  app.post('/api/recognize', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as RecognizeRequestBody;
      const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      const hdImageBase64 =
        typeof body.hdImageBase64 === 'string' ? body.hdImageBase64.trim() : '';
      const cropImageBase64 =
        typeof body.cropImageBase64 === 'string' ? body.cropImageBase64.trim() : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'image/jpeg';
      const fileName = typeof body.fileName === 'string' ? body.fileName.slice(0, 255) : '';
      const capturedDate =
        typeof body.capturedDate === 'string' ? body.capturedDate.slice(0, 16) : undefined;
      const localModelOverride =
        typeof body.localModelOverride === 'string' &&
        MODEL_NAME_PATTERN.test(body.localModelOverride.trim())
          ? body.localModelOverride.trim()
          : undefined;

      const rawEngineMode = typeof body.engineMode === 'string' ? body.engineMode : '';
      const engineMode: EngineMode =
        rawEngineMode === 'local-zero-quota' ||
        rawEngineMode === 'local-offline' ||
        rawEngineMode === 'cloud-fast' ||
        rawEngineMode === 'hybrid'
          ? rawEngineMode
          : rawEngineMode === 'local-only'
            ? 'local-offline'
            : 'hybrid';

      const isAirGappedOffline = engineMode === 'local-offline';
      const isZeroAiQuota = engineMode === 'local-zero-quota' || isAirGappedOffline;
      const useRegistryLookup = body.useRegistryLookup !== false;
      const forceHdReview = body.forceHdReview === true;
      const smallRegistration = body.smallRegistration === true;
      const useDirectHdPass = forceHdReview || smallRegistration;
      const autoVerifyCloudHd =
        !isZeroAiQuota && !useDirectHdPass && body.autoVerifyOnRegistryMiss !== false;

      if (!imageBase64) {
        res.status(400).json({ error: '缺少待识别的图片数据。' });
        return;
      }
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: '不支持的图片格式，请提供 JPEG、PNG 或 WebP 预览图。' });
        return;
      }
      if (
        imageBase64.length > MAX_BASE64_LENGTH ||
        hdImageBase64.length > MAX_BASE64_LENGTH ||
        cropImageBase64.length > MAX_BASE64_LENGTH
      ) {
        res.status(413).json({ error: '识别图片体积超出限制，请压缩后再试。' });
        return;
      }

      const userPrompt = fileName
        ? `读取飞机注册号、机型、航司与涂装。文件名: ${fileName}`
        : '读取飞机注册号、机型、航司与涂装。';

      const startedAt = Date.now();
      let firstPass: {
        output: AviationRecognitionOutput;
        candidates?: string[];
        modelUsed: string;
      };
      let primarySource: 'local-vlm' | 'gemini-fast' = 'gemini-fast';

      const callProviderWithFallback = async (
        provider: StageApiProvider,
        imgB64: string,
        promptText: string,
        tier: 'fast' | 'hd-verify',
        customSysPrompt?: string
      ): Promise<{ output: AviationRecognitionOutput; candidates?: string[]; modelUsed: string }> => {
        if (provider === 'local') {
          try {
            const localOut = await recognizeWithLocalVlm(
              imgB64,
              mimeType,
              promptText,
              tier === 'hd-verify' ? activeLocalVlmHdModel || localModelOverride : localModelOverride,
              customSysPrompt
            );
            primarySource = 'local-vlm';
            return localOut;
          } catch (localErr) {
            if (!hasAnyCloudAiKey()) throw localErr;
            const cloudOut = await recognizeWithCloudAi(imgB64, mimeType, promptText, tier, customSysPrompt);
            primarySource = 'gemini-fast';
            return cloudOut;
          }
        }
        if (provider === 'zhipu') {
          const zOut = await recognizeWithZhipuOnly(imgB64, mimeType, promptText, tier, customSysPrompt);
          primarySource = 'gemini-fast';
          return zOut;
        }
        if (provider === 'gemini') {
          await ensureGeminiUsageLoaded();
          if (canUseGeminiFreeTier(tier)) {
            try {
              if (tier === 'hd-verify') geminiHdCallsToday += 1;
              else geminiFastCallsToday += 1;
              void persistGeminiUsage();
              const gOut = await recognizeWithGemini(imgB64, mimeType, promptText, tier);
              primarySource = 'gemini-fast';
              return gOut;
            } catch (gErr) {
              const gMsg = gErr instanceof Error ? gErr.message : String(gErr);
              if (/429|503|UNAVAILABLE|RESOURCE_EXHAUSTED|quota|rate limit|频率受限|fetch failed|高负载/i.test(gMsg)) {
                geminiCooldownUntil = Date.now() + 5 * 60_000;
              }
              if (hasValidCloudVlmKey()) {
                primarySource = 'gemini-fast';
                return recognizeWithZhipuOnly(imgB64, mimeType, promptText, tier, customSysPrompt);
              }
              if (activeLocalVlmBaseUrl) {
                primarySource = 'local-vlm';
                return recognizeWithLocalVlm(imgB64, mimeType, promptText, localModelOverride, customSysPrompt);
              }
              throw gErr;
            }
          }
          if (hasValidCloudVlmKey()) {
            primarySource = 'gemini-fast';
            return recognizeWithZhipuOnly(imgB64, mimeType, promptText, tier, customSysPrompt);
          }
          if (activeLocalVlmBaseUrl) {
            primarySource = 'local-vlm';
            return recognizeWithLocalVlm(imgB64, mimeType, promptText, localModelOverride, customSysPrompt);
          }
          throw new Error('MISSING_GEMINI_API_KEY');
        }
        // Default: 'auto-gemini-first'
        try {
          const out = await recognizeWithCloudAi(imgB64, mimeType, promptText, tier, customSysPrompt);
          primarySource = 'gemini-fast';
          return out;
        } catch (cloudErr) {
          const cMsg = cloudErr instanceof Error ? cloudErr.message : String(cloudErr);
          if (activeLocalVlmBaseUrl && /fetch failed|ECONNRESET|ETIMEDOUT|network|429|1302|1305|无法解析/i.test(cMsg)) {
            console.warn('[Tailog Cloud failed -> Local Ollama fallback]', cMsg.slice(0, 120));
            const localOut = await recognizeWithLocalVlm(
              imgB64,
              mimeType,
              promptText,
              localModelOverride,
              customSysPrompt
            );
            primarySource = 'local-vlm';
            return localOut;
          }
          throw cloudErr;
        }
      };

      if (useDirectHdPass && (hasAnyCloudAiKey() || activeLocalVlmBaseUrl)) {
        const hdInstruction = smallRegistration
          ? `${userPrompt}\n注意：该目标飞机机身/尾翼注册号在画面中极小，请使用最高分辨率原图对机尾、后机身与机翼下方逐字符精读。遵循“宁缺毋滥”原则：只有每一个字符都在原图中清晰可辨时才输出注册号；若过小/倾斜/模糊导致任何一位无法看清（例如只看得见 F- 或 B- 前缀），严禁按航司或机型猜号，必须返回 registration="未识别"、unreadableRegistration=true、confidence="low"。`
          : `${userPrompt}\n请以原图高清细节为准逐字核验注册号、子机型与航司。若任何字符模糊不可辨，宁缺毋滥，严禁猜号，直接返回 registration="未识别" 且 unreadableRegistration=true。`;
        if (isZeroAiQuota && activeLocalVlmBaseUrl) {
          firstPass = await recognizeWithLocalVlm(
            hdImageBase64 || imageBase64,
            mimeType,
            hdInstruction,
            activeLocalVlmHdModel || localModelOverride || activeLocalVlmModel,
            `${HD_VERIFY_SYSTEM_INSTRUCTION}\nRespond ONLY with a valid JSON object.`
          );
          primarySource = 'local-vlm';
        } else {
          firstPass = await callProviderWithFallback(
            stageHdProvider,
            hdImageBase64 || imageBase64,
            hdInstruction,
            'hd-verify',
            `${HD_VERIFY_SYSTEM_INSTRUCTION}\nRespond ONLY with a valid JSON object.`
          );
        }
      } else {
        firstPass = await callProviderWithFallback(stagePrimaryProvider, imageBase64, userPrompt, 'fast');
      }

      // On manual re-recognize, ignore heuristic isSmallSubject skips so users always get a real reading attempt
      if (forceHdReview && firstPass.output.isSmallSubject) {
        firstPass.output.isSmallSubject = undefined;
      }

      // Optional Stage 2 cropped OCR routed by stageCropProvider
      // 注意：仅在极小目标 isSmallSubject 时才跳过；初筛低清图未读出（unreadableRegistration）时绝不跳过，必须交给局部裁剪特写和高清复核精读！
      let candidates = firstPass.candidates || [];
      const skipFurtherRecognition = Boolean(!forceHdReview && firstPass.output.isSmallSubject);
      if (
        !skipFurtherRecognition &&
        cropImageBase64 &&
        (primarySource === 'local-vlm' || stageCropProvider !== 'local' || smallRegistration)
      ) {
        try {
          const cropSysPrompt =
            'You are a high-precision aircraft registration OCR reader. Read ONLY exact characters clearly legible in this close-up crop. Never confuse 0/O/D, 8/B, 1/I/L, 5/S. STRICTLY FORBIDDEN to autocomplete partial prefixes or guess from airline/livery. If ANY character is blurry, clipped, pixelated, tiny, or uncertain, return registration="未识别", unreadableRegistration=true, confidence="low". Output JSON with keys: registration, candidates (up to 2 alternatives), confidence, recognitionNotes, unreadableRegistration, unreadableReason.';
          const cropPass =
            isZeroAiQuota || stageCropProvider === 'local'
              ? await recognizeWithLocalVlm(
                  cropImageBase64,
                  mimeType,
                  'Read ONLY the exact aircraft registration text from this cropped close-up image.',
                  localModelOverride,
                  cropSysPrompt
                )
              : await callProviderWithFallback(
                  stageCropProvider,
                  cropImageBase64,
                  'Read ONLY the exact aircraft registration text from this cropped close-up image.',
                  smallRegistration ? 'hd-verify' : 'fast',
                  cropSysPrompt
                );
          if (cropPass.output.registration !== '未识别') {
            candidates = Array.from(
              new Set([
                cropPass.output.registration,
                ...(cropPass.candidates || []),
                firstPass.output.registration,
                ...candidates,
              ])
            ).filter((c) => c !== '未识别');
            firstPass.output.registration = cropPass.output.registration;
            firstPass.output.confidence = cropPass.output.confidence;
          }
        } catch {
          // Non-fatal; proceed with stage 1 output
        }
      }

      const visionMs = Date.now() - startedAt;
      let finalResult = firstPass.output;
      let modelUsed = firstPass.modelUsed;
      let registrySources: string[] = [];
      let lookupMs = 0;
      let registryFound = false;
      let escalatedToHd = useDirectHdPass;
      let escalationReason = forceHdReview
        ? '按需高清复核'
        : smallRegistration
          ? '小注册号直接最高精度识别'
          : '';
      let resolutionTrace = '';

      // 2-Layer Verification (Local Global DB + Rich Age DB + conflict-triggered P网/ADSBdb/HexDB)
      if (!skipFurtherRecognition && (useRegistryLookup || isZeroAiQuota)) {
        const verifyRes = await verifyFleetZeroAiQuota({
          registration: finalResult.registration,
          candidates,
          visualModel: finalResult.aircraftModel,
          visualFamily: finalResult.aircraftFamily,
          visualAirline: finalResult.airline,
          capturedDate,
          allowOnlineFallback: !isAirGappedOffline && useRegistryLookup,
        });
        lookupMs += verifyRes.elapsedMs;
        registryFound = verifyRes.found;
        registrySources = verifyRes.sources;
        resolutionTrace = verifyRes.resolutionTrace;
        finalResult = mergeVisionWithFleetVerify(finalResult, verifyRes, capturedDate);
      }

      // Stage 3 HD AI Review (also forced whenever registration violates rules unless already matched cleanly in FleetDB)
      const initialRegRule = validateAircraftRegistration(finalResult.registration);
      const isInitialFleetBypass = Boolean(
        registryFound && finalResult.fleetVerified && !finalResult.fleetConflict
      );
      const isTinyRegReported =
        !useDirectHdPass &&
        (finalResult.registrationSize === 'tiny' ||
          (finalResult.subjectAreaPercent !== undefined && finalResult.subjectAreaPercent <= 26));
      const needsRuleReRecognition =
        !isZeroAiQuota && !useDirectHdPass && !initialRegRule.valid && !isInitialFleetBypass;
      const needsHdReview =
        !skipFurtherRecognition &&
        (needsRuleReRecognition ||
          isTinyRegReported ||
          (autoVerifyCloudHd &&
            (finalResult.registration === '未识别' ||
              finalResult.confidence === 'low' ||
              Boolean(finalResult.fleetConflict) ||
              (useRegistryLookup && !registryFound))));

      if (needsHdReview && (activeLocalVlmBaseUrl || hasAnyCloudAiKey())) {
        escalatedToHd = true;
        escalationReason = needsRuleReRecognition
          ? '注册号不符合编码规则'
          : isTinyRegReported
            ? '小注册号高清复核'
            : finalResult.registration === '未识别'
              ? '初筛未读出机号'
              : finalResult.fleetConflict
                ? '初筛机号与机队库冲突'
                : finalResult.confidence === 'low'
                  ? '初筛置信度偏低'
                  : '机队库与P网查无此机';

        const stage1Suspect = Boolean(finalResult.fleetConflict || !initialRegRule.valid);
        const conflictHint = !initialRegRule.valid
          ? `\n警告：初筛读出的 "${finalResult.registration}" 不符合航空注册号编码规则（${initialRegRule.reason}），极可能是猜号或误读。请彻底忽略该号码，仅依据当前高清原图逐字重新精读；若仍无法看清全部字符，严禁猜号，务必返回 "未识别" 且 unreadableRegistration=true。`
          : finalResult.fleetConflictDetail
            ? `\n警告：初筛读出的 "${finalResult.registration}" 与机队库冲突（${finalResult.fleetConflictDetail}），属于典型错误猜号或字符误读！请彻底无视 "${finalResult.registration}"，绝不要沿用或微调它；请从零观察高清原图，若只能隐约看到前缀或模糊笔画、无法逐字看清全部字符，务必严格遵循“宁缺毋滥”返回 registration="未识别" 且 unreadableRegistration=true！`
            : escalationReason === '机队库与P网查无此机'
              ? `\n警告：初筛读出的 ${finalResult.registration} 在全球机队库与P网均未查到此机，请用更高清原图逐字重新核对；若部分字符模糊无法确认，严禁根据航司或机型猜号，直接返回 "未识别" 且 unreadableRegistration=true。`
              : '';
        const hdPrompt = stage1Suspect
          ? `${userPrompt}\n已辨识机身机型参考=${finalResult.aircraftModel}，航司参考=${finalResult.airline}。${conflictHint}`
          : `${userPrompt}\n初筛参考结果（仅供参考，只有每个字符在高清图中都能独立看清才可采用；看不清务必返回 未识别 且 unreadableRegistration=true）：注册号=${finalResult.registration}，机型=${finalResult.aircraftModel}，航司=${finalResult.airline}${conflictHint}`;
        const shouldAdoptHdResult = (hdOut: AviationRecognitionOutput): boolean => {
          if (hdOut.registration !== '未识别') return true;
          if (finalResult.registration === '未识别') return true;
          // Zero-guessing ("宁缺毋滥"): if the higher-resolution HD pass explicitly judged the
          // registration unreadable, discard an unverified, conflicted, rule-invalid, or low-confidence Stage 1 guess.
          return Boolean(
            hdOut.unreadableRegistration &&
              (!registryFound ||
                finalResult.fleetConflict ||
                !initialRegRule.valid ||
                finalResult.confidence === 'low')
          );
        };
        let localHdSatisfied = false;

        // 3A: In hybrid mode with local VLM active, perform local 1500px HD AI review first (no account needed)
        if (engineMode === 'hybrid' && activeLocalVlmBaseUrl) {
          try {
            const hdLocalModel = activeLocalVlmHdModel || localModelOverride || activeLocalVlmModel;
            const localHdPass = await recognizeWithLocalVlm(
              hdImageBase64 || imageBase64,
              mimeType,
              hdPrompt,
              hdLocalModel,
              `${HD_VERIFY_SYSTEM_INSTRUCTION}\nRespond ONLY with a valid JSON object.`
            );
            modelUsed = `${modelUsed} → Local HD (${hdLocalModel})`;
            let verifiedLocal = localHdPass.output;

            if (useRegistryLookup && verifiedLocal.registration !== '未识别') {
              const verifyLocal2 = await verifyFleetZeroAiQuota({
                registration: verifiedLocal.registration,
                candidates: localHdPass.candidates,
                visualModel: verifiedLocal.aircraftModel,
                visualFamily: verifiedLocal.aircraftFamily,
                visualAirline: verifiedLocal.airline,
                capturedDate,
                allowOnlineFallback: true,
              });
              lookupMs += verifyLocal2.elapsedMs;
              verifiedLocal = mergeVisionWithFleetVerify(verifiedLocal, verifyLocal2, capturedDate);
              if (verifyLocal2.found) {
                registrySources = verifyLocal2.sources;
                registryFound = true;
                resolutionTrace = verifyLocal2.resolutionTrace;
                localHdSatisfied = true;
              } else if (verifyLocal2.conflictDetected) {
                resolutionTrace = verifyLocal2.resolutionTrace;
              }
            }

            if (shouldAdoptHdResult(verifiedLocal)) {
              const discardedStage1Guess =
                verifiedLocal.registration === '未识别' && finalResult.registration !== '未识别';
              finalResult = verifiedLocal;
              if (discardedStage1Guess) {
                registryFound = false;
                registrySources = [];
                resolutionTrace = '高清复核无法逐字确认（宁缺毋滥，已置为未识别）';
                localHdSatisfied = true;
              } else if (verifiedLocal.registration !== '未识别' && verifiedLocal.confidence === 'high') {
                localHdSatisfied = true;
              }
            }
          } catch (localHdErr) {
            console.warn(
              '[Tailog local HD review skipped]',
              localHdErr instanceof Error ? localHdErr.message : String(localHdErr)
            );
          }
        }

        // 3B: Cloud/Selected HD review routed by stageHdProvider
        if (!localHdSatisfied && (hasAnyCloudAiKey() || activeLocalVlmBaseUrl)) {
          try {
            const hdPass = await callProviderWithFallback(
              stageHdProvider,
              hdImageBase64 || imageBase64,
              hdPrompt,
              'hd-verify',
              `${HD_VERIFY_SYSTEM_INSTRUCTION}\nRespond ONLY with a valid JSON object.`
            );
            modelUsed = `${modelUsed} → ${hdPass.modelUsed}`;
            let verifiedResult = hdPass.output;

            if (useRegistryLookup && verifiedResult.registration !== '未识别') {
              const verify2 = await verifyFleetZeroAiQuota({
                registration: verifiedResult.registration,
                visualModel: verifiedResult.aircraftModel,
                visualFamily: verifiedResult.aircraftFamily,
                visualAirline: verifiedResult.airline,
                capturedDate,
                allowOnlineFallback: true,
              });
              lookupMs += verify2.elapsedMs;
              verifiedResult = mergeVisionWithFleetVerify(verifiedResult, verify2, capturedDate);
              if (verify2.found) {
                registrySources = verify2.sources;
                registryFound = true;
                resolutionTrace = verify2.resolutionTrace;
              } else if (verify2.conflictDetected) {
                resolutionTrace = verify2.resolutionTrace;
              }
            }

            if (shouldAdoptHdResult(verifiedResult)) {
              const discardedStage1Guess =
                verifiedResult.registration === '未识别' && finalResult.registration !== '未识别';
              finalResult = verifiedResult;
              if (discardedStage1Guess) {
                registryFound = false;
                registrySources = [];
                resolutionTrace = '高清复核无法逐字确认（宁缺毋滥，已置为未识别）';
              }
            }
          } catch (hdErr) {
            console.warn(
              '[Tailog HD fallback skipped]',
              hdErr instanceof Error ? hdErr.message : String(hdErr)
            );
          }
        }
      }

      const finalRegRule = validateAircraftRegistration(finalResult.registration);
      const bypassFormatErrorByFleetMatch = Boolean(
        registryFound &&
          finalResult.fleetVerified &&
          !finalResult.fleetConflict &&
          finalResult.registration !== '未识别'
      );

      // 零耗时机队库硬防幻觉熔断：拦截明显编造的假注册号（机型冲突 / 编码非法 / 63万+机队库查无此机）
      const fleetDbLoaded = getFleetDbStatus().loadedCount > 10000;
      let hallucinationBlockedReason = '';
      if (finalResult.registration !== '未识别') {
        if (finalResult.fleetConflict) {
          hallucinationBlockedReason = `原读出 ${finalResult.registration} 与机队库机型冲突，已触发防幻觉熔断`;
        } else if (!finalRegRule.valid && !bypassFormatErrorByFleetMatch) {
          hallucinationBlockedReason = `原读出 ${finalResult.registration} 不符合注册号编码规则，已触发防幻觉熔断`;
        } else if (useRegistryLookup && fleetDbLoaded && !registryFound) {
          hallucinationBlockedReason = `原读出 ${finalResult.registration} 在 63 万+ 全球机队库查无此机，已触发防幻觉熔断`;
        }
      }

      if (hallucinationBlockedReason) {
        finalResult = {
          ...finalResult,
          registration: '未识别',
          confidence: 'low',
          unreadableRegistration: true,
          unreadableReason: hallucinationBlockedReason.slice(0, 80),
          recognitionNotes: hallucinationBlockedReason,
          fleetVerified: false,
          fleetConflict: false,
          fleetConflictType: undefined,
          fleetConflictDetail: undefined,
          invalidRegistrationFormat: undefined,
          invalidRegistrationReason: undefined,
        };
        registryFound = false;
        registrySources = [];
        resolutionTrace = hallucinationBlockedReason;
      } else if (finalResult.registration !== '未识别' && !finalRegRule.valid && !bypassFormatErrorByFleetMatch) {
        finalResult.invalidRegistrationFormat = true;
        finalResult.invalidRegistrationReason = finalRegRule.reason;
      } else {
        delete finalResult.invalidRegistrationFormat;
        delete finalResult.invalidRegistrationReason;
        if (bypassFormatErrorByFleetMatch && !finalRegRule.valid) {
          const exemptNote = '机队库已核实且视觉一致（已豁免编码规则告警）';
          if (!finalResult.recognitionNotes.includes(exemptNote)) {
            finalResult.recognitionNotes = finalResult.recognitionNotes
              ? `${finalResult.recognitionNotes} · ${exemptNote}`.slice(0, 500)
              : exemptNote;
          }
        }
      }

      const pipelineTrace = hallucinationBlockedReason
        ? '机队库防幻觉熔断 · 已置为未识别'
        : isZeroAiQuota
          ? resolutionTrace || (isAirGappedOffline ? '纯本地识别' : '本地 + API 识别')
          : escalatedToHd
            ? registryFound
              ? `${escalationReason} · 已高清 AI 复核并校准`
              : `${escalationReason} · 已高清 AI 复核`
            : resolutionTrace || (primarySource === 'local-vlm' ? '本地模型识别' : 'AI 视觉识别');

      res.json({
        result: finalResult,
        elapsedMs: Date.now() - startedAt,
        visionMs,
        lookupMs,
        registrySources,
        registryFound,
        escalatedToHd,
        pipelineTrace,
        engine: modelUsed,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[Tailog /api/recognize error]', message);

      if (message === 'MISSING_LOCAL_VLM_CONFIG') {
        res.status(503).json({
          error:
            '当前未检测到本地视觉模型。下载运行启动脚本会自动配置 Ollama，或前往「本地模型」标签页连接本机 127.0.0.1 服务。',
        });
        return;
      }
      if (message === 'MISSING_GEMINI_API_KEY') {
        res.status(503).json({
          error: '未检测到本地视觉模型或 GEMINI_API_KEY，请启动本机 Ollama 或在 .env 中完成配置后重试。',
        });
        return;
      }
      if (message.includes('PERMISSION_DENIED') || message.includes('API_KEY_INVALID') || message.includes('403')) {
        res.status(403).json({
          error: 'API Key 无效或无权访问，请检查本地 .env 配置。',
        });
        return;
      }
      const isAbortTimeout =
        (error instanceof Error && error.name === 'AbortError') ||
        /This operation was aborted|aborted/i.test(message);
      const isTransientNetworkError =
        !/ECONNREFUSED/i.test(message) &&
        /fetch failed|ECONNRESET|ETIMEDOUT|UND_ERR|socket|other side closed/i.test(message);

      if (
        error instanceof GeminiRateLimitError ||
        isGeminiRateLimitMessage(message) ||
        /1302|1305|\(429\)/.test(message) ||
        isAbortTimeout ||
        isTransientNetworkError
      ) {
        const retryAfterMs =
          error instanceof GeminiRateLimitError
            ? Math.min(RATE_LIMIT_COOLDOWN_MS, error.retryAfterMs)
            : RATE_LIMIT_COOLDOWN_MS;
        res.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
        res.status(429).json({
          code: 'RATE_LIMITED',
          retryAfterMs,
          error: isAbortTimeout
            ? '云端视觉模型响应超时（排队或思考过久），队列将自动降速并在 10 秒后重试。'
            : isTransientNetworkError
              ? `云端网络短暂波动（${message.slice(0, 100)}），队列将自动降速并在 10 秒后重试。`
              : '当前在线识别请求频率受限，队列将自动降速并在 10 秒后重试。',
        });
        return;
      }

      res.status(500).json({
        error: `识别服务异常：${message.slice(0, 220)}`,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Tailog] Server running on http://0.0.0.0:${PORT}`);

    // Background auto-sync poller: automatically enriches new mobile registration edits via 630k+ FleetDB every 60s
    let mobileAutoSyncBusy = false;
    const runMobileAutoSync = async () => {
      if (mobileAutoSyncBusy) return;
      mobileAutoSyncBusy = true;
      try {
        await fetch(`http://127.0.0.1:${PORT}/api/mobile-gallery/pull-edits`, {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        // Silent background poll
      } finally {
        mobileAutoSyncBusy = false;
      }
    };
    setTimeout(() => void runMobileAutoSync(), 12_000);
    setInterval(() => void runMobileAutoSync(), 60_000).unref();
  });
  httpServer.requestTimeout = 180_000;
  httpServer.keepAliveTimeout = 65_000;
}

process.on('unhandledRejection', (reason) => {
  console.error('[Tailog] Unhandled Promise Rejection (prevented crash):', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Tailog] Uncaught Exception (prevented crash):', err);
});

startServer().catch((err) => {
  console.error('[Tailog] Failed to start server:', err);
  process.exit(1);
});
