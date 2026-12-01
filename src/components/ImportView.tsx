import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Cpu,
  FolderOpen,
  FolderUp,
  HardDrive,
  ImagePlus,
  Loader2,
  Pause,
  Plane,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  computeAircraftAgeLabel,
  getFleetConflictInfo,
  type EngineRouteMode,
  type EnvCheckStatus,
  type ImportSettings,
  type LocalDirectSettings,
  type LocalPrecisionStrategy,
  type RecordStatus,
  type UploadQueueItem,
  type VisionEngineConfig,
} from '../types/aviation';
import {
  hasDirectoryInDataTransfer,
  supportsNativeDirectoryPicker,
  type FolderPhotoEntry,
  type OpenedFolderSession,
} from '../lib/folderAccess';
import type { SavedFolderHandleRecord } from '../lib/localStore';
import { FolderBrowserPanel } from './FolderBrowserPanel';

interface ImportViewProps {
  queue: UploadQueueItem[];
  queuePaused: boolean;
  settings: ImportSettings;
  localDirect: LocalDirectSettings;
  visionEngineInfo: VisionEngineConfig | null;
  envCheck: EnvCheckStatus | null;
  checkingEnv: boolean;
  syncingFleetDb: boolean;
  scanningProgress: { active: boolean; scanned: number; total: number; label?: string };
  isSignedIn: boolean;
  localUnsyncedCount: number;
  migratingLocal: boolean;
  folderSession: OpenedFolderSession | null;
  scanningFolder: boolean;
  folderScannedCount: number;
  recentFolder: SavedFolderHandleRecord | null;
  archivedRelativePaths: Set<string>;
  onUpdateSettings: (patch: Partial<ImportSettings>) => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onLocalPathScan: (folderPath: string, recursive: boolean) => Promise<void>;
  onRetryItem: (itemId: string) => void;
  onRemoveQueueItem: (itemId: string) => void;
  onTogglePauseQueue: () => void;
  onCancelQueue: () => void;
  onManualHdReview: (itemId: string) => Promise<void>;
  onCommitQueueItem: (itemId: string, targetStatus: RecordStatus) => Promise<void>;
  onCommitAllPendingQueue: (targetStatus: RecordStatus) => Promise<void>;
  onClearCompleted: () => void;
  onOpenArchivedPhoto: (photoId: string) => void;
  onMigrateLocalToCloud: () => void;
  onSignIn: () => void;
  onGoLocalModel: () => void;
  onRefreshEnvCheck: () => Promise<void>;
  onQuickSyncFleetDb: () => Promise<void>;
  onOpenFolderPicker: () => void;
  onOpenFallbackFolderPicker: () => void;
  onDropFolderData: (dataTransfer: DataTransfer) => void;
  folderFallbackPrompt: string | null;
  onDismissFolderFallbackPrompt: () => void;
  rateLimitBanner: {
    active: boolean;
    cooldownSecondsLeft: number;
    concurrency: number;
    retryingCount: number;
  };
  onRestoreRecentFolder: () => void;
  onRefreshFolder: () => void;
  onCloseFolder: () => void;
  onRecognizeEntries: (entries: FolderPhotoEntry[], label: string) => void;
  onOpenWelcomeModal: () => void;
  isFirebaseConfigured: boolean;
}

const ACCEPTED_EXTENSIONS =
  '.cr2,.cr3,.crw,.nef,.nrw,.arw,.sr2,.raf,.rw2,.orf,.dng,.pef,.srw,.3fr,.jpg,.jpeg,.png,.webp,.heic';

const QUEUE_PAGE_SIZE = 50;

const ENGINE_OPTIONS: Array<{ value: EngineRouteMode; label: string; shortLabel: string; hint: string }> = [
  {
    value: 'cloud-fast',
    label: 'AI 极速识别 + 全球机队库（推荐 · 零配置）',
    shortLabel: 'AI 极速识别 · 自适应并发',
    hint: '',
  },
  {
    value: 'hybrid',
    label: '本地模型 + API + AI 复核',
    shortLabel: '本地 + AI 混合模式',
    hint: '优先使用已配置的本机视觉模型与机队库；未命中或存疑时按需调用高清复核。',
  },
  {
    value: 'local-zero-quota',
    label: '本机模型 + P网等 API',
    shortLabel: '本机模型 + 在线核验',
    hint: '本机模型原图裁剪精读 + 全球民航本地库秒查 + 在线三源补全核验。',
  },
  {
    value: 'local-offline',
    label: '纯本地离线',
    shortLabel: '纯本地离线模式',
    hint: '100% 离线：仅使用本机视觉模型与已缓存的本地机队库，全程零外网请求。',
  },
];

const ENGINE_GUIDE_ROWS: Array<{
  mode: EngineRouteMode;
  name: string;
  engine: string;
  speed: string;
  accuracy: string;
  network: string;
  bestFor: string;
}> = [
  {
    mode: 'cloud-fast',
    name: 'AI 极速识别（默认）',
    engine: '极速视觉模型 + 按需 1500px 高清复核',
    speed: '自适应 4–6 路并发 · 遇限流自动降速',
    accuracy: '高（难片可单张高清复核）',
    network: '需联网',
    bestFor: '开箱即用、大批量稳定出图，免装本机模型',
  },
  {
    mode: 'hybrid',
    name: '本地 + AI 混合模式',
    engine: '本机 Ollama 优先 + 云端高清兜底',
    speed: '取决于本机 GPU',
    accuracy: '极高（双层交叉复核）',
    network: '仅难片联网',
    bestFor: '本机有独显，同时希望疑难远距片自动提精',
  },
  {
    mode: 'local-zero-quota',
    name: '本机模型 + P网等 API',
    engine: '本机 VLM 原图裁剪 + 三源民航库',
    speed: '取决于本机 GPU',
    accuracy: '高（依赖 7B+ 模型与裁剪）',
    network: '仅查民航 API',
    bestFor: '完全零云端 AI 配额消耗、海量长年累月归档',
  },
  {
    mode: 'local-offline',
    name: '纯本地离线模式',
    engine: '本机 VLM + 本地 63 万离线双库',
    speed: '取决于本机 GPU',
    accuracy: '中高（离线无 P网补全）',
    network: '完全断网',
    bestFor: '机场外拍断网环境、严格数据不出本机场景',
  },
];

