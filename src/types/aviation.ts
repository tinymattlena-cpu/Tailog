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
  enableLocalAircraftPrefilter: boolean; // Local lightweight AI prefilter to skip non-aircraft photos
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
  prefilterSkipped?: boolean;
  prefilterReason?: string;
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

const INVALID_FAMILY_PATTERNS =
  /^(?:未分类|未知|未知机型|未识别|远距小目标|其他|其它|客机|货机|窄体|宽体|窄体客机|宽体客机|unknown|unclassified|n\/a|none|null|undefined|other|aircraft|airplane|plane|jet|airliner|narrowbody|widebody|cargo|freighter|commercial|civil|\d+|[-_/.]+)$/i;

function matchCanonicalAircraftFamily(rawText: string, allowBareDigits = false): string | null {
  const s = rawText.trim().toUpperCase();
  if (!s) return null;

  // Airbus families (lookahead (?![0-9]) handles A320NEO, A321XLR, A330F, A350-900, etc.)
  if (
    /(?:^|[^A-Z0-9])A-?380(?![0-9])|(?:^|[^A-Z0-9])A388(?![A-Z0-9])|AIRBUS\s*-?A?380(?![0-9])|空客\s*A?380/i.test(s) ||
    (allowBareDigits && /^A?-?380(?:-\d+)?$/.test(s))
  ) {
    return 'Airbus A380';
  }
  if (
    /(?:^|[^A-Z0-9])A-?350(?![0-9])|(?:^|[^A-Z0-9])A35[9K](?![A-Z0-9])|AIRBUS\s*-?A?350(?![0-9])|空客\s*A?350/i.test(s) ||
    (allowBareDigits && /^A?-?350(?:F|-\d+)?$/.test(s))
  ) {
    return 'Airbus A350';
  }
  if (
    /(?:^|[^A-Z0-9])A-?340(?![0-9])|(?:^|[^A-Z0-9])A34[2356](?![A-Z0-9])|AIRBUS\s*-?A?340(?![0-9])|空客\s*A?340/i.test(s) ||
    (allowBareDigits && /^A?-?340(?:-\d+)?$/.test(s))
  ) {
    return 'Airbus A340';
  }
  if (
    /(?:^|[^A-Z0-9])A-?330(?![0-9])|(?:^|[^A-Z0-9])A33[23789](?![A-Z0-9])|AIRBUS\s*-?A?330(?![0-9])|空客\s*A?330/i.test(s) ||
    (allowBareDigits && /^A?-?330(?:NEO|CEO|F|-\d+)?$/.test(s))
  ) {
    return 'Airbus A330';
  }
  if (
    /(?:^|[^A-Z0-9])A-?3(?:18|19|20|21)(?![0-9])|(?:^|[^A-Z0-9])A(?:19|20|21)N(?![A-Z0-9])|AIRBUS\s*-?A?3(?:18|19|20|21)(?![0-9])|空客\s*A?3(?:18|19|20|21)/i.test(s) ||
    (allowBareDigits && /^A?-?3(?:18|19|20|21)(?:NEO|CEO|LR|XLR|-\d+)?$/.test(s))
  ) {
    return 'Airbus A320';
  }
  if (
    /(?:^|[^A-Z0-9])A-?310(?![0-9])|AIRBUS\s*-?A?310(?![0-9])|空客\s*A?310/i.test(s) ||
    (allowBareDigits && /^A?-?310(?:F|-\d+)?$/.test(s))
  ) {
    return 'Airbus A310';
  }
  if (
    /(?:^|[^A-Z0-9])A-?300(?![0-9])|(?:^|[^A-Z0-9])A30[6B](?![A-Z0-9])|(?:^|[^A-Z0-9])A3ST(?![A-Z0-9])|AIRBUS\s*-?A?300(?![0-9])|空客\s*A?300/i.test(s) ||
    (allowBareDigits && /^A?-?300(?:F|-\d+)?$/.test(s))
  ) {
    return 'Airbus A300';
  }
  if (
    /(?:^|[^A-Z0-9])A-?220(?![0-9])|(?:^|[^A-Z0-9])BCS[13](?![A-Z0-9])|(?:^|[^A-Z0-9])CS[13]00(?![0-9])|AIRBUS\s*-?A?220(?![0-9])/i.test(s) ||
    (allowBareDigits && /^A?-?220(?:-\d+)?$/.test(s))
  ) {
    return 'Airbus A220';
  }

  // Boeing families
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?747(?![0-9])|(?:^|[^A-Z0-9])B74[12348RS](?![A-Z0-9])|(?:^|[^A-Z0-9])BLCF(?![A-Z0-9])|BOEING\s*-?B?747(?![0-9])|波音\s*B?747/i.test(s) ||
    (allowBareDigits && /^B?-?747(?:F|SP|-\d+)?$/.test(s))
  ) {
    return 'Boeing 747';
  }
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?787(?![0-9])|(?:^|[^A-Z0-9])B78[89X](?![A-Z0-9])|BOEING\s*-?B?787(?![0-9])|DREAMLINER|波音\s*B?787/i.test(s) ||
    (allowBareDigits && /^B?-?787(?:-\d+)?$/.test(s))
  ) {
    return 'Boeing 787';
  }
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?777(?![0-9])|(?:^|[^A-Z0-9])B77[2389LW](?![A-Z0-9])|BOEING\s*-?B?777(?![0-9])|波音\s*B?777/i.test(s) ||
    (allowBareDigits && /^B?-?777(?:F|X|ER|LR|-\d+)?$/.test(s))
  ) {
    return 'Boeing 777';
  }
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?767(?![0-9])|(?:^|[^A-Z0-9])B76[234](?![A-Z0-9])|BOEING\s*-?B?767(?![0-9])|波音\s*B?767/i.test(s) ||
    (allowBareDigits && /^B?-?767(?:F|-\d+)?$/.test(s))
  ) {
    return 'Boeing 767';
  }
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?757(?![0-9])|(?:^|[^A-Z0-9])B75[23](?![A-Z0-9])|BOEING\s*-?B?757(?![0-9])|波音\s*B?757/i.test(s) ||
    (allowBareDigits && /^B?-?757(?:F|-\d+)?$/.test(s))
  ) {
    return 'Boeing 757';
  }
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?737(?![0-9])|(?:^|[^A-Z0-9])B73[1-9](?![A-Z0-9])|(?:^|[^A-Z0-9])B3[789X]M(?![A-Z0-9])|BOEING\s*-?B?737(?![0-9])|波音\s*B?737/i.test(s) ||
    (allowBareDigits && /^B?-?737(?:MAX|NG|F|-\d+)?$/.test(s))
  ) {
    return 'Boeing 737';
  }
  if (
    /(?:^|[^A-Z0-9])(?:B-?)?717(?![0-9])|(?:^|[^A-Z0-9])B712(?![A-Z0-9])|BOEING\s*-?B?717(?![0-9])/i.test(s) ||
    (allowBareDigits && /^B?-?717(?:-\d+)?$/.test(s))
  ) {
    return 'Boeing 717';
  }
  if (/(?:^|[^A-Z0-9])(?:B-?)?727(?![0-9])|(?:^|[^A-Z0-9])B72[12](?![A-Z0-9])|BOEING\s*-?B?727/i.test(s)) {
    return 'Boeing 727';
  }
  if (/(?:^|[^A-Z0-9])(?:B-?)?707(?![0-9])|(?:^|[^A-Z0-9])B703(?![A-Z0-9])|BOEING\s*-?B?707/i.test(s)) {
    return 'Boeing 707';
  }

  // COMAC / China domestic
  if (/(?:^|[^A-Z0-9])C-?919(?![0-9])|商飞\s*C?919/i.test(s)) return 'COMAC C919';
  if (/(?:^|[^A-Z0-9])C-?909(?![0-9])|(?:^|[^A-Z0-9])ARJ-?21(?![0-9])|(?:^|[^A-Z0-9])AJ27(?![A-Z0-9])|商飞\s*(?:C?909|ARJ)/i.test(s)) {
    return 'COMAC C909';
  }
  if (/(?:^|[^A-Z0-9])MA-?60(?:0)?(?![0-9])|新舟\s*60/i.test(s)) return 'Xian MA60';

  // Regional / Turboprop / Classic / Cargo / Bizjet
  if (
    /(?:^|[^A-Z0-9])E-?1(?:70|75|90|95)(?![0-9])|(?:^|[^A-Z0-9])E75[LS](?![A-Z0-9])|(?:^|[^A-Z0-9])E29[05](?![A-Z0-9])|(?:^|[^A-Z0-9])E1(?:35|40|45)(?![0-9])|(?:^|[^A-Z0-9])ERJ(?![A-Z])|EMBRAER|巴航/i.test(
      s
    )
  ) {
    return 'Embraer E-Jet';
  }
  if (/(?:^|[^A-Z0-9])CRJ(?:[1279X]|-?\d{3,4})?(?![0-9])/i.test(s)) return 'Bombardier CRJ';
  if (/(?:^|[^A-Z0-9])ATR(?:-?(?:42|72))?(?![A-Z0-9])|(?:^|[^A-Z0-9])AT4[356](?![A-Z0-9])|(?:^|[^A-Z0-9])AT7[256](?![A-Z0-9])/i.test(s)) {
    return 'ATR';
  }
  if (/DASH\s*-?8|(?:^|[^A-Z0-9])Q[234]00(?![0-9])|(?:^|[^A-Z0-9])DHC-?8(?![0-9])|(?:^|[^A-Z0-9])DH8[A-D](?![A-Z0-9])/i.test(s)) {
    return 'De Havilland Dash 8';
  }
  if (/(?:^|[^A-Z0-9])MD-?11(?![0-9])/i.test(s)) return 'MD-11';
  if (/(?:^|[^A-Z0-9])MD-?(?:8[0-8]|90)(?![0-9])/i.test(s)) return 'MD-80/90';
  if (/(?:^|[^A-Z0-9])DC-?10(?![0-9])/i.test(s)) return 'DC-10';
  if (/(?:^|[^A-Z0-9])(?:BAE\s*-?146|BA46|RJ(?:70|85|100|1H)|AVRO\s*RJ)(?![0-9])/i.test(s)) {
    return 'BAe 146 / Avro RJ';
  }
  if (/FOKKER|(?:^|[^A-Z0-9])F(?:50|70|100)(?![0-9])/i.test(s)) return 'Fokker';
  if (/(?:^|[^A-Z0-9])IL-?76(?![0-9])|伊尔-?76/i.test(s)) return 'Ilyushin Il-76';
  if (/(?:^|[^A-Z0-9])IL-?96(?![0-9])/i.test(s)) return 'Ilyushin Il-96';
  if (/(?:^|[^A-Z0-9])AN-?124(?![0-9])|(?:^|[^A-Z0-9])A124(?![A-Z0-9])/i.test(s)) return 'Antonov An-124';
  if (/(?:^|[^A-Z0-9])SU95(?![A-Z0-9])|SUPERJET|(?:^|[^A-Z0-9])SSJ(?:-?100)?(?![0-9])/i.test(s)) {
    return 'Sukhoi Superjet 100';
  }
  if (/GULFSTREAM|(?:^|[^A-Z0-9])GLF[2-7](?![A-Z0-9])|(?:^|[^A-Z0-9])G(?:280|450|500|550|600|650|700|800)(?![0-9])|湾流/i.test(s)) {
    return 'Gulfstream';
  }
  if (/GLOBAL\s*(?:5000|5500|6000|6500|7500|8000|EXPRESS)|BOMBARDIER\s+GLOBAL|(?:^|[^A-Z0-9])GLEX(?![A-Z0-9])|(?:^|[^A-Z0-9])GL[57]T(?![A-Z0-9])/i.test(s)) {
    return 'Bombardier Global';
  }
  if (/CHALLENGER|(?:^|[^A-Z0-9])CL(?:30|35|60)(?![A-Z0-9])/i.test(s)) return 'Bombardier Challenger';
  if (/CITATION|(?:^|[^A-Z0-9])C(?:525|560|56X|680|68A|700|750)(?![A-Z0-9])/i.test(s)) return 'Cessna Citation';
  if (/FALCON|(?:^|[^A-Z0-9])(?:F2TH|FA7X|FA8X|F900|FA50)(?![A-Z0-9])/i.test(s)) return 'Dassault Falcon';
  if (/SPITFIRE/i.test(s)) return 'Supermarine Spitfire';

  return null;
}

