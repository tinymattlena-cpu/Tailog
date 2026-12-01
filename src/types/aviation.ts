import { validateAircraftRegistration } from '../lib/registrationRules';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type RecordStatus = 'test' | 'archived';

export type ViewTab = 'gallery' | 'import' | 'timeline' | 'stats' | 'local-model';

export type QueueStatus =
  | 'queued'
  | 'parsing'
  | 'recognizing'
  | 'saving'
  | 'done'
  | 'cancelled'
  | 'error';

export type EngineRouteMode = 'local-zero-quota' | 'hybrid' | 'local-offline' | 'cloud-fast';

export type StageApiProvider = 'auto-gemini-first' | 'gemini' | 'zhipu' | 'local';

export interface GeminiQuotaInfo {
  day: string;
  fastUsed: number;
  fastCap: number;
  fastRpdRef: number;
  hdUsed: number;
  hdCap: number;
  hdRpdRef: number;
  cooldownRemainingSec: number;
}

export type LocalPrecisionStrategy = 'single-fast' | 'two-stage-crop' | 'three-zone-hd';

export interface ExifMetadata {
  capturedAt: string; // e.g. 2026-11-27T14:32:08
  capturedDate: string; // YYYY-MM-DD
  fileName: string;
  fileFormat: string; // CR3, NEF, ARW, RAF, DNG, JPG, etc.
  fileSizeBytes: number;
  cameraMake: string;
  cameraModel: string;
  lensModel: string;
  focalLength: string;
  aperture: string;
  shutterSpeed: string;
  iso: string;
}

export interface RecognitionResult {
  registration: string;
  aircraftModel: string;
  aircraftFamily: string;
  icaoTypeCode: string;
  manufacturer: string;
  airline: string;
  livery: string;
  confidence: ConfidenceLevel;
  recognitionNotes: string;
  // Rich aircraft registry details (populated from local global DB & free APIs)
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
  invalidRegistrationFormat?: boolean;
  invalidRegistrationReason?: string;
}

export interface AircraftPhoto extends ExifMetadata, RecognitionResult {
  id: string;
  ownerUid: string;
  airportTag: string;
  verified: boolean;
  recordStatus: RecordStatus;
  hasPersistedRecordStatus?: boolean;
  thumbnailDataUrl: string;
  createdAtMs: number;
  updatedAtMs: number;
  storageOrigin?: 'cloud' | 'local';
  // Relative path preservation (avoids duplicate 1.jpg..100.jpg collisions across folders)
  sourceRelativePath?: string;
  // Absolute local filesystem path when scanned locally (for one-click Explorer reveal)
  localFilePath?: string;
  // Burst pass deduplication metadata (only sharpest frame archived, burst list recorded)
  burstCount?: number;
  burstFileNames?: string[];
  sharpnessScore?: number;
}

export interface ImportSettings {
  engineMode: EngineRouteMode;
  localPrecision: LocalPrecisionStrategy;
  autoVerifyOnRegistryMiss: boolean; // HD review fallback (hybrid / cloud-fast modes)
  useRegistryLookup: boolean; // Global Local Fleet DB + free P网/ADSBdb/HexDB verification
  bulkLocalOnly: boolean; // Save directly to local IndexedDB for large batches
  dryRunTestOnly: boolean; // Recognize for testing only without writing to formal archive
  enableInvisibleTagDedupe: boolean; // Skip already recognized/archived photos via invisible tag
}

export interface UploadQueueItem {
  id: string;
  fileName: string;
  sourceRelativePath?: string;
  folderKey?: string;
  fileFormat: string;
  fileSizeBytes: number;
  status: QueueStatus;
  stageLabel: string;
  parseMs?: number;
  recognizeMs?: number;
  previewUrl?: string;
  exif?: ExifMetadata;
  recognition?: RecognitionResult;
  archivedPhotoId?: string;
  savedRecordStatus?: RecordStatus;
  pendingRecord?: AircraftPhoto;
  pendingHdPreview?: string;
  errorMessage?: string;
  sourceFile?: File;
  localFilePath?: string;
  sampleImageUrl?: string;
  sampleExifPreset?: Partial<ExifMetadata>;
  burstRole?: 'keyframe' | 'replica' | 'merged-best';
  burstFilesCount?: number;
  burstFileList?: string[];
  sharpnessScore?: number;
  registrySources?: string[];
  pipelineTrace?: string;
  escalatedToHd?: boolean;
  hdReviewing?: boolean;
}