const LOCAL_MODEL_SPECS: Array<{
  model: string;
  tier: string;
  vram: string;
  speed: string;
  strength: string;
}> = [
  {
    model: 'qwen2.5vl:7b',
    tier: '主力推荐',
    vram: '6–8 GB 显存 / 16 GB 统一内存',
    speed: '约 1.5–3s / 张',
    strength: '注册号 OCR 准确率与速度最均衡，配合两阶段裁剪精读表现优秀',
  },
  {
    model: 'qwen2.5vl:3b',
    tier: '轻量极速',
    vram: '3–4 GB 显存 / 8 GB 内存',
    speed: '约 0.8–1.5s / 张',
    strength: '适合轻薄本或核显初筛，近中景清晰涂装表现稳定，远距小字建议开裁剪',
  },
  {
    model: 'qwen2.5vl:32b',
    tier: '旗舰精读',
    vram: '20–24 GB 显存 / 32 GB+ 内存',
    speed: '约 5–10s / 张',
    strength: '适合作为混合模式的高清二次复核模型，复杂彩绘与远距小号识别力最强',
  },
  {
    model: 'gemma3:12b / minicpm-v',
    tier: '备选多模态',
    vram: '8–12 GB 显存',
    speed: '约 2–4s / 张',
    strength: '对机型外观与航司涂装泛化良好，适合作为 Ollama 已有模型的兼容备选',
  },
];