/**
 * Canonicalizes noisy aircraft family labels (e.g. "320", "A320neo", "A321", "Airbus 320",
 * "AIRBUS A-320", "Airbus A320 Family", "空客A320") into one unified family name ("Airbus A320")
 * so StatsView charts, filters, and Gallery dropdowns never split or misclassify aircraft families.
 *
 * Priority: authoritative ICAO type code -> aircraft model -> raw family fallback.
 * This prevents stale/hallucinated rawFamily tags from overriding verified model/ICAO data.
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

  if (!familyStr && !modelStr && !icaoStr) return '未分类';

  // 1. Authoritative ICAO type code first
  if (icaoStr) {
    const byIcao = matchCanonicalAircraftFamily(icaoStr, false);
    if (byIcao) return byIcao;
  }

  // 2. Aircraft model string second
  if (modelStr && !INVALID_FAMILY_PATTERNS.test(modelStr)) {
    const byModel = matchCanonicalAircraftFamily(modelStr, false);
    if (byModel) return byModel;
  }

  // 3. Raw family string third
  const famClean = familyStr
    .replace(/\b(family|series|jet|airliner|aircraft)\b/gi, '')
    .replace(/系列/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (famClean && !INVALID_FAMILY_PATTERNS.test(famClean)) {
    const byFam = matchCanonicalAircraftFamily(famClean, true);
    if (byFam) return byFam;
  }

  // 4. Conservative fallback: avoid polluting menus with garbage/generic labels
  if (famClean && famClean.length >= 2 && !INVALID_FAMILY_PATTERNS.test(famClean)) {
    return famClean.slice(0, 48);
  }
  if (modelStr && modelStr.length >= 2 && !INVALID_FAMILY_PATTERNS.test(modelStr)) {
    const cleanedModel = modelStr
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const parts = cleanedModel.split(/\s+/);
    if (parts.length >= 2) {
      const candidate = `${parts[0]} ${parts[1].split('-')[0]}`.trim();
      if (candidate.length >= 2 && !INVALID_FAMILY_PATTERNS.test(candidate)) {
        return candidate.slice(0, 48);
      }
    }
    if (mfgStr && !INVALID_FAMILY_PATTERNS.test(mfgStr) && !cleanedModel.toLowerCase().startsWith(mfgStr.toLowerCase())) {
      return `${mfgStr} ${cleanedModel.split('-')[0]}`.trim().slice(0, 48);
    }
  }
  return '未分类';
}

export const OTHER_FAMILY_FILTER_VALUE = '__other__';
export const RARE_FAMILY_MIN_AIRCRAFT = 10;

export interface FamilyBucketSummary {
  family: string;
  photoCount: number;
  aircraftCount: number;
}

/**
 * Groups normalized aircraft families by unique registration count (falling back to photo count
 * when registration is unidentified), sorts descending by fleet/photo count, and identifies
 * single-digit (< 10 aircraft) niche families to collapse into "其他机族" when the collection
 * already has mainstream families (>= 10 aircraft).
 */
