import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  deletePhotoFromFirestore,
  isFirebaseConfigured,
  resolveGoogleRedirectResult,
  savePhotoToFirestore,
  signInWithGoogle,
  signOutAccount,
  subscribeUserPhotos,
  updatePhotoBurstMergeInFirestore,
  updatePhotoMetadataInFirestore,
  updatePhotoNeedsReviewInFirestore,
  updatePhotoRecognitionInFirestore,
  updatePhotoRecordStatusInFirestore,
  type EditablePhotoMetadata,
} from './lib/firebase';
import { validateAircraftRegistration } from './lib/registrationRules';
import { detectAircraftInDataUrl } from './lib/localAircraftDetector';
import {
  cacheHdPreview,
  clearLocalPhotos,
  deleteCachedHdPreview,
  deleteLocalPhoto,
  loadLocalPhotos,
  loadRecentFolderHandle,
  saveLocalPhoto,
  saveRecentFolderHandle,
  type SavedFolderHandleRecord,
} from './lib/localStore';
import {
  buildFolderSessionFromFileListAsync,
  clearFolderThumbnailCache,
  extractDroppedEntriesSnapshot,
  openNativeDirectoryPicker,
  resolveFolderEntryFile,
  scanDirectoryHandleToTree,
  scanDroppedEntriesToFolderSession,
  supportsNativeDirectoryPicker,
  verifyDirectoryHandlePermission,
  yieldToMain,
  type FolderPhotoEntry,
  type OpenedFolderSession,
} from './lib/folderAccess';
import {
  extractExifMetadata,
  extractFilenameSequence,
  getFileExtension,
  hammingDistance64,
  parseAviationPhotoFile,
  parsePreviewBlobToArtifacts,
  type ParsedPhotoArtifacts,
} from './lib/rawParser';
import { runLocalPrecisionPipeline } from './lib/localVlmClient';
import {
  exportArchiveJsonBackup,
  exportLogbookCsv,
  exportRenameScript,
} from './lib/exportUtils';
import {
  doesPhotoNeedReview,
  FIELD_LIMITS,
  generateSafePhotoId,
  isRawFormat,
  isUnrecognizedPhoto,
  normalizeAircraftFamily,
  normalizeAirlineName,
  OTHER_FAMILY_FILTER_VALUE,
  partitionAircraftFamilies,
  type AircraftPhoto,
  type EnvCheckStatus,
  type ExifMetadata,
  type GalleryFilters,
  type ImportSettings,
  type LocalDirectSettings,
  type RecognitionResult,
  type RecordStatus,
  type UploadQueueItem,
  type ViewTab,
  type VisionEngineConfig,
} from './types/aviation';
import { TopBar } from './components/TopBar';
import { GalleryView } from './components/GalleryView';
import { ImportView } from './components/ImportView';
import { TimelineView } from './components/TimelineView';
import { StatsView } from './components/StatsView';
import { LocalModelView } from './components/LocalModelView';
import { PhotoInspectorModal } from './components/PhotoInspectorModal';
import { WelcomeSetupModal } from './components/WelcomeSetupModal';

const WELCOME_DISMISSED_KEY = 'tailog_web_onboarded_v1';
const RESOLVED_LOCAL_PATHS_KEY = 'tailog_resolved_local_paths_v1';

function loadResolvedLocalPathsCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(RESOLVED_LOCAL_PATHS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function cacheResolvedLocalPath(photoId: string, fullPath: string) {
  if (!photoId || !fullPath) return;
  try {
    const map = loadResolvedLocalPathsCache();
    map[photoId] = fullPath;
    const entries = Object.entries(map);
    const trimmed = entries.length > 1500 ? Object.fromEntries(entries.slice(-1500)) : map;
    localStorage.setItem(RESOLVED_LOCAL_PATHS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

const DEFAULT_FILTERS: GalleryFilters = {
  scope: 'all',
  search: '',
  date: '',
  quickFilter: 'all',
  airline: 'all',
  family: 'all',
  sortBy: 'captured_desc',
};

const DEFAULT_IMPORT_SETTINGS: ImportSettings = {
  engineMode: 'cloud-fast',
  localPrecision: 'two-stage-crop',
  autoVerifyOnRegistryMiss: true,
  useRegistryLookup: true,
  bulkLocalOnly: false,
  dryRunTestOnly: false,
  enableInvisibleTagDedupe: true,
  enableLocalAircraftPrefilter: true,
};

const DEFAULT_LOCAL_DIRECT: LocalDirectSettings = {
  enabled: false,
  port: 11434,
  model: 'qwen2.5vl:7b',
};

// Aviation burst photography rules:
// 1. Consecutive shots in the same folder within 12s (or consecutive numbered filenames within 30s)
//    form a burst group (up to 25 frames).
// 2. Visual dHash similarity (<= 18 bits) confirms same aircraft pass; only the single sharpest frame
//    is sent to recognition and archived (recording burstCount + burstFileNames).
// 3. Post-recognition short-window dedupe merges adjacent passes of the exact same registration within 90s.
const BURST_TIME_GAP_MS = 20_000;
const BURST_NO_SPLIT_GAP_MS = 15_000;
const BURST_SEQ_MAX_GAP_MS = 45_000;
const BURST_MAX_HAMMING = 26;
const BURST_MAX_GROUP_SIZE = 120;
const SHORT_WINDOW_SAME_REG_MERGE_MS = 180_000;
const UNRECOGNIZED_BURST_MERGE_MS = 25_000;

const INITIAL_CLOUD_CONCURRENCY = 4;
const MAX_CLOUD_CONCURRENCY = 5;
const MIN_CLOUD_CONCURRENCY = 1;
const LOCAL_PREPARE_CONCURRENCY = 2; // 本地连拍优选最清晰帧独立并行路数
const MAX_PREPARED_BUFFER = 6; // 预选帧缓冲区上限，防大图内存堆积
const DISPATCH_STAGGER_MS = 200;
const MAX_RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_RETRY_DELAY_MS = 10_000;
const EXIF_SCAN_CHUNK_SIZE = 6;

class RateLimitError extends Error {
  retryAfterMs: number;
  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

interface ToastMessage {
  id: number;
  tone: 'info' | 'success' | 'error';
  text: string;
}

interface ScannedPhotoEntry {
  fileName: string;
  sourceRelativePath: string;
  folderKey: string;
  fileFormat: string;
  fileSizeBytes: number;
  exif: ExifMetadata;
  tsMs: number;
  sourceFile?: File;
  localFilePath?: string;
  sampleImageUrl?: string;
  sampleExifPreset?: Partial<ExifMetadata>;
}

interface ScoredBurstCandidate {
  entry: ScannedPhotoEntry;
  dHash: string;
  sharpnessScore: number;
  parseMs: number;
  thumbnailDataUrl?: string;
  parsed?: ParsedPhotoArtifacts;
}

interface RecognitionBurstJob {
  jobId: string;
  queueItemId: string;
  entries: ScannedPhotoEntry[];
  settingsSnapshot: ImportSettings;
  localDirectSnapshot: LocalDirectSettings;
  rateLimitRetries?: number;
  precomputedClusters?: Array<ScoredBurstCandidate[]>;
}

interface RecognizeCallResponse {
  result: RecognitionResult;
  elapsedMs: number;
  registrySources: string[];
  pipelineTrace: string;
  escalatedToHd: boolean;
}

interface RecentPassRef {
  recordId: string;
  queueItemId?: string;
  registration: string;
  folderKey: string;
  tsMs: number;
  recordStatus: RecordStatus;
  storageOrigin: 'cloud' | 'local';
  isPendingOnly: boolean;
  burstCount: number;
  burstFileNames: string[];
}

function getFolderKeyFromRelativePath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = normalized.lastIndexOf('/');
  return lastSlash > 0 ? normalized.slice(0, lastSlash) : '';
}

function compareEntriesForBurst(a: ScannedPhotoEntry, b: ScannedPhotoEntry): number {
  const folderCmp = a.folderKey.localeCompare(b.folderKey);
  if (folderCmp !== 0) return folderCmp;

  const camCmp = (a.exif.cameraModel || '').localeCompare(b.exif.cameraModel || '');
  if (camCmp !== 0) return camCmp;

  if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;

  const seqA = extractFilenameSequence(a.fileName);
  const seqB = extractFilenameSequence(b.fileName);
  if (seqA.prefix === seqB.prefix && seqA.num !== null && seqB.num !== null) {
    return seqA.num - seqB.num;
  }
  return a.fileName.localeCompare(b.fileName);
}

function isConsecutiveBurstCandidate(prev: ScannedPhotoEntry, cur: ScannedPhotoEntry): boolean {
  // Rule 4: Strictly isolate different folders so CardA/1.jpg and CardB/1.jpg NEVER merge
  if (prev.folderKey !== cur.folderKey) return false;

  const sameCamera =
    !prev.exif.cameraModel ||
    !cur.exif.cameraModel ||
    prev.exif.cameraModel === cur.exif.cameraModel;
  if (!sameCamera) return false;

  const deltaMs =
    prev.tsMs > 0 && cur.tsMs > 0 ? Math.abs(cur.tsMs - prev.tsMs) : Number.POSITIVE_INFINITY;

  if (deltaMs <= BURST_TIME_GAP_MS) {
    return true;
  }

  const seqPrev = extractFilenameSequence(prev.fileName);
  const seqCur = extractFilenameSequence(cur.fileName);
  if (
    seqPrev.prefix === seqCur.prefix &&
    seqPrev.num !== null &&
    seqCur.num !== null &&
    seqCur.num > seqPrev.num &&
    seqCur.num - seqPrev.num <= 3 &&
    deltaMs <= BURST_SEQ_MAX_GAP_MS
  ) {
    return true;
  }

  return false;
}

async function dataUrlOrSrcToBlob(src: string): Promise<Blob> {
  const trimmed = (src || '').trim();
  if (!trimmed) {
    throw new Error('缺少可用于重新识别的图像预览数据');
  }
  if (trimmed.startsWith('data:')) {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) {
      throw new Error('图像数据格式损坏，无法重新识别');
    }
    const header = trimmed.slice(5, commaIdx);
    const mimeType = header.split(';')[0] || 'image/jpeg';
    const b64 = trimmed.slice(commaIdx + 1);
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  }
  const resp = await fetch(trimmed);
  if (!resp.ok) {
    throw new Error(`加载预览图失败 (HTTP ${resp.status})`);
  }
  return resp.blob();
}

async function runRecognitionCall(
  parsed: ParsedPhotoArtifacts,
  fileName: string,
  capturedDate: string,
  exifSummary: string,
  settings: ImportSettings,
  localDirect: LocalDirectSettings,
  serverLocalConfigured = false,
  signal?: AbortSignal,
  forceHdReview = false
): Promise<RecognizeCallResponse> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const isLocalApiOrOffline =
    settings.engineMode === 'local-zero-quota' || settings.engineMode === 'local-offline';

  if (
    !forceHdReview &&
    localDirect.enabled &&
    (isLocalApiOrOffline || (settings.engineMode === 'hybrid' && !serverLocalConfigured))
  ) {
    const out = await runLocalPrecisionPipeline({
      port: localDirect.port,
      model: localDirect.model,
      strategy: settings.localPrecision,
      allowOnlineFallback: settings.engineMode !== 'local-offline',
      skipFleetVerify: false,
      fileName,
      capturedDate,
      alignedFrameBase64: parsed.recognitionBase64,
      alignedWidth: parsed.alignedWidth,
      alignedHeight: parsed.alignedHeight,
      sourceImage: parsed.sourceImage,
    });

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const needsHybridAiReview =
      settings.engineMode === 'hybrid' &&
      settings.autoVerifyOnRegistryMiss &&
      (out.result.registration === '未识别' ||
        out.result.confidence === 'low' ||
        (settings.useRegistryLookup && out.registrySources.length === 0));

    if (!needsHybridAiReview) {
      return {
        result: out.result,
        elapsedMs: out.elapsedMs,
        registrySources: out.registrySources,
        pipelineTrace: out.pipelineTrace,
        escalatedToHd: false,
      };
    }

    try {
      const hdRes = await fetch('/api/recognize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          imageBase64: parsed.recognitionBase64,
          hdImageBase64: parsed.hdRecognitionBase64,
          mimeType: parsed.recognitionMimeType,
          fileName,
          capturedDate,
          exifSummary,
          engineMode: 'cloud-fast',
          useRegistryLookup: settings.useRegistryLookup,
          autoVerifyOnRegistryMiss: true,
        }),
      });
      const hdData = (await hdRes.json().catch(() => ({}))) as {
        result?: RecognitionResult;
        elapsedMs?: number;
        registrySources?: string[];
        pipelineTrace?: string;
        escalatedToHd?: boolean;
      };
      if (
        hdRes.ok &&
        hdData.result &&
        (hdData.result.registration !== '未识别' ||
          (hdData.result.unreadableRegistration &&
            (out.registrySources.length === 0 || out.result.fleetConflict || out.result.confidence === 'low')))
      ) {
        return {
          result: hdData.result,
          elapsedMs: out.elapsedMs + (hdData.elapsedMs ?? 0),
          registrySources: hdData.registrySources ?? out.registrySources,
          pipelineTrace:
            hdData.pipelineTrace ||
            (hdData.result.registration === '未识别'
              ? '高清复核无法逐字确认（宁缺毋滥，已置为未识别）'
              : '本地初筛未命中 · 已 AI 高清复核'),
          escalatedToHd: true,
        };
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      // Keep local result if online AI review is unavailable
    }

    return {
      result: out.result,
      elapsedMs: out.elapsedMs,
      registrySources: out.registrySources,
      pipelineTrace: out.pipelineTrace,
      escalatedToHd: false,
    };
  }

  const timeoutCtrl = new AbortController();
  const timeoutTimer = window.setTimeout(() => timeoutCtrl.abort(), 120_000);
  const onExternalAbort = () => timeoutCtrl.abort();
  if (signal) {
    if (signal.aborted) timeoutCtrl.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let res: Response;
  try {
    res = await fetch('/api/recognize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: timeoutCtrl.signal,
      body: JSON.stringify({
        imageBase64: parsed.recognitionBase64,
        hdImageBase64: parsed.hdRecognitionBase64,
        mimeType: parsed.recognitionMimeType,
        fileName,
        capturedDate,
        exifSummary,
        engineMode: forceHdReview ? 'cloud-fast' : settings.engineMode,
        useRegistryLookup:
          !forceHdReview && settings.engineMode === 'local-offline'
            ? false
            : settings.useRegistryLookup,
        autoVerifyOnRegistryMiss:
          forceHdReview || isLocalApiOrOffline ? false : settings.autoVerifyOnRegistryMiss,
        forceHdReview,
        smallRegistration: Boolean(parsed.smallRegistrationCandidate),
        localModelOverride: localDirect.model,
      }),
    });
  } catch (err) {
    if (isAbortError(err) && signal?.aborted) {
      throw err;
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(
      rawMsg.includes('Failed to fetch') || isAbortError(err)
        ? '无法连接 Tailog 识别服务 (localhost:3000) 或识别请求超时，请检查本地服务是否正常运行。'
        : `识别网络请求异常：${rawMsg}`
    );
  } finally {
    window.clearTimeout(timeoutTimer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }

  const data = (await res.json().catch(() => ({}))) as {
    result?: RecognitionResult;
    elapsedMs?: number;
    registrySources?: string[];
    pipelineTrace?: string;
    escalatedToHd?: boolean;
    error?: string;
    code?: string;
    retryAfterMs?: number;
  };

  if (res.status === 429 || data.code === 'RATE_LIMITED') {
    const headerRetrySec = Number(res.headers.get('Retry-After'));
    const fallbackMs =
      Number.isFinite(headerRetrySec) && headerRetrySec > 0
        ? headerRetrySec * 1000
        : 4_500;
    const retryAfterMs =
      typeof data.retryAfterMs === 'number' && data.retryAfterMs > 0
        ? data.retryAfterMs
        : fallbackMs;
    throw new RateLimitError(
      data.error || '当前在线识别请求频率受限，队列将自动降速并排队重试。',
      retryAfterMs
    );
  }

  if (!res.ok || !data.result) {
    throw new Error(data.error || `识别服务返回错误 (${res.status})`);
  }

  return {
    result: data.result,
    elapsedMs: data.elapsedMs ?? 0,
    registrySources: data.registrySources ?? [],
    pipelineTrace: data.pipelineTrace || '视觉识别完成',
    escalatedToHd: Boolean(data.escalatedToHd),
  };
}

function parseTimestampMs(capturedAt: string): number {
  const ms = Date.parse(capturedAt);
  return Number.isFinite(ms) ? ms : 0;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ViewTab>('import');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(!isFirebaseConfigured);
  const [signingIn, setSigningIn] = useState(false);

  const [cloudPhotos, setCloudPhotos] = useState<AircraftPhoto[]>([]);
  const [localPhotos, setLocalPhotos] = useState<AircraftPhoto[]>([]);
  const [loadingPhotos, setLoadingPhotos] = useState(true);
  const [migratingLocal, setMigratingLocal] = useState(false);

  const [filters, setFilters] = useState<GalleryFilters>(DEFAULT_FILTERS);
  const [importSettings, setImportSettings] = useState<ImportSettings>(DEFAULT_IMPORT_SETTINGS);
  const [localDirect, setLocalDirect] = useState<LocalDirectSettings>(DEFAULT_LOCAL_DIRECT);
  const [scanningProgress, setScanningProgress] = useState<{
    active: boolean;
    scanned: number;
    total: number;
    label?: string;
  }>({
    active: false,
    scanned: 0,
    total: 0,
  });

  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [visionEngineInfo, setVisionEngineInfo] = useState<VisionEngineConfig | null>(null);
  const [envCheck, setEnvCheck] = useState<EnvCheckStatus | null>(null);
  const [checkingEnv, setCheckingEnv] = useState(false);
  const [syncingFleetDb, setSyncingFleetDb] = useState(false);
  const [showWelcomeModal, setShowWelcomeModal] = useState<boolean>(() => {
    try {
      return localStorage.getItem(WELCOME_DISMISSED_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const [folderSession, setFolderSession] = useState<OpenedFolderSession | null>(null);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [folderScannedCount, setFolderScannedCount] = useState(0);
  const [recentFolder, setRecentFolder] = useState<SavedFolderHandleRecord | null>(null);
  const [folderFallbackPrompt, setFolderFallbackPrompt] = useState<string | null>(null);
  const [rateLimitBanner, setRateLimitBanner] = useState<{
    active: boolean;
    cooldownSecondsLeft: number;
    concurrency: number;
    retryingCount: number;
  }>({
    active: false,
    cooldownSecondsLeft: 0,
    concurrency: INITIAL_CLOUD_CONCURRENCY,
    retryingCount: 0,
  });

  const activeWorkersRef = useRef(0);
  const activePrepareWorkersRef = useRef(0);
  const queuePausedRef = useRef(false);
  const activeControllersRef = useRef<Map<string, AbortController>>(new Map());
  const pendingJobsRef = useRef<RecognitionBurstJob[]>([]);
  const preparedJobsRef = useRef<RecognitionBurstJob[]>([]);
  const queueMapRef = useRef<Map<string, UploadQueueItem>>(new Map());
  const retryEntriesRef = useRef<Map<string, ScannedPhotoEntry[]>>(new Map());
  const recentPassesRef = useRef<RecentPassRef[]>([]);
  const activePhotosRef = useRef<AircraftPhoto[]>([]);
  const userRef = useRef<User | null>(null);
  const settingsRef = useRef<ImportSettings>(DEFAULT_IMPORT_SETTINGS);
  const localDirectRef = useRef<LocalDirectSettings>(DEFAULT_LOCAL_DIRECT);
  const serverLocalConfiguredRef = useRef(false);
  const autoSwitchedLocalRef = useRef(false);
  const stampedLegacyIdsRef = useRef<Set<string>>(new Set());
  const fallbackFolderInputRef = useRef<HTMLInputElement | null>(null);

  // Adaptive AIMD rate-limit control refs
  const dynamicConcurrencyRef = useRef(INITIAL_CLOUD_CONCURRENCY);
  const rateLimitCooldownUntilRef = useRef(0);
  const consecutiveSuccessRef = useRef(0);
  const lastDispatchAtRef = useRef(0);
  const cooldownTimerRef = useRef<number | null>(null);
  const staggerTimerRef = useRef<number | null>(null);
  const pumpJobsRef = useRef<() => void>(() => {});

  const syncRateLimitBanner = useCallback(() => {
    const remainingMs = Math.max(0, rateLimitCooldownUntilRef.current - Date.now());
    const retryingCount =
      pendingJobsRef.current.filter((j) => (j.rateLimitRetries || 0) > 0).length +
      preparedJobsRef.current.filter((j) => (j.rateLimitRetries || 0) > 0).length;
    const isThrottled =
      remainingMs > 0 ||
      retryingCount > 0 ||
      dynamicConcurrencyRef.current < INITIAL_CLOUD_CONCURRENCY;
    setRateLimitBanner({
      active: isThrottled,
      cooldownSecondsLeft: Math.ceil(remainingMs / 1000),
      concurrency: dynamicConcurrencyRef.current,
      retryingCount,
    });
  }, []);

  useEffect(() => {
    if (!rateLimitBanner.active || rateLimitBanner.cooldownSecondsLeft <= 0) return;
    const id = window.setInterval(() => {
      syncRateLimitBanner();
    }, 500);
    return () => window.clearInterval(id);
  }, [rateLimitBanner.active, rateLimitBanner.cooldownSecondsLeft, syncRateLimitBanner]);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
      if (staggerTimerRef.current !== null) window.clearTimeout(staggerTimerRef.current);
      clearFolderThumbnailCache();
    };
  }, []);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    settingsRef.current = importSettings;
  }, [importSettings]);

  useEffect(() => {
    localDirectRef.current = localDirect;
  }, [localDirect]);

  useEffect(() => {
    serverLocalConfiguredRef.current = Boolean(visionEngineInfo?.localVlmConfigured);
  }, [visionEngineInfo]);

  const showToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    const id = Date.now();
    setToast({ id, tone, text });
    setTimeout(() => {
      setToast((prev) => (prev && prev.id === id ? null : prev));
    }, 4500);
  }, []);

  const refreshEnvCheck = useCallback(async () => {
    setCheckingEnv(true);
    try {
      const [cfgRes, envRes] = await Promise.all([
        fetch('/api/config').catch(() => null),
        fetch('/api/env/check').catch(() => null),
      ]);
      if (cfgRes && cfgRes.ok) {
        const data = (await cfgRes.json()) as VisionEngineConfig;
        setVisionEngineInfo(data);
      }
      if (envRes && envRes.ok) {
        const envData = (await envRes.json()) as EnvCheckStatus;
        setEnvCheck(envData);
      }
    } finally {
      setCheckingEnv(false);
    }
  }, []);

  const handleQuickSyncFleetDb = useCallback(async () => {
    if (syncingFleetDb) return;
    setSyncingFleetDb(true);
    try {
      const res = await fetch('/api/fleet-db/sync', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || '同步全球机队库失败');
      }
      await refreshEnvCheck();
      showToast(data.message || '全球民航深度机队库同步完成', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '同步失败', 'error');
    } finally {
      setSyncingFleetDb(false);
    }
  }, [syncingFleetDb, refreshEnvCheck, showToast]);

  useEffect(() => {
    void refreshEnvCheck();
  }, [refreshEnvCheck]);

  useEffect(() => {
    let active = true;
    void loadRecentFolderHandle().then((rec) => {
      if (active && rec) setRecentFolder(rec);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void loadLocalPhotos().then((records) => {
      if (!active) return;
      setLocalPhotos(records);
      for (const r of records) {
        if (!r.hasPersistedRecordStatus && !stampedLegacyIdsRef.current.has(r.id)) {
          stampedLegacyIdsRef.current.add(r.id);
          void saveLocalPhoto({ ...r, recordStatus: 'test', hasPersistedRecordStatus: true });
        }
      }
      if (!isFirebaseConfigured) {
        setLoadingPhotos(false);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setAuthReady(true);
      setLoadingPhotos(false);
      return;
    }
    void resolveGoogleRedirectResult()
      .then((res) => {
        if (res?.user) {
          showToast('已登录 Google 账号，云端图库实时同步已开启', 'success');
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`登录失败：${msg.slice(0, 120)}`, 'error');
      });
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setCloudPhotos([]);
        setLoadingPhotos(false);
      }
    });
    return unsub;
  }, [showToast]);

  useEffect(() => {
    if (!authReady || !user) return;
    setLoadingPhotos(true);
    const unsub = subscribeUserPhotos(
      user.uid,
      (records) => {
        setCloudPhotos(records);
        setLoadingPhotos(false);
        if (user.emailVerified) {
          for (const rec of records) {
            if (!rec.hasPersistedRecordStatus && !stampedLegacyIdsRef.current.has(rec.id)) {
              stampedLegacyIdsRef.current.add(rec.id);
              void updatePhotoRecordStatusInFirestore(rec.id, 'test').catch(() => {});
            }
          }
        }
      },
      (err) => {
        setLoadingPhotos(false);
        showToast(err.message.slice(0, 140), 'error');
      }
    );
    return unsub;
  }, [authReady, user, showToast]);

  const activePhotos = useMemo(() => {
    const resolvedCache = loadResolvedLocalPathsCache();
    const hydrate = (list: AircraftPhoto[]) =>
      list.map((p) =>
        !p.localFilePath && resolvedCache[p.id] ? { ...p, localFilePath: resolvedCache[p.id] } : p
      );
    if (!user) return hydrate(localPhotos);
    if (localPhotos.length === 0) return hydrate(cloudPhotos);
    const seen = new Set(cloudPhotos.map((p) => p.id));
    const merged = [...cloudPhotos];
    for (const lp of localPhotos) {
      if (!seen.has(lp.id)) merged.push(lp);
    }
    return hydrate(merged);
  }, [user, cloudPhotos, localPhotos]);

  const recognizedTagsRef = useRef<Set<string>>(
    (() => {
      try {
        localStorage.removeItem('tailog_recognized_invisible_tags_v1');
        const raw = localStorage.getItem('tailog_recognized_invisible_tags_v2');
        if (raw) {
          const arr = JSON.parse(raw);
          if (Array.isArray(arr)) return new Set<string>(arr.filter((x) => typeof x === 'string'));
        }
      } catch {
        // Ignore storage errors
      }
      return new Set<string>();
    })()
  );
  const [recognizedTagsVersion, setRecognizedTagsVersion] = useState(0);

  const normalizeRelForTag = useCallback((p: string) => {
    return p.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '').trim().toLowerCase();
  }, []);

  const persistRecognizedTags = useCallback((keys: string[]) => {
    if (keys.length === 0) return;
    let added = false;
    for (const k of keys) {
      if (k && !recognizedTagsRef.current.has(k)) {
        recognizedTagsRef.current.add(k);
        added = true;
      }
    }
    if (!added) return;
    setRecognizedTagsVersion((v) => v + 1);
    try {
      const arr = Array.from(recognizedTagsRef.current);
      const trimmed = arr.length > 50000 ? arr.slice(arr.length - 50000) : arr;
      localStorage.setItem('tailog_recognized_invisible_tags_v2', JSON.stringify(trimmed));
    } catch {
      // Ignore quota errors
    }
  }, []);

  const buildPhotoTagKeys = useCallback(
    (fileName?: string, relPath?: string, fileSizeBytes?: number): string[] => {
      const keys: string[] = [];
      const normName = (fileName || '').trim().toLowerCase();
      const normRel = relPath ? normalizeRelForTag(relPath) : '';
      // 仅记录含目录前缀的相对路径（防止不同相机目录如 201_FUJI / 203_FUJI 下同名文件跨文件夹误判）
      if (normRel && normRel.includes('/')) {
        keys.push(`p:${normRel}`);
      }
      // 文件名 + 精确字节大小组合指纹（跨父子目录导入同名文件时精准匹配且不误伤其他照片）
      if (normName && fileSizeBytes && fileSizeBytes > 0) {
        keys.push(`ns:${normName}#${fileSizeBytes}`);
      }
      return keys;
    },
    [normalizeRelForTag]
  );

  const isTaggedAsRecognized = useCallback(
    (fileName: string, relPath?: string, fileSizeBytes?: number): boolean => {
      const tagSet = recognizedTagsRef.current;
      const normName = fileName.trim().toLowerCase();
      const normRel = relPath ? normalizeRelForTag(relPath) : '';
      if (normRel && normRel.includes('/') && tagSet.has(`p:${normRel}`)) return true;
      if (normName && fileSizeBytes && fileSizeBytes > 0 && tagSet.has(`ns:${normName}#${fileSizeBytes}`)) {
        return true;
      }
      return false;
    },
    [normalizeRelForTag]
  );

  useEffect(() => {
    activePhotosRef.current = activePhotos;
    const keys: string[] = [];
    for (const p of activePhotos) {
      keys.push(...buildPhotoTagKeys(p.fileName, p.sourceRelativePath, p.fileSizeBytes));
      if (Array.isArray(p.burstFileNames)) {
        for (const bf of p.burstFileNames) {
          if (!bf) continue;
          const normBf = normalizeRelForTag(bf);
          if (normBf.includes('/')) {
            keys.push(`p:${normBf}`);
          }
        }
      }
    }
    persistRecognizedTags(keys);
  }, [activePhotos, buildPhotoTagKeys, normalizeRelForTag, persistRecognizedTags]);

  const archivedRelativePaths = useMemo(() => {
    const set = new Set<string>();
    for (const p of activePhotos) {
      if (p.sourceRelativePath && p.sourceRelativePath.includes('/')) {
        set.add(p.sourceRelativePath);
      }
      if (Array.isArray(p.burstFileNames)) {
        for (const bf of p.burstFileNames) {
          if (bf && bf.includes('/')) set.add(bf);
        }
      }
    }
    for (const tag of recognizedTagsRef.current) {
      if (tag.startsWith('p:')) set.add(tag.slice(2));
    }
    return set;
  }, [activePhotos, recognizedTagsVersion]);

  const registrationCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of activePhotos) {
      if (!p.registration || p.registration === '未识别') continue;
      map.set(p.registration, (map.get(p.registration) || 0) + 1);
    }
    return map;
  }, [activePhotos]);

  const dateCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of activePhotos) {
      if (!p.capturedDate) continue;
      map.set(p.capturedDate, (map.get(p.capturedDate) || 0) + 1);
    }
    return map;
  }, [activePhotos]);

  const airlines = useMemo(() => {
    return Array.from(
      new Set(
        activePhotos
          .map((p) => normalizeAirlineName(p.airline))
          .filter((a) => a && a !== '未知航司')
      )
    ).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [activePhotos]);

  const familyPartition = useMemo(
    () => partitionAircraftFamilies(activePhotos),
    [activePhotos]
  );

  const families = useMemo(() => {
    return familyPartition.major.map((item) => item.family);
  }, [familyPartition]);

  const filteredPhotos = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    const list = activePhotos.filter((p) => {
      if (filters.scope === 'test' && p.recordStatus === 'archived') return false;
      if (filters.scope === 'archived' && p.recordStatus !== 'archived') return false;
      if (filters.scope === 'review' && !doesPhotoNeedReview(p)) return false;
      if (filters.scope === 'ready' && doesPhotoNeedReview(p)) return false;
      if (filters.scope === 'unrecognized' && !isUnrecognizedPhoto(p)) return false;

      if (filters.quickFilter === 'raw') {
        if (!isRawFormat(p.fileFormat)) return false;
      } else if (filters.quickFilter === 'jpg') {
        if (isRawFormat(p.fileFormat)) return false;
      }

      if (filters.date && p.capturedDate !== filters.date) return false;

      if (filters.airline !== 'all' && normalizeAirlineName(p.airline) !== filters.airline) {
        return false;
      }
      if (filters.family !== 'all') {
        const normFam = normalizeAircraftFamily(
          p.aircraftFamily,
          p.aircraftModel,
          p.icaoTypeCode,
          p.manufacturer
        );
        if (filters.family === OTHER_FAMILY_FILTER_VALUE) {
          if (!familyPartition.rareSet.has(normFam)) return false;
        } else if (normFam !== filters.family) {
          return false;
        }
      }

      if (q) {
        const haystack = [
          p.registration,
          p.aircraftModel,
          p.aircraftFamily,
          p.icaoTypeCode,
          p.manufacturer,
          p.airline,
          p.livery,
          p.airportTag,
          p.cameraModel,
          p.lensModel,
          p.fileName,
          p.sourceRelativePath || '',
          p.msn || '',
          p.icaoHex || '',
          p.engines || '',
          p.builtDate || '',
          p.capturedDate,
        ]
          .join(' ')
          .toLowerCase();
        const compactQ = q.replace(/[-+_\s－—–]+/g, '');
        const compactReg = (p.registration || '').toLowerCase().replace(/[-+_\s－—–]+/g, '');
        const matched =
          haystack.includes(q) ||
          (compactQ.length >= 2 && Boolean(compactReg) && compactReg.includes(compactQ));
        if (!matched) return false;
      }

      return true;
    });

    return [...list].sort((a, b) => {
      if (filters.sortBy === 'captured_asc') {
        return a.capturedAt.localeCompare(b.capturedAt);
      }
      if (filters.sortBy === 'created_desc') {
        return (b.createdAtMs || 0) - (a.createdAtMs || 0);
      }
      if (filters.sortBy === 'registration_asc') {
        return a.registration.localeCompare(b.registration);
      }
      return b.capturedAt.localeCompare(a.capturedAt);
    });
  }, [activePhotos, filters]);

  const updateQueueItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const updated = { ...item, ...patch };
        queueMapRef.current.set(id, updated);
        return updated;
      })
    );
  }, []);

  const persistArchivedPhoto = useCallback(
    async (record: AircraftPhoto, hdPreviewDataUrl: string, forceLocalOnly: boolean) => {
      if (hdPreviewDataUrl) {
        await cacheHdPreview(record.id, hdPreviewDataUrl);
      }
      const currentUser = userRef.current;
      if (currentUser && !forceLocalOnly) {
        await savePhotoToFirestore(record, currentUser.uid);
      } else {
        await saveLocalPhoto(record);
        setLocalPhotos((prev) => [record, ...prev]);
      }
    },
    []
  );

  const parseEntryArtifacts = async (
    entry: ScannedPhotoEntry,
    options: {
      skipHdPreview: boolean;
      skipRecognitionFrame?: boolean;
      keepSourceImage: boolean;
    }
  ): Promise<ParsedPhotoArtifacts> => {
    if (entry.localFilePath) {
      const startedAt = performance.now();
      const resp = await fetch('/api/local-scan/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: entry.localFilePath }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        mimeType?: string;
        previewBase64?: string;
        error?: string;
      };
      if (!resp.ok || !data.previewBase64) {
        throw new Error(data.error || '无法从本地磁盘只读提取预览图');
      }
      const blob = base64ToBlob(data.previewBase64, data.mimeType || 'image/jpeg');
      return parsePreviewBlobToArtifacts(blob, entry.exif, 'local-fs-preview', {
        skipHdPreview: options.skipHdPreview,
        skipRecognitionFrame: options.skipRecognitionFrame,
        keepSourceImage: options.keepSourceImage,
        startedAt,
      });
    }

    if (entry.sourceFile) {
      return parseAviationPhotoFile(entry.sourceFile, entry.sampleExifPreset, {
        preExtractedExif: entry.exif,
        skipHdPreview: options.skipHdPreview,
        skipRecognitionFrame: options.skipRecognitionFrame,
        keepSourceImage: options.keepSourceImage,
      });
    }

    if (entry.sampleImageUrl) {
      const resp = await fetch(entry.sampleImageUrl);
      if (!resp.ok) throw new Error('无法加载样张图片');
      const blob = await resp.blob();
      const file = new File([blob], entry.fileName, { type: blob.type || 'image/jpeg' });
      return parseAviationPhotoFile(file, entry.sampleExifPreset, {
        preExtractedExif: entry.exif,
        skipHdPreview: options.skipHdPreview,
        skipRecognitionFrame: options.skipRecognitionFrame,
        keepSourceImage: options.keepSourceImage,
      });
    }

    throw new Error('找不到原始照片文件');
  };

  /**
   * Checks if the exact same registration was already processed within <= 90s in the same folder.
   * If so, merges the new burst pass's filenames & count into the existing single record (Rule 3).
   */
  const tryMergeIntoRecentSameAircraft = useCallback(
    async (
      registration: string,
      folderKey: string,
      tsMs: number,
      newFiles: string[],
      recordStatus: RecordStatus,
      isPendingOnly: boolean,
      isSmallSubject?: boolean
    ): Promise<{ merged: boolean; targetRecordId?: string; totalBurstCount?: number }> => {
      if (!registration || tsMs <= 0 || isSmallSubject) {
        return { merged: false };
      }

      // 1. Check in-session recent passes first (exact reg <= 90s, or unrecognized frame <= 12s after a recognized pass)
      const recentMatch = recentPassesRef.current.find((rp) => {
        if (rp.folderKey !== folderKey || rp.recordStatus !== recordStatus || rp.isPendingOnly !== isPendingOnly) {
          return false;
        }
        const delta = Math.abs(tsMs - rp.tsMs);
        if (registration !== '未识别') {
          return rp.registration === registration && delta <= SHORT_WINDOW_SAME_REG_MERGE_MS;
        }
        return rp.registration !== '未识别' && delta <= UNRECOGNIZED_BURST_MERGE_MS;
      });

      if (recentMatch) {
        const mergedFileList = Array.from(
          new Set([...recentMatch.burstFileNames, ...newFiles])
        ).slice(0, FIELD_LIMITS.burstFileNamesMaxItems);
        const nextCount = Math.min(
          FIELD_LIMITS.burstCountMax,
          Math.max(mergedFileList.length, recentMatch.burstCount + newFiles.length)
        );
        recentMatch.burstCount = nextCount;
        recentMatch.burstFileNames = mergedFileList;

        if (recentMatch.isPendingOnly && recentMatch.queueItemId) {
          const targetQ = queueMapRef.current.get(recentMatch.queueItemId);
          if (targetQ?.pendingRecord) {
            const updatedRec: AircraftPhoto = {
              ...targetQ.pendingRecord,
              burstCount: nextCount,
              burstFileNames: mergedFileList,
              updatedAtMs: Date.now(),
            };
            updateQueueItem(recentMatch.queueItemId, {
              pendingRecord: updatedRec,
              burstFilesCount: nextCount,
              burstFileList: mergedFileList,
              burstRole: 'merged-best',
            });
          }
          return {
            merged: true,
            targetRecordId: recentMatch.recordId,
            totalBurstCount: nextCount,
          };
        }

        // Update persisted record (cloud or local)
        if (recentMatch.storageOrigin === 'cloud' && userRef.current) {
          await updatePhotoBurstMergeInFirestore(recentMatch.recordId, nextCount, mergedFileList);
        } else {
          const existingLocal = activePhotosRef.current.find((p) => p.id === recentMatch.recordId);
          if (existingLocal) {
            const updated: AircraftPhoto = {
              ...existingLocal,
              burstCount: nextCount,
              burstFileNames: mergedFileList,
              updatedAtMs: Date.now(),
            };
            await saveLocalPhoto(updated);
            setLocalPhotos((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          }
        }
        return {
          merged: true,
          targetRecordId: recentMatch.recordId,
          totalBurstCount: nextCount,
        };
      }

      // 2. Also check existing persisted archive records from the same folder & short 90s window (only when saving)
      if (!isPendingOnly) {
        const existingMatch = activePhotosRef.current.find((p) => {
          if (p.registration !== registration) return false;
          if (p.recordStatus !== recordStatus) return false;
          const pFolder = getFolderKeyFromRelativePath(p.sourceRelativePath || p.fileName);
          if (pFolder !== folderKey) return false;
          const pTs = parseTimestampMs(p.capturedAt);
          return pTs > 0 && Math.abs(tsMs - pTs) <= SHORT_WINDOW_SAME_REG_MERGE_MS;
        });

        if (existingMatch) {
          const existingFiles =
            existingMatch.burstFileNames && existingMatch.burstFileNames.length > 0
              ? existingMatch.burstFileNames
              : [existingMatch.sourceRelativePath || existingMatch.fileName];
          const mergedFileList = Array.from(new Set([...existingFiles, ...newFiles])).slice(
            0,
            FIELD_LIMITS.burstFileNamesMaxItems
          );
          const nextCount = Math.min(
            FIELD_LIMITS.burstCountMax,
            Math.max(mergedFileList.length, (existingMatch.burstCount || 1) + newFiles.length)
          );

          if (existingMatch.storageOrigin === 'cloud' && userRef.current) {
            await updatePhotoBurstMergeInFirestore(existingMatch.id, nextCount, mergedFileList);
          } else {
            const updated: AircraftPhoto = {
              ...existingMatch,
              burstCount: nextCount,
              burstFileNames: mergedFileList,
              updatedAtMs: Date.now(),
            };
            await saveLocalPhoto(updated);
            setLocalPhotos((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          }

          return {
            merged: true,
            targetRecordId: existingMatch.id,
            totalBurstCount: nextCount,
          };
        }
      }

      return { merged: false };
    },
    [updateQueueItem]
  );

  const prepareBurstJob = useCallback(
    async (job: RecognitionBurstJob): Promise<RecognitionBurstJob | null> => {
      const { queueItemId, entries, settingsSnapshot, localDirectSnapshot } = job;
      if (entries.length === 0) return null;
      if (job.precomputedClusters && job.precomputedClusters.length > 0) {
        return job;
      }

      const controller = new AbortController();
      activeControllersRef.current.set(queueItemId, controller);

      const isZeroQuota =
        settingsSnapshot.engineMode === 'local-zero-quota' ||
        settingsSnapshot.engineMode === 'local-offline';
      const needNativeSourceForCrop =
        (isZeroQuota ||
          (settingsSnapshot.engineMode === 'hybrid' && !serverLocalConfiguredRef.current)) &&
        localDirectSnapshot.enabled &&
        settingsSnapshot.localPrecision !== 'single-fast';

      try {
        if (controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        let clusters: Array<ScoredBurstCandidate[]> = [];

        if (entries.length === 1) {
          updateQueueItem(queueItemId, {
            status: 'parsing',
            stageLabel: entries[0].localFilePath ? '只读提取预览与清晰度...' : '提取预览与清晰度...',
            errorMessage: undefined,
          });
          const parsed = await parseEntryArtifacts(entries[0], {
            skipHdPreview: settingsSnapshot.bulkLocalOnly && !settingsSnapshot.autoVerifyOnRegistryMiss,
            keepSourceImage: needNativeSourceForCrop,
          });
          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          clusters = [
            [
              {
                entry: entries[0],
                dHash: parsed.dHash,
                sharpnessScore: parsed.sharpnessScore,
                parseMs: parsed.parseMs,
                parsed,
              },
            ],
          ];
        } else {
          const SCORE_BATCH = 4;
          const scoredSlots: Array<ScoredBurstCandidate | null> = new Array(entries.length).fill(null);
          let completedFrames = 0;

          updateQueueItem(queueItemId, {
            status: 'parsing',
            stageLabel: `连拍优选清晰帧 (0/${entries.length})...`,
            errorMessage: undefined,
          });

          for (let start = 0; start < entries.length; start += SCORE_BATCH) {
            if (controller.signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            const slice = entries.slice(start, start + SCORE_BATCH);
            await Promise.all(
              slice.map(async (e, offset) => {
                try {
                  const quickParsed = await parseEntryArtifacts(e, {
                    skipHdPreview: true,
                    skipRecognitionFrame: true,
                    keepSourceImage: false,
                  });
                  scoredSlots[start + offset] = {
                    entry: e,
                    dHash: quickParsed.dHash,
                    sharpnessScore: quickParsed.sharpnessScore,
                    parseMs: quickParsed.parseMs,
                    thumbnailDataUrl: quickParsed.thumbnailDataUrl,
                  };
                } catch {
                  // Skip individual unreadable burst frame without failing the whole burst pass
                } finally {
                  completedFrames += 1;
                }
              })
            );
            if (!controller.signal.aborted) {
              updateQueueItem(queueItemId, {
                status: 'parsing',
                stageLabel: `连拍优选清晰帧 (${Math.min(completedFrames, entries.length)}/${entries.length})...`,
              });
            }
          }

          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          const scored = scoredSlots.filter((item): item is ScoredBurstCandidate => item !== null);
          if (scored.length === 0) {
            throw new Error('该组连拍照片均无法提取有效预览图');
          }

          for (const item of scored) {
            const lastCluster = clusters[clusters.length - 1];
            const prevItem = lastCluster && lastCluster.length > 0 ? lastCluster[lastCluster.length - 1] : null;
            const gapMs =
              prevItem && prevItem.entry.tsMs > 0 && item.entry.tsMs > 0
                ? Math.abs(item.entry.tsMs - prevItem.entry.tsMs)
                : Number.POSITIVE_INFINITY;
            if (
              prevItem &&
              (gapMs <= BURST_NO_SPLIT_GAP_MS || hammingDistance64(prevItem.dHash, item.dHash) <= BURST_MAX_HAMMING)
            ) {
              lastCluster.push(item);
            } else {
              clusters.push([item]);
            }
          }
        }

        if (controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        // 本地轻量 AI 飞机预筛：在进入云端队列前过滤风景/人像等非飞机照片（零云端消耗）
        if (settingsSnapshot.enableLocalAircraftPrefilter !== false && clusters.length > 0) {
          const keptClusters: Array<ScoredBurstCandidate[]> = [];
          let lastSkipHint = '';
          let lastSkipMs = 0;
          let lastSkipThumb = '';

          for (const cluster of clusters) {
            if (controller.signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            // 选取该组最清晰帧的缩略图进行本地检测
            let rep = cluster[0];
            for (let k = 1; k < cluster.length; k++) {
              if (cluster[k].sharpnessScore > rep.sharpnessScore) rep = cluster[k];
            }
            const thumbUrl = rep.parsed?.thumbnailDataUrl || rep.thumbnailDataUrl || '';
            if (!thumbUrl) {
              keptClusters.push(cluster);
              continue;
            }
            const check = await detectAircraftInDataUrl(thumbUrl);
            if (check.hasAircraft) {
              keptClusters.push(cluster);
            } else {
              lastSkipHint = check.topLabel ? `主要目标：${check.topLabel}` : '未检测到飞机';
              lastSkipMs = check.elapsedMs;
              lastSkipThumb = thumbUrl;
              // 为被预筛跳过的非飞机照片打上隐形防重标记，避免下次重复导入浪费时间
              const skipTagKeys: string[] = [];
              for (const c of cluster) {
                skipTagKeys.push(
                  ...buildPhotoTagKeys(c.entry.fileName, c.entry.sourceRelativePath, c.entry.fileSizeBytes)
                );
              }
              persistRecognizedTags(skipTagKeys);
            }
          }

          if (keptClusters.length === 0) {
            updateQueueItem(queueItemId, {
              status: 'done',
              prefilterSkipped: true,
              prefilterReason: `${lastSkipHint} · ${lastSkipMs}ms`,
              previewUrl: lastSkipThumb || undefined,
              stageLabel: `非飞机照已自动跳过（${lastSkipHint} · ${lastSkipMs}ms，未入库）`,
              sourceFile: undefined,
            });
            return null;
          }
          clusters = keptClusters;
        }

        updateQueueItem(queueItemId, {
          status: 'parsing',
          stageLabel:
            entries.length > 1
              ? `已优选最清晰帧 (${entries.length}→${clusters.length}) · 等待 AI 识别`
              : '预览已就绪 · 等待 AI 识别',
        });

        return {
          ...job,
          precomputedClusters: clusters,
        };
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          updateQueueItem(queueItemId, {
            status: 'cancelled',
            stageLabel: '已取消',
            errorMessage: undefined,
          });
        } else {
          updateQueueItem(queueItemId, {
            status: 'error',
            stageLabel: '解析失败',
            errorMessage: err instanceof Error ? err.message : '预览图解析失败',
          });
        }
        return null;
      } finally {
        activeControllersRef.current.delete(queueItemId);
      }
    },
    [buildPhotoTagKeys, persistRecognizedTags, updateQueueItem]
  );

  const processBurstJob = useCallback(
    async (job: RecognitionBurstJob) => {
      const { queueItemId, entries, settingsSnapshot, localDirectSnapshot } = job;
      if (entries.length === 0) return;

      const controller = new AbortController();
      activeControllersRef.current.set(queueItemId, controller);

      const isZeroQuota =
        settingsSnapshot.engineMode === 'local-zero-quota' ||
        settingsSnapshot.engineMode === 'local-offline';
      const needNativeSourceForCrop =
        (isZeroQuota ||
          (settingsSnapshot.engineMode === 'hybrid' && !serverLocalConfiguredRef.current)) &&
        localDirectSnapshot.enabled &&
        settingsSnapshot.localPrecision !== 'single-fast';

      try {
        if (controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        // --- STEP 1: Reuse pipeline-prepared clusters (fallback to inline parse if absent) ---
        let clusters: Array<ScoredBurstCandidate[]> = job.precomputedClusters || [];

        if (clusters.length === 0) {
          const prepared = await prepareBurstJob(job);
          if (!prepared || !prepared.precomputedClusters || prepared.precomputedClusters.length === 0) {
            return;
          }
          clusters = prepared.precomputedClusters;
          // Re-register controller for stage 2 after prepareBurstJob's finally cleanup
          activeControllersRef.current.set(queueItemId, controller);
        }

        // --- STEP 2: Process each distinct aircraft cluster (pick ONLY single sharpest frame!) ---
        for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          const cluster = clusters[cIdx];
          const scoreFramePriority = (cand: ScoredBurstCandidate, idx: number, total: number) => {
            if (total <= 1) return cand.sharpnessScore;
            const normDistFromMid = Math.abs(idx / (total - 1) - 0.5) * 2; // 0 at mid-pass, 1 at ends
            return cand.sharpnessScore * (1 - 0.18 * normDistFromMid);
          };
          let best = cluster[0];
          let bestPriority = scoreFramePriority(cluster[0], 0, cluster.length);
          for (let k = 1; k < cluster.length; k++) {
            const pScore = scoreFramePriority(cluster[k], k, cluster.length);
            if (pScore > bestPriority) {
              best = cluster[k];
              bestPriority = pScore;
            }
          }

          const clusterFiles = cluster
            .map((c) => c.entry.sourceRelativePath || c.entry.fileName)
            .slice(0, FIELD_LIMITS.burstFileNamesMaxItems);

          let activeQueueId = queueItemId;
          if (cIdx > 0) {
            activeQueueId = `${queueItemId}_sub_${cIdx}`;
            const subQueueItem: UploadQueueItem = {
              id: activeQueueId,
              fileName: best.entry.fileName,
              sourceRelativePath: best.entry.sourceRelativePath,
              folderKey: best.entry.folderKey,
              fileFormat: best.entry.fileFormat,
              fileSizeBytes: best.entry.fileSizeBytes,
              status: 'parsing',
              stageLabel:
                cluster.length > 1
                  ? `连拍 ${cluster.length} 张已优选最清晰帧`
                  : '提取预览完成',
              exif: best.entry.exif,
              burstRole: cluster.length > 1 ? 'merged-best' : 'keyframe',
              burstFilesCount: cluster.length,
              burstFileList: clusterFiles,
              sharpnessScore: best.sharpnessScore,
            };
            queueMapRef.current.set(activeQueueId, subQueueItem);
            setQueue((prev) => [subQueueItem, ...prev]);
          }

          // Store winning sharpest frame at index 0 so retry & on-demand HD review target the sharpest frame
          retryEntriesRef.current.set(activeQueueId, [
            best.entry,
            ...cluster.filter((c) => c.entry !== best.entry).map((c) => c.entry),
          ]);

          const parsedBest =
            best.parsed ||
            (await parseEntryArtifacts(best.entry, {
              skipHdPreview:
                settingsSnapshot.bulkLocalOnly && !settingsSnapshot.autoVerifyOnRegistryMiss,
              keepSourceImage: needNativeSourceForCrop,
            }));

          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          const recognizingLabel =
            cluster.length > 1
              ? `已选最清晰帧 (${best.entry.fileName}) · 识别中...`
              : settingsSnapshot.engineMode === 'local-zero-quota'
                ? '本地裁剪精读 + 机队库/P网核验...'
                : settingsSnapshot.engineMode === 'local-offline'
                  ? '纯本地裁剪精读 + 本地库...'
                  : '极速识别 + 机队库校验中...';

          updateQueueItem(activeQueueId, {
            status: 'recognizing',
            fileName: best.entry.fileName,
            sourceRelativePath: best.entry.sourceRelativePath,
            fileFormat: best.entry.fileFormat,
            fileSizeBytes: best.entry.fileSizeBytes,
            stageLabel: recognizingLabel,
            parseMs: parsedBest.parseMs,
            previewUrl: parsedBest.thumbnailDataUrl,
            exif: parsedBest.exif,
            burstRole: cluster.length > 1 ? 'merged-best' : 'keyframe',
            burstFilesCount: cluster.length,
            burstFileList: clusterFiles,
            sharpnessScore: parsedBest.sharpnessScore,
          });

          const exifSummary = [
            parsedBest.exif.cameraModel,
            parsedBest.exif.lensModel,
            parsedBest.exif.focalLength,
            parsedBest.exif.capturedDate,
          ]
            .filter(Boolean)
            .join(' / ');

          let parsedWinner = parsedBest;
          const scoreRecognitionQuality = (res: RecognitionResult) => {
            let s = res.registration && res.registration !== '未识别' ? 100 : 0;
            const ruleOk =
              validateAircraftRegistration(res.registration).valid ||
              Boolean(res.fleetVerified && !res.fleetConflict);
            if (ruleOk) s += 60;
            if (!res.fleetConflict) s += 50;
            if (res.confidence === 'high') s += 30;
            else if (res.confidence === 'medium') s += 15;
            if (res.unreadableRegistration || res.isSmallSubject) s -= 20;
            return s;
          };

          let recognized: RecognizeCallResponse;
          if (parsedWinner.preDetectedSmallSubject) {
            recognized = {
              result: {
                registration: '未识别',
                aircraftModel: '远距小目标',
                aircraftFamily: '未分类',
                icaoTypeCode: '',
                manufacturer: '未知',
                airline: '未知航司',
                livery: '',
                confidence: 'low',
                recognitionNotes: `前端原图预判飞机占比约 ${parsedWinner.estimatedSubjectAreaPercent ?? '≤10'}%（≤1/10），已跳过 AI 识别并单独标记`,
                isSmallSubject: true,
                subjectAreaPercent: parsedWinner.estimatedSubjectAreaPercent,
              },
              elapsedMs: 1,
              registrySources: [],
              pipelineTrace: '前端原图预判小目标(≤10%) · 免识别',
              escalatedToHd: false,
            };
          } else {
            recognized = await runRecognitionCall(
              parsedWinner,
              parsedWinner.exif.fileName,
              parsedWinner.exif.capturedDate,
              exifSummary,
              settingsSnapshot,
              localDirectSnapshot,
              serverLocalConfiguredRef.current,
              controller.signal,
              false
            );
          }

          // In a same-aircraft burst, if the first frame didn't yield a clean high-confidence registration
          // (e.g. nose-on/unreadable angle, conflict, or low confidence), try up to 3 other frames from the burst!
          const needsBurstBackup =
            cluster.length > 1 &&
            !recognized.result.isSmallSubject &&
            (recognized.result.registration === '未识别' ||
              (!validateAircraftRegistration(recognized.result.registration).valid &&
                !(recognized.result.fleetVerified && !recognized.result.fleetConflict)) ||
              Boolean(recognized.result.fleetConflict) ||
              recognized.result.confidence === 'low');

          if (needsBurstBackup) {
            const rankedOthers = cluster
              .map((c, idx) => ({ c, score: scoreFramePriority(c, idx, cluster.length) }))
              .filter((item) => item.c !== best)
              .sort((a, b) => b.score - a.score)
              .slice(0, 3);

            let bestQuality = scoreRecognitionQuality(recognized.result);
            for (const { c: alt } of rankedOthers) {
              if (controller.signal.aborted) break;
              try {
                const parsedAlt =
                  alt.parsed ||
                  (await parseEntryArtifacts(alt.entry, {
                    skipHdPreview: settingsSnapshot.bulkLocalOnly && !settingsSnapshot.autoVerifyOnRegistryMiss,
                    keepSourceImage: needNativeSourceForCrop,
                  }));
                const altRec = await runRecognitionCall(
                  parsedAlt,
                  parsedAlt.exif.fileName,
                  parsedAlt.exif.capturedDate,
                  exifSummary,
                  settingsSnapshot,
                  localDirectSnapshot,
                  serverLocalConfiguredRef.current,
                  controller.signal,
                  false
                );
                parsedAlt.sourceImage = undefined;
                const altQuality = scoreRecognitionQuality(altRec.result);
                if (altQuality > bestQuality) {
                  bestQuality = altQuality;
                  best = alt;
                  parsedWinner = parsedAlt;
                  recognized = {
                    ...altRec,
                    pipelineTrace: `连拍优选机号最清帧(${alt.entry.fileName}) · ${altRec.pipelineTrace}`,
                  };
                  updateQueueItem(activeQueueId, {
                    fileName: best.entry.fileName,
                    sourceRelativePath: best.entry.sourceRelativePath,
                    previewUrl: parsedWinner.thumbnailDataUrl,
                    exif: parsedWinner.exif,
                  });
                  if (
                    altRec.result.registration !== '未识别' &&
                    !altRec.result.fleetConflict &&
                    altRec.result.confidence === 'high'
                  ) {
                    break;
                  }
                }
              } catch {
                // Keep best result if backup frame fails
              }
            }
          }

          // Adaptive AIMD recovery: gently raise concurrency back up after steady cloud successes
          if (
            settingsSnapshot.engineMode !== 'local-zero-quota' &&
            settingsSnapshot.engineMode !== 'local-offline'
          ) {
            consecutiveSuccessRef.current += 1;
            if (
              consecutiveSuccessRef.current >= 6 &&
              dynamicConcurrencyRef.current < MAX_CLOUD_CONCURRENCY
            ) {
              dynamicConcurrencyRef.current += 1;
              consecutiveSuccessRef.current = 0;
              syncRateLimitBanner();
            }
          }

          parsedBest.sourceImage = undefined;

          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          const currentUser = userRef.current;
          const saveLocalOnly =
            settingsSnapshot.bulkLocalOnly ||
            settingsSnapshot.engineMode === 'local-offline' ||
            !currentUser;
          const targetStatus: RecordStatus = settingsSnapshot.dryRunTestOnly ? 'test' : 'archived';
          const isPendingOnly = false;

          // --- STEP 3: Post-recognition short-window dedupe (same aircraft <= 90s -> archive only once!) ---
          const mergeRes = await tryMergeIntoRecentSameAircraft(
            recognized.result.registration,
            best.entry.folderKey,
            best.entry.tsMs,
            clusterFiles,
            targetStatus,
            isPendingOnly,
            recognized.result.isSmallSubject
          );

          if (mergeRes.merged) {
            // 为本组所有连拍帧打上持久化的隐形已识别标记（不受 burstFileNames 上限截断）
            const clusterTagKeys: string[] = [];
            for (const c of cluster) {
              clusterTagKeys.push(
                ...buildPhotoTagKeys(c.entry.fileName, c.entry.sourceRelativePath, c.entry.fileSizeBytes)
              );
            }
            persistRecognizedTags(clusterTagKeys);

            updateQueueItem(activeQueueId, {
              status: 'done',
              stageLabel: `同机短时连拍已合并（共 ${mergeRes.totalBurstCount || cluster.length} 张）`,
              recognizeMs: recognized.elapsedMs,
              recognition: recognized.result,
              registrySources: recognized.registrySources,
              pipelineTrace: `短时同机去重合并 · ${recognized.pipelineTrace}`,
              escalatedToHd: recognized.escalatedToHd,
              burstRole: 'replica',
              burstFilesCount: cluster.length,
              burstFileList: clusterFiles,
              archivedPhotoId: mergeRes.targetRecordId,
              savedRecordStatus: targetStatus,
              sourceFile: undefined,
            });
            continue;
          }

          const photoId = generateSafePhotoId();
          const nowMs = Date.now();
          const record: AircraftPhoto = {
            id: photoId,
            ownerUid: currentUser && !saveLocalOnly ? currentUser.uid : 'local_user',
            ...parsedWinner.exif,
            ...recognized.result,
            airportTag: '',
            verified: false,
            recordStatus: targetStatus,
            hasPersistedRecordStatus: true,
            thumbnailDataUrl: parsedWinner.thumbnailDataUrl,
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
            storageOrigin: currentUser && !saveLocalOnly ? 'cloud' : 'local',
            sourceRelativePath: best.entry.sourceRelativePath,
            localFilePath: best.entry.localFilePath,
            burstCount: cluster.length,
            burstFileNames: clusterFiles,
            sharpnessScore: parsedWinner.sharpnessScore,
          };

          recentPassesRef.current.unshift({
            recordId: photoId,
            queueItemId: activeQueueId,
            registration: record.registration,
            folderKey: best.entry.folderKey,
            tsMs: best.entry.tsMs,
            recordStatus: targetStatus,
            storageOrigin: record.storageOrigin || 'local',
            isPendingOnly,
            burstCount: cluster.length,
            burstFileNames: clusterFiles,
          });
          if (recentPassesRef.current.length > 300) {
            recentPassesRef.current.length = 300;
          }

          const traceWithBurst =
            cluster.length > 1
              ? `连拍 ${cluster.length} 张优选最清晰 · ${recognized.pipelineTrace}`
              : recognized.pipelineTrace;

          updateQueueItem(activeQueueId, {
            status: 'saving',
            stageLabel: saveLocalOnly ? '写入本机归档...' : '同步归档至云端...',
            recognizeMs: recognized.elapsedMs,
            recognition: recognized.result,
            registrySources: recognized.registrySources,
            pipelineTrace: traceWithBurst,
            escalatedToHd: recognized.escalatedToHd,
            burstRole: cluster.length > 1 ? 'merged-best' : 'keyframe',
            burstFilesCount: cluster.length,
            burstFileList: clusterFiles,
          });

          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          await persistArchivedPhoto(
            record,
            settingsSnapshot.bulkLocalOnly ? '' : parsedWinner.hdPreviewDataUrl,
            saveLocalOnly
          );

          // 为本组所有帧打上持久化隐形已识别标记
          const archivedClusterKeys: string[] = [];
          for (const c of cluster) {
            archivedClusterKeys.push(
              ...buildPhotoTagKeys(c.entry.fileName, c.entry.sourceRelativePath, c.entry.fileSizeBytes)
            );
          }
          persistRecognizedTags(archivedClusterKeys);

          updateQueueItem(activeQueueId, {
            status: 'done',
            stageLabel: recognized.result.isSmallSubject
              ? '小目标(≤10%) · 已单独标记归档'
              : recognized.result.unreadableRegistration
                ? '无法读取注册号 · 已跳过识别'
                : settingsSnapshot.dryRunTestOnly
                  ? cluster.length > 1
                    ? `测试完成（${cluster.length} 张合并入归档 · 标记测试）`
                    : '测试完成（已入归档 · 标记测试）'
                  : cluster.length > 1
                    ? `已合并归档 1 条（含 ${cluster.length} 张连拍）`
                    : '已正式归档',
            archivedPhotoId: photoId,
            savedRecordStatus: targetStatus,
            sourceFile: undefined,
          });
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          updateQueueItem(queueItemId, {
            status: 'cancelled',
            stageLabel: '已取消',
            errorMessage: undefined,
          });
        } else if (err instanceof RateLimitError) {
          const currentAttempt = job.rateLimitRetries || 0;
          if (currentAttempt < MAX_RATE_LIMIT_RETRIES) {
            const nextAttempt = currentAttempt + 1;
            consecutiveSuccessRef.current = 0;
            dynamicConcurrencyRef.current = Math.max(
              MIN_CLOUD_CONCURRENCY,
              Math.floor(dynamicConcurrencyRef.current / 2)
            );
            const waitMs = RATE_LIMIT_RETRY_DELAY_MS;
            const targetUntil = Date.now() + waitMs;
            if (targetUntil > rateLimitCooldownUntilRef.current) {
              rateLimitCooldownUntilRef.current = targetUntil;
            }

            // Requeue directly into preparedJobsRef so rate-limited photo retries without re-running burst sharpness selection
            preparedJobsRef.current.unshift({
              ...job,
              rateLimitRetries: nextAttempt,
            });

            updateQueueItem(queueItemId, {
              status: 'queued',
              stageLabel: `频率受限 · 10s 后自动重试（第 ${nextAttempt}/${MAX_RATE_LIMIT_RETRIES} 次）`,
              errorMessage: undefined,
            });

            syncRateLimitBanner();
            if (cooldownTimerRef.current !== null) {
              window.clearTimeout(cooldownTimerRef.current);
            }
            const scheduleDelay = Math.max(200, rateLimitCooldownUntilRef.current - Date.now() + 80);
            cooldownTimerRef.current = window.setTimeout(() => {
              cooldownTimerRef.current = null;
              syncRateLimitBanner();
              pumpJobsRef.current();
            }, scheduleDelay);
          } else {
            updateQueueItem(queueItemId, {
              status: 'error',
              stageLabel: '频率受限（自动重试已达上限）',
              errorMessage: '在线模型配额持续繁忙，请稍后点击单张重试或切换至本机视觉模型。',
            });
            syncRateLimitBanner();
          }
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          updateQueueItem(queueItemId, {
            status: 'error',
            stageLabel: '处理失败',
            errorMessage: msg.slice(0, 220),
          });
        }
      } finally {
        activeControllersRef.current.delete(queueItemId);
      }
    },
    [persistArchivedPhoto, prepareBurstJob, syncRateLimitBanner, tryMergeIntoRecentSameAircraft, updateQueueItem]
  );

  const pumpJobs = useCallback(() => {
    if (queuePausedRef.current) return;

    // --- Pipeline Stage 1: Local burst sharpness selection (independent of cloud rate-limit & concurrency!) ---
    while (
      !queuePausedRef.current &&
      activePrepareWorkersRef.current < LOCAL_PREPARE_CONCURRENCY &&
      preparedJobsRef.current.length + activePrepareWorkersRef.current < MAX_PREPARED_BUFFER &&
      pendingJobsRef.current.length > 0
    ) {
      const rawJob = pendingJobsRef.current.shift();
      if (!rawJob) break;
      activePrepareWorkersRef.current += 1;
      void prepareBurstJob(rawJob)
        .then((prepared) => {
          if (prepared && !queuePausedRef.current) {
            preparedJobsRef.current.push(prepared);
          } else if (prepared && queuePausedRef.current) {
            preparedJobsRef.current.push(prepared);
          }
        })
        .finally(() => {
          activePrepareWorkersRef.current -= 1;
          pumpJobsRef.current();
        });
    }

    // --- Pipeline Stage 2: AI recognition & archiving (consumes pre-selected sharp frames) ---
    if (preparedJobsRef.current.length === 0) {
      if (
        pendingJobsRef.current.length === 0 &&
        activePrepareWorkersRef.current === 0 &&
        activeWorkersRef.current === 0 &&
        Date.now() >= rateLimitCooldownUntilRef.current
      ) {
        dynamicConcurrencyRef.current = INITIAL_CLOUD_CONCURRENCY;
        consecutiveSuccessRef.current = 0;
        syncRateLimitBanner();
      }
      return;
    }

    const isLocalMode =
      settingsRef.current.engineMode === 'local-zero-quota' ||
      settingsRef.current.engineMode === 'local-offline';
    const concurrency = isLocalMode ? 1 : dynamicConcurrencyRef.current;

    if (!isLocalMode) {
      const cooldownRemaining = rateLimitCooldownUntilRef.current - Date.now();
      if (cooldownRemaining > 0) {
        syncRateLimitBanner();
        if (cooldownTimerRef.current === null) {
          cooldownTimerRef.current = window.setTimeout(() => {
            cooldownTimerRef.current = null;
            syncRateLimitBanner();
            pumpJobsRef.current();
          }, cooldownRemaining + 80);
        }
        return;
      }
    }

    while (
      !queuePausedRef.current &&
      activeWorkersRef.current < concurrency &&
      preparedJobsRef.current.length > 0
    ) {
      if (!isLocalMode) {
        const sinceLast = Date.now() - lastDispatchAtRef.current;
        if (sinceLast < DISPATCH_STAGGER_MS && activeWorkersRef.current > 0) {
          if (staggerTimerRef.current === null) {
            staggerTimerRef.current = window.setTimeout(() => {
              staggerTimerRef.current = null;
              pumpJobsRef.current();
            }, DISPATCH_STAGGER_MS - sinceLast + 15);
          }
          break;
        }
        lastDispatchAtRef.current = Date.now();
      }

      const nextJob = preparedJobsRef.current.shift();
      if (!nextJob) break;
      activeWorkersRef.current += 1;
      void processBurstJob(nextJob).finally(() => {
        activeWorkersRef.current -= 1;
        pumpJobsRef.current();
      });
    }
    syncRateLimitBanner();
  }, [prepareBurstJob, processBurstJob, syncRateLimitBanner]);

  useEffect(() => {
    pumpJobsRef.current = pumpJobs;
  }, [pumpJobs]);

  const handleTogglePauseQueue = useCallback(() => {
    if (queuePausedRef.current) {
      queuePausedRef.current = false;
      setQueuePaused(false);
      pumpJobs();
      showToast('已恢复识别队列', 'info');
    } else {
      queuePausedRef.current = true;
      setQueuePaused(true);
      showToast('已暂停派发新任务（当前处理中的照片完成后即停）', 'info');
    }
  }, [pumpJobs, showToast]);

  const handleCancelQueue = useCallback(() => {
    const droppedPending = pendingJobsRef.current.length + preparedJobsRef.current.length;
    pendingJobsRef.current = [];
    preparedJobsRef.current = [];
    queuePausedRef.current = false;
    setQueuePaused(false);
    rateLimitCooldownUntilRef.current = 0;
    dynamicConcurrencyRef.current = INITIAL_CLOUD_CONCURRENCY;
    consecutiveSuccessRef.current = 0;
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
    if (staggerTimerRef.current !== null) {
      window.clearTimeout(staggerTimerRef.current);
      staggerTimerRef.current = null;
    }
    syncRateLimitBanner();

    const activeCount = activeControllersRef.current.size;
    activeControllersRef.current.forEach((ctrl) => {
      try {
        ctrl.abort();
      } catch {
        // Ignore abort exceptions
      }
    });
    activeControllersRef.current.clear();

    setQueue((prev) =>
      prev.map((item) => {
        if (
          item.status === 'queued' ||
          item.status === 'parsing' ||
          item.status === 'recognizing' ||
          item.status === 'saving'
        ) {
          const updated: UploadQueueItem = {
            ...item,
            status: 'cancelled',
            stageLabel: '已取消',
            errorMessage: undefined,
          };
          queueMapRef.current.set(item.id, updated);
          return updated;
        }
        return item;
      })
    );

    showToast(
      `已取消识别队列（中止 ${activeCount} 项进行中、清空 ${droppedPending} 项待处理，已完成记录已保留）`,
      'info'
    );
  }, [showToast, syncRateLimitBanner]);

  const handleRemoveQueueItem = useCallback(
    (itemId: string) => {
      pendingJobsRef.current = pendingJobsRef.current.filter((job) => job.queueItemId !== itemId);
      preparedJobsRef.current = preparedJobsRef.current.filter((job) => job.queueItemId !== itemId);

      const ctrl = activeControllersRef.current.get(itemId);
      if (ctrl) {
        try {
          ctrl.abort();
        } catch {
          // Ignore abort exceptions
        }
        activeControllersRef.current.delete(itemId);
      }

      queueMapRef.current.delete(itemId);
      retryEntriesRef.current.delete(itemId);
      setQueue((prev) => prev.filter((item) => item.id !== itemId));
      syncRateLimitBanner();
    },
    [syncRateLimitBanner]
  );

  const handleManualHdReview = useCallback(
    async (queueItemId: string) => {
      const current = queueMapRef.current.get(queueItemId);
      if (!current || current.hdReviewing) return;
      const entries = retryEntriesRef.current.get(queueItemId);
      if (!entries || entries.length === 0) {
        showToast('未找到该条记录的原始图像文件，无法发起高清复核', 'error');
        return;
      }

      updateQueueItem(queueItemId, {
        hdReviewing: true,
        stageLabel: '1500px 高清复核中...',
        errorMessage: undefined,
      });

      try {
        const targetEntry = entries[0];
        const parsed = await parseEntryArtifacts(targetEntry, {
          skipHdPreview: false,
          keepSourceImage: false,
        });
        const exifSummary = [
          parsed.exif.cameraModel,
          parsed.exif.lensModel,
          parsed.exif.focalLength,
          parsed.exif.capturedDate,
        ]
          .filter(Boolean)
          .join(' / ');

        const recognized = await runRecognitionCall(
          parsed,
          parsed.exif.fileName,
          parsed.exif.capturedDate,
          exifSummary,
          { ...settingsRef.current, engineMode: 'cloud-fast', useRegistryLookup: true },
          localDirectRef.current,
          serverLocalConfiguredRef.current,
          undefined,
          true
        );

        const latest = queueMapRef.current.get(queueItemId);
        const updatedPendingRecord: AircraftPhoto | undefined = latest?.pendingRecord
          ? {
              ...latest.pendingRecord,
              ...recognized.result,
              updatedAtMs: Date.now(),
            }
          : undefined;

        updateQueueItem(queueItemId, {
          hdReviewing: false,
          recognition: recognized.result,
          recognizeMs: recognized.elapsedMs,
          registrySources: recognized.registrySources,
          pipelineTrace: recognized.pipelineTrace || '按需高清复核完成',
          escalatedToHd: true,
          pendingRecord: updatedPendingRecord,
          stageLabel: latest?.archivedPhotoId
            ? '高清复核完成（档案已更新）'
            : '高清复核完成（未归档）',
        });

        if (latest?.archivedPhotoId) {
          const archived = activePhotosRef.current.find((p) => p.id === latest.archivedPhotoId);
          if (archived) {
            if (userRef.current && archived.storageOrigin === 'cloud') {
              await updatePhotoRecognitionInFirestore(archived.id, recognized.result);
            } else {
              const updated: AircraftPhoto = {
                ...archived,
                ...recognized.result,
                verified: false,
                updatedAtMs: Date.now(),
              };
              await saveLocalPhoto(updated);
              setLocalPhotos((prev) =>
                prev.map((p) => (p.id === updated.id ? updated : p))
              );
            }
          }
        }

        showToast(
          `高清复核完成：${recognized.result.registration} · ${recognized.result.aircraftModel}`,
          'success'
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '高清复核失败';
        updateQueueItem(queueItemId, {
          hdReviewing: false,
          errorMessage: msg.slice(0, 180),
        });
        showToast(`高清复核失败：${msg.slice(0, 100)}`, 'error');
      }
    },
    [updateQueueItem, showToast]
  );

  const enqueueScannedItems = useCallback(
    (entries: ScannedPhotoEntry[], activeSettings: ImportSettings) => {
      let filteredEntries = entries;
      if (activeSettings.enableInvisibleTagDedupe !== false) {
        // 隐形已识别/归档标记过滤：自动跳过已识别或归档过的照片（含连拍同组文件），避免重复识别
        filteredEntries = entries.filter(
          (e) => !isTaggedAsRecognized(e.fileName, e.sourceRelativePath, e.fileSizeBytes)
        );
        const skippedCount = entries.length - filteredEntries.length;
        if (skippedCount > 0) {
          showToast(`已自动跳过 ${skippedCount} 张已识别/归档的照片`, 'info');
        }
        if (filteredEntries.length === 0) {
          return;
        }
      }

      // Rule 4 + Rule 1: Sort strictly by folderKey -> cameraModel -> timestamp -> numeric sequence
      const sorted = [...filteredEntries].sort(compareEntriesForBurst);

      // Group consecutive shots within the SAME folder into burst passes (up to 25 frames each)
      const groups: Array<ScannedPhotoEntry[]> = [];
      for (const entry of sorted) {
        const lastGroup = groups[groups.length - 1];
        if (
          lastGroup &&
          lastGroup.length > 0 &&
          lastGroup.length < BURST_MAX_GROUP_SIZE &&
          isConsecutiveBurstCandidate(lastGroup[lastGroup.length - 1], entry)
        ) {
          lastGroup.push(entry);
          continue;
        }
        groups.push([entry]);
      }

      const baseTs = Date.now();
      const newQueueItems: UploadQueueItem[] = [];
      const newJobs: RecognitionBurstJob[] = [];
      const directSnap = { ...localDirectRef.current };

      groups.forEach((group, gIdx) => {
        const lead = group[0];
        const queueItemId = `q_${baseTs}_${gIdx}_${Math.random().toString(36).slice(2, 6)}`;
        const burstFileList = group
          .map((e) => e.sourceRelativePath || e.fileName)
          .slice(0, FIELD_LIMITS.burstFileNamesMaxItems);

        const item: UploadQueueItem = {
          id: queueItemId,
          fileName: lead.fileName,
          sourceRelativePath: lead.sourceRelativePath,
          folderKey: lead.folderKey,
          fileFormat: lead.fileFormat,
          fileSizeBytes: lead.fileSizeBytes,
          status: 'queued',
          stageLabel:
            group.length > 1
              ? `连拍组 (${group.length} 张) · 等待优选最清晰帧`
              : '排队等待解析',
          exif: lead.exif,
          burstRole: group.length > 1 ? 'merged-best' : 'keyframe',
          burstFilesCount: group.length,
          burstFileList,
        };
        queueMapRef.current.set(queueItemId, item);
        retryEntriesRef.current.set(queueItemId, group);
        newQueueItems.push(item);

        newJobs.push({
          jobId: `burst_${baseTs}_${gIdx}`,
          queueItemId,
          entries: group,
          settingsSnapshot: activeSettings,
          localDirectSnapshot: directSnap,
        });
      });

      setQueue((prev) => [...newQueueItems, ...prev]);
      pendingJobsRef.current.push(...newJobs);
      pumpJobs();

      const mergedGroupCount = groups.filter((g) => g.length > 1).length;
      if (mergedGroupCount > 0) {
        showToast(
          `已将 ${entries.length} 张照片智能归类为 ${groups.length} 组架次（含 ${mergedGroupCount} 组连拍，仅优选最清晰 1 张识别并归档）`,
          'info'
        );
      }
    },
    [pumpJobs, showToast]
  );

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      const rawFiles = Array.from(fileList).filter((f) => f.size > 0);
      if (rawFiles.length === 0) return;

      let allFiles = rawFiles;
      if (settingsRef.current.enableInvisibleTagDedupe !== false) {
        // 在读取 EXIF 之前就用隐形已识别/归档标记预过滤，重复导入文件夹秒跳不耗资源
        allFiles = rawFiles.filter((file) => {
          const f = file as File & { webkitRelativePath?: string; tailogRelativePath?: string };
          const relPath = (f.tailogRelativePath || f.webkitRelativePath || f.name).replace(/\\/g, '/');
          return !isTaggedAsRecognized(f.name, relPath, f.size);
        });
        const preSkippedCount = rawFiles.length - allFiles.length;
        if (preSkippedCount > 0) {
          showToast(`已自动跳过 ${preSkippedCount} 张已识别/归档的照片`, 'info');
        }
        if (allFiles.length === 0) return;
      }

      setActiveTab('import');

      let activeSettings = { ...settingsRef.current };
      if (allFiles.length >= 150 && !activeSettings.bulkLocalOnly) {
        activeSettings = { ...activeSettings, bulkLocalOnly: true };
        setImportSettings(activeSettings);
        showToast(
          `检测到一次性导入 ${allFiles.length} 张照片，已自动开启「大批量归档模式」`,
          'info'
        );
      }

      const scannedEntries: ScannedPhotoEntry[] = [];

      if (allFiles.length > 4) {
        setScanningProgress({
          active: true,
          scanned: 0,
          total: allFiles.length,
          label: '正在快速读取 EXIF 文件头：',
        });
      }

      for (let i = 0; i < allFiles.length; i += EXIF_SCAN_CHUNK_SIZE) {
        const chunk = allFiles.slice(i, i + EXIF_SCAN_CHUNK_SIZE);
        const chunkExifs = await Promise.all(chunk.map((f) => extractExifMetadata(f)));
        for (let j = 0; j < chunk.length; j++) {
          const f = chunk[j] as File & {
            webkitRelativePath?: string;
            tailogRelativePath?: string;
          };
          const relPath = (f.tailogRelativePath || f.webkitRelativePath || f.name).replace(
            /\\/g,
            '/'
          );
          scannedEntries.push({
            fileName: f.name,
            sourceRelativePath: relPath,
            folderKey: getFolderKeyFromRelativePath(relPath),
            fileFormat: chunkExifs[j].fileFormat || getFileExtension(f.name),
            fileSizeBytes: f.size,
            exif: chunkExifs[j],
            tsMs: parseTimestampMs(chunkExifs[j].capturedAt),
            sourceFile: f,
          });
        }
        if (allFiles.length > 4) {
          setScanningProgress({
            active: true,
            scanned: Math.min(i + chunk.length, allFiles.length),
            total: allFiles.length,
            label: '正在快速读取 EXIF 文件头：',
          });
        }
        await yieldToMain();
      }
      setScanningProgress({ active: false, scanned: 0, total: 0 });

      enqueueScannedItems(scannedEntries, activeSettings);
    },
    [enqueueScannedItems, showToast]
  );

  const handleDismissWelcome = useCallback(() => {
    try {
      localStorage.setItem(WELCOME_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    setShowWelcomeModal(false);
  }, []);

  const handleOpenFallbackFolderPicker = useCallback(() => {
    setFolderFallbackPrompt(null);
    setShowWelcomeModal(false);
    fallbackFolderInputRef.current?.click();
  }, []);

  const handleOpenNativeFolderPicker = useCallback(async () => {
    try {
      localStorage.setItem(WELCOME_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    setShowWelcomeModal(false);
    setFolderFallbackPrompt(null);

    if (supportsNativeDirectoryPicker()) {
      try {
        const handle = await openNativeDirectoryPicker();
        setActiveTab('import');
        clearFolderThumbnailCache();
        setScanningFolder(true);
        setFolderScannedCount(0);

        void saveRecentFolderHandle(handle, handle.name)
          .then(() => {
            setRecentFolder({
              id: 'recent_root',
              name: handle.name,
              handle,
              savedAt: Date.now(),
            });
          })
          .catch(() => {
            // Ignore IndexedDB handle persistence errors
          });

        const session = await scanDirectoryHandleToTree(handle, (count) =>
          setFolderScannedCount(count)
        );
        if (session.totalPhotos === 0) {
          setFolderSession(null);
          showToast('所选文件夹中未发现受支持的 RAW / JPG 航拍照片', 'info');
          return;
        }
        setFolderSession(session);
        showToast(
          `已打开目录「${session.rootName}」，共 ${session.totalPhotos.toLocaleString()} 张航拍照片（先浏览，点击按钮开始识别）`,
          'success'
        );
      } catch (err) {
        if (!isAbortError(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          const isFallbackNeeded =
            (err instanceof DOMException &&
              (err.name === 'SecurityError' ||
                err.name === 'NotAllowedError' ||
                err.name === 'NoModificationAllowedError' ||
                err.name === 'InvalidModificationError' ||
                err.name === 'NotReadableError' ||
                err.name === 'InvalidStateError')) ||
            /cross origin|sub frame|not allowed|system files|sensitive|could not be modified|underlying filesystem/i.test(
              msg
            );
          if (isFallbackNeeded) {
            setFolderFallbackPrompt(
              '当前目录为只读介质（如写保护 SD 卡）或受系统/浏览器权限限制，原生目录接口无法直接打开。请点击右侧「兼容模式选择文件夹」按钮（支持完整读取整个文件夹及子目录），或直接将文件夹拖入上方卡片。'
            );
            return;
          }
          showToast(
            err instanceof Error ? `无法打开文件夹：${err.message}` : '无法打开文件夹',
            'error'
          );
        }
      } finally {
        setScanningFolder(false);
      }
      return;
    }

    // Synchronous fallback within click gesture for embedded preview iframes, Safari, and Firefox
    fallbackFolderInputRef.current?.click();
  }, [showToast]);

  const handleFallbackFolderPicked = useCallback(
    async (files: FileList) => {
      if (!files || files.length === 0) return;
      setActiveTab('import');
      setShowWelcomeModal(false);
      setFolderFallbackPrompt(null);
      clearFolderThumbnailCache();
      setScanningFolder(true);
      setFolderScannedCount(0);

      try {
        const session = await buildFolderSessionFromFileListAsync(files, (count) =>
          setFolderScannedCount(count)
        );
        if (session.totalPhotos === 0) {
          setFolderSession(null);
          showToast('所选文件夹中未发现受支持的 RAW / JPG 航拍照片', 'info');
          return;
        }
        setFolderSession(session);
        showToast(
          `已载入目录「${session.rootName}」，共 ${session.totalPhotos.toLocaleString()} 张航拍照片（先浏览，点击按钮开始识别）`,
          'success'
        );
      } catch (err) {
        showToast(
          err instanceof Error ? `载入文件夹失败：${err.message}` : '载入文件夹失败',
          'error'
        );
      } finally {
        setScanningFolder(false);
      }
    },
    [showToast]
  );

  const handleDropFolderData = useCallback(
    async (dataTransfer: DataTransfer) => {
      // Snapshot webkit entries synchronously BEFORE awaiting anything (browser clears DataTransfer after drop tick)
      const snapshot = extractDroppedEntriesSnapshot(dataTransfer);
      const fallbackFiles = Array.from(dataTransfer.files || []).filter((f) => f.size > 0);

      if (snapshot.entries.length === 0 && fallbackFiles.length === 0) {
        showToast('未检测到有效文件夹或照片，请尝试点击「打开本地照片文件夹」', 'info');
        return;
      }

      setActiveTab('import');
      setShowWelcomeModal(false);
      setFolderFallbackPrompt(null);
      clearFolderThumbnailCache();
      setScanningFolder(true);
      setFolderScannedCount(0);

      try {
        const session =
          snapshot.entries.length > 0
            ? await scanDroppedEntriesToFolderSession(snapshot.entries, (count) =>
                setFolderScannedCount(count)
              )
            : await buildFolderSessionFromFileListAsync(fallbackFiles, (count) =>
                setFolderScannedCount(count)
              );

        if (session.totalPhotos === 0) {
          setFolderSession(null);
          showToast('拖入的文件夹中未发现受支持的 RAW / JPG 航拍照片', 'info');
          return;
        }
        setFolderSession(session);
        showToast(
          `已载入拖放目录「${session.rootName}」，共 ${session.totalPhotos.toLocaleString()} 张航拍照片（先浏览，点击按钮开始识别）`,
          'success'
        );
      } catch (err) {
        showToast(
          err instanceof Error ? `读取拖放文件夹失败：${err.message}` : '读取拖放文件夹失败',
          'error'
        );
      } finally {
        setScanningFolder(false);
      }
    },
    [showToast]
  );

  const handleRestoreRecentFolder = useCallback(async () => {
    if (!recentFolder) return;
    try {
      const granted = await verifyDirectoryHandlePermission(recentFolder.handle, true);
      if (!granted) {
        showToast('未获得只读访问权限，请重新选择文件夹', 'info');
        return;
      }
      setActiveTab('import');
      clearFolderThumbnailCache();
      setScanningFolder(true);
      setFolderScannedCount(0);
      const session = await scanDirectoryHandleToTree(recentFolder.handle, (count) =>
        setFolderScannedCount(count)
      );
      setFolderSession(session);
      showToast(
        `已恢复上次目录「${session.rootName}」（${session.totalPhotos.toLocaleString()} 张）`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? `恢复目录失败：${err.message}` : '恢复目录失败，请重新选择',
        'error'
      );
    } finally {
      setScanningFolder(false);
    }
  }, [recentFolder, showToast]);

  const handleRefreshFolderSession = useCallback(async () => {
    if (!folderSession?.rootHandle) return;
    clearFolderThumbnailCache();
    setScanningFolder(true);
    setFolderScannedCount(0);
    try {
      const refreshed = await scanDirectoryHandleToTree(folderSession.rootHandle, (count) =>
        setFolderScannedCount(count)
      );
      setFolderSession(refreshed);
      showToast(`已刷新目录「${refreshed.rootName}」（${refreshed.totalPhotos.toLocaleString()} 张）`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '刷新目录失败', 'error');
    } finally {
      setScanningFolder(false);
    }
  }, [folderSession, showToast]);

  const handleCloseFolderSession = useCallback(() => {
    clearFolderThumbnailCache();
    setFolderSession(null);
  }, []);

  const handleRecognizeFolderEntries = useCallback(
    async (entries: FolderPhotoEntry[], label: string) => {
      if (entries.length === 0) return;
      setActiveTab('import');

      const resolvedFiles: File[] = [];
      let failedCount = 0;
      let firstErrorMsg = '';

      if (entries.length > 4) {
        setScanningProgress({
          active: true,
          scanned: 0,
          total: entries.length,
          label: `正在准备「${label}」识别文件：`,
        });
      }

      const CHUNK = 12;
      for (let i = 0; i < entries.length; i += CHUNK) {
        const slice = entries.slice(i, i + CHUNK);
        const batch = await Promise.all(
          slice.map(async (entry) => {
            try {
              return await resolveFolderEntryFile(entry);
            } catch (err) {
              failedCount += 1;
              if (!firstErrorMsg) {
                firstErrorMsg = err instanceof Error ? err.message : String(err);
              }
              return null;
            }
          })
        );
        for (const f of batch) {
          if (f && f.size > 0) resolvedFiles.push(f);
        }
        if (entries.length > 4) {
          setScanningProgress({
            active: true,
            scanned: Math.min(i + slice.length, entries.length),
            total: entries.length,
            label: `正在准备「${label}」识别文件：`,
          });
        }
        await yieldToMain();
      }

      setScanningProgress({ active: false, scanned: 0, total: 0 });
      if (resolvedFiles.length === 0) {
        showToast(
          firstErrorMsg
            ? `未能读取照片文件：${firstErrorMsg}`
            : '未能读取到有效的照片文件，请重新打开文件夹授权',
          'error'
        );
        return;
      }

      if (failedCount > 0) {
        showToast(
          `已读取 ${resolvedFiles.length} 张照片（跳过 ${failedCount} 张不可读文件）`,
          'info'
        );
      }

      await handleFilesSelected(resolvedFiles);
    },
    [handleFilesSelected, showToast]
  );

  const handleLocalPathScan = useCallback(
    async (folderPath: string, recursive: boolean) => {
      try {
        const res = await fetch('/api/local-scan/inspect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderPath, recursive }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          totalFound?: number;
          truncated?: boolean;
          files?: Array<{
            fullPath: string;
            relativePath?: string;
            folderKey?: string;
            fileName: string;
            fileFormat: string;
            fileSizeBytes: number;
            exif: ExifMetadata;
          }>;
          error?: string;
        };

        if (!res.ok || !data.files) {
          throw new Error(data.error || '本地路径只读扫描失败');
        }
        if (data.files.length === 0) {
          showToast('该目录下未发现支持的 RAW / JPG 照片文件', 'info');
          return;
        }

        let activeSettings = { ...settingsRef.current };
        if (data.files.length >= 150 && !activeSettings.bulkLocalOnly) {
          activeSettings = { ...activeSettings, bulkLocalOnly: true };
          setImportSettings(activeSettings);
        }

        enqueueScannedItems(
          data.files.map((f) => {
            const relPath = (f.relativePath || f.fileName).replace(/\\/g, '/');
            return {
              fileName: f.fileName,
              sourceRelativePath: relPath,
              folderKey: f.folderKey ?? getFolderKeyFromRelativePath(relPath),
              fileFormat: f.fileFormat,
              fileSizeBytes: f.fileSizeBytes,
              exif: f.exif,
              tsMs: parseTimestampMs(f.exif.capturedAt),
              localFilePath: f.fullPath,
            };
          }),
          activeSettings
        );

        showToast(
          `只读扫描到 ${data.files.length} 张原片（支持多子目录重名独立识别，未改动任何磁盘文件）`,
          'success'
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : '本地路径扫描失败', 'error');
      }
    },
    [enqueueScannedItems, showToast]
  );

  const handleRetryItem = useCallback(
    (itemId: string) => {
      const entries = retryEntriesRef.current.get(itemId);
      if (!entries || entries.length === 0) return;
      updateQueueItem(itemId, {
        status: 'queued',
        stageLabel: '重新排队中',
        errorMessage: undefined,
      });
      pendingJobsRef.current.push({
        jobId: `burst_retry_${Date.now()}`,
        queueItemId: itemId,
        entries,
        settingsSnapshot: { ...settingsRef.current },
        localDirectSnapshot: { ...localDirectRef.current },
      });
      pumpJobs();
    },
    [pumpJobs, updateQueueItem]
  );

  const handleCommitQueueItem = useCallback(
    async (itemId: string, targetStatus: RecordStatus) => {
      const existing = queueMapRef.current.get(itemId);
      if (!existing?.pendingRecord) return;
      const currentUser = userRef.current;
      const saveLocalOnly =
        settingsRef.current.bulkLocalOnly ||
        settingsRef.current.engineMode === 'local-offline' ||
        !currentUser;

      const recordToSave: AircraftPhoto = {
        ...existing.pendingRecord,
        ownerUid: currentUser && !saveLocalOnly ? currentUser.uid : 'local_user',
        recordStatus: targetStatus,
        hasPersistedRecordStatus: true,
        storageOrigin: currentUser && !saveLocalOnly ? 'cloud' : 'local',
        updatedAtMs: Date.now(),
      };

      try {
        await persistArchivedPhoto(recordToSave, existing.pendingHdPreview || '', saveLocalOnly);
        updateQueueItem(itemId, {
          archivedPhotoId: recordToSave.id,
          savedRecordStatus: targetStatus,
          pendingRecord: undefined,
          pendingHdPreview: undefined,
          stageLabel: targetStatus === 'archived' ? '已正式归档' : '已标记为测试',
        });
        showToast(
          targetStatus === 'archived'
            ? `已正式归档：${recordToSave.registration}`
            : `已保存为测试记录：${recordToSave.registration}`,
          'success'
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message.slice(0, 120) : '保存失败', 'error');
      }
    },
    [persistArchivedPhoto, updateQueueItem, showToast]
  );

  const handleCommitAllPendingQueue = useCallback(
    async (targetStatus: RecordStatus) => {
      const pendingItems = Array.from(queueMapRef.current.values()).filter(
        (item) => item.status === 'done' && item.pendingRecord && !item.archivedPhotoId
      );
      if (pendingItems.length === 0) return;
      let saved = 0;
      for (const item of pendingItems) {
        await handleCommitQueueItem(item.id, targetStatus);
        saved += 1;
      }
      showToast(
        targetStatus === 'archived'
          ? `已将 ${saved} 条识别结果正式归档`
          : `已将 ${saved} 条识别结果保存为测试记录`,
        'success'
      );
    },
    [handleCommitQueueItem, showToast]
  );

  const handleClearCompleted = useCallback(() => {
    setQueue((prev) => {
      const kept = prev.filter(
        (item) => item.status !== 'done' && item.status !== 'error' && item.status !== 'cancelled'
      );
      const keptIds = new Set(kept.map((k) => k.id));
      for (const key of Array.from(queueMapRef.current.keys())) {
        if (!keptIds.has(key)) {
          queueMapRef.current.delete(key);
          retryEntriesRef.current.delete(key);
        }
      }
      return kept;
    });
  }, []);

  const handleSignIn = useCallback(async () => {
    setSigningIn(true);
    try {
      const outcome = await signInWithGoogle();
      if (!outcome.redirected) {
        showToast('已登录 Google 账号，云端图库实时同步已开启', 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登录已取消';
      if (!msg.includes('popup-closed-by-user')) {
        showToast(`登录失败：${msg.slice(0, 140)}`, 'error');
      }
    } finally {
      setSigningIn(false);
    }
  }, [showToast]);

  const handleSignOut = useCallback(async () => {
    await signOutAccount();
    setSelectedPhotoId(null);
    showToast('已退出云端账号，已切换为本机图库视图', 'info');
  }, [showToast]);

  const handleMigrateLocalToCloud = useCallback(async () => {
    if (activePhotos.length === 0) {
      showToast('当前图库暂无可同步的记录', 'info');
      return;
    }
    setMigratingLocal(true);
    try {
      // Strip heavy base64 thumbnailDataUrl so syncing thousands of rows stays lightweight (~1MB vs >300MB)
      const payload = activePhotos.map((p) => {
        const { thumbnailDataUrl: _ignoredThumb, ...metaOnly } = p;
        return {
          ...metaOnly,
          airline: normalizeAirlineName(p.airline),
          aircraftFamily: normalizeAircraftFamily(
            p.aircraftFamily,
            p.aircraftModel,
            p.icaoTypeCode,
            p.manufacturer
          ),
        };
      });
      const res = await fetch('/api/sync-google-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photos: payload }),
      });
      const rawText = await res.text();
      let data: {
        ok?: boolean;
        addedCount?: number;
        skippedCount?: number;
        error?: string;
      } = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          res.status === 413
            ? '请求数据过大，超出服务端限制'
            : `服务端返回非 JSON 响应 (HTTP ${res.status})`
        );
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `同步失败 (HTTP ${res.status})`);
      }
      if ((data.addedCount || 0) === 0) {
        showToast(`Google 表格已是最新（${data.skippedCount || 0} 条记录均已同步）`, 'info');
      } else {
        showToast(
          `已将 ${data.addedCount} 条新增航拍记录同步至 Google 表格（跳过 ${data.skippedCount || 0} 条已存在）`,
          'success'
        );
      }
    } catch (err) {
      showToast(
        `同步至 Google 表格失败：${err instanceof Error ? err.message.slice(0, 120) : String(err)}`,
        'error'
      );
    } finally {
      setMigratingLocal(false);
    }
  }, [activePhotos, showToast]);

  const handleSaveEdit = useCallback(
    async (photoId: string, updates: EditablePhotoMetadata) => {
      const target = activePhotos.find((p) => p.id === photoId);
      const nowMs = Date.now();
      if (user && target?.storageOrigin === 'cloud') {
        // Optimistic update so Fleet Stats & Gallery reflect manual edits immediately
        setCloudPhotos((prev) =>
          prev.map((p) =>
            p.id === photoId ? { ...p, ...updates, updatedAtMs: nowMs } : p
          )
        );
        try {
          await updatePhotoMetadataInFirestore(photoId, updates);
        } catch (err) {
          // Revert optimistic update on Firestore failure
          setCloudPhotos((prev) =>
            prev.map((p) => (p.id === photoId && target ? target : p))
          );
          throw err;
        }
      } else {
        const localTarget = localPhotos.find((p) => p.id === photoId);
        if (!localTarget) return;
        const updated: AircraftPhoto = {
          ...localTarget,
          ...updates,
          updatedAtMs: nowMs,
        };
        await saveLocalPhoto(updated);
        setLocalPhotos((prev) => prev.map((p) => (p.id === photoId ? updated : p)));
      }

      // Auto-learn verified historical livery into local date-interval DB (non-blocking)
      if (updates.registration && updates.registration !== '未识别' && updates.livery) {
        void fetch('/api/livery-history/record', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            registration: updates.registration,
            capturedDate: updates.capturedDate,
            airline: updates.airline,
            livery: updates.livery,
          }),
        }).catch(() => {});
      }

      showToast('已保存航空档案修改，机队统计已同步更新', 'success');
    },
    [user, activePhotos, localPhotos, showToast]
  );

  const handleReRecognize = useCallback(
    async (photo: AircraftPhoto, imageDataUrl: string) => {
      let file: File | null = null;
      let resolvedLocalPath = photo.localFilePath;
      let diskExif: Partial<AircraftPhoto> | null = null;

      // Prefer reading crisp full-resolution preview directly from disk when local file exists
      if (photo.localFilePath || photo.sourceRelativePath || photo.fileName) {
        try {
          const previewRes = await fetch('/api/local-scan/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filePath: photo.localFilePath || '',
              relativePath: photo.sourceRelativePath || '',
              fileName: photo.fileName || '',
              fileSizeBytes: photo.fileSizeBytes || 0,
            }),
          });
          if (previewRes.ok) {
            const pData = (await previewRes.json().catch(() => null)) as {
              mimeType?: string;
              previewBase64?: string;
              resolvedPath?: string;
              exif?: Partial<AircraftPhoto>;
            } | null;
            if (pData?.exif) {
              diskExif = pData.exif;
            }
            if (pData?.previewBase64) {
              if (pData.resolvedPath && !resolvedLocalPath) {
                resolvedLocalPath = pData.resolvedPath;
              }
              const mime = pData.mimeType || 'image/jpeg';
              const blob = await dataUrlOrSrcToBlob(`data:${mime};base64,${pData.previewBase64}`);
              file = new File([blob], `${photo.fileName}.jpg`, { type: mime });
            }
          }
        } catch {
          // Fallback to in-app imageDataUrl cleanly
        }
      }

      if (!file) {
        const blob = await dataUrlOrSrcToBlob(imageDataUrl || photo.thumbnailDataUrl);
        file = new File([blob], photo.fileName, { type: blob.type || 'image/jpeg' });
      }

      const parsed = await parseAviationPhotoFile(file, undefined, {
        keepSourceImage: true,
        ignoreSmallSubjectSkip: true,
      });
      const recoveredCameraMake = photo.cameraMake || diskExif?.cameraMake || parsed.exif.cameraMake || '';
      const recoveredCameraModel =
        photo.cameraModel || diskExif?.cameraModel || parsed.exif.cameraModel || '';
      const recoveredLensModel = photo.lensModel || diskExif?.lensModel || parsed.exif.lensModel || '';
      const recoveredFocalLength =
        photo.focalLength || diskExif?.focalLength || parsed.exif.focalLength || '';
      const recoveredAperture = photo.aperture || diskExif?.aperture || parsed.exif.aperture || '';
      const recoveredShutterSpeed =
        photo.shutterSpeed || diskExif?.shutterSpeed || parsed.exif.shutterSpeed || '';
      const recoveredIso = photo.iso || diskExif?.iso || parsed.exif.iso || '';
      const effectiveCapturedDate = diskExif?.capturedDate || photo.capturedDate;

      const exifSummary = [
        recoveredCameraModel,
        recoveredLensModel,
        recoveredFocalLength,
        effectiveCapturedDate,
      ]
        .filter(Boolean)
        .join(' / ');
      const { result, pipelineTrace } = await runRecognitionCall(
        parsed,
        photo.fileName,
        effectiveCapturedDate,
        exifSummary,
        importSettings,
        localDirect,
        serverLocalConfiguredRef.current,
        undefined,
        true
      );
      parsed.sourceImage = undefined;

      if (user && photo.storageOrigin === 'cloud') {
        await updatePhotoRecognitionInFirestore(photo.id, result);
        setCloudPhotos((prev) =>
          prev.map((p) =>
            p.id === photo.id
              ? {
                  ...p,
                  ...result,
                  cameraMake: recoveredCameraMake,
                  cameraModel: recoveredCameraModel,
                  lensModel: recoveredLensModel,
                  focalLength: recoveredFocalLength,
                  aperture: recoveredAperture,
                  shutterSpeed: recoveredShutterSpeed,
                  iso: recoveredIso,
                  ...(diskExif?.capturedAt ? { capturedAt: diskExif.capturedAt } : {}),
                  ...(diskExif?.capturedDate ? { capturedDate: diskExif.capturedDate } : {}),
                  ...(resolvedLocalPath ? { localFilePath: resolvedLocalPath } : {}),
                  verified: false,
                  updatedAtMs: Date.now(),
                }
              : p
          )
        );
      } else {
        const updated: AircraftPhoto = {
          ...photo,
          ...result,
          cameraMake: recoveredCameraMake,
          cameraModel: recoveredCameraModel,
          lensModel: recoveredLensModel,
          focalLength: recoveredFocalLength,
          aperture: recoveredAperture,
          shutterSpeed: recoveredShutterSpeed,
          iso: recoveredIso,
          ...(diskExif?.capturedAt ? { capturedAt: diskExif.capturedAt } : {}),
          ...(diskExif?.capturedDate ? { capturedDate: diskExif.capturedDate } : {}),
          ...(resolvedLocalPath ? { localFilePath: resolvedLocalPath } : {}),
          verified: false,
          updatedAtMs: Date.now(),
        };
        await saveLocalPhoto(updated);
        setLocalPhotos((prev) => prev.map((p) => (p.id === photo.id ? updated : p)));
      }
      showToast(
        `高清重新识别完成 (${pipelineTrace})：${result.registration} · ${result.aircraftModel}`,
        'success'
      );
    },
    [user, importSettings, localDirect, showToast]
  );

  const handleRefreshPhotoExif = useCallback(
    async (photo: AircraftPhoto) => {
      const res = await fetch('/api/local-scan/exif', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: photo.localFilePath || '',
          relativePath: photo.sourceRelativePath || '',
          fileName: photo.fileName || '',
          fileSizeBytes: photo.fileSizeBytes || 0,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        resolvedPath?: string;
        exif?: Partial<AircraftPhoto>;
        error?: string;
      };
      if (!res.ok || !data.exif) {
        throw new Error(data.error || '未能从本地原片中定位到文件');
      }
      const ex = data.exif;
      if (
        !ex.cameraModel &&
        !ex.cameraMake &&
        !ex.lensModel &&
        !ex.focalLength &&
        !ex.aperture &&
        !ex.shutterSpeed &&
        !ex.iso
      ) {
        throw new Error('原片内未检测到机身/镜头 EXIF 字段');
      }

      const patch = {
        cameraMake: ex.cameraMake || photo.cameraMake,
        cameraModel: ex.cameraModel || photo.cameraModel,
        lensModel: ex.lensModel || photo.lensModel,
        focalLength: ex.focalLength || photo.focalLength,
        aperture: ex.aperture || photo.aperture,
        shutterSpeed: ex.shutterSpeed || photo.shutterSpeed,
        iso: ex.iso || photo.iso,
        capturedAt: ex.capturedAt || photo.capturedAt,
        capturedDate: ex.capturedDate || photo.capturedDate,
        ...(data.resolvedPath ? { localFilePath: data.resolvedPath } : {}),
      };

      if (user && photo.storageOrigin === 'cloud') {
        if (patch.capturedDate !== photo.capturedDate || patch.capturedAt !== photo.capturedAt) {
          await updatePhotoMetadataInFirestore(photo.id, {
            registration: photo.registration,
            aircraftModel: photo.aircraftModel,
            aircraftFamily: photo.aircraftFamily,
            icaoTypeCode: photo.icaoTypeCode,
            manufacturer: photo.manufacturer,
            airline: photo.airline,
            livery: photo.livery,
            airportTag: photo.airportTag,
            verified: photo.verified,
            capturedAt: patch.capturedAt,
            capturedDate: patch.capturedDate,
          });
        }
        setCloudPhotos((prev) =>
          prev.map((p) => (p.id === photo.id ? { ...p, ...patch, updatedAtMs: Date.now() } : p))
        );
      } else {
        const updated: AircraftPhoto = {
          ...photo,
          ...patch,
          updatedAtMs: Date.now(),
        };
        await saveLocalPhoto(updated);
        setLocalPhotos((prev) => prev.map((p) => (p.id === photo.id ? updated : p)));
      }
      showToast(
        `EXIF 已更新：${patch.cameraModel || patch.cameraMake || '机身'} · ${patch.lensModel || '镜头未记录'}`,
        'success'
      );
    },
    [user, showToast]
  );

  const copyPathToClipboard = useCallback(async (text: string): Promise<boolean> => {
    const clean = (text || '').trim();
    if (!clean) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        return true;
      }
    } catch {
      // Fallback to execCommand below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = clean;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }, []);

  const handleRevealPhotoPath = useCallback(
    async (photo: AircraftPhoto) => {
      const displayPath = photo.localFilePath || photo.sourceRelativePath || photo.fileName;
      // Copy immediately while browser user-gesture activation is fresh
      const copiedInitial = displayPath ? await copyPathToClipboard(displayPath) : false;

      try {
        const res = await fetch('/api/local/reveal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: photo.localFilePath || '',
            relativePath: photo.sourceRelativePath || '',
            fileName: photo.fileName || '',
            fileSizeBytes: photo.fileSizeBytes || 0,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          resolved?: string;
          error?: string;
        };
        if (res.ok && data.ok) {
          const finalPath = data.resolved || displayPath;
          if (data.resolved) {
            cacheResolvedLocalPath(photo.id, data.resolved);
            if (photo.storageOrigin === 'cloud') {
              setCloudPhotos((prev) =>
                prev.map((p) => (p.id === photo.id ? { ...p, localFilePath: data.resolved } : p))
              );
            } else {
              const updated: AircraftPhoto = { ...photo, localFilePath: data.resolved };
              void saveLocalPhoto(updated);
              setLocalPhotos((prev) => prev.map((p) => (p.id === photo.id ? updated : p)));
            }
          }
          const copiedFinal =
            data.resolved && data.resolved !== displayPath
              ? await copyPathToClipboard(data.resolved)
              : copiedInitial;
          showToast(
            copiedFinal
              ? `已在资源管理器打开，并复制路径：${finalPath}`
              : `已在资源管理器打开：${finalPath}`,
            'success'
          );
          return;
        }
        const copied = copiedInitial || (displayPath ? await copyPathToClipboard(displayPath) : false);
        showToast(
          copied
            ? `未在当前磁盘定位原文件，已复制记录路径：${displayPath}`
            : data.error || `未能定位原文件：${displayPath}`,
          'info'
        );
      } catch {
        const copied = copiedInitial || (displayPath ? await copyPathToClipboard(displayPath) : false);
        showToast(
          copied ? `已复制原始路径到剪贴板：${displayPath}` : `原始路径：${displayPath}`,
          'info'
        );
      }
    },
    [copyPathToClipboard, showToast]
  );

  const handleCopyPhotoPathOnly = useCallback(
    async (photo: AircraftPhoto): Promise<boolean> => {
      const targetPath = photo.localFilePath || photo.sourceRelativePath || photo.fileName;
      if (!targetPath) return false;
      const ok = await copyPathToClipboard(targetPath);
      if (ok) {
        showToast(`已复制路径到剪贴板：${targetPath}`, 'success');
      } else {
        showToast(`请手动复制路径：${targetPath}`, 'info');
      }
      return ok;
    },
    [copyPathToClipboard, showToast]
  );

  const handleToggleRecordStatus = useCallback(
    async (photoId: string, nextStatus: RecordStatus) => {
      const target = activePhotos.find((p) => p.id === photoId);
      if (!target) return;
      if (user && target.storageOrigin === 'cloud') {
        await updatePhotoRecordStatusInFirestore(photoId, nextStatus);
      } else {
        const updated: AircraftPhoto = {
          ...target,
          recordStatus: nextStatus,
          hasPersistedRecordStatus: true,
          updatedAtMs: Date.now(),
        };
        await saveLocalPhoto(updated);
        setLocalPhotos((prev) => prev.map((p) => (p.id === photoId ? updated : p)));
      }
      showToast(
        nextStatus === 'archived' ? '已转为正式归档' : '已标记为测试记录（移出正式归档）',
        'success'
      );
    },
    [user, activePhotos, showToast]
  );

  const handleBulkSetRecordStatus = useCallback(
    async (photoIds: string[], nextStatus: RecordStatus) => {
      if (photoIds.length === 0) return;
      let count = 0;
      const localUpdates = new Map<string, AircraftPhoto>();
      for (const id of photoIds) {
        const target = activePhotos.find((p) => p.id === id);
        if (!target) continue;
        if (user && target.storageOrigin === 'cloud') {
          await updatePhotoRecordStatusInFirestore(id, nextStatus);
        } else {
          const updated: AircraftPhoto = {
            ...target,
            recordStatus: nextStatus,
            hasPersistedRecordStatus: true,
            updatedAtMs: Date.now(),
          };
          await saveLocalPhoto(updated);
          localUpdates.set(id, updated);
        }
        count += 1;
      }
      if (localUpdates.size > 0) {
        setLocalPhotos((prev) => prev.map((p) => localUpdates.get(p.id) || p));
      }
      showToast(
        nextStatus === 'archived'
          ? `已将 ${count} 条测试记录转为正式归档`
          : `已将 ${count} 条记录标记为测试（未归档）`,
        'success'
      );
    },
    [user, activePhotos, showToast]
  );

  const handleClearAllTestRecords = useCallback(async () => {
    const testTargets = activePhotos.filter((p) => p.recordStatus !== 'archived');
    if (testTargets.length === 0) return;
    const deletedLocalIds = new Set<string>();
    for (const target of testTargets) {
      if (user && target.storageOrigin === 'cloud') {
        await deletePhotoFromFirestore(target.id);
        await deleteCachedHdPreview(target.id);
      } else {
        await deleteLocalPhoto(target.id);
        deletedLocalIds.add(target.id);
      }
    }
    if (deletedLocalIds.size > 0) {
      setLocalPhotos((prev) => prev.filter((p) => !deletedLocalIds.has(p.id)));
    }
    setSelectedPhotoId(null);
    showToast(`已清空 ${testTargets.length} 条测试记录`, 'info');
  }, [user, activePhotos, showToast]);

  const handleDeletePhoto = useCallback(
    async (photoId: string) => {
      const target = activePhotos.find((p) => p.id === photoId);
      if (user && target?.storageOrigin === 'cloud') {
        await deletePhotoFromFirestore(photoId);
        await deleteCachedHdPreview(photoId);
      } else {
        await deleteLocalPhoto(photoId);
        setLocalPhotos((prev) => prev.filter((p) => p.id !== photoId));
      }
      showToast('已删除该条航拍档案', 'info');
    },
    [user, activePhotos, showToast]
  );

  const handleBulkDeletePhotos = useCallback(
    async (photoIds: string[]) => {
      if (photoIds.length === 0) return;
      const targetSet = new Set(photoIds);
      const targets = activePhotos.filter((p) => targetSet.has(p.id));
      if (targets.length === 0) return;
      const deletedLocalIds = new Set<string>();
      const CHUNK_SIZE = 12;
      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map(async (target) => {
            if (user && target.storageOrigin === 'cloud') {
              await deletePhotoFromFirestore(target.id);
              await deleteCachedHdPreview(target.id);
            } else {
              await deleteLocalPhoto(target.id);
              deletedLocalIds.add(target.id);
            }
          })
        );
      }
      if (deletedLocalIds.size > 0) {
        setLocalPhotos((prev) => prev.filter((p) => !deletedLocalIds.has(p.id)));
      }
      if (selectedPhotoId && targetSet.has(selectedPhotoId)) {
        setSelectedPhotoId(null);
      }
      showToast(`已删除 ${targets.length} 条航拍档案`, 'info');
    },
    [user, activePhotos, selectedPhotoId, showToast]
  );

  const handleBulkReverifyFleetPhotos = useCallback(
    async (photoIds: string[]) => {
      if (photoIds.length === 0) return;
      const targetSet = new Set(photoIds);
      const targets = activePhotos.filter(
        (p) => targetSet.has(p.id) && p.registration && p.registration !== '未识别'
      );
      if (targets.length === 0) {
        showToast('所选记录缺少注册号，无法通过机队库重校', 'info');
        return;
      }

      let resolvedCount = 0;
      let unchangedCount = 0;
      const updatedLocalMap = new Map<string, AircraftPhoto>();

      const cleanConflictNotes = (rawNotes: string | undefined, extraTrace: string): string => {
        const stripped = (rawNotes || '')
          .replace(/\[(?:机型冲突·待复核|历史注册号重用冲突·待复核)\]\s*[^·]*(?:·\s*)?/g, '')
          .trim();
        return stripped ? `${stripped} · ${extraTrace}`.slice(0, 500) : extraTrace.slice(0, 500);
      };

      const CHUNK_SIZE = 6;
      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map(async (photo) => {
            try {
              const res = await fetch('/api/verify-fleet', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  registration: photo.registration,
                  visualModel: photo.aircraftModel,
                  visualFamily: photo.aircraftFamily,
                  visualAirline: photo.airline,
                  capturedDate: photo.capturedDate,
                  allowOnlineFallback: true,
                }),
              });
              if (!res.ok) {
                unchangedCount += 1;
                return;
              }
              const data = (await res.json().catch(() => null)) as {
                found?: boolean;
                conflictDetected?: boolean;
                registration?: string;
                aircraftModel?: string;
                aircraftFamily?: string;
                icaoTypeCode?: string;
                manufacturer?: string;
                airline?: string;
                livery?: string;
                builtDate?: string;
                firstFlightDate?: string;
                aircraftAgeText?: string;
                msn?: string;
                lineNumber?: string;
                icaoHex?: string;
                engines?: string;
                operatorIcao?: string;
                visualCorresponds?: boolean;
                conflictType?: 'family-mismatch' | 'historical-reuse';
                conflictDetail?: string;
                resolutionTrace?: string;
              } | null;

              if (!data) {
                unchangedCount += 1;
                return;
              }

              if (!data.found && data.conflictDetected) {
                const preferDbOnConflict =
                  data.conflictType !== 'historical-reuse' &&
                  Boolean(data.aircraftModel || data.aircraftFamily || data.airline || data.icaoHex);
                if (!preferDbOnConflict) {
                  unchangedCount += 1;
                  return;
                }
                const detail = data.conflictDetail || data.resolutionTrace || '机型差异';
                const conflictResult: RecognitionResult = {
                  registration: data.registration || photo.registration,
                  aircraftModel: data.aircraftModel || photo.aircraftModel,
                  aircraftFamily: data.aircraftFamily || photo.aircraftFamily,
                  icaoTypeCode: data.icaoTypeCode || photo.icaoTypeCode,
                  manufacturer: data.manufacturer || photo.manufacturer,
                  airline: data.airline || photo.airline,
                  livery: photo.livery || '',
                  confidence: 'low',
                  recognitionNotes: cleanConflictNotes(
                    photo.recognitionNotes,
                    `[机型冲突·待复核] ${detail}`
                  ),
                  builtDate: data.builtDate || photo.builtDate,
                  firstFlightDate: data.firstFlightDate || photo.firstFlightDate,
                  aircraftAgeText: data.aircraftAgeText || photo.aircraftAgeText,
                  msn: data.msn || photo.msn,
                  lineNumber: data.lineNumber || photo.lineNumber,
                  icaoHex: data.icaoHex || photo.icaoHex,
                  engines: data.engines || photo.engines,
                  operatorIcao: data.operatorIcao || photo.operatorIcao,
                  fleetVerified: false,
                  fleetConflict: true,
                  fleetConflictType: 'family-mismatch',
                  fleetConflictDetail: detail.slice(0, 260),
                };
                if (user && photo.storageOrigin === 'cloud') {
                  await updatePhotoRecognitionInFirestore(photo.id, conflictResult);
                } else {
                  const updatedPhoto: AircraftPhoto = {
                    ...photo,
                    ...conflictResult,
                    updatedAtMs: Date.now(),
                  };
                  await saveLocalPhoto(updatedPhoto);
                  updatedLocalMap.set(photo.id, updatedPhoto);
                }
                resolvedCount += 1;
                return;
              }

              if (!data.found) {
                unchangedCount += 1;
                return;
              }

              const fleetMatchedVisually = data.visualCorresponds !== false;
              const regRuleValid = validateAircraftRegistration(
                data.registration || photo.registration
              ).valid;
              const resolvedNotes = cleanConflictNotes(
                photo.recognitionNotes,
                `${data.resolutionTrace || '机队库零配额重校通过'}${!regRuleValid && fleetMatchedVisually ? ' · 机队库已核实且视觉一致（已豁免编码规则告警）' : ''}`
              );

              const resolvedResult: RecognitionResult = {
                registration: data.registration || photo.registration,
                aircraftModel: data.aircraftModel || photo.aircraftModel,
                aircraftFamily: data.aircraftFamily || photo.aircraftFamily,
                icaoTypeCode: data.icaoTypeCode || photo.icaoTypeCode,
                manufacturer: data.manufacturer || photo.manufacturer,
                airline: data.airline || photo.airline,
                livery: data.livery !== undefined ? data.livery : photo.livery || '',
                confidence: 'high',
                recognitionNotes: resolvedNotes,
                builtDate: data.builtDate || photo.builtDate,
                firstFlightDate: data.firstFlightDate || photo.firstFlightDate,
                aircraftAgeText: data.aircraftAgeText || photo.aircraftAgeText,
                msn: data.msn || photo.msn,
                lineNumber: data.lineNumber || photo.lineNumber,
                icaoHex: data.icaoHex || photo.icaoHex,
                engines: data.engines || photo.engines,
                operatorIcao: data.operatorIcao || photo.operatorIcao,
                fleetVerified: fleetMatchedVisually,
                fleetConflict: false,
                fleetConflictType: undefined,
                fleetConflictDetail: undefined,
                invalidRegistrationFormat: !regRuleValid && !fleetMatchedVisually,
                invalidRegistrationReason:
                  !regRuleValid && !fleetMatchedVisually
                    ? validateAircraftRegistration(data.registration || photo.registration).reason
                    : undefined,
              };

              if (user && photo.storageOrigin === 'cloud') {
                await updatePhotoRecognitionInFirestore(photo.id, resolvedResult);
              } else {
                const updatedPhoto: AircraftPhoto = {
                  ...photo,
                  ...resolvedResult,
                  updatedAtMs: Date.now(),
                };
                await saveLocalPhoto(updatedPhoto);
                updatedLocalMap.set(photo.id, updatedPhoto);
              }
              resolvedCount += 1;
            } catch {
              unchangedCount += 1;
            }
          })
        );
      }

      if (updatedLocalMap.size > 0) {
        setLocalPhotos((prev) => prev.map((p) => updatedLocalMap.get(p.id) || p));
      }

      if (resolvedCount > 0) {
        showToast(
          unchangedCount > 0
            ? `已自动校准 ${resolvedCount} 条记录，另有 ${unchangedCount} 条仍需人工确认`
            : `已通过机队库自动校准全部 ${resolvedCount} 条记录`,
          'success'
        );
      } else {
        showToast('未找到可自动消除的冲突（部分错读号需人工确认）', 'info');
      }
    },
    [user, activePhotos, showToast]
  );

  const handleBulkMarkVerified = useCallback(
    async (photoIds: string[]) => {
      if (photoIds.length === 0) return;
      const targetSet = new Set(photoIds);
      const targets = activePhotos.filter((p) => targetSet.has(p.id) && !p.verified);
      if (targets.length === 0) return;
      const updatedLocalMap = new Map<string, AircraftPhoto>();
      const CHUNK_SIZE = 10;
      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map(async (photo) => {
            if (user && photo.storageOrigin === 'cloud') {
              await updatePhotoMetadataInFirestore(photo.id, {
                registration: photo.registration,
                aircraftModel: photo.aircraftModel,
                aircraftFamily: photo.aircraftFamily,
                icaoTypeCode: photo.icaoTypeCode,
                manufacturer: photo.manufacturer,
                airline: photo.airline,
                livery: photo.livery || '',
                airportTag: photo.airportTag || '',
                verified: true,
                capturedAt: photo.capturedAt,
                capturedDate: photo.capturedDate,
                builtDate: photo.builtDate,
                firstFlightDate: photo.firstFlightDate,
                aircraftAgeText: photo.aircraftAgeText,
                msn: photo.msn,
                lineNumber: photo.lineNumber,
                icaoHex: photo.icaoHex,
                engines: photo.engines,
                operatorIcao: photo.operatorIcao,
              });
            } else {
              const updated: AircraftPhoto = {
                ...photo,
                verified: true,
                fleetConflict: false,
                fleetConflictType: undefined,
                fleetConflictDetail: undefined,
                updatedAtMs: Date.now(),
              };
              await saveLocalPhoto(updated);
              updatedLocalMap.set(photo.id, updated);
            }
          })
        );
      }
      if (updatedLocalMap.size > 0) {
        setLocalPhotos((prev) => prev.map((p) => updatedLocalMap.get(p.id) || p));
      }
      showToast(`已将 ${targets.length} 条照片标记为无需复核（已核验）`, 'success');
    },
    [user, activePhotos, showToast]
  );

  const handleBulkMoveToReview = useCallback(
    async (photoIds: string[]) => {
      if (photoIds.length === 0) return;
      const targetSet = new Set(photoIds);
      const targets = activePhotos.filter((p) => targetSet.has(p.id) && !doesPhotoNeedReview(p));
      if (targets.length === 0) {
        showToast('所选照片已在待复核列表中', 'info');
        return;
      }
      const updatedLocalMap = new Map<string, AircraftPhoto>();
      const CHUNK_SIZE = 10;
      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map(async (photo) => {
            if (user && photo.storageOrigin === 'cloud') {
              await updatePhotoNeedsReviewInFirestore(photo.id);
            } else {
              const updated: AircraftPhoto = {
                ...photo,
                verified: false,
                confidence: 'low',
                updatedAtMs: Date.now(),
              };
              await saveLocalPhoto(updated);
              updatedLocalMap.set(photo.id, updated);
            }
          })
        );
      }
      if (updatedLocalMap.size > 0) {
        setLocalPhotos((prev) => prev.map((p) => updatedLocalMap.get(p.id) || p));
      }
      showToast(`已将 ${targets.length} 张照片移入「待复核」`, 'info');
    },
    [user, activePhotos, showToast]
  );

  const handleImportJsonBackup = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as { photos?: AircraftPhoto[] };
        if (!Array.isArray(parsed.photos) || parsed.photos.length === 0) {
          throw new Error('备份文件中未找到有效的航拍记录');
        }
        let imported = 0;
        const saveLocalOnly = importSettings.bulkLocalOnly || !user;
        for (const p of parsed.photos) {
          if (!p.id || !p.fileName) continue;
          const safeRecord: AircraftPhoto = {
            ...p,
            id: p.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || generateSafePhotoId(),
            ownerUid: user && !saveLocalOnly ? user.uid : 'local_user',
            recordStatus: p.recordStatus === 'archived' ? 'archived' : 'test',
            hasPersistedRecordStatus: true,
          };
          if (user && !saveLocalOnly) {
            await savePhotoToFirestore(safeRecord, user.uid);
          } else {
            await saveLocalPhoto(safeRecord);
          }
          imported += 1;
        }
        if (saveLocalOnly) {
          const reloaded = await loadLocalPhotos();
          setLocalPhotos(reloaded);
        }
        showToast(`成功恢复 ${imported} 条航拍档案`, 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '导入 JSON 备份失败', 'error');
      }
    },
    [user, importSettings.bulkLocalOnly, showToast]
  );

  const selectedPhotoIndex = useMemo(() => {
    if (!selectedPhotoId) return -1;
    return filteredPhotos.findIndex((p) => p.id === selectedPhotoId);
  }, [selectedPhotoId, filteredPhotos]);

  const selectedPhoto = useMemo(() => {
    if (!selectedPhotoId) return null;
    return activePhotos.find((p) => p.id === selectedPhotoId) ?? null;
  }, [selectedPhotoId, activePhotos]);

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#09090B] flex flex-col">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        user={user}
        authReady={authReady}
        isFirebaseConfigured={isFirebaseConfigured}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        signingIn={signingIn}
      />

      <main className="flex-1">
        {activeTab === 'gallery' && (
          <GalleryView
            photos={activePhotos}
            filteredPhotos={filteredPhotos}
            loading={loadingPhotos}
            filters={filters}
            airlines={airlines}
            families={families}
            registrationCounts={registrationCounts}
            isSignedIn={Boolean(user)}
            onUpdateFilters={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
            onResetFilters={() => setFilters(DEFAULT_FILTERS)}
            onSelectPhoto={(photo) => setSelectedPhotoId(photo.id)}
            onRevealPath={handleRevealPhotoPath}
            onGoImport={() => setActiveTab('import')}
            onExportCsv={() => {
              exportLogbookCsv(filteredPhotos, 'filtered');
              showToast(`已导出当前筛选 ${filteredPhotos.length} 条记录至 CSV`, 'success');
            }}
            onExportAllCsv={() => {
              exportLogbookCsv(activePhotos, 'all');
              showToast(`已导出全部 ${activePhotos.length} 条记录至 CSV`, 'success');
            }}
            onExportRenameScript={(platform) => {
              exportRenameScript(activePhotos, platform);
              showToast(
                platform === 'windows'
                  ? '已生成 Windows 批量归档脚本 (.bat)'
                  : '已生成 macOS / Linux 批量归档脚本 (.sh)',
                'success'
              );
            }}
            onExportJsonBackup={() => {
              exportArchiveJsonBackup(activePhotos);
              showToast('已导出全量 JSON 备份', 'success');
            }}
            onImportJsonBackup={handleImportJsonBackup}
            onBulkSetRecordStatus={handleBulkSetRecordStatus}
            onBulkDeletePhotos={handleBulkDeletePhotos}
            onBulkReverifyPhotos={handleBulkReverifyFleetPhotos}
            onBulkMarkVerified={handleBulkMarkVerified}
            onBulkMoveToReview={handleBulkMoveToReview}
            onClearAllTestRecords={handleClearAllTestRecords}
            onApplyAutoAudit={async (updates) => {
              const photoMap = new Map(activePhotosRef.current.map((p) => [p.id, p]));
              const nowMs = Date.now();
              let applied = 0;
              const localPatchedMap = new Map<string, AircraftPhoto>();
              const cloudPatchedMap = new Map<string, AircraftPhoto>();

              for (const u of updates) {
                const existing = photoMap.get(u.photoId);
                if (!existing) continue;
                const nextPhoto: AircraftPhoto = {
                  ...existing,
                  ...(u.needsReview
                    ? {
                        verified: false,
                        confidence: 'low' as const,
                        ...(u.fleetConflictType
                          ? {
                              fleetConflict: true,
                              fleetConflictType: u.fleetConflictType,
                              fleetConflictDetail: u.recognitionNotes || '',
                            }
                          : {}),
                      }
                    : {}),
                  ...(u.recognitionNotes !== undefined
                    ? { recognitionNotes: u.recognitionNotes }
                    : {}),
                  ...(u.registration !== undefined ? { registration: u.registration } : {}),
                  ...(u.aircraftModel !== undefined ? { aircraftModel: u.aircraftModel } : {}),
                  ...(u.aircraftFamily !== undefined ? { aircraftFamily: u.aircraftFamily } : {}),
                  ...(u.icaoTypeCode !== undefined ? { icaoTypeCode: u.icaoTypeCode } : {}),
                  ...(u.manufacturer !== undefined ? { manufacturer: u.manufacturer } : {}),
                  ...(u.airline !== undefined ? { airline: u.airline } : {}),
                  ...(u.builtDate !== undefined ? { builtDate: u.builtDate } : {}),
                  ...(u.msn !== undefined ? { msn: u.msn } : {}),
                  updatedAtMs: nowMs,
                };
                applied += 1;
                if (user && existing.storageOrigin === 'cloud') {
                  cloudPatchedMap.set(nextPhoto.id, nextPhoto);
                } else {
                  localPatchedMap.set(nextPhoto.id, nextPhoto);
                }
              }

              if (localPatchedMap.size > 0) {
                await Promise.all(
                  Array.from(localPatchedMap.values()).map((p) => saveLocalPhoto(p))
                );
                setLocalPhotos((prev) => prev.map((p) => localPatchedMap.get(p.id) || p));
              }

              if (cloudPatchedMap.size > 0 && user) {
                setCloudPhotos((prev) => prev.map((p) => cloudPatchedMap.get(p.id) || p));
                for (const u of updates) {
                  const p = cloudPatchedMap.get(u.photoId);
                  if (!p) continue;
                  try {
                    if (
                      u.registration !== undefined ||
                      u.aircraftModel !== undefined ||
                      u.aircraftFamily !== undefined ||
                      u.airline !== undefined
                    ) {
                      await updatePhotoMetadataInFirestore(p.id, {
                        registration: p.registration,
                        aircraftModel: p.aircraftModel,
                        aircraftFamily: p.aircraftFamily,
                        icaoTypeCode: p.icaoTypeCode,
                        manufacturer: p.manufacturer,
                        airline: p.airline,
                        livery: p.livery,
                        capturedAt: p.capturedAt,
                        capturedDate: p.capturedDate,
                        airportTag: p.airportTag,
                        builtDate: p.builtDate,
                        msn: p.msn,
                        verified: p.verified,
                      });
                    }
                    if (u.needsReview) {
                      await updatePhotoNeedsReviewInFirestore(p.id);
                    }
                  } catch {
                    // Continue applying remaining items
                  }
                }
              }

              if (applied > 0) {
                showToast(`自动审核已同步更新 ${applied} 条归档记录`, 'success');
              }
              return applied;
            }}
            onApplyMobileEdits={async (edits) => {
              let updatedCount = 0;
              let deletedCount = 0;
              const deleteIds: string[] = [];
              const photoMap = new Map(activePhotosRef.current.map((p) => [p.id, p]));

              for (const edit of edits) {
                const existing = photoMap.get(edit.photoId);
                if (!existing) continue;
                if (edit.deleted) {
                  deleteIds.push(existing.id);
                  deletedCount += 1;
                  continue;
                }
                const nextReg = edit.registration ?? existing.registration;
                const nextAirline = edit.airline || existing.airline;
                const nextModel = edit.aircraftModel || existing.aircraftModel;
                const nextFamily = edit.aircraftFamily || existing.aircraftFamily;
                const nextIcao = edit.icaoTypeCode || existing.icaoTypeCode || '';
                const nextMfg = edit.manufacturer || existing.manufacturer || '';
                const nextBuilt = edit.builtDate || existing.builtDate;
                const nextAgeText = edit.aircraftAgeText || existing.aircraftAgeText;
                const changed =
                  nextReg !== existing.registration ||
                  nextAirline !== existing.airline ||
                  nextModel !== existing.aircraftModel ||
                  nextFamily !== existing.aircraftFamily ||
                  nextIcao !== (existing.icaoTypeCode || '') ||
                  nextMfg !== (existing.manufacturer || '') ||
                  nextBuilt !== existing.builtDate ||
                  nextAgeText !== existing.aircraftAgeText;
                if (!changed) continue;

                const updatedPhoto: AircraftPhoto = {
                  ...existing,
                  registration: nextReg,
                  airline: nextAirline,
                  aircraftModel: nextModel,
                  aircraftFamily: nextFamily,
                  icaoTypeCode: nextIcao,
                  manufacturer: nextMfg,
                  builtDate: nextBuilt,
                  aircraftAgeText: nextAgeText,
                  verified: true,
                  updatedAtMs: Math.max(Date.now(), edit.updatedAtMs || 0),
                };
                if (existing.storageOrigin === 'cloud' && userRef.current) {
                  await updatePhotoMetadataInFirestore(existing.id, {
                    registration: nextReg,
                    airline: nextAirline,
                    aircraftModel: nextModel,
                    aircraftFamily: nextFamily,
                    icaoTypeCode: nextIcao,
                    manufacturer: nextMfg,
                    livery: existing.livery || '',
                    airportTag: existing.airportTag || '',
                    capturedAt: existing.capturedAt || '',
                    capturedDate: existing.capturedDate || '',
                    verified: true,
                  });
                } else {
                  await saveLocalPhoto(updatedPhoto);
                  setLocalPhotos((prev) => prev.map((p) => (p.id === existing.id ? updatedPhoto : p)));
                }
                updatedCount += 1;
              }

              if (deleteIds.length > 0) {
                await handleBulkDeletePhotos(deleteIds);
              }
              return { updatedCount, deletedCount };
            }}
          />
        )}

        {activeTab === 'import' && (
          <ImportView
            queue={queue}
            queuePaused={queuePaused}
            settings={importSettings}
            localDirect={localDirect}
            visionEngineInfo={visionEngineInfo}
            envCheck={envCheck}
            checkingEnv={checkingEnv}
            syncingFleetDb={syncingFleetDb}
            scanningProgress={scanningProgress}
            isSignedIn={Boolean(user)}
            localUnsyncedCount={activePhotos.length}
            migratingLocal={migratingLocal}
            folderSession={folderSession}
            scanningFolder={scanningFolder}
            folderScannedCount={folderScannedCount}
            recentFolder={recentFolder}
            archivedRelativePaths={archivedRelativePaths}
            onUpdateSettings={(patch) =>
              setImportSettings((prev) => ({ ...prev, ...patch }))
            }
            onFilesSelected={handleFilesSelected}
            onLocalPathScan={handleLocalPathScan}
            onRetryItem={handleRetryItem}
            onRemoveQueueItem={handleRemoveQueueItem}
            onTogglePauseQueue={handleTogglePauseQueue}
            onCancelQueue={handleCancelQueue}
            onManualHdReview={handleManualHdReview}
            onCommitQueueItem={handleCommitQueueItem}
            onCommitAllPendingQueue={handleCommitAllPendingQueue}
            onClearCompleted={handleClearCompleted}
            onOpenArchivedPhoto={(photoId) => setSelectedPhotoId(photoId)}
            onMigrateLocalToCloud={handleMigrateLocalToCloud}
            onSignIn={handleSignIn}
            onGoLocalModel={() => setActiveTab('local-model')}
            onRefreshEnvCheck={refreshEnvCheck}
            onQuickSyncFleetDb={handleQuickSyncFleetDb}
            onOpenFolderPicker={() => void handleOpenNativeFolderPicker()}
            onOpenFallbackFolderPicker={handleOpenFallbackFolderPicker}
            onDropFolderData={(dt) => void handleDropFolderData(dt)}
            folderFallbackPrompt={folderFallbackPrompt}
            onDismissFolderFallbackPrompt={() => setFolderFallbackPrompt(null)}
            rateLimitBanner={rateLimitBanner}
            onRestoreRecentFolder={() => void handleRestoreRecentFolder()}
            onRefreshFolder={() => void handleRefreshFolderSession()}
            onCloseFolder={handleCloseFolderSession}
            onRecognizeEntries={(entries, label) => void handleRecognizeFolderEntries(entries, label)}
            onOpenWelcomeModal={() => setShowWelcomeModal(true)}
            isFirebaseConfigured={isFirebaseConfigured}
          />
        )}

        {activeTab === 'timeline' && (
          <TimelineView
            photos={activePhotos}
            onSelectPhoto={(photo) => setSelectedPhotoId(photo.id)}
            onGoImport={() => setActiveTab('import')}
            onBulkDeletePhotos={handleBulkDeletePhotos}
          />
        )}

        {activeTab === 'stats' && (
          <StatsView
            photos={activePhotos}
            onSelectPhoto={(photo) => setSelectedPhotoId(photo.id)}
            onGoImport={() => setActiveTab('import')}
          />
        )}

        {activeTab === 'local-model' && (
          <LocalModelView
            photos={activePhotos}
            visionEngineInfo={visionEngineInfo}
            localDirect={localDirect}
            onUpdateLocalDirect={(patch) =>
              setLocalDirect((prev) => ({ ...prev, ...patch }))
            }
            onSwitchImportZeroQuota={(strategy) => {
              setImportSettings((prev) => ({
                ...prev,
                engineMode: 'local-zero-quota',
                localPrecision: strategy,
              }));
              setActiveTab('import');
              showToast('已切换批量导入为「本地 + P网等 API」模式', 'info');
            }}
            onNotify={showToast}
            engineMode={importSettings.engineMode}
            onUpdateEngineMode={(mode) =>
              setImportSettings((prev) => ({ ...prev, engineMode: mode }))
            }
            onRefreshEnv={refreshEnvCheck}
          />
        )}
      </main>

      {selectedPhoto && (
        <PhotoInspectorModal
          photo={selectedPhoto}
          sameRegCount={registrationCounts.get(selectedPhoto.registration) || 1}
          sameDateCount={dateCounts.get(selectedPhoto.capturedDate) || 1}
          hasPrev={selectedPhotoIndex > 0}
          hasNext={selectedPhotoIndex >= 0 && selectedPhotoIndex < filteredPhotos.length - 1}
          onClose={() => setSelectedPhotoId(null)}
          onPrev={() => {
            if (selectedPhotoIndex > 0) {
              setSelectedPhotoId(filteredPhotos[selectedPhotoIndex - 1].id);
            }
          }}
          onNext={() => {
            if (selectedPhotoIndex >= 0 && selectedPhotoIndex < filteredPhotos.length - 1) {
              setSelectedPhotoId(filteredPhotos[selectedPhotoIndex + 1].id);
            }
          }}
          onSaveEdit={handleSaveEdit}
          onToggleRecordStatus={handleToggleRecordStatus}
          onReRecognize={handleReRecognize}
          onDelete={handleDeletePhoto}
          onFilterByRegistration={(reg) => {
            setFilters({ ...DEFAULT_FILTERS, scope: 'all', search: reg });
            setActiveTab('gallery');
          }}
          onFilterByDate={(date) => {
            setFilters({ ...DEFAULT_FILTERS, scope: 'all', date });
            setActiveTab('gallery');
          }}
          onRevealPath={handleRevealPhotoPath}
          onCopyPath={handleCopyPhotoPathOnly}
          onRefreshExif={handleRefreshPhotoExif}
        />
      )}

      {/* Fallback webkitdirectory input for browsers / iframes without File System Access API */}
      <input
        ref={fallbackFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleFallbackFolderPicked(e.target.files);
            e.target.value = '';
          }
        }}
        className="sr-only"
      />

      <WelcomeSetupModal
        open={showWelcomeModal}
        envCheck={envCheck}
        checkingEnv={checkingEnv}
        syncingFleetDb={syncingFleetDb}
        visionEngineInfo={visionEngineInfo}
        user={user}
        signingIn={signingIn}
        isFirebaseConfigured={isFirebaseConfigured}
        onSignIn={handleSignIn}
        onQuickSyncFleetDb={handleQuickSyncFleetDb}
        onAcceptAndSelectFolder={() => void handleOpenNativeFolderPicker()}
        onDismiss={handleDismissWelcome}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-6 right-6 z-[80] max-w-sm px-4 py-3 rounded-xl border shadow-lg text-sm font-medium bg-white transition-all ${
            toast.tone === 'error'
              ? 'border-red-200 text-[#DC2626]'
              : toast.tone === 'success'
                ? 'border-emerald-200 text-[#16A34A]'
                : 'border-[#E4E4E7] text-[#09090B]'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