export interface GalleryFilters {
  scope: 'test' | 'archived' | 'ready' | 'review' | 'unrecognized' | 'all';
  search: string;
  date: string;
  quickFilter: 'all' | 'raw' | 'jpg';
  airline: string;
  family: string;
  sortBy: 'captured_desc' | 'captured_asc' | 'created_desc' | 'registration_asc';
}

export interface FleetDbStatus {
  loadedCount: number;
  tar1090Count: number;
  richDbCount: number;
  richDbWithYearCount: number;
  customCount: number;
  onlineCachedCount: number;
  diskSizeBytes: number;
  richDbDiskBytes: number;
  syncedAt: string | null;
  tar1090Loaded: boolean;
  richDbLoaded: boolean;
  autoDailyUpdateEnabled?: boolean;
  syncing?: boolean;
  nextAutoSyncAt?: string | null;
  lastAutoSyncError?: string | null;
}

export interface EnvCheckStatus {
  nodeVersion: string;
  localScanEnabled: boolean;
  ollamaConfigured: boolean;
  ollamaReachable: boolean;
  localVlmBaseUrl?: string;
  ollamaPrimaryModel: string;
  ollamaHdModel: string;
  installedVisionModels: string[];
  fleetDbReady: boolean;
  richFleetDbReady: boolean;
  fleetDbLoadedCount: number;
  fleetDbDiskMb: number;
  hasGeminiKey: boolean;
}

export interface SelfCheckItem {
  id: string;
  title: string;
  status: 'ok' | 'warn' | 'error';
  summary: string;
  detail?: string;
  latencyMs?: number;
}

export interface SelfCheckReport {
  checkedAt: string;
  overallReady: boolean;
  items: SelfCheckItem[];
}

export interface LiveryHistoryStatus {
  totalEntries: number;
  userVerifiedCount: number;
  customCsvCount: number;
  seedCount: number;
}

export interface FleetVerifyResponse {
  found: boolean;
  registration: string;
  correctedFrom?: string;
  aircraftModel?: string;
  aircraftFamily?: string;
  icaoTypeCode?: string;
  manufacturer?: string;
  airline?: string;
  livery?: string;
  liverySource?: string;
  liveryPeriod?: string;
  cn?: string;
  msn?: string;
  lineNumber?: string;
  builtDate?: string;
  firstFlightDate?: string;
  aircraftAgeText?: string;
  icaoHex?: string;
  engines?: string;
  operatorIcao?: string;
  planespottersLink?: string;
  sources: string[];
  visualCorresponds?: boolean;
  conflictDetected: boolean;
  conflictType?: 'family-mismatch' | 'historical-reuse';
  conflictDetail?: string;
  resolutionTrace: string;
  elapsedMs: number;
}

export interface VisionEngineConfig {
  visionEngine: string;
  modelName: string;
  fastModel?: string;
  accurateModel?: string;
  localVlmConfigured?: boolean;
  localVlmBaseUrl?: string;
  localVlmModel?: string;
  localVlmHdModel?: string;
  hasGeminiKey?: boolean;
  hasDirectGeminiKey?: boolean;
  hasCloudVlmKey?: boolean;
  cloudVlmModel?: string;
  cloudVlmHdModel?: string;
  cloudVlmBaseUrl?: string;
  geminiKeyMasked?: string;
  zhipuKeyMasked?: string;
  geminiQuota?: GeminiQuotaInfo;
  stageProviders?: {
    primary: StageApiProvider;
    crop: StageApiProvider;
    hd: StageApiProvider;
  };
  localScanEnabled?: boolean;
  fleetDbStatus?: FleetDbStatus;
  ready: boolean;
}