export function partitionAircraftFamilies(
  photos: Array<
    Pick<
      AircraftPhoto,
      'id' | 'registration' | 'aircraftFamily' | 'aircraftModel' | 'icaoTypeCode' | 'manufacturer'
    >
  >,
  minAircraftThreshold = RARE_FAMILY_MIN_AIRCRAFT
): {
  major: FamilyBucketSummary[];
  rare: FamilyBucketSummary[];
  rareSet: Set<string>;
  shouldCollapseRare: boolean;
} {
  const map = new Map<string, { photoCount: number; regs: Set<string> }>();

  for (const p of photos) {
    const fam = normalizeAircraftFamily(
      p.aircraftFamily,
      p.aircraftModel,
      p.icaoTypeCode,
      p.manufacturer
    );
    if (!fam || fam === '未分类') continue;
    let entry = map.get(fam);
    if (!entry) {
      entry = { photoCount: 0, regs: new Set<string>() };
      map.set(fam, entry);
    }
    entry.photoCount += 1;
    const regClean = (p.registration || '')
      .trim()
      .toUpperCase()
      .replace(/[—–－\s]+/g, '');
    const regKey = regClean && regClean !== '未识别' && regClean !== 'UNKNOWN' ? regClean : `__photo_${p.id}`;
    entry.regs.add(regKey);
  }

  const all: FamilyBucketSummary[] = Array.from(map.entries())
    .map(([family, info]) => ({
      family,
      photoCount: info.photoCount,
      aircraftCount: info.regs.size,
    }))
    .sort(
      (a, b) =>
        b.aircraftCount - a.aircraftCount ||
        b.photoCount - a.photoCount ||
        a.family.localeCompare(b.family)
    );

  const major = all.filter((item) => item.aircraftCount >= minAircraftThreshold);
  const rare = all.filter((item) => item.aircraftCount < minAircraftThreshold);
  const shouldCollapseRare = major.length > 0 && rare.length >= 2;

  return {
    major: shouldCollapseRare ? major : all,
    rare: shouldCollapseRare ? rare : [],
    rareSet: new Set(shouldCollapseRare ? rare.map((r) => r.family) : []),
    shouldCollapseRare,
  };
}