const PRECISION_OPTIONS: Array<{ value: LocalPrecisionStrategy; label: string }> = [
  { value: 'two-stage-crop', label: '两阶段原图裁剪精读 (推荐)' },
  { value: 'three-zone-hd', label: '三区高精精扫 (远距难片)' },
  { value: 'single-fast', label: '单次全图极速' },
];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ImportView({
  queue,
  queuePaused,
  settings,
  localDirect,
  visionEngineInfo,
  envCheck,
  checkingEnv,
  syncingFleetDb,
  scanningProgress,
  isSignedIn,
  localUnsyncedCount,
  migratingLocal,
  folderSession,
  scanningFolder,
  folderScannedCount,
  recentFolder,
  archivedRelativePaths,
  onUpdateSettings,
  onFilesSelected,
  onLocalPathScan,
  onRetryItem,
  onRemoveQueueItem,
  onTogglePauseQueue,
  onCancelQueue,
  onManualHdReview,
  onCommitQueueItem,
  onCommitAllPendingQueue,
  onClearCompleted,
  onOpenArchivedPhoto,
  onMigrateLocalToCloud,
  onSignIn,
  onGoLocalModel,
  onRefreshEnvCheck,
  onQuickSyncFleetDb,
  onOpenFolderPicker,
  onOpenFallbackFolderPicker,
  onDropFolderData,
  folderFallbackPrompt,
  onDismissFolderFallbackPrompt,
  rateLimitBanner,
  onRestoreRecentFolder,
  onRefreshFolder,
  onCloseFolder,
  onRecognizeEntries,
  onOpenWelcomeModal,
  isFirebaseConfigured,
}: ImportViewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [folderDragging, setFolderDragging] = useState(false);
  const [visibleCount, setVisibleCount] = useState(QUEUE_PAGE_SIZE);
  const [activeImportPane, setActiveImportPane] = useState<'folder' | 'files'>('folder');
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const [settingsSubPage, setSettingsSubPage] = useState<'config' | 'models'>('config');
  const [localFolderPath, setLocalFolderPath] = useState('');
  const [scanRecursive, setScanRecursive] = useState(true);
  const [scanningPath, setScanningPath] = useState(false);

  const isZeroQuotaMode =
    settings.engineMode === 'local-zero-quota' || settings.engineMode === 'local-offline';
  const isAirGapped = settings.engineMode === 'local-offline';
  const localScanEnabled = Boolean(visionEngineInfo?.localScanEnabled);
  const nativePickerSupported = supportsNativeDirectoryPicker();
  const hasActiveFolderWorkspace = Boolean(folderSession || scanningFolder);

  // When a folder starts scanning or opens, focus the folder browser tab automatically
  useEffect(() => {
    if (folderSession || scanningFolder) {
      setActiveImportPane('folder');
    }
  }, [folderSession, scanningFolder]);

  const stats = useMemo(() => {
    let active = 0;
    let done = 0;
    let error = 0;
    let cancelled = 0;
    let replicas = 0;
    let escalated = 0;
    let pendingUnarchived = 0;
    let burstMergedGroups = 0;
    let burstSavedFrames = 0;
    let totalRecognizeMs = 0;
    let recognizedTimedCount = 0;
    for (const q of queue) {
      if (q.status === 'done') done++;
      else if (q.status === 'error') error++;
      else if (q.status === 'cancelled') cancelled++;
      else active++;
      if (q.burstRole === 'replica') replicas++;
      if (q.burstFilesCount && q.burstFilesCount > 1) {
        burstMergedGroups++;
        burstSavedFrames += q.burstFilesCount - 1;
      }
      if (q.escalatedToHd) escalated++;
      if (q.status === 'done' && q.pendingRecord && !q.archivedPhotoId) pendingUnarchived++;
      if (q.status === 'done' && q.recognizeMs && q.burstRole !== 'replica') {
        totalRecognizeMs += q.recognizeMs;
        recognizedTimedCount += 1;
      }
    }
    return {
      active,
      done,
      error,
      cancelled,
      replicas,
      escalated,
      pendingUnarchived,
      burstMergedGroups,
      burstSavedFrames,
      avgRecognizeMs:
        recognizedTimedCount > 0 ? Math.round(totalRecognizeMs / recognizedTimedCount) : 0,
    };
  }, [queue]);

  const visibleQueue = useMemo(() => queue.slice(0, visibleCount), [queue, visibleCount]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    // If user drops a folder onto the single/multi photo card, seamlessly route it to the folder tree browser
    if (hasDirectoryInDataTransfer(e.dataTransfer)) {
      onDropFolderData(e.dataTransfer);
      return;
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onFilesSelected(e.dataTransfer.files);
    }
  };

  const handleFolderCardDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setFolderDragging(false);
    if (e.dataTransfer) {
      onDropFolderData(e.dataTransfer);
    }
  };

  const handleSubmitLocalPath = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localFolderPath.trim() || scanningPath) return;
    setScanningPath(true);
    try {
      await onLocalPathScan(localFolderPath.trim(), scanRecursive);
    } finally {
      setScanningPath(false);
    }
  };

  const activeEngineOption =
    ENGINE_OPTIONS.find((opt) => opt.value === settings.engineMode) || ENGINE_OPTIONS[0];

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-8 py-8 sm:py-10 space-y-6">
      {/* Shared hidden file input for single/multi photo import */}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPTED_EXTENSIONS}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onFilesSelected(e.target.files);
            e.target.value = '';
          }
        }}
        className="hidden"
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B] [text-wrap:balance]">
            批量导入与视觉识别
          </h1>
          <p className="mt-1.5 text-sm text-[#52525B] max-w-2xl leading-relaxed">
            选择<strong>直接导入文件夹</strong>按目录树先浏览再识别，或使用<strong>单张 / 多张导入</strong>拖放原片即刻识别。
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={onOpenWelcomeModal}
            className="px-3.5 py-2 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>环境引导</span>
          </button>
          <button
            type="button"
            onClick={onGoLocalModel}
            className="px-3.5 py-2 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5"
          >
            <Cpu className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>机队库与测速台</span>
          </button>
        </div>
      </div>

      {/* Quiet Single-Line Environment Readiness Strip */}
      {envCheck && (
        <div className="bg-white border border-[#E4E4E7] rounded-xl px-4 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[#52525B]">
            <span>
              AI 视觉引擎：
              <span
                className={
                  envCheck.hasGeminiKey || visionEngineInfo?.hasGeminiKey
                    ? 'text-[#16A34A] font-medium'
                    : 'text-[#D97706] font-medium'
                }
              >
                {envCheck.hasGeminiKey || visionEngineInfo?.hasGeminiKey
                  ? '已就绪（8 路并发）'
                  : '待配置'}
              </span>
            </span>
            <span aria-hidden="true" className="text-[#D4D4D8]">·</span>
            <span>
              全球机队库：
              <span
                className={
                  envCheck.fleetDbReady && envCheck.richFleetDbReady
                    ? 'text-[#16A34A] font-medium font-mono tabular-nums'
                    : 'text-[#D97706] font-medium font-mono tabular-nums'
                }
              >
                {envCheck.fleetDbReady && envCheck.richFleetDbReady
                  ? `${envCheck.fleetDbLoadedCount.toLocaleString()} 架 (${envCheck.fleetDbDiskMb} MB)`
                  : envCheck.fleetDbReady
                    ? `基础库 ${envCheck.fleetDbLoadedCount.toLocaleString()} 架`
                    : '待同步'}
              </span>
            </span>
            {(envCheck.ollamaReachable || localDirect.enabled) && (
              <>
                <span aria-hidden="true" className="text-[#D4D4D8]">·</span>
                <span>
                  本机 Ollama：
                  <span className="text-[#16A34A] font-medium font-mono">
                    {envCheck.ollamaReachable
                      ? envCheck.ollamaPrimaryModel || '已连接'
                      : localDirect.model}
                  </span>
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(!envCheck.fleetDbReady || !envCheck.richFleetDbReady) && (
              <button
                type="button"
                disabled={syncingFleetDb}
                onClick={() => void onQuickSyncFleetDb()}
                className="px-2.5 py-1 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1"
              >
                {syncingFleetDb && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>{syncingFleetDb ? '同步中...' : '同步机队库'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={checkingEnv}
              onClick={() => void onRefreshEnvCheck()}
              className="px-2 py-1 text-xs font-medium text-[#52525B] hover:text-[#09090B] rounded-md transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${checkingEnv ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        </div>
      )}

      {/* Primary Import Workspace: Clean 2-Path Split when Idle, Tabbed Full-Width when Folder is Open */}
      {!hasActiveFolderWorkspace ? (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Path 1: Direct Folder Import (Click or Drag Folder -> Browse Tree First -> Recognize) */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setFolderDragging(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setFolderDragging(false);
            }}
            onDrop={handleFolderCardDrop}
            className={`rounded-2xl border-2 p-6 sm:p-7 flex flex-col justify-between gap-6 transition-colors ${
              folderDragging
                ? 'border-dashed border-[#2563EB] bg-blue-50/40'
                : 'border border-[#E4E4E7] bg-white hover:border-[#2563EB]/50'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center">
                  {folderDragging ? (
                    <FolderUp className="w-5 h-5" />
                  ) : (
                    <FolderOpen className="w-5 h-5" />
                  )}
                </div>
                <span className="text-xs font-medium text-[#2563EB]">
                  {folderDragging ? '松手加载文件夹目录树' : '支持点击或直接拖入文件夹'}
                </span>
              </div>

              <div>
                <h2 className="font-display text-lg font-semibold text-[#09090B] tracking-tight">
                  直接导入文件夹
                </h2>
                <p className="mt-1.5 text-xs sm:text-sm text-[#52525B] leading-relaxed">
                  点击打开或直接将整个航拍照片文件夹拖放到此处。左侧按子文件夹结构清晰展示，右侧流畅预览缩略图，确认后再一键识别当前目录、已选照片或全目录。
                </p>
              </div>

              {folderFallbackPrompt && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-xs text-[#92400E] flex flex-wrap items-center justify-between gap-2">
                  <span className="leading-relaxed">{folderFallbackPrompt}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={onOpenFallbackFolderPicker}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      使用兼容模式打开
                    </button>
                    <button
                      type="button"
                      onClick={onDismissFolderFallbackPrompt}
                      className="text-[11px] text-[#78350F] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      关闭
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#F4F4F5]">
              <button
                type="button"
                onClick={onOpenFolderPicker}
                className="px-5 py-2.5 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer inline-flex items-center gap-2 whitespace-nowrap"
              >
                <FolderOpen className="w-4 h-4" />
                <span>打开本地照片文件夹</span>
              </button>
              {recentFolder && nativePickerSupported && (
                <button
                  type="button"
                  onClick={onRestoreRecentFolder}
                  className="px-3.5 py-2.5 text-xs font-medium text-[#09090B] bg-[#FAFAFA] hover:bg-[#F4F4F5] border border-[#E4E4E7] rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap max-w-full"
                >
                  <HardDrive className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                  <span className="truncate max-w-[180px]">恢复：{recentFolder.name}</span>
                </button>
              )}
            </div>
          </div>

          {/* Path 2: Single / Multi Photo Direct Drop or Pick */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                inputRef.current?.click();
              }
            }}
            className={`group rounded-2xl border-2 border-dashed p-6 sm:p-7 flex flex-col justify-between gap-6 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${
              dragging
                ? 'border-[#2563EB] bg-blue-50/40'
                : 'border-[#D4D4D8] bg-white hover:border-[#2563EB]/60 hover:bg-[#FAFAFA]'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="w-10 h-10 rounded-xl bg-[#F4F4F5] group-hover:bg-blue-50 text-[#52525B] group-hover:text-[#2563EB] flex items-center justify-center transition-colors">
                  {dragging ? <FolderUp className="w-5 h-5" /> : <ImagePlus className="w-5 h-5" />}
                </div>
                <span className="text-xs text-[#71717A]">
                  支持拖放 · 选完立即识别
                </span>
              </div>

              <div>
                <h2 className="font-display text-lg font-semibold text-[#09090B] tracking-tight">
                  单张 / 多张照片导入
                </h2>
                <p className="mt-1.5 text-xs sm:text-sm text-[#52525B] leading-relaxed">
                  直接将一张或多张原片拖放到此处，或点击按钮多选照片立即进入自适应高速识别队列，连拍照片将自动优选最清晰一帧合并归档。
                </p>
              </div>

              <p className="text-xs text-[#71717A] font-mono">
                CR2 / CR3 · NEF · ARW · RAF · RW2 · ORF · DNG · JPG / PNG
              </p>
            </div>

            <div className="flex items-center gap-2.5 pt-2 border-t border-[#F4F4F5]">
              <span className="px-5 py-2.5 text-sm font-medium text-[#09090B] bg-[#F4F4F5] group-hover:bg-[#E4E4E7] rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap">
                <Upload className="w-4 h-4" />
                <span>选择单张或多张照片</span>
              </span>
            </div>
          </div>
        </section>
      ) : (
        <section className="space-y-3">
          {/* Clean Segmented Mode Switcher when a Folder is Active */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center p-1 bg-[#F4F4F5] rounded-lg">
              <button
                type="button"
                onClick={() => setActiveImportPane('folder')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                  activeImportPane === 'folder'
                    ? 'bg-white text-[#09090B] shadow-xs'
                    : 'text-[#52525B] hover:text-[#09090B]'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>
                  文件夹导入浏览
                  {folderSession ? `（${folderSession.rootName}）` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveImportPane('files')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                  activeImportPane === 'files'
                    ? 'bg-white text-[#09090B] shadow-xs'
                    : 'text-[#52525B] hover:text-[#09090B]'
                }`}
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>单张 / 多张照片导入</span>
              </button>
            </div>

            <span className="text-xs text-[#71717A]">
              可随时切换「文件夹浏览」或「单/多张直接拖放」
            </span>
          </div>

          {activeImportPane === 'folder' ? (
            <FolderBrowserPanel
              session={folderSession}
              scanningFolder={scanningFolder}
              scannedCount={folderScannedCount}
              recentFolder={recentFolder}
              archivedRelativePaths={archivedRelativePaths}
              onOpenFolderPicker={onOpenFolderPicker}
              onRestoreRecentFolder={onRestoreRecentFolder}
              onRefreshFolder={onRefreshFolder}
              onCloseFolder={onCloseFolder}
              onRecognizeEntries={onRecognizeEntries}
              onDropFolderData={onDropFolderData}
            />
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => inputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  inputRef.current?.click();
                }
              }}
              className={`group rounded-2xl border-2 border-dashed p-10 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${
                dragging
                  ? 'border-[#2563EB] bg-blue-50/40'
                  : 'border-[#D4D4D8] bg-white hover:border-[#2563EB]/60 hover:bg-[#FAFAFA]'
              }`}
            >
              <div className="w-11 h-11 rounded-xl bg-[#F4F4F5] group-hover:bg-blue-50 text-[#52525B] group-hover:text-[#2563EB] flex items-center justify-center mx-auto transition-colors">
                {dragging ? <FolderUp className="w-5 h-5" /> : <ImagePlus className="w-5 h-5" />}
              </div>
              <p className="mt-3.5 font-display text-base font-semibold text-[#09090B]">
                拖放单张或多张 RAW / JPG 照片立即识别
              </p>
              <p className="mt-1.5 text-xs text-[#71717A] font-mono">
                CR2 / CR3 · NEF · ARW · RAF · RW2 · ORF · DNG · JPG / PNG
              </p>
              <div className="mt-5">
                <span className="px-5 py-2.5 text-sm font-medium text-white bg-[#2563EB] group-hover:bg-[#1D4ED8] rounded-lg transition-colors inline-flex items-center gap-2">
                  <Upload className="w-4 h-4" />
                  <span>选择单张或多张照片</span>
                </span>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Compact Recognition Options Summary Bar + Expandable Advanced Settings */}
      <section className="bg-white border border-[#E4E4E7] rounded-xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="inline-flex items-center gap-1.5 text-[#09090B] font-medium">
              {isZeroQuotaMode ? (
                <WifiOff className="w-3.5 h-3.5 text-[#16A34A]" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
              )}
              <span>{activeEngineOption.shortLabel}</span>
            </span>

            <span aria-hidden="true" className="text-[#D4D4D8] hidden sm:inline">·</span>

            <label className="inline-flex items-center gap-2 text-[#52525B] hover:text-[#09090B] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={settings.dryRunTestOnly}
                onChange={(e) => onUpdateSettings({ dryRunTestOnly: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#D97706] rounded cursor-pointer"
              />
              <span className={settings.dryRunTestOnly ? 'text-[#D97706] font-medium' : ''}>
                测试模式（直接入归档区并标记「测试」）
              </span>
            </label>

            <span aria-hidden="true" className="text-[#D4D4D8] hidden sm:inline">·</span>

            <label className="inline-flex items-center gap-2 text-[#52525B] hover:text-[#09090B] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={settings.useRegistryLookup}
                disabled={isAirGapped}
                onChange={(e) => onUpdateSettings({ useRegistryLookup: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#2563EB] rounded cursor-pointer"
              />
              <span>全球机队库校准</span>
            </label>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvancedSettings((prev) => !prev)}
            className="text-xs font-medium text-[#52525B] hover:text-[#09090B] inline-flex items-center gap-1.5 self-start md:self-auto cursor-pointer whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{showAdvancedSettings ? '收起识别设置' : '识别引擎与高级设置'}</span>
            {showAdvancedSettings ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {showAdvancedSettings && (
          <div className="px-4 sm:px-5 py-4 border-t border-[#E4E4E7] bg-[#FAFAFA]/60 space-y-5">
            {/* Sub-page Switcher inside Recognition Engine & Advanced Settings */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E4E4E7]">
              <div
                role="tablist"
                aria-label="识别设置子页面"
                className="inline-flex items-center p-1 bg-[#F4F4F5] rounded-lg"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={settingsSubPage === 'config'}
                  onClick={() => setSettingsSubPage('config')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                    settingsSubPage === 'config'
                      ? 'bg-white text-[#09090B] shadow-xs'
                      : 'text-[#52525B] hover:text-[#09090B]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>参数配置</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={settingsSubPage === 'models'}
                  onClick={() => setSettingsSubPage('models')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                    settingsSubPage === 'models'
                      ? 'bg-white text-[#09090B] shadow-xs'
                      : 'text-[#52525B] hover:text-[#09090B]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>各模型详细介绍</span>
                </button>
              </div>

              <span className="text-xs text-[#71717A]">
                {settingsSubPage === 'config'
                  ? '调整当前批次的视觉路由、复核与归档策略'
                  : '对比云端极速/高清模型与本机开源视觉模型的速度、精度与硬件要求'}
              </span>
            </div>

            {settingsSubPage === 'config' ? (
              <>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  {/* Column 1: Engine Route Mode */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#09090B]">
                      <span className="inline-flex items-center gap-1.5">
                        {isZeroQuotaMode ? (
                          <WifiOff className="w-3.5 h-3.5 text-[#16A34A]" />
                        ) : (
                          <Cpu className="w-3.5 h-3.5 text-[#2563EB]" />
                        )}
                        <span>识别路由模式</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setSettingsSubPage('models')}
                        className="text-[11px] font-medium text-[#2563EB] hover:underline cursor-pointer whitespace-nowrap"
                      >
                        模型介绍 →
                      </button>
                    </div>
                    <select
                      value={settings.engineMode}
                      onChange={(e) =>
                        onUpdateSettings({ engineMode: e.target.value as EngineRouteMode })
                      }
                      className="w-full px-3 py-2 text-xs font-medium bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] focus:outline-none focus:border-[#2563EB] cursor-pointer"
                    >
                      {ENGINE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {activeEngineOption.hint && (
                      <p className="text-[11px] text-[#71717A] leading-relaxed">
                        {activeEngineOption.hint}
                      </p>
                    )}
                  </div>

                  {/* Column 2: Precision / Auto HD Escalation */}
                  <div className="space-y-2.5">
                    {isZeroQuotaMode ? (
                      <>
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[#09090B]">
                          <ShieldCheck className="w-3.5 h-3.5 text-[#2563EB]" />
                          <span>本机模型精准度策略</span>
                        </div>
                        <select
                          value={settings.localPrecision}
                          onChange={(e) =>
                            onUpdateSettings({
                              localPrecision: e.target.value as LocalPrecisionStrategy,
                            })
                          }
                          className="w-full px-3 py-2 text-xs font-medium bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] focus:outline-none focus:border-[#2563EB] cursor-pointer"
                        >
                          {PRECISION_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <p className="text-[11px] text-[#71717A] leading-relaxed">
                          {isAirGapped
                            ? '纯本地模式仅使用本地已缓存机队库，不访问 P网/ADSBdb/HexDB。'
                            : '原图 1:1 裁剪注册号锐化精读 + 全球民航本地库纠错 + 在线多源补全核验。'}
                        </p>
                      </>
                    ) : (
                      <>
                        <label className="flex items-start justify-between gap-3 text-xs font-medium text-[#09090B] cursor-pointer">
                          <span>查无此机时自动触发 1500px 高清二次复核</span>
                          <input
                            type="checkbox"
                            checked={settings.autoVerifyOnRegistryMiss}
                            onChange={(e) =>
                              onUpdateSettings({ autoVerifyOnRegistryMiss: e.target.checked })
                            }
                            className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer mt-0.5"
                          />
                        </label>
                        <p className="text-[11px] text-[#71717A] leading-relaxed">
                          开启后，对未命中机队库或低置信度的照片自动进行二次高清精读；关闭时可在队列中单张按需复核。
                        </p>
                      </>
                    )}
                  </div>

                  {/* Column 3: Bulk Local Storage Mode */}
                  <div className="space-y-2.5">
                    <label className="flex items-center justify-between gap-2 text-xs font-medium text-[#09090B] cursor-pointer">
                      <span>大批量极速归档模式（仅存缩略图与档案）</span>
                      <input
                        type="checkbox"
                        checked={settings.bulkLocalOnly}
                        onChange={(e) => onUpdateSettings({ bulkLocalOnly: e.target.checked })}
                        className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer"
                      />
                    </label>
                    <p className="text-[11px] text-[#71717A] leading-relaxed">
                      导入超过 150 张时会自动启用，跳过高清预览图缓存并直接写入本机 IndexedDB，支持万张级外拍台账流畅归档。
                    </p>

                    <div className="pt-2.5 border-t border-[#E4E4E7] space-y-1.5">
                      <label className="flex items-center justify-between gap-2 text-xs font-medium text-[#09090B] cursor-pointer">
                        <span>隐形防重标记（跳过已识别/归档照片）</span>
                        <input
                          type="checkbox"
                          checked={settings.enableInvisibleTagDedupe !== false}
                          onChange={(e) =>
                            onUpdateSettings({ enableInvisibleTagDedupe: e.target.checked })
                          }
                          className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer"
                        />
                      </label>
                      <p className="text-[11px] text-[#71717A] leading-relaxed">
                        默认开启：重复导入同一文件夹时自动跳过已识别/归档过的照片；关闭后可强制重新识别。
                      </p>
                    </div>
                  </div>
                </div>

                {localScanEnabled && (
                  <div className="pt-4 border-t border-[#E4E4E7] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#09090B]">
                        本机服务端路径直扫（只读）
                      </span>
                      <span className="text-[11px] text-[#71717A]">
                        适合本机部署时直接输入本地绝对路径批量读取
                      </span>
                    </div>
                    <form onSubmit={handleSubmitLocalPath} className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={localFolderPath}
                        onChange={(e) => setLocalFolderPath(e.target.value)}
                        placeholder="例如 C:\Users\你的用户名\Pictures\Spotting"
                        className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] placeholder:text-[#A1A1AA] focus:outline-none focus:border-[#2563EB]"
                      />
                      <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-[#52525B] bg-white border border-[#E4E4E7] rounded-lg cursor-pointer whitespace-nowrap shrink-0">
                        <input
                          type="checkbox"
                          checked={scanRecursive}
                          onChange={(e) => setScanRecursive(e.target.checked)}
                          className="w-3.5 h-3.5 accent-[#2563EB] rounded"
                        />
                        <span>含子目录</span>
                      </label>
                      <button
                        type="submit"
                        disabled={scanningPath || !localFolderPath.trim()}
                        className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#E4E4E7] disabled:text-[#71717A] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5"
                      >
                        {scanningPath && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{scanningPath ? '扫描中...' : '路径直扫'}</span>
                      </button>
                    </form>
                  </div>
                )}
              </>
            ) : (
              /* Dedicated Sub-Page: Detailed Model & Routing Guide */
              <div className="space-y-6">
                {/* 1. Route Mode Comparison Matrix */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#09090B]">
                      一、四大识别路由模式对比
                    </h3>
                    <span className="text-[11px] text-[#71717A]">
                      点击右侧可直接切换为当前导入模式
                    </span>
                  </div>
                  <div className="overflow-x-auto bg-white border border-[#E4E4E7] rounded-lg">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#E4E4E7] text-[#71717A] bg-[#FAFAFA]">
                          <th className="py-2.5 px-3 font-medium whitespace-nowrap">路由模式</th>
                          <th className="py-2.5 px-3 font-medium">核心引擎组合</th>
                          <th className="py-2.5 px-3 font-medium whitespace-nowrap">处理速度</th>
                          <th className="py-2.5 px-3 font-medium whitespace-nowrap">精度特性</th>
                          <th className="py-2.5 px-3 font-medium whitespace-nowrap">联网需求</th>
                          <th className="py-2.5 px-3 font-medium">适用场景</th>
                          <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F4F4F5] text-[#27272A]">
                        {ENGINE_GUIDE_ROWS.map((row) => {
                          const isCurrent = settings.engineMode === row.mode;
                          return (
                            <tr
                              key={row.mode}
                              className={isCurrent ? 'bg-blue-50/40' : 'hover:bg-[#FAFAFA]'}
                            >
                              <td className="py-2.5 px-3 font-medium text-[#09090B] whitespace-nowrap">
                                {row.name}
                              </td>
                              <td className="py-2.5 px-3 text-[#52525B]">{row.engine}</td>
                              <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                                {row.speed}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">{row.accuracy}</td>
                              <td className="py-2.5 px-3 text-[#52525B] whitespace-nowrap">
                                {row.network}
                              </td>
                              <td className="py-2.5 px-3 text-[#52525B]">{row.bestFor}</td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                {isCurrent ? (
                                  <span className="text-[#2563EB] font-medium">当前使用</span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onUpdateSettings({ engineMode: row.mode });
                                      setSettingsSubPage('config');
                                    }}
                                    className="text-[#09090B] hover:text-[#2563EB] font-medium underline underline-offset-2 cursor-pointer"
                                  >
                                    切换此模式
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 2. Cloud Two-Tier Vision Architecture */}
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-[#09090B]">
                    二、云端双层视觉识别与机队校验机制
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-white border border-[#E4E4E7] rounded-lg p-4">
                    <div className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-semibold text-[#09090B]">
                          极速视觉初筛引擎
                        </span>
                        <span className="text-[11px] font-mono text-[#52525B] tabular-nums">
                          {visionEngineInfo?.fastModel || '轻量极速视觉模型'} · 8 路并发
                        </span>
                      </div>
                      <p className="text-xs text-[#52525B] leading-relaxed">
                        面向成百上千张外拍原片设计的低延迟初筛通道。单轮直出机身注册号、机族、航司与涂装，随后毫秒级匹配本地 63 万民航双库，缺项时自动联动 P 网、ADSBdb 与 HexDB 补全，并执行 1~2 位易混字符纠错及历史注册号重用门禁。
                      </p>
                    </div>
                    <div className="space-y-1.5 md:border-l md:border-[#F4F4F5] md:pl-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-semibold text-[#09090B]">
                          1500px 高清深度复核引擎
                        </span>
                        <span className="text-[11px] font-mono text-[#52525B] tabular-nums">
                          {visionEngineInfo?.accurateModel || '高精度视觉复核模型'} · 按需触发
                        </span>
                      </div>
                      <p className="text-xs text-[#52525B] leading-relaxed">
                        专门针对高空远距、逆光剪影、热浪抖动或机身小字模糊等难片。发送 1500px 高清图进行细节精读，区分 0/O、I/1、8/B 等易混字符，默认仅在队列点击单张「高清复核」或开启自动兜底时调用，兼顾整批速度与单张精度。
                      </p>
                    </div>
                  </div>
                </div>

                {/* 3. Local Vision Models & Crop Precision Strategies */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#09090B]">
                      三、本机开源视觉模型选型与裁剪策略（Ollama / LM Studio）
                    </h3>
                    <button
                      type="button"
                      onClick={onGoLocalModel}
                      className="text-[11px] font-medium text-[#2563EB] hover:underline cursor-pointer"
                    >
                      前往「模型与 API」配置引擎 →
                    </button>
                  </div>

                  <div className="overflow-x-auto bg-white border border-[#E4E4E7] rounded-lg">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#E4E4E7] text-[#71717A] bg-[#FAFAFA]">
                          <th className="py-2 px-3 font-medium whitespace-nowrap">模型名称</th>
                          <th className="py-2 px-3 font-medium whitespace-nowrap">定位</th>
                          <th className="py-2 px-3 font-medium whitespace-nowrap">硬件建议</th>
                          <th className="py-2 px-3 font-medium whitespace-nowrap">典型耗时</th>
                          <th className="py-2 px-3 font-medium">航空摄影实测特点</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F4F4F5] text-[#27272A]">
                        {LOCAL_MODEL_SPECS.map((item) => (
                          <tr key={item.model} className="hover:bg-[#FAFAFA]">
                            <td className="py-2 px-3 font-mono font-medium text-[#09090B] whitespace-nowrap">
                              {item.model}
                            </td>
                            <td className="py-2 px-3 text-[#2563EB] font-medium whitespace-nowrap">
                              {item.tier}
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums text-[#52525B] whitespace-nowrap">
                              {item.vram}
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                              {item.speed}
                            </td>
                            <td className="py-2 px-3 text-[#52525B]">{item.strength}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1 text-xs text-[#52525B]">
                    <div className="space-y-1">
                      <p className="font-medium text-[#09090B]">单次全图极速</p>
                      <p className="leading-relaxed">
                        全图缩放一次推理完成，速度最快，适合近距离大比例机身清晰照。
                      </p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium text-[#09090B]">两阶段原图裁剪精读（推荐）</p>
                      <p className="leading-relaxed">
                        首轮定位注册号区域，次轮从原图 1:1 裁切锐化特写精读，显著降低小模型漏字与误读率。
                      </p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium text-[#09090B]">三区高精精扫（远距难片）</p>
                      <p className="leading-relaxed">
                        在定位裁剪基础上追加机身前后半段高精回退扫读，专为超远焦或小占比飞机设计。
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Account / Cloud Sync Strip (shown only when relevant) */}
      {isFirebaseConfigured && !isSignedIn && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-white border border-[#E4E4E7] rounded-xl text-xs">
          <div className="text-[#52525B]">
            当前处于<span className="font-medium text-[#09090B]">免登录本机保存模式</span>
            （识别档案持久保存在浏览器本地）。如需多设备云端同步，可随时登录 Google 账号。
          </div>
          <button
            type="button"
            onClick={onSignIn}
            className="px-3.5 py-1.5 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
          >
            Google 登录同步
          </button>
        </div>
      )}

      {localUnsyncedCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-white border border-[#E4E4E7] rounded-xl text-xs">
          <div className="text-[#52525B]">
            当前图库共有{' '}
            <span className="font-mono font-semibold text-[#09090B] tabular-nums">
              {localUnsyncedCount}
            </span>{' '}
            条航拍记录，可将新增照片一键增量同步至 Google 在线表格。
          </div>
          <button
            type="button"
            disabled={migratingLocal}
            onClick={onMigrateLocalToCloud}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 self-start sm:self-auto"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{migratingLocal ? '同步至谷歌表格中...' : '一键同步至谷歌表格'}</span>
          </button>
        </div>
      )}

      {/* Phase 1 EXIF Header Scanning Progress */}
      {scanningProgress.active && (
        <div className="bg-white border border-[#E4E4E7] rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-sm text-[#09090B]">
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
            <span>
              {scanningProgress.label || '正在快速读取 EXIF 拍摄时间与参数：'}
              <span className="font-mono font-semibold tabular-nums ml-1.5">
                {scanningProgress.scanned} / {scanningProgress.total}
              </span>
            </span>
          </div>
          <span className="text-xs text-[#71717A]">仅读取文件头，绝不改动原片</span>
        </div>
      )}

      {/* Active & Recent Processing Queue */}
      {queue.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E4E4E7] pb-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <h2 className="font-display font-semibold text-[#09090B]">识别处理队列</h2>
              <span className="text-[#71717A] font-mono tabular-nums text-xs">
                总计 {queue.length} · 进行中 {stats.active} · 已完成 {stats.done}
                {stats.cancelled > 0 ? ` · 已取消 ${stats.cancelled}` : ''}
                {stats.error > 0 ? ` · 失败 ${stats.error}` : ''}
              </span>
              {stats.avgRecognizeMs > 0 && (
                <span className="text-xs text-[#52525B] font-mono tabular-nums">
                  均速 {(stats.avgRecognizeMs / 1000).toFixed(2)}s/张
                </span>
              )}
              {queuePaused && stats.active > 0 && (
                <span className="text-xs font-medium text-[#D97706]">
                  队列已暂停（可点击继续恢复）
                </span>
              )}
              {!queuePaused && rateLimitBanner.active && stats.active > 0 && (
                <span className="text-xs font-medium text-[#D97706] font-mono tabular-nums">
                  {rateLimitBanner.cooldownSecondsLeft > 0
                    ? `自适应控速 · 已降为 ${rateLimitBanner.concurrency} 路并发 · ${rateLimitBanner.cooldownSecondsLeft}s 后自动恢复`
                    : `自适应控速 · 当前 ${rateLimitBanner.concurrency} 路稳定排队${
                        rateLimitBanner.retryingCount > 0
                          ? `（${rateLimitBanner.retryingCount} 项待自动重试）`
                          : ''
                      }`}
                </span>
              )}
              {stats.burstMergedGroups > 0 && (
                <span className="text-xs font-medium text-[#16A34A] font-mono tabular-nums">
                  连拍优选合并 {stats.burstMergedGroups} 组（省去 {stats.burstSavedFrames} 帧重复识别）
                </span>
              )}
              {stats.replicas > 0 && (
                <span className="text-xs font-medium text-[#16A34A] font-mono tabular-nums">
                  视觉连拍自动复用 {stats.replicas} 张
                </span>
              )}
              {stats.escalated > 0 && (
                <span className="text-xs font-medium text-[#2563EB] font-mono tabular-nums">
                  高清复核 {stats.escalated} 张
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {stats.active > 0 && (
                <>
                  <button
                    type="button"
                    onClick={onTogglePauseQueue}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                      queuePaused
                        ? 'text-white bg-[#2563EB] hover:bg-[#1D4ED8]'
                        : 'text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5]'
                    }`}
                  >
                    {queuePaused ? (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>继续识别</span>
                      </>
                    ) : (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>暂停识别</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={onCancelQueue}
                    className="px-3 py-1.5 text-xs font-medium text-[#DC2626] bg-red-50 hover:bg-red-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>取消队列</span>
                  </button>
                </>
              )}

              {stats.pendingUnarchived > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => void onCommitAllPendingQueue('test')}
                    className="px-3 py-1.5 text-xs font-medium text-[#D97706] bg-amber-50 hover:bg-amber-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    全部存为测试记录 ({stats.pendingUnarchived})
                  </button>
                  <button
                    type="button"
                    onClick={() => void onCommitAllPendingQueue('archived')}
                    className="px-3 py-1.5 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    全部正式归档
                  </button>
                </>
              )}
              {stats.done + stats.error + stats.cancelled > 0 && (
                <button
                  type="button"
                  onClick={onClearCompleted}
                  className="text-xs font-medium text-[#71717A] hover:text-[#09090B] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清理已结束记录</span>
                </button>
              )}
            </div>
          </div>

          <div className="bg-white border border-[#E4E4E7] rounded-xl divide-y divide-[#F4F4F5] overflow-hidden">
            {visibleQueue.map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 hover:bg-[#FAFAFA] transition-colors"
              >
                <div className="w-24 h-18 rounded-lg bg-[#F4F4F5] overflow-hidden shrink-0 flex items-center justify-center border border-[#E4E4E7]">
                  {item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Plane className="w-5 h-5 text-[#A1A1AA]" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {item.recognition ? (
                      <span className="font-mono text-base font-semibold text-[#09090B] tabular-nums">
                        {item.recognition.registration}
                      </span>
                    ) : (
                      <span className="text-sm font-medium text-[#09090B] truncate">
                        {item.fileName}
                      </span>
                    )}

                    {item.recognition && (
                      <span className="text-sm text-[#52525B] truncate">
                        {item.recognition.aircraftModel}
                      </span>
                    )}

                    {item.burstFilesCount && item.burstFilesCount > 1 && (
                      <span className="text-xs font-medium text-[#16A34A] font-mono tabular-nums">
                        连拍 {item.burstFilesCount} 张优选最清晰帧
                      </span>
                    )}

                    {item.pipelineTrace && (
                      <span
                        className={`text-xs font-medium ${
                          item.burstRole === 'replica' || item.burstRole === 'merged-best'
                            ? 'text-[#16A34A]'
                            : item.escalatedToHd
                              ? 'text-[#2563EB]'
                              : 'text-[#52525B]'
                        }`}
                      >
                        {item.pipelineTrace}
                      </span>
                    )}
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#71717A]">
                    <span className="font-mono">{item.fileFormat}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatBytes(item.fileSizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className="truncate max-w-[260px] font-mono"
                      title={item.sourceRelativePath || item.fileName}
                    >
                      {item.sourceRelativePath || item.fileName}
                    </span>
                    {item.exif?.capturedAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {item.exif.capturedAt.replace('T', ' ')}
                        </span>
                      </>
                    )}
                    {item.parseMs !== undefined && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">提取 {item.parseMs}ms</span>
                      </>
                    )}
                    {item.recognizeMs !== undefined && item.burstRole !== 'replica' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          识别 {(item.recognizeMs / 1000).toFixed(2)}s
                        </span>
                      </>
                    )}
                    {item.registrySources && item.registrySources.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#16A34A]">
                          {item.registrySources.join('+')}
                        </span>
                      </>
                    )}
                  </div>

                  {item.recognition && (
                    <p className="mt-1 text-xs text-[#52525B] truncate">
                      {item.recognition.airline}
                      {item.recognition.livery && item.recognition.livery !== '标准涂装'
                        ? ` · ${item.recognition.livery}`
                        : ''}
                      {(() => {
                        const age =
                          item.recognition.aircraftAgeText ||
                          computeAircraftAgeLabel(
                            item.recognition.builtDate || item.recognition.firstFlightDate,
                            item.exif?.capturedDate
                          );
                        return age ? ` · 机龄 ${age}` : '';
                      })()}
                      {item.recognition.msn ? ` · MSN ${item.recognition.msn}` : ''}
                    </p>
                  )}

                  {item.recognition &&
                    (() => {
                      const conflict = getFleetConflictInfo(item.recognition);
                      if (!conflict.hasConflict) return null;
                      return (
                        <div className="mt-1.5 px-2.5 py-1.5 rounded-md bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span className="leading-snug">
                            <strong className="font-semibold">{conflict.label}：</strong>
                            {conflict.detail}（已保留视觉机型）
                          </span>
                        </div>
                      );
                    })()}

                  {item.errorMessage && (
                    <p className="mt-1 text-xs text-[#DC2626]">{item.errorMessage}</p>
                  )}
                </div>

                <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
                  {item.status === 'done' && (
                    <>
                      {!item.escalatedToHd && item.burstRole !== 'replica' && (
                        <button
                          type="button"
                          disabled={Boolean(item.hdReviewing)}
                          onClick={() => void onManualHdReview(item.id)}
                          title="使用 1500px 高清图进行深度 AI 二次复核"
                          className={`px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 inline-flex items-center gap-1 ${
                            item.recognition?.confidence === 'low' ||
                            item.recognition?.registration === '未识别'
                              ? 'text-[#D97706] bg-amber-50 hover:bg-amber-100 border border-amber-200/80'
                              : 'text-[#52525B] bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7]'
                          }`}
                        >
                          {item.hdReviewing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          <span>{item.hdReviewing ? '高清复核中...' : '高清复核'}</span>
                        </button>
                      )}

                      {item.pendingRecord && !item.archivedPhotoId ? (
                        <>
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D97706] whitespace-nowrap">
                            <CheckCircle2 className="w-4 h-4" />
                            <span>测试完成（未归档）</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void onCommitQueueItem(item.id, 'test')}
                            className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            记为测试
                          </button>
                          <button
                            type="button"
                            onClick={() => void onCommitQueueItem(item.id, 'archived')}
                            className="px-2.5 py-1.5 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            正式归档
                          </button>
                        </>
                      ) : (
                        <>
                          {(() => {
                            const conflict = item.recognition
                              ? getFleetConflictInfo(item.recognition)
                              : { hasConflict: false, label: '', detail: '' };
                            const isLowOrUnid =
                              item.recognition?.confidence === 'low' ||
                              item.recognition?.registration === '未识别';
                            return (
                              <span
                                className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${
                                  conflict.hasConflict
                                    ? 'text-[#DC2626]'
                                    : item.savedRecordStatus === 'test' || isLowOrUnid
                                      ? 'text-[#D97706]'
                                      : 'text-[#16A34A]'
                                }`}
                              >
                                {conflict.hasConflict ? (
                                  <AlertCircle className="w-4 h-4" />
                                ) : (
                                  <CheckCircle2 className="w-4 h-4" />
                                )}
                                <span>
                                  {conflict.hasConflict
                                    ? conflict.label
                                    : item.savedRecordStatus === 'test'
                                      ? '已标记为测试'
                                      : isLowOrUnid
                                        ? '已归档（建议复核）'
                                        : '已正式归档'}
                                </span>
                              </span>
                            );
                          })()}
                          {item.archivedPhotoId && (
                            <button
                              type="button"
                              onClick={() => onOpenArchivedPhoto(item.archivedPhotoId!)}
                              className="px-3 py-1.5 text-xs font-medium text-[#09090B] bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              查看记录
                            </button>
                          )}
                        </>
                      )}
                    </>
                  )}

                  {(item.status === 'queued' ||
                    item.status === 'parsing' ||
                    item.status === 'recognizing' ||
                    item.status === 'saving') && (
                    <>
                      <span className="inline-flex items-center gap-2 text-xs font-medium text-[#2563EB] whitespace-nowrap">
                        {queuePaused && item.status === 'queued' ? (
                          <>
                            <Pause className="w-3.5 h-3.5 text-[#D97706]" />
                            <span className="text-[#D97706]">已暂停等待</span>
                          </>
                        ) : (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>{item.stageLabel}</span>
                          </>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemoveQueueItem(item.id)}
                        title="中止识别并从队列删除"
                        aria-label={`删除正在识别的 ${item.fileName}`}
                        className="px-2.5 py-1.5 text-xs font-medium text-[#71717A] hover:text-[#DC2626] bg-white hover:bg-red-50 border border-[#E4E4E7] hover:border-red-200 rounded-lg transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>删除</span>
                      </button>
                    </>
                  )}

                  {item.status === 'cancelled' && (
                    <>
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#71717A] whitespace-nowrap">
                        <XCircle className="w-4 h-4" />
                        <span>已取消</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onRetryItem(item.id)}
                        className="px-3 py-1.5 text-xs font-medium text-[#09090B] border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>重试</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveQueueItem(item.id)}
                        title="从队列删除"
                        aria-label={`删除 ${item.fileName}`}
                        className="px-2.5 py-1.5 text-xs font-medium text-[#71717A] hover:text-[#DC2626] bg-white hover:bg-red-50 border border-[#E4E4E7] hover:border-red-200 rounded-lg transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>删除</span>
                      </button>
                    </>
                  )}

                  {item.status === 'error' && (
                    <>
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DC2626] whitespace-nowrap">
                        <AlertCircle className="w-4 h-4" />
                        <span>失败</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onRetryItem(item.id)}
                        className="px-3 py-1.5 text-xs font-medium text-[#09090B] border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>重试</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveQueueItem(item.id)}
                        title="从队列删除"
                        aria-label={`删除 ${item.fileName}`}
                        className="px-2.5 py-1.5 text-xs font-medium text-[#71717A] hover:text-[#DC2626] bg-white hover:bg-red-50 border border-[#E4E4E7] hover:border-red-200 rounded-lg transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>删除</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>

          {queue.length > visibleCount && (
            <div className="text-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + QUEUE_PAGE_SIZE)}
                className="px-4 py-2 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
              >
                展开更多队列记录（当前显示 {visibleCount} / {queue.length}）
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