export interface LocalDirectSettings {
  enabled: boolean; // Browser directly calls http://127.0.0.1:<port> for local inference
  port: number; // Default 11434 (Ollama) or 1234 (LM Studio)
  model: string; // e.g. qwen2.5vl:7b, qwen2.5vl:3b, taillog-qwen25vl
}

/**
 * Verbatim validation bounds synchronized with firebase-blueprint.json & firestore.rules.
 */
export const FIELD_LIMITS = {
  id: 128,
  ownerUid: 128,
  registration: 32,
  aircraftModel: 120,
  aircraftFamily: 64,
  icaoTypeCode: 16,
  manufacturer: 64,
  airline: 100,
  livery: 120,
  recognitionNotes: 500,
  airportTag: 80,
  capturedAt: 40,
  capturedDate: 16,
  fileName: 255,
  fileFormat: 16,
  fileSizeBytesMax: 500_000_000,
  cameraMake: 80,
  cameraModel: 100,
  lensModel: 120,
  focalLength: 32,
  aperture: 24,
  shutterSpeed: 32,
  iso: 24,
  thumbnailDataUrl: 220_000,
  // Rich aircraft & burst fields
  builtDate: 32,
  firstFlightDate: 32,
  aircraftAgeText: 40,
  msn: 40,
  lineNumber: 32,
  icaoHex: 16,
  engines: 120,
  operatorIcao: 16,
  sourceRelativePath: 512,
  burstCountMax: 200,
  burstFileNamesMaxItems: 50,
  burstFileNameItemMaxLen: 260,
  sharpnessScoreMax: 100000,
} as const;

export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

export const RAW_FORMATS = new Set([
  'CR2',
  'CR3',
  'CRW',
  'NEF',
  'NRW',
  'ARW',
  'SR2',
  'RAF',
  'RW2',
  'ORF',
  'DNG',
  'PEF',
  'SRW',
  '3FR',
  'X3F',
]);

export function isRawFormat(format: string): boolean {
  return RAW_FORMATS.has(format.toUpperCase());
}

export function isUnrecognizedPhoto(photo: Pick<AircraftPhoto, 'registration'>): boolean {
  const reg = (photo.registration || '').trim();
  return !reg || reg === '未识别';
}

export function clampString(value: string | undefined | null, maxLen: number, fallback = ''): string {
  const safe = (value ?? '').trim();
  if (!safe) return fallback;
  return safe.length > maxLen ? safe.slice(0, maxLen) : safe;
}

export function sanitizeDateKey(dateStr: string | undefined | null): string {
  const candidate = (dateStr ?? '').trim().slice(0, 10);
  if (DATE_PATTERN.test(candidate)) return candidate;
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

export function generateSafePhotoId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 12);
  return `av_${Date.now()}_${randomPart}`;
}

/**
 * Computes human-readable aircraft age from builtDate or firstFlightDate
 * (supports "YYYY", "YYYY-MM", or "YYYY-MM-DD") relative to referenceDate (or today).
 */
export function computeAircraftAgeLabel(
  builtOrFirstFlight?: string | null,
  referenceDate?: string | null
): string {
  const raw = (builtOrFirstFlight || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/);
  if (!match) return '';

  const year = Number(match[1]);
  if (!Number.isFinite(year) || year < 1930 || year > 2100) return '';

  const hasMonth = Boolean(match[2]);
  const month = hasMonth ? Math.max(1, Math.min(12, Number(match[2]))) : 7;
  const day = match[3] ? Math.max(1, Math.min(31, Number(match[3]))) : 1;

  const builtMs = Date.UTC(year, month - 1, day);
  let refMs = Date.now();
  if (referenceDate) {
    const rMatch = referenceDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (rMatch) {
      const parsedRef = Date.UTC(Number(rMatch[1]), Number(rMatch[2]) - 1, Number(rMatch[3]));
      if (Number.isFinite(parsedRef)) refMs = parsedRef;
    }
  }

  const diffYears = (refMs - builtMs) / (365.2425 * 24 * 3600 * 1000);
  if (diffYears < -0.5) return '';
  if (diffYears < 0.1) return '新机 (<0.1 年)';
  if (hasMonth) {
    return `${diffYears.toFixed(1)} 年`;
  }
  const refYear = new Date(refMs).getUTCFullYear();
  const whole = Math.max(0, refYear - year);
  return whole === 0 ? '当年出厂' : `约 ${whole} 年`;
}