/**
 * Normalizes specific aircraft model strings across VLM, FleetDB, and Planespotters
 * (e.g. "Boeing 737-89P (WL)" / "B737-800" -> "Boeing 737-800",
 *  "Airbus A320-251N" / "A320neo" -> "Airbus A320neo")
 * so fleet model statistics do not explode with customer/engine-code duplicates.
 */
export function normalizeAircraftModel(
  rawModel?: string | null,
  icaoTypeCode?: string | null,
  rawFamily?: string | null
): string {
  const s = (rawModel || '').trim();
  const icao = (icaoTypeCode || '').trim().toUpperCase();
  if (!s || s === '未知机型' || s === '远距小目标') {
    if (!icao) return '未知机型';
  }

  const check = `${s} ${icao}`.toUpperCase();

  // Airbus A320 family (merge engine sub-codes like -214/-232/-251N/-271NX)
  if (/\bA-?321\b|\bA21N\b/.test(check)) {
    if (/NEO|N\b|NX\b|LR\b|XLR\b|A21N|25[1-9]N|27[1-9]N/.test(check)) {
      if (/XLR/.test(check)) return 'Airbus A321XLR';
      if (/\bLR\b/.test(check)) return 'Airbus A321LR';
      return 'Airbus A321neo';
    }
    return 'Airbus A321';
  }
  if (/\bA-?320\b|\bA20N\b/.test(check)) {
    if (/NEO|N\b|A20N|25[1-9]N|27[1-9]N/.test(check)) return 'Airbus A320neo';
    return 'Airbus A320';
  }
  if (/\bA-?319\b|\bA19N\b/.test(check)) {
    if (/NEO|N\b|A19N/.test(check)) return 'Airbus A319neo';
    return 'Airbus A319';
  }
  if (/\bA-?318\b/.test(check)) return 'Airbus A318';

  // Airbus widebodies
  if (/\bA-?350\b|\bA35[9K]\b/.test(check)) {
    if (/1000|1041|A35K/.test(check)) return 'Airbus A350-1000';
    return 'Airbus A350-900';
  }
  if (/\bA-?380\b|\bA388\b/.test(check)) return 'Airbus A380-800';
  if (/\bA-?330\b|\bA33[2389]\b/.test(check)) {
    if (/900|941|A339/.test(check)) return 'Airbus A330-900neo';
    if (/800|841|A338/.test(check)) return 'Airbus A330-800neo';
    if (/300|-3\d\d|A333/.test(check)) return 'Airbus A330-300';
    if (/200|-2\d\d|A332/.test(check)) return 'Airbus A330-200';
    return 'Airbus A330';
  }
  if (/\bA-?340\b|\bA34[2356]\b/.test(check)) {
    if (/600|-6\d\d|A346/.test(check)) return 'Airbus A340-600';
    if (/500|-5\d\d|A345/.test(check)) return 'Airbus A340-500';
    if (/300|-3\d\d|A343/.test(check)) return 'Airbus A340-300';
    if (/200|-2\d\d|A342/.test(check)) return 'Airbus A340-200';
    return 'Airbus A340';
  }
  if (/\bA-?220\b|\bBCS[13]\b/.test(check)) {
    if (/300|BCS3/.test(check)) return 'Airbus A220-300';
    if (/100|BCS1/.test(check)) return 'Airbus A220-100';
    return 'Airbus A220';
  }

  // Boeing 737 family (strip Boeing 2-char customer codes like 737-89P, 737-8AL, (WL), (BCF))
  if (/\bB?-?737\b|\bB73[2-9]\b|\bB3[789X]M\b/.test(check)) {
    if (/MAX\s*10|B3XM|737-10\b/.test(check)) return 'Boeing 737 MAX 10';
    if (/MAX\s*9|B39M|737-9\b(?!00)/.test(check)) return 'Boeing 737 MAX 9';
    if (/MAX\s*8|B38M|737-8\b(?!00)/.test(check)) return 'Boeing 737 MAX 8';
    if (/MAX\s*7|B37M|737-7\b(?!00)/.test(check)) return 'Boeing 737 MAX 7';
    if (/900|B739|-9[0-9A-Z]{2}/.test(check)) return 'Boeing 737-900';
    if (/800|B738|-8[0-9A-Z]{2}/.test(check)) return 'Boeing 737-800';
    if (/700|B737|-7[0-9A-Z]{2}/.test(check)) return 'Boeing 737-700';
    if (/600|B736|-6[0-9A-Z]{2}/.test(check)) return 'Boeing 737-600';
    if (/500|B735|-5[0-9A-Z]{2}/.test(check)) return 'Boeing 737-500';
    if (/400|B734|-4[0-9A-Z]{2}/.test(check)) return 'Boeing 737-400';
    if (/300|B733|-3[0-9A-Z]{2}/.test(check)) return 'Boeing 737-300';
    return 'Boeing 737';
  }

  // Boeing 787 / 777 / 747 / 767 / 757
  if (/\bB?-?787\b|\bB78[89X]\b/.test(check)) {
    if (/-10|B78X/.test(check)) return 'Boeing 787-10';
    if (/-9|B789/.test(check)) return 'Boeing 787-9';
    if (/-8|B788/.test(check)) return 'Boeing 787-8';
    return 'Boeing 787';
  }
  if (/\bB?-?777\b|\bB77[2389LW]\b/.test(check)) {
    if (/300ER|B77W|-3[0-9A-Z]{2}\(?ER\)?/.test(check)) return 'Boeing 777-300ER';
    if (/300|-3[0-9A-Z]{2}|B773/.test(check)) return 'Boeing 777-300';
    if (/200LR|B77L|777F|777-F|FREIGHTER/.test(check)) return /F\b|FREIGHTER/.test(check) ? 'Boeing 777F' : 'Boeing 777-200LR';
    if (/200ER|-2[0-9A-Z]{2}\(?ER\)?/.test(check)) return 'Boeing 777-200ER';
    if (/200|-2[0-9A-Z]{2}|B772/.test(check)) return 'Boeing 777-200';
    return 'Boeing 777';
  }
  if (/\bB?-?747\b|\bB74[12348S]\b/.test(check)) {
    if (/-8|B748/.test(check)) return /F\b/.test(check) ? 'Boeing 747-8F' : 'Boeing 747-8';
    if (/-400|-4[0-9A-Z]{2}|B744/.test(check)) return /F\b|BCF|BDSF|ERF/.test(check) ? 'Boeing 747-400F' : 'Boeing 747-400';
    return 'Boeing 747';
  }
  if (/\bB?-?767\b|\bB76[234]\b/.test(check)) {
    if (/400|B764/.test(check)) return 'Boeing 767-400';
    if (/300|-3[0-9A-Z]{2}|B763/.test(check)) return /F\b|BCF|BDSF/.test(check) ? 'Boeing 767-300F' : 'Boeing 767-300';
    if (/200|-2[0-9A-Z]{2}|B762/.test(check)) return 'Boeing 767-200';
    return 'Boeing 767';
  }
  if (/\bB?-?757\b|\bB75[23]\b/.test(check)) {
    if (/300|B753/.test(check)) return 'Boeing 757-300';
    if (/200|-2[0-9A-Z]{2}|B752/.test(check)) return /F\b|PCF|PF/.test(check) ? 'Boeing 757-200F' : 'Boeing 757-200';
    return 'Boeing 757';
  }

  // COMAC
  if (/\bC-?919\b/.test(check)) return 'COMAC C919';
  if (/\bC-?909\b|\bARJ-?21\b|\bAJ27\b/.test(check)) return 'COMAC C909';

  // Clean parenthetical winglet/freighter tags for other models
  const cleaned = s
    .replace(/\s*\((?:WL|SL|SF|BCF|BDSF|PCF|ER|LR|Dreamliner)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || normalizeAircraftFamily(rawFamily, s, icao) || '未知机型';
}

/**
 * Normalizes airline names across VLM, local FleetDB, and Planespotters sources
 * (e.g. "中国东方航空 (China Eastern Airlines)", "China Eastern (China Eastern Airlines)", "China Eastern")
 * so Gallery airline filters & Fleet Stats never show duplicate entries for the same carrier.
 */
export function normalizeAirlineName(rawAirline?: string | null): string {
  let s = (rawAirline || '').trim();
  if (!s || s === '未知航司' || s.toLowerCase() === 'unknown') return '未知航司';

  // Unwrap "中文/简称 (English Name)" when parenthetical contains Latin letters
  const parenMatch = s.match(/^.+?\(([^()]+)\)$/);
  if (parenMatch && /[A-Za-z]/.test(parenMatch[1])) {
    s = parenMatch[1].trim();
  }

  // Strip corporate legal suffixes
  s = s.replace(/\s*,?\s*\b(?:Co\.?,?\s*Ltd\.?|Ltd\.?|LLC|Inc\.?|Corp\.?|Corporation|Group)\b\.?$/i, '').trim();

  const low = s.toLowerCase().replace(/\s+/g, ' ');
  if (/china\s*eastern|东方航空|東方航空|^东航$/.test(low)) return 'China Eastern Airlines';
  if (/china\s*southern|南方航空|^南航$/.test(low)) return 'China Southern Airlines';
  if (/air\s*china\s*cargo|国货航|中国国际货运/.test(low)) return 'Air China Cargo';
  if (low === 'air china' || /中国国际航空|^国航$/.test(low)) return 'Air China';
  if (/spring\s*airlines|春秋航空|^春秋$/.test(low)) return 'Spring Airlines';
  if (/juneyao|吉祥航空|^吉祥$/.test(low)) return 'Juneyao Air';
  if (/hainan\s*airlines|海南航空|^海航$/.test(low)) return 'Hainan Airlines';
  if (/sichuan\s*airlines|四川航空|^川航$/.test(low)) return 'Sichuan Airlines';
  if (/xiamen\s*air|厦门航空|^厦航$/.test(low)) return 'XiamenAir';
  if (/shenzhen\s*airlines|深圳航空|^深航$/.test(low)) return 'Shenzhen Airlines';
  if (/shanghai\s*airlines|上海航空|^上航$/.test(low)) return 'Shanghai Airlines';
  if (/shandong\s*airlines|山东航空|^山航$/.test(low)) return 'Shandong Airlines';
  if (/capital\s*airlines|首都航空/.test(low)) return 'Beijing Capital Airlines';
  if (/tianjin\s*airlines|天津航空/.test(low)) return 'Tianjin Airlines';
  if (/lucky\s*air|祥鹏航空/.test(low)) return 'Lucky Air';
  if (/chengdu\s*airlines|成都航空/.test(low)) return 'Chengdu Airlines';
  if (/china\s*express|华夏航空/.test(low)) return 'China Express Airlines';
  if (/loong\s*air|长龙航空/.test(low)) return 'Loong Air';
  if (/china\s*postal|中国邮政航空|邮航/.test(low)) return 'China Postal Airlines';
  if (/sf\s*airlines|顺丰航空/.test(low)) return 'SF Airlines';
  if (/yto\s*cargo|圆通航空/.test(low)) return 'YTO Cargo Airlines';
  if (/thai\s*airasia/.test(low)) return 'Thai AirAsia';
  if (/airasia\s*x/.test(low)) return 'AirAsia X';
  if (/^airasia|亚洲航空/.test(low)) return 'AirAsia';
  if (/vietjet\s*air\s*thailand|thai\s*vietjet|vietjetair\s*thailand/.test(low)) return 'Thai Vietjet Air';
  if (/vietjet/.test(low)) return 'Vietjet Air';
  if (/aeroflot|俄罗斯航空/.test(low)) return 'Aeroflot';
  if (/bangkok\s*air/.test(low)) return 'Bangkok Airways';
  if (low === 'nokair' || /nok\s*air/.test(low)) return 'Nok Air';
  if (low === 'hk express' || /hong\s*kong\s*express|香港快运/.test(low)) return 'HK Express';
  if (/hong\s*kong\s*airlines|香港航空/.test(low)) return 'Hong Kong Airlines';
  if (/eva\s*air|长荣航空/.test(low)) return 'EVA Air';
  if (/china\s*airlines|中华航空/.test(low)) return 'China Airlines';
  if (/starlux|星宇航空/.test(low)) return 'STARLUX Airlines';
  if (/cathay\s*pacific|国泰航空/.test(low)) return 'Cathay Pacific';
  if (/thai\s*airways|泰国国际航空|泰航/.test(low)) return 'Thai Airways';
  if (/singapore\s*airlines|新加坡航空/.test(low)) return 'Singapore Airlines';
  if (/scoot|酷航/.test(low)) return 'Scoot';
  if (/emirates|阿联酋航空/.test(low)) return 'Emirates';
  if (/qatar\s*airways|卡塔尔航空/.test(low)) return 'Qatar Airways';
  if (/etihad|阿提哈德/.test(low)) return 'Etihad Airways';
  if (/turkish\s*airlines|土耳其航空/.test(low)) return 'Turkish Airlines';
  if (/all\s*nippon|\bana\b|全日空/.test(low)) return 'All Nippon Airways (ANA)';
  if (/japan\s*airlines|\bjal\b|日本航空/.test(low)) return 'Japan Airlines (JAL)';
  if (/korean\s*air|大韩航空/.test(low)) return 'Korean Air';
  if (/asiana\s*airlines|韩亚航空/.test(low)) return 'Asiana Airlines';
  if (/lufthansa|汉莎航空/.test(low)) return 'Lufthansa';
  if (/air\s*france|法国航空/.test(low)) return 'Air France';
  if (/\bklm\b|荷兰皇家航空/.test(low)) return 'KLM';
  if (/british\s*airways|英国航空/.test(low)) return 'British Airways';
  if (/united\s*airlines|美国联合航空|美联航/.test(low)) return 'United Airlines';
  if (/american\s*airlines|美国航空/.test(low)) return 'American Airlines';
  if (/delta\s*air|达美航空/.test(low)) return 'Delta Air Lines';
  if (/fedex|联邦快递/.test(low)) return 'FedEx Express';
  if (/\bups\b|联合包裹/.test(low)) return 'UPS Airlines';
  if (/\bdhl\b/.test(low)) return 'DHL';

  return s.replace(/\s+/g, ' ');
}