export function buildStandardFileName(photo: AircraftPhoto): string {
  const dateCompact = photo.capturedDate.replace(/-/g, '');
  const regSafe = (photo.registration || 'UNID').replace(/[^A-Za-z0-9-]/g, '');
  const typeSafe = (photo.icaoTypeCode || photo.aircraftFamily || 'AIRCRAFT')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 12);
  const ext = (photo.fileFormat || 'JPG').toUpperCase();
  return `${dateCompact}_${regSafe}_${typeSafe || 'ACFT'}.${ext}`;
}

const FLEET_VERIFIED_NOTE_RE =
  /机队库已核实且视觉一致|机队库零配额重校通过|本地机队库秒查命中|已通过.*(?:复核确认|查获)|航司一致.*校准视觉机型|军用编号与多源库一致/;

export function isFleetMatchExemptingFormatRule(record: {
  verified?: boolean;
  fleetVerified?: boolean;
  fleetConflict?: boolean;
  confidence?: ConfidenceLevel;
  recognitionNotes?: string;
}): boolean {
  if (record.verified) return true;
  if (record.fleetConflict) return false;
  const notes = record.recognitionNotes || '';
  if (/\[(?:机型冲突·待复核|历史注册号重用冲突·待复核)\]/.test(notes)) {
    return false;
  }
  if (record.fleetVerified) return true;
  return Boolean(record.confidence === 'high' && FLEET_VERIFIED_NOTE_RE.test(notes));
}

export function getFleetConflictInfo(record: {
  registration?: string;
  verified?: boolean;
  fleetVerified?: boolean;
  fleetConflict?: boolean;
  fleetConflictType?: 'family-mismatch' | 'historical-reuse';
  fleetConflictDetail?: string;
  invalidRegistrationFormat?: boolean;
  invalidRegistrationReason?: string;
  confidence?: ConfidenceLevel;
  recognitionNotes?: string;
}): {
  hasConflict: boolean;
  type?: 'family-mismatch' | 'historical-reuse' | 'invalid-format';
  label: string;
  detail: string;
} {
  if (record.verified) {
    return { hasConflict: false, label: '', detail: '' };
  }
  const exemptFormatRule = isFleetMatchExemptingFormatRule(record);
  if (record.registration && record.registration !== '未识别' && !exemptFormatRule) {
    const regCheck = validateAircraftRegistration(record.registration);
    if (record.invalidRegistrationFormat || !regCheck.valid) {
      return {
        hasConflict: true,
        type: 'invalid-format',
        label: '注册号规则异常 · 待复核',
        detail:
          record.invalidRegistrationReason ||
          regCheck.reason ||
          `${record.registration} 不符合国际民航注册号编码规则`,
      };
    }
  }
  if (record.fleetConflict) {
    const type = record.fleetConflictType || 'family-mismatch';
    return {
      hasConflict: true,
      type,
      label: type === 'historical-reuse' ? '历史重用冲突 · 待复核' : '机型冲突 · 待复核',
      detail: record.fleetConflictDetail || record.recognitionNotes || '机队库与视觉机型存在冲突',
    };
  }
  const notes = record.recognitionNotes || '';
  const histMatch = notes.match(/\[历史注册号重用冲突·待复核\]\s*([^·]+)/);
  if (histMatch) {
    return {
      hasConflict: true,
      type: 'historical-reuse',
      label: '历史重用冲突 · 待复核',
      detail: histMatch[1].trim(),
    };
  }
  const famMatch = notes.match(/\[机型冲突·待复核\]\s*([^·]+)/);
  if (famMatch) {
    return {
      hasConflict: true,
      type: 'family-mismatch',
      label: '机型冲突 · 待复核',
      detail: famMatch[1].trim(),
    };
  }
  return { hasConflict: false, label: '', detail: '' };
}

export function doesPhotoNeedReview(photo: {
  verified?: boolean;
  fleetVerified?: boolean;
  confidence?: ConfidenceLevel;
  registration?: string;
  fleetConflict?: boolean;
  fleetConflictType?: 'family-mismatch' | 'historical-reuse';
  fleetConflictDetail?: string;
  invalidRegistrationFormat?: boolean;
  invalidRegistrationReason?: string;
  recognitionNotes?: string;
}): boolean {
  if (photo.verified) return false;
  const conflict = getFleetConflictInfo(photo);
  const reg = (photo.registration || '').trim();
  return Boolean(
    conflict.hasConflict ||
      photo.confidence === 'low' ||
      !reg ||
      reg === '未识别'
  );
}

/**
 * Canonicalizes noisy aircraft family labels (e.g. "320", "A320", "A321", "Airbus 320",
 * "AIRBUS A-320", "Airbus A320 Family", "空客A320") into one unified family name ("Airbus A320")
 * so StatsView charts, filters, and Gallery dropdowns never split the same aircraft family.
 */
export function normalizeAircraftFamily(
  rawFamily?: string | null,
  model?: string | null,
  icaoTypeCode?: string | null,
  manufacturer?: string | null
): string {
  const familyStr = (rawFamily || '').trim();
  const modelStr = (model || '').trim();
  const icaoStr = (icaoTypeCode || '').trim().toUpperCase();
  const mfgStr = (manufacturer || '').trim();

  const combined = `${familyStr} ${modelStr} ${icaoStr}`.trim();
  if (!combined) return '未分类';

  const famClean = familyStr
    .replace(/\b(family|series|jet|airliner)\b/gi, '')
    .replace(/系列/g, '')
    .trim();
  const famUpper = famClean.toUpperCase();

  // Check explicit ICAO / combined patterns first (most reliable)
  const check = `${famClean} ${modelStr} ${icaoStr}`.toUpperCase();

  // Airbus families (including bare "320", "321", "330", "350", "airbus320", "Airbus 320", "A-320")
  if (/\bA-?380\b|\bA388\b|\bAIRBUS\s*-?A?380\b|空客\s*A?380/i.test(check) || /^A?-?380(?:-\d+)?$/.test(famUpper)) return 'Airbus A380';
  if (/\bA-?350\b|\bA35[9K]\b|\bAIRBUS\s*-?A?350\b|空客\s*A?350/i.test(check) || /^A?-?350(?:-\d+)?$/.test(famUpper)) return 'Airbus A350';
  if (/\bA-?340\b|\bA34[2356]\b|\bAIRBUS\s*-?A?340\b|空客\s*A?340/i.test(check) || /^A?-?340(?:-\d+)?$/.test(famUpper)) return 'Airbus A340';
  if (/\bA-?330\b|\bA33[2389]\b|\bAIRBUS\s*-?A?330\b|空客\s*A?330/i.test(check) || /^A?-?330(?:-\d+)?$/.test(famUpper)) return 'Airbus A330';
  if (
    /\bA-?32[01]\b|\bA-?31[89]\b|\bA(?:19|20|21)N\b|\bAIRBUS\s*-?A?3(?:18|19|20|21)\b|空客\s*A?3(?:18|19|20|21)/i.test(
      check
    ) ||
    /^A?-?3(?:18|19|20|21)(?:NEO|CEO|-\d+)?$/.test(famUpper)
  ) {
    return 'Airbus A320';
  }
  if (/\bA-?310\b|\bAIRBUS\s*-?A?310\b|空客\s*A?310/i.test(check) || /^A?-?310(?:-\d+)?$/.test(famUpper)) return 'Airbus A310';
  if (/\bA-?300\b|\bA30[6B]\b|\bAIRBUS\s*-?A?300\b|空客\s*A?300/i.test(check) || /^A?-?300(?:-\d+)?$/.test(famUpper)) return 'Airbus A300';
  if (/\bA-?220\b|\bBCS[13]\b|\bCS[13]00\b|\bAIRBUS\s*-?A?220\b/i.test(check) || /^A?-?220(?:-\d+)?$/.test(famUpper)) return 'Airbus A220';

  // Boeing families (including bare "737", "747", "777", "787", "boeing737", "B-737", "波音737")
  if (/\bB?-?747\b|\bB74[12348S]\b|\bBOEING\s*-?B?747\b|波音\s*B?747/i.test(check) || /^B?-?747(?:-\d+)?$/.test(famUpper)) return 'Boeing 747';
  if (/\bB?-?787\b|\bB78[89X]\b|\bBOEING\s*-?B?787\b|DREAMLINER|波音\s*B?787/i.test(check) || /^B?-?787(?:-\d+)?$/.test(famUpper)) return 'Boeing 787';
  if (/\bB?-?777\b|\bB77[2389LW]\b|\bBOEING\s*-?B?777\b|波音\s*B?777/i.test(check) || /^B?-?777(?:-\d+)?$/.test(famUpper)) return 'Boeing 777';
  if (/\bB?-?767\b|\bB76[234]\b|\bBOEING\s*-?B?767\b|波音\s*B?767/i.test(check) || /^B?-?767(?:-\d+)?$/.test(famUpper)) return 'Boeing 767';
  if (/\bB?-?757\b|\bB75[23]\b|\bBOEING\s*-?B?757\b|波音\s*B?757/i.test(check) || /^B?-?757(?:-\d+)?$/.test(famUpper)) return 'Boeing 757';
  if (/\bB?-?737\b|\bB73[2-9]\b|\bB3[789X]M\b|\bBOEING\s*-?B?737\b|波音\s*B?737/i.test(check) || /^B?-?737(?:MAX|NG|-\d+)?$/.test(famUpper)) return 'Boeing 737';
  if (/\bB?-?717\b|\bB712\b|\bBOEING\s*-?B?717\b/i.test(check) || /^B?-?717(?:-\d+)?$/.test(famUpper)) return 'Boeing 717';

  // COMAC
  if (/\bC-?919\b|商飞\s*C?919/i.test(check)) return 'COMAC C919';
  if (/\bC-?909\b|\bARJ-?21\b|\bAJ27\b/i.test(check)) return 'COMAC C909';

  // Regional / Turboprop / Cargo / Bizjet
  if (/\bE-?1(?:70|75|90|95)\b|\bE29[05]\b|\bERJ\b|EMBRAER/i.test(check)) return 'Embraer E-Jet';
  if (/\bCRJ\b|\bCRJ[1279X]\b|\bCRJ-?\d{3,4}\b/i.test(check)) return 'Bombardier CRJ';
  if (/\bATR\b|\bAT4[35]\b|\bAT7[256]\b/i.test(check)) return 'ATR';
  if (/\bDASH\s*-?8\b|\bQ400\b|\bDHC-?8\b|\bDH8[A-D]\b/i.test(check)) return 'De Havilland Dash 8';
  if (/\bMD-?11\b/i.test(check)) return 'MD-11';
  if (/\bMD-?8\d\b|\bMD-?90\b/i.test(check)) return 'MD-80';
  if (/\bDC-?10\b/i.test(check)) return 'DC-10';
  if (/\bIL-?76\b/i.test(check)) return 'Ilyushin Il-76';
  if (/\bIL-?96\b/i.test(check)) return 'Ilyushin Il-96';
  if (/\bAN-?124\b|\bA124\b/i.test(check)) return 'Antonov An-124';
  if (/\bSU95\b|SUPERJET|\bSSJ\b/i.test(check)) return 'Sukhoi Superjet 100';
  if (/GULFSTREAM|\bGLF[2-7]\b|\bG[4567]50\b|\bG[5678]00\b/i.test(check)) return 'Gulfstream';
  if (/GLOBAL\s*(?:5000|5500|6000|6500|7500|8000|EXPRESS)|\bGLEX\b|\bGL[57]T\b/i.test(check)) {
    return 'Bombardier Global';
  }
  if (/CHALLENGER|\bCL[36]0\b|\bCL35\b/i.test(check)) return 'Bombardier Challenger';
  if (/CITATION|\bC56X\b|\bC680\b|\bC68A\b|\bC750\b|\bC525\b/i.test(check)) return 'Cessna Citation';
  if (/FALCON|\bF2TH\b|\bFA[78]X\b|\bF900\b/i.test(check)) return 'Dassault Falcon';

  if (/SPITFIRE/i.test(check)) return 'Supermarine Spitfire';
  if (/BOMBARDIER\s+GLOBAL/i.test(check)) return 'Bombardier Global';

  // Fallback cleanup
  if (!famClean || famClean === '未分类' || famClean === '未知' || famClean.toLowerCase() === 'unknown') {
    if (modelStr && modelStr !== '未知机型' && modelStr !== '远距小目标') {
      const parts = modelStr.split(/\s+/);
      if (parts.length >= 2) return `${parts[0]} ${parts[1].split('-')[0]}`.slice(0, 64);
      return (mfgStr && mfgStr !== '未知' ? `${mfgStr} ${modelStr.split('-')[0]}` : modelStr).slice(0, 64);
    }
    return '未分类';
  }
  return famClean.replace(/\s+/g, ' ').slice(0, 64);
}

/**
 * Normalizes airline names across VLM, local FleetDB, and Planespotters sources
 * (e.g. "中国东方航空 (China Eastern Airlines)", "China Eastern (China Eastern Airlines)", "China Eastern")
 * so Gallery airline filters never show duplicate entries for the same carrier.
 */
export function normalizeAirlineName(rawAirline?: string | null): string {
  let s = (rawAirline || '').trim();
  if (!s || s === '未知航司') return '未知航司';

  // Unwrap "中文/简称 (English Name)" when parenthetical contains Latin letters
  const parenMatch = s.match(/^.+?\(([^()]+)\)$/);
  if (parenMatch && /[A-Za-z]/.test(parenMatch[1])) {
    s = parenMatch[1].trim();
  }

  const low = s.toLowerCase();
  if (/china\s*eastern|东方航空|東方航空/.test(low)) return 'China Eastern Airlines';
  if (/china\s*southern|南方航空/.test(low)) return 'China Southern Airlines';
  if (low === 'air china' || /中国国际航空/.test(low)) return 'Air China';
  if (/air\s*china\s*cargo|国货航/.test(low)) return 'Air China Cargo';
  if (/spring\s*airlines|春秋航空/.test(low)) return 'Spring Airlines';
  if (/juneyao|吉祥航空/.test(low)) return 'Juneyao Air';
  if (/hainan\s*airlines|海南航空/.test(low)) return 'Hainan Airlines';
  if (/sichuan\s*airlines|四川航空/.test(low)) return 'Sichuan Airlines';
  if (/xiamen\s*air|厦门航空/.test(low)) return 'XiamenAir';
  if (/shenzhen\s*airlines|深圳航空/.test(low)) return 'Shenzhen Airlines';
  if (/shanghai\s*airlines|上海航空/.test(low)) return 'Shanghai Airlines';
  if (/shandong\s*airlines|山东航空/.test(low)) return 'Shandong Airlines';
  if (/thai\s*airasia/.test(low)) return 'Thai AirAsia';
  if (/vietjet\s*air\s*thailand|thai\s*vietjet|vietjetair\s*thailand/.test(low)) return 'Thai Vietjet Air';
  if (/aeroflot/.test(low)) return 'Aeroflot';
  if (/bangkok\s*air/.test(low)) return 'Bangkok Airways';
  if (low === 'nokair' || /nok\s*air/.test(low)) return 'Nok Air';
  if (low === 'hk express' || /hong\s*kong\s*express/.test(low)) return 'HK Express';
  if (low === 'eva air') return 'EVA Air';
  if (/cathay\s*pacific|国泰航空/.test(low)) return 'Cathay Pacific';
  if (/thai\s*airways/.test(low)) return 'Thai Airways';

  return s.replace(/\s+/g, ' ');
}
