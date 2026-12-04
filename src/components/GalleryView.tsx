import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Download,
  FileCode2,
  Flag,
  FlaskConical,
  FolderArchive,
  FolderOpen,
  Loader2,
  Plane,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  computeAircraftAgeLabel,
  doesPhotoNeedReview,
  getFleetConflictInfo,
  isRawFormat,
  isUnrecognizedPhoto,
  normalizeAircraftFamily,
  normalizeAircraftModel,
  normalizeAirlineName,
  OTHER_FAMILY_FILTER_VALUE,
  partitionAircraftFamilies,
  type AircraftPhoto,
  type GalleryFilters,
  type RecordStatus,
} from '../types/aviation';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';

interface GalleryViewProps {
  photos: AircraftPhoto[];
  filteredPhotos: AircraftPhoto[];
  loading: boolean;
  filters: GalleryFilters;
  airlines: string[];
  families: string[];
  registrationCounts: Map<string, number>;
  isSignedIn: boolean;
  onUpdateFilters: (patch: Partial<GalleryFilters>) => void;
  onResetFilters: () => void;
  onSelectPhoto: (photo: AircraftPhoto) => void;
  onGoImport: () => void;
  onExportCsv: () => void;
  onExportAllCsv: () => void;
  onExportRenameScript: (platform: 'windows' | 'unix') => void;
  onExportJsonBackup: () => void;
  onImportJsonBackup: (file: File) => void;
  onBulkSetRecordStatus: (photoIds: string[], nextStatus: RecordStatus) => Promise<void>;
  onBulkDeletePhotos: (photoIds: string[]) => Promise<void>;
  onBulkReverifyPhotos: (photoIds: string[]) => Promise<void>;
  onBulkMarkVerified: (photoIds: string[]) => Promise<void>;
  onBulkMoveToReview: (photoIds: string[]) => Promise<void>;
  onClearAllTestRecords: () => Promise<void>;
  onApplyMobileEdits?: (
    edits: Array<{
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
    }>
  ) => Promise<{ updatedCount: number; deletedCount: number }>;
  onApplyAutoAudit?: (
    updates: Array<{
      photoId: string;
      needsReview?: boolean;
      fleetConflictType?: 'family-mismatch' | 'historical-reuse';
      recognitionNotes?: string;
      registration?: string;
      aircraftModel?: string;
      aircraftFamily?: string;
      icaoTypeCode?: string;
      manufacturer?: string;
      airline?: string;
      builtDate?: string;
      msn?: string;
    }>
  ) => Promise<number>;
  onRevealPath?: (photo: AircraftPhoto) => void;
}

const QUICK_TABS: Array<{ id: GalleryFilters['quickFilter']; label: string }> = [
  { id: 'all', label: '全部格式' },
  { id: 'raw', label: 'RAW 原片' },
  { id: 'jpg', label: 'JPG / 其他' },
];

const AIRLINE_SEARCH_ALIASES: Array<[RegExp, string[]]> = [
  [/^air china$/i, ['国航', '中国国际航空', 'ca', 'cca']],
  [/air china cargo/i, ['国货航', '中国国际货运航空', 'cao']],
  [/china eastern/i, ['东航', '东方航空', 'mu', 'ces']],
  [/china southern/i, ['南航', '南方航空', 'cz', 'csn']],
  [/hainan/i, ['海航', '海南航空', 'hu', 'chh']],
  [/sichuan/i, ['川航', '四川航空', '3u', 'csc']],
  [/xiamen/i, ['厦航', '厦门航空', 'mf', 'cxa']],
  [/shenzhen/i, ['深航', '深圳航空', 'zh', 'csz']],
  [/shanghai airlines/i, ['上航', '上海航空', 'fm', 'csh']],
  [/shandong/i, ['山航', '山东航空', 'sc', 'cdg']],
  [/spring airlines/i, ['春秋', '春秋航空', '9c', 'cqh']],
  [/juneyao/i, ['吉祥', '吉祥航空', 'ho', 'dkh']],
  [/capital airlines/i, ['首都航空', '首航', 'jd', 'cbj']],
  [/tianjin/i, ['天津航空', '天航', 'gs', 'gcr']],
  [/loong/i, ['长龙', '长龙航空', 'gj', 'cdc']],
  [/lucky air/i, ['祥鹏', '祥鹏航空', '8l', 'lke']],
  [/tibet/i, ['西藏航空', '藏航', 'tv', 'tba']],
  [/cathay/i, ['国泰', '国泰航空', 'cx', 'cpa']],
  [/hong kong airlines/i, ['港航', '香港航空', 'hx', 'crk']],
  [/hk express/i, ['香港快运', 'uo', 'hke']],
  [/eva air/i, ['长荣', '长荣航空', 'br', 'eva']],
  [/china airlines/i, ['华航', '中华航空', 'ci', 'cal']],
  [/starlux/i, ['星宇', '星宇航空', 'jx', 'sjx']],
  [/all nippon|ana/i, ['全日空', 'nh', 'ana']],
  [/japan airlines|jal/i, ['日航', '日本航空', 'jl', 'jal']],
  [/korean air/i, ['大韩', '大韩航空', 'ke', 'kal']],
  [/asiana/i, ['韩亚', '韩亚航空', 'oz', 'aar']],
  [/singapore airlines/i, ['新航', '新加坡航空', 'sq', 'sia']],
  [/thai airways/i, ['泰航', '泰国航空', 'tg', 'tha']],
  [/malaysia airlines/i, ['马航', '马来西亚航空', 'mh', 'mas']],
  [/emirates/i, ['阿联酋', '阿联酋航空', 'ek', 'uae']],
  [/qatar/i, ['卡塔尔', '卡塔尔航空', 'qr', 'qtr']],
  [/etihad/i, ['阿提哈德', 'ey', 'etd']],
  [/turkish/i, ['土航', '土耳其航空', 'tk', 'thy']],
  [/lufthansa/i, ['汉莎', '德国汉莎', 'lh', 'dlh']],
  [/air france/i, ['法航', '法国航空', 'af', 'afr']],
  [/british airways/i, ['英航', '英国航空', 'ba', 'baw']],
  [/klm/i, ['荷航', '荷兰皇家', 'kl', 'klm']],
  [/swiss/i, ['瑞航', '瑞士航空', 'lx', 'swr']],
  [/finnair/i, ['芬航', '芬兰航空', 'ay', 'fin']],
  [/united airlines/i, ['美联航', 'ua', 'ual']],
  [/delta/i, ['达美', 'dl', 'dal']],
  [/american airlines/i, ['美航', 'aa', 'aal']],
  [/air canada/i, ['加航', '加拿大航空', 'ac', 'aca']],
  [/qantas/i, ['澳航', '澳洲航空', 'qf', 'qfa']],
  [/fedex/i, ['联邦快递', 'fx', 'fdx']],
  [/ups/i, ['联合包裹', '5x', 'ups']],
  [/sf airlines/i, ['顺丰', '顺丰航空', 'o3', 'css']],
  [/yto cargo/i, ['圆通', '圆通货运', 'yg', 'hyt']],
];

const FAMILY_SEARCH_ALIASES: Array<[RegExp, string[]]> = [
  [/airbus/i, ['空客', '空中客车']],
  [/boeing/i, ['波音']],
  [/comac/i, ['商飞', '中国商飞', '国产']],
  [/embraer/i, ['巴航', '巴航工业']],
  [/bombardier/i, ['庞巴迪']],
  [/atr/i, ['atr', '涡桨']],
  [/cessna/i, ['塞斯纳']],
  [/gulfstream/i, ['湾流']],
  [/antonov/i, ['安东诺夫', '安124', 'an124']],
  [/ilyushin/i, ['伊尔', 'il76', 'il96']],
  [/md-?11|md-?80/i, ['麦道']],
  [/dc-?10/i, ['道格拉斯']],
  [/dash\s*8/i, ['冲8', 'q400', 'dhc8']],
  [/dassault|falcon/i, ['达索', '猎鹰']],
  [/xian\s*ma60/i, ['新舟', 'ma60']],
  [/sukhoi/i, ['苏霍伊', 'ssj100']],
];

function collectAliases(name: string, rules: Array<[RegExp, string[]]>): string[] {
  const aliases: string[] = [];
  for (const [pattern, list] of rules) {
    if (pattern.test(name)) {
      aliases.push(...list);
    }
  }
  return aliases;
}

const GALLERY_PAGE_SIZE = 60;

export function GalleryView({
  photos,
  filteredPhotos,
  loading,
  filters,
  airlines,
  families,
  registrationCounts,
  isSignedIn,
  onUpdateFilters,
  onResetFilters,
  onSelectPhoto,
  onGoImport,
  onExportCsv,
  onExportAllCsv,
  onExportRenameScript,
  onExportJsonBackup,
  onImportJsonBackup,
  onBulkSetRecordStatus,
  onBulkDeletePhotos,
  onBulkReverifyPhotos,
  onBulkMarkVerified,
  onBulkMoveToReview,
  onClearAllTestRecords,
  onApplyMobileEdits,
  onApplyAutoAudit,
  onRevealPath,
}: GalleryViewProps) {
  const [visibleLimit, setVisibleLimit] = useState(GALLERY_PAGE_SIZE);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmClearTests, setConfirmClearTests] = useState(false);
  const [confirmClearUnrecognized, setConfirmClearUnrecognized] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const lastClickedIndexRef = useRef<number | null>(null);

  useEffect(() => {
    setVisibleLimit(GALLERY_PAGE_SIZE);
    setConfirmClearTests(false);
    setConfirmClearUnrecognized(false);
    setConfirmBulkDelete(false);
    setSelectedIds([]);
    lastClickedIndexRef.current = null;
  }, [filters]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [exportMenuOpen]);

  const handleBackupChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportJsonBackup(file);
      e.target.value = '';
    }
  };

  const displayedPhotos = filteredPhotos.slice(0, visibleLimit);

  useEffect(() => {
    const visibleSet = new Set(filteredPhotos.map((p) => p.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visibleSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [filteredPhotos]);

  const selectedIdSet = new Set(selectedIds);
  const allPageSelected =
    displayedPhotos.length > 0 && displayedPhotos.every((p) => selectedIdSet.has(p.id));
  const allFilteredSelected =
    filteredPhotos.length > 0 && filteredPhotos.every((p) => selectedIdSet.has(p.id));

  const testPhotos = photos.filter((p) => p.recordStatus !== 'archived');
  const archivedPhotos = photos.filter((p) => p.recordStatus === 'archived');
  const reviewPhotos = photos.filter((p) => doesPhotoNeedReview(p));
  const readyPhotos = photos.filter((p) => !doesPhotoNeedReview(p));
  const unrecognizedPhotos = photos.filter((p) => isUnrecognizedPhoto(p));
  const conflictPhotos = filteredPhotos.filter((p) => getFleetConflictInfo(p).hasConflict);

  const hasActiveFilter =
    Boolean(filters.search.trim()) ||
    Boolean(filters.date) ||
    filters.quickFilter !== 'all' ||
    filters.airline !== 'all' ||
    filters.family !== 'all';

  const uniqueRegsCount = new Set(
    filteredPhotos.map((p) => p.registration).filter((r) => r && r !== '未识别')
  ).size;

  const airlineOptions = useMemo<SearchableSelectOption[]>(() => {
    const counts = new Map<string, number>();
    for (const p of photos) {
      const norm = normalizeAirlineName(p.airline);
      if (norm && norm !== '未知航司') {
        counts.set(norm, (counts.get(norm) || 0) + 1);
      }
    }
    return airlines.map((a) => ({
      value: a,
      label: a,
      count: counts.get(a),
      aliases: collectAliases(a, AIRLINE_SEARCH_ALIASES),
    }));
  }, [airlines, photos]);

  const familyOptions = useMemo<SearchableSelectOption[]>(() => {
    const { major, rare, shouldCollapseRare } = partitionAircraftFamilies(photos);
    const opts: SearchableSelectOption[] = major.map((item) => ({
      value: item.family,
      label: item.family,
      count: item.photoCount,
      aliases: collectAliases(item.family, FAMILY_SEARCH_ALIASES),
    }));

    if (shouldCollapseRare && rare.length > 0) {
      const rarePhotoTotal = rare.reduce((sum, item) => sum + item.photoCount, 0);
      opts.push({
        value: OTHER_FAMILY_FILTER_VALUE,
        label: `其他机族（${rare.length} 种 · 均 <10 架）`,
        count: rarePhotoTotal,
        aliases: ['其他', '小众', '冷门', 'other'],
      });
      // Keep each rare family individually searchable when user types in the search box (e.g. "124" -> "Antonov An-124")
      for (const item of rare) {
        opts.push({
          value: item.family,
          label: item.family,
          count: item.photoCount,
          aliases: collectAliases(item.family, FAMILY_SEARCH_ALIASES),
          hiddenWhenEmpty: true,
        });
      }
    }

    return opts;
  }, [photos]);

  const handleToggleSelectCard = (photoId: string, cardIndex: number, shiftKey: boolean) => {
    setConfirmBulkDelete(false);
    setSelectedIds((prev) => {
      const nextSet = new Set(prev);
      if (shiftKey && lastClickedIndexRef.current !== null && displayedPhotos.length > 0) {
        const start = Math.max(0, Math.min(lastClickedIndexRef.current, cardIndex));
        const end = Math.min(displayedPhotos.length - 1, Math.max(lastClickedIndexRef.current, cardIndex));
        const shouldSelect = !nextSet.has(photoId);
        for (let i = start; i <= end; i += 1) {
          if (shouldSelect) nextSet.add(displayedPhotos[i].id);
          else nextSet.delete(displayedPhotos[i].id);
        }
      } else {
        if (nextSet.has(photoId)) nextSet.delete(photoId);
        else nextSet.add(photoId);
      }
      return Array.from(nextSet);
    });
    lastClickedIndexRef.current = cardIndex;
  };

  const handleToggleSelectPage = () => {
    setConfirmBulkDelete(false);
    if (displayedPhotos.length === 0) return;
    if (allPageSelected) {
      const pageSet = new Set(displayedPhotos.map((p) => p.id));
      setSelectedIds((prev) => prev.filter((id) => !pageSet.has(id)));
    } else {
      const merged = new Set(selectedIds);
      for (const p of displayedPhotos) merged.add(p.id);
      setSelectedIds(Array.from(merged));
    }
  };

  const handleSelectAllFiltered = () => {
    setConfirmBulkDelete(false);
    if (allFilteredSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredPhotos.map((p) => p.id));
    }
  };

  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [mobileProjectId, setMobileProjectId] = useState('');
  const [savedMobileProjectId, setSavedMobileProjectId] = useState('');
  const [mobileAvailableProjects, setMobileAvailableProjects] = useState<
    Array<{ projectId: string; displayName: string }>
  >([]);
  const [mobileSavingProjectId, setMobileSavingProjectId] = useState(false);
  const [mobilePasscode, setMobilePasscode] = useState('');
  const [mobileShowPasscode, setMobileShowPasscode] = useState(false);
  const [mobileHasPasscode, setMobileHasPasscode] = useState(false);
  const [mobileUploadedIds, setMobileUploadedIds] = useState<Set<string>>(new Set());
  const [mobileLiveUrl, setMobileLiveUrl] = useState('');
  const [mobilePublishedInfo, setMobilePublishedInfo] = useState('');
  const [mobilePublishing, setMobilePublishing] = useState(false);
  const [mobileStatusMsg, setMobileStatusMsg] = useState<{ tone: 'info' | 'success' | 'error'; text: string } | null>(null);

  // Auto-audit archived photos modal state
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [auditSkipVerified, setAuditSkipVerified] = useState(true);
  const [auditAutoFix, setAuditAutoFix] = useState(true);
  const [auditFlagSuspicious, setAuditFlagSuspicious] = useState(true);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditProgress, setAuditProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [auditReport, setAuditReport] = useState<{
    totalChecked: number;
    skippedVerified: number;
    passedCount: number;
    autoFixedCount: number;
    flaggedCount: number;
    conflictCount: number;
    notFoundCount: number;
    unidentifiedCount: number;
    error?: string;
  } | null>(null);

  const handleRunAutoAudit = async () => {
    if (auditRunning) return;
    const archivedList = photos.filter((p) => p.recordStatus === 'archived');
    const targets = auditSkipVerified ? archivedList.filter((p) => !p.verified) : archivedList;
    const skippedVerified = archivedList.length - targets.length;

    if (targets.length === 0) {
      setAuditReport({
        totalChecked: 0,
        skippedVerified,
        passedCount: 0,
        autoFixedCount: 0,
        flaggedCount: 0,
        conflictCount: 0,
        notFoundCount: 0,
        unidentifiedCount: 0,
      });
      return;
    }

    setAuditRunning(true);
    setAuditReport(null);
    setAuditProgress({ done: 0, total: targets.length });

    let passedCount = 0;
    let autoFixedCount = 0;
    let flaggedCount = 0;
    let conflictCount = 0;
    let notFoundCount = 0;
    let unidentifiedCount = 0;

    const pendingUpdates: Array<{
      photoId: string;
      needsReview?: boolean;
      fleetConflictType?: 'family-mismatch' | 'historical-reuse';
      recognitionNotes?: string;
      registration?: string;
      aircraftModel?: string;
      aircraftFamily?: string;
      icaoTypeCode?: string;
      manufacturer?: string;
      airline?: string;
      builtDate?: string;
      msn?: string;
    }> = [];

    try {
      const BATCH_SIZE = 400;
      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        const chunk = targets.slice(i, i + BATCH_SIZE);
        const res = await fetch('/api/audit-fleet-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: chunk.map((p) => ({
              id: p.id,
              registration: p.registration,
              aircraftModel: p.aircraftModel,
              aircraftFamily: p.aircraftFamily,
              icaoTypeCode: p.icaoTypeCode,
              manufacturer: p.manufacturer,
              airline: p.airline,
              confidence: p.confidence,
              capturedDate: p.capturedDate,
            })),
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          results?: Array<{
            id: string;
            status: 'pass' | 'autofix' | 'flag';
            category: string;
            conflictType?: 'family-mismatch' | 'historical-reuse';
            reason?: string;
            patch?: Record<string, string>;
          }>;
        };
        if (!res.ok || !data.ok || !Array.isArray(data.results)) {
          throw new Error(data.error || `批量审核请求失败 (HTTP ${res.status})`);
        }

        for (const r of data.results) {
          if (r.status === 'pass') {
            passedCount += 1;
          } else if (r.status === 'autofix') {
            if (auditAutoFix && r.patch) {
              autoFixedCount += 1;
              pendingUpdates.push({
                photoId: r.id,
                ...r.patch,
                recognitionNotes: r.reason || '自动审核已按全球机队库补全',
              });
            } else {
              passedCount += 1;
            }
          } else if (r.status === 'flag') {
            flaggedCount += 1;
            if (r.category === 'conflict') conflictCount += 1;
            else if (r.category === 'not-found') notFoundCount += 1;
            else if (r.category === 'unidentified') unidentifiedCount += 1;

            if (auditFlagSuspicious) {
              pendingUpdates.push({
                photoId: r.id,
                needsReview: true,
                fleetConflictType: r.conflictType,
                recognitionNotes: r.reason || '自动审核标记：疑似识别错误，请人工复核',
              });
            }
          }
        }
        setAuditProgress({ done: Math.min(i + chunk.length, targets.length), total: targets.length });
      }

      if (pendingUpdates.length > 0 && onApplyAutoAudit) {
        await onApplyAutoAudit(pendingUpdates);
      }

      setAuditReport({
        totalChecked: targets.length,
        skippedVerified,
        passedCount,
        autoFixedCount,
        flaggedCount,
        conflictCount,
        notFoundCount,
        unidentifiedCount,
      });
    } catch (err) {
      setAuditReport({
        totalChecked: targets.length,
        skippedVerified,
        passedCount,
        autoFixedCount,
        flaggedCount,
        conflictCount,
        notFoundCount,
        unidentifiedCount,
        error: err instanceof Error ? err.message : '自动审核失败',
      });
    } finally {
      setAuditRunning(false);
    }
  };

  const mobileCandidatePhotos = useMemo(() => {
    const archivedOnly = photos.filter((p) => p.recordStatus !== 'test');
    return archivedOnly.length > 0 ? archivedOnly : photos;
  }, [photos]);

  const pendingMobileUploadPhotos = useMemo(() => {
    return mobileCandidatePhotos.filter((p) => !mobileUploadedIds.has(p.id));
  }, [mobileCandidatePhotos, mobileUploadedIds]);

  const openMobileGalleryModal = async () => {
    setMobileModalOpen(true);
    setMobileStatusMsg(null);
    try {
      const res = await fetch('/api/mobile-gallery/status');
      const data = (await res.json()) as {
        projectId?: string;
        hasPasscode?: boolean;
        liveUrl?: string;
        publishedAt?: string;
        photoCount?: number;
        uploadedIds?: string[];
      };
      if (data.projectId) {
        setMobileProjectId(data.projectId);
        setSavedMobileProjectId(data.projectId);
      }
      setMobileHasPasscode(Boolean(data.hasPasscode));
      if (Array.isArray(data.uploadedIds)) {
        setMobileUploadedIds(new Set(data.uploadedIds));
      }
      if (data.liveUrl) setMobileLiveUrl(data.liveUrl);
      if (data.publishedAt && data.photoCount) {
        setMobilePublishedInfo(
          `上次同步：${new Date(data.publishedAt).toLocaleString('zh-CN')}（已上传 ${data.photoCount} 张）`
        );
      }
    } catch {
      // Ignore initial status error
    }
    // Non-blocking fetch of user's existing Firebase projects so they can switch cleanly
    void fetch('/api/mobile-gallery/firebase-projects')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { projects?: Array<{ projectId: string; displayName: string }> } | null) => {
        if (d && Array.isArray(d.projects)) {
          setMobileAvailableProjects(d.projects);
        }
      })
      .catch(() => {});
  };

  const generateUniqueProjectId = () => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let suffix = '';
    const rand = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(rand);
      for (let i = 0; i < rand.length; i++) suffix += chars[rand[i] % chars.length];
    } else {
      suffix = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    }
    const nextId = `tailog-${suffix}`;
    setMobileProjectId(nextId);
    setMobileStatusMsg({
      tone: 'info',
      text: `已生成防撞车随机 ID：${nextId}。请点击下方「自动创建新项目并部署上线」，系统将在您的 Firebase 账号下自动建库并部署（未成功前不会改动原网址）。`,
    });
  };

  const handleSaveMobileProjectId = async (deployNow = false, createIfMissing = false) => {
    const nextId = mobileProjectId.trim().toLowerCase();
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(nextId)) {
      setMobileStatusMsg({
        tone: 'error',
        text: 'Project ID 格式无效：需 6–30 位，仅含小写字母、数字和连字符 (-)，以字母开头且不以连字符结尾。',
      });
      return;
    }
    setMobileSavingProjectId(true);
    setMobileStatusMsg({
      tone: 'info',
      text: createIfMissing && deployNow
        ? `正在 Firebase 云端自动创建项目 ${nextId} 并部署手机图库（约需 30–90 秒，请耐心等待）...`
        : deployNow
          ? `正在切换至 ${nextId} 并部署手机图库...`
          : `正在校验并切换至已有 Firebase 项目 ${nextId}...`,
    });
    try {
      const res = await fetch('/api/mobile-gallery/change-project-id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: nextId, deployNow, createIfMissing }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        projectId?: string;
        liveUrl?: string;
        createdNew?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '更改 Project ID 失败');
      }
      const confirmedId = data.projectId || nextId;
      setMobileProjectId(confirmedId);
      setSavedMobileProjectId(confirmedId);
      if (data.liveUrl) setMobileLiveUrl(data.liveUrl);
      if (data.createdNew) {
        setMobileAvailableProjects((prev) =>
          prev.some((p) => p.projectId === confirmedId)
            ? prev
            : [...prev, { projectId: confirmedId, displayName: 'Tailog Gallery' }]
        );
      }
      setMobileStatusMsg({
        tone: 'success',
        text: data.message || `Firebase Project ID 已成功切换为 ${confirmedId}！`,
      });
    } catch (err) {
      setMobileStatusMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : '更改 Project ID 失败',
      });
    } finally {
      setMobileSavingProjectId(false);
    }
  };

  const handleChangeMobilePasscodeOnly = async () => {
    if (mobilePublishing) return;
    const nextPass = mobilePasscode.trim();
    if (nextPass.length < 4) {
      setMobileStatusMsg({ tone: 'error', text: '请先在上方输入至少 4 位的新访问口令。' });
      return;
    }
    setMobilePublishing(true);
    setMobileStatusMsg({
      tone: 'info',
      text: '正在仅更新口令密钥信封（0 张图片重传，约 5~10 秒）...',
    });
    try {
      const res = await fetch('/api/mobile-gallery/change-passcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newPasscode: nextPass,
          projectId: mobileProjectId.trim() || undefined,
        }),
      });
      const rawText = await res.text();
      let data: { ok?: boolean; liveUrl?: string; message?: string; error?: string } = {};
      try {
        data = JSON.parse(rawText) as typeof data;
      } catch {
        throw new Error(`服务端返回异常（HTTP ${res.status}），请确认后端已重启。`);
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '更改口令失败');
      }
      setMobileHasPasscode(true);
      setMobilePasscode('');
      if (data.liveUrl) setMobileLiveUrl(data.liveUrl);
      setMobileStatusMsg({
        tone: 'success',
        text: data.message || '访问口令已单独更新并同步至线上（未重传任何图片）！',
      });
    } catch (err) {
      setMobileStatusMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : '更改口令失败',
      });
    } finally {
      setMobilePublishing(false);
    }
  };

  const handlePullMobileEdits = async (silent = false) => {
    if ((mobilePublishing && !silent) || !onApplyMobileEdits) return;
    if (!silent) {
      setMobilePublishing(true);
      setMobileStatusMsg({ tone: 'info', text: '正在拉取手机端修改并用 63 万+ 机队库校核回传...' });
    }
    try {
      const res = await fetch('/api/mobile-gallery/pull-edits', { method: 'POST' });
      const rawText = await res.text();
      let data: {
        ok?: boolean;
        count?: number;
        enrichedCount?: number;
        edits?: Array<{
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
        }>;
        error?: string;
      } = {};
      try {
        data = JSON.parse(rawText) as typeof data;
      } catch {
        if (!silent) throw new Error(`服务端返回异常（HTTP ${res.status}），请确认后端已重启。`);
        return;
      }
      if (!res.ok || !data.ok) {
        if (!silent) throw new Error(data.error || '拉取手机端修改失败');
        return;
      }
      const list = data.edits || [];
      if (list.length === 0) {
        if (!silent) setMobileStatusMsg({ tone: 'info', text: '云端暂无新的手机端修改记录。' });
        return;
      }
      const applied = await onApplyMobileEdits(list);
      const enrichedNote = data.enrichedCount
        ? `，已用机队库校准 ${data.enrichedCount} 条并加密回传手机端`
        : '';
      if (!silent) {
        setMobileStatusMsg({
          tone: 'success',
          text:
            applied.updatedCount > 0 || applied.deletedCount > 0 || (data.enrichedCount || 0) > 0
              ? `双向同步完成：电脑更新 ${applied.updatedCount} 张、删除 ${applied.deletedCount} 张${enrichedNote}！`
              : `已读取 ${list.length} 条手机端记录，电脑与手机均已是最新校准状态。`,
        });
      }
    } catch (err) {
      if (!silent) {
        setMobileStatusMsg({
          tone: 'error',
          text: err instanceof Error ? err.message : '拉取手机端修改失败',
        });
      }
    } finally {
      if (!silent) setMobilePublishing(false);
    }
  };

  // 电脑端在线时每 45 秒静默自动同步一次手机端修改，查机队库补全后自动回传给手机
  useEffect(() => {
    if (!onApplyMobileEdits) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void handlePullMobileEdits(true);
      }
    }, 45_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onApplyMobileEdits]);

  const handlePublishMobileGallery = async (localOnly = false) => {
    if (mobilePublishing) return;
    if (pendingMobileUploadPhotos.length === 0) {
      setMobileStatusMsg({
        tone: 'info',
        text: `全部 ${mobileCandidatePhotos.length} 张照片均已上传过，无需重复上传。如需修改访问口令，请直接点击下方「仅更改访问口令」。`,
      });
      return;
    }
    setMobilePublishing(true);
    try {
      // 发布至手机图库前同步执行与电脑端一致的航司、机族、机型规范化，且仅传输未上传过的新照片
      const targetPhotos = pendingMobileUploadPhotos.map((p) => ({
        ...p,
        airline: normalizeAirlineName(p.airline),
        aircraftFamily: normalizeAircraftFamily(
          p.aircraftFamily,
          p.aircraftModel,
          p.icaoTypeCode,
          p.manufacturer
        ),
        aircraftModel: normalizeAircraftModel(
          p.aircraftModel,
          p.icaoTypeCode,
          p.aircraftFamily
        ),
      }));
      const sessionId = `mg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const CHUNK_SIZE = 150;

      // 1. 分批增量传输未上传过的新照片
      for (let i = 0; i < targetPhotos.length; i += CHUNK_SIZE) {
        const slice = targetPhotos.slice(i, i + CHUNK_SIZE);
        setMobileStatusMsg({
          tone: 'info',
          text: `正在增量传输新照片（${Math.min(i + slice.length, targetPhotos.length)} / ${targetPhotos.length} 张，已跳过 ${mobileUploadedIds.size} 张已上传）...`,
        });
        const stageRes = await fetch('/api/mobile-gallery/stage-chunk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            reset: i === 0,
            photos: slice,
          }),
        });
        const stageText = await stageRes.text();
        let stageData: { ok?: boolean; error?: string } = {};
        try {
          stageData = JSON.parse(stageText) as { ok?: boolean; error?: string };
        } catch {
          throw new Error(`分片传输异常（HTTP ${stageRes.status}），请确认后端已重启加载最新版本。`);
        }
        if (!stageRes.ok || !stageData.ok) {
          throw new Error(stageData.error || `分片传输失败（HTTP ${stageRes.status}）`);
        }
      }

      // 2. 触发后端增量分片加密与 Firebase Hosting 部署
      setMobileStatusMsg({
        tone: 'info',
        text: localOnly
          ? `正在增量加密打包 ${targetPhotos.length} 张新照片...`
          : `正在增量加密 ${targetPhotos.length} 张新照片并发布至 Google Firebase Hosting...`,
      });
      const res = await fetch('/api/mobile-gallery/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          passcode: mobilePasscode.trim() || undefined,
          projectId: mobileProjectId.trim() || undefined,
          localOnly,
        }),
      });
      const rawText = await res.text();
      let data: {
        ok?: boolean;
        liveUrl?: string;
        localPreviewUrl?: string;
        addedCount?: number;
        skippedCount?: number;
        photoCount?: number;
        shardCount?: number;
        error?: string;
      } = {};
      try {
        data = JSON.parse(rawText) as typeof data;
      } catch {
        throw new Error(`服务端返回了非 JSON 响应（HTTP ${res.status}），请确认已重启 tailog 后端服务。`);
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '发布失败');
      }
      if (mobilePasscode.trim()) {
        setMobileHasPasscode(true);
        setMobilePasscode('');
      }
      setMobileUploadedIds((prev) => {
        const next = new Set(prev);
        for (const p of targetPhotos) next.add(p.id);
        return next;
      });
      if (data.liveUrl) setMobileLiveUrl(data.liveUrl);
      setMobilePublishedInfo(`刚刚同步（累计 ${data.photoCount || mobileCandidatePhotos.length} 张 · ${data.shardCount || 1} 个加密分片）`);
      setMobileStatusMsg({
        tone: 'success',
        text: localOnly
          ? `本地增量加密成功（新增 ${data.addedCount ?? targetPhotos.length} 张，累计 ${data.photoCount} 张）！`
          : `增量发布成功（本次新增 ${data.addedCount ?? targetPhotos.length} 张，累计 ${data.photoCount} 张）！已上传老照片均自动跳过。`,
      });
    } catch (err) {
      setMobileStatusMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : '发布失败',
      });
    } finally {
      setMobilePublishing(false);
    }
  };

  const handleBulkStatus = async (ids: string[], nextStatus: RecordStatus) => {
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onBulkSetRecordStatus(ids, nextStatus);
      setSelectedIds([]);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmBulkDelete = async (ids: string[]) => {
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onBulkDeletePhotos(ids);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
      setConfirmClearUnrecognized(false);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmClearTests = async () => {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      await onClearAllTestRecords();
      setConfirmClearTests(false);
      setSelectedIds([]);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkReverify = async (ids: string[]) => {
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onBulkReverifyPhotos(ids);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkVerifySelected = async (ids: string[]) => {
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onBulkMarkVerified(ids);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkMoveToReviewSelected = async (ids: string[]) => {
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onBulkMoveToReview(ids);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 space-y-6">
      {/* Page Title & Primary Action */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B]">
            {filters.scope === 'test'
              ? '测试记录（未归档）'
              : filters.scope === 'archived'
                ? '航拍图库正式归档'
                : filters.scope === 'ready'
                  ? '无需复核航拍记录'
                  : filters.scope === 'review'
                    ? '待复核航拍记录'
                    : filters.scope === 'unrecognized'
                      ? '未识别航拍记录'
                      : '全部航拍记录'}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-[#71717A]">
            <span className="font-mono tabular-nums text-[#16A34A] font-medium">
              无需复核 {readyPhotos.length} 张
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-[#D97706] font-medium">
              待复核 {reviewPhotos.length} 张
            </span>
            {testPhotos.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  测试 {testPhotos.length} 张
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-[#DC2626] font-medium">
              未识别 {unrecognizedPhotos.length} 张
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              当前视图 {uniqueRegsCount} 架独立注册号
            </span>
            <span aria-hidden="true">·</span>
            <span>{isSignedIn ? '云端账号实时同步' : '本机浏览器持久保存'}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={photos.length === 0}
            onClick={() => {
              setAuditReport(null);
              setAuditModalOpen(true);
            }}
            className="px-3.5 py-2 text-sm font-medium text-[#047857] bg-emerald-50 border border-emerald-200/80 hover:bg-emerald-100 disabled:opacity-40 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>自动审核归档</span>
          </button>

          <button
            type="button"
            onClick={() => void openMobileGalleryModal()}
            className="px-3.5 py-2 text-sm font-medium text-[#2563EB] bg-blue-50 border border-blue-200/80 hover:bg-blue-100 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Smartphone className="w-4 h-4" />
            <span>手机只读图库</span>
          </button>

          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              onClick={() => setExportMenuOpen((prev) => !prev)}
              aria-expanded={exportMenuOpen}
              className="px-3.5 py-2 text-sm font-medium text-[#52525B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] hover:text-[#09090B] rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>导出与备份</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" />
            </button>

            {exportMenuOpen && (
              <div className="absolute right-0 top-11 w-64 bg-white border border-[#E4E4E7] rounded-xl shadow-lg py-1.5 z-40 text-xs">
                <button
                  type="button"
                  disabled={filteredPhotos.length === 0}
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportCsv();
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-40 flex items-center justify-between gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <span className="flex items-center gap-2">
                    <Download className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span>导出当前筛选台账 (CSV)</span>
                  </span>
                  <span className="font-mono text-[#71717A] tabular-nums">{filteredPhotos.length}</span>
                </button>

                <button
                  type="button"
                  disabled={photos.length === 0}
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportAllCsv();
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-40 flex items-center justify-between gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <span className="flex items-center gap-2">
                    <Download className="w-3.5 h-3.5 text-[#52525B]" />
                    <span>导出全部记录台账 (CSV)</span>
                  </span>
                  <span className="font-mono text-[#71717A] tabular-nums">{photos.length}</span>
                </button>

                <div className="my-1 border-t border-[#F4F4F5]" />

                <button
                  type="button"
                  disabled={photos.length === 0}
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportRenameScript('windows');
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-40 flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <FileCode2 className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>Windows 硬盘重命名脚本 (.bat)</span>
                </button>

                <button
                  type="button"
                  disabled={photos.length === 0}
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportRenameScript('unix');
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-40 flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Terminal className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>macOS / Linux 重命名脚本 (.sh)</span>
                </button>

                <div className="my-1 border-t border-[#F4F4F5]" />

                <button
                  type="button"
                  disabled={photos.length === 0}
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportJsonBackup();
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-40 flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <FolderArchive className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>导出全量 JSON 备份</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    backupInputRef.current?.click();
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#09090B] hover:bg-[#F4F4F5] flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>从 JSON 备份恢复...</span>
                </button>
              </div>
            )}

            <input
              ref={backupInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleBackupChange}
              className="hidden"
            />
          </div>

          <button
            type="button"
            onClick={onGoImport}
            className="px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>导入识别</span>
          </button>
        </div>
      </div>

      {/* Scope Switch & Batch Test Status Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="记录状态分类"
          className="inline-flex flex-wrap items-center p-1 bg-[#F4F4F5] rounded-lg self-start"
        >
          {(
            [
              { id: 'all', label: `全部 (${photos.length})` },
              { id: 'ready', label: `无需复核 (${readyPhotos.length})` },
              { id: 'review', label: `待复核 (${reviewPhotos.length})` },
              { id: 'unrecognized', label: `未识别 (${unrecognizedPhotos.length})` },
              ...(testPhotos.length > 0 || filters.scope === 'test'
                ? ([{ id: 'test', label: `测试记录 (${testPhotos.length})` }] as const)
                : []),
            ] as Array<{ id: GalleryFilters['scope']; label: string }>
          ).map((tab) => {
            const active = filters.scope === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => onUpdateFilters({ scope: tab.id })}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums ${
                  active
                    ? tab.id === 'unrecognized'
                      ? 'bg-white text-[#DC2626] shadow-xs'
                      : tab.id === 'review'
                        ? 'bg-white text-[#D97706] shadow-xs'
                        : tab.id === 'ready'
                          ? 'bg-white text-[#16A34A] shadow-xs'
                          : 'bg-white text-[#09090B] shadow-xs'
                    : tab.id === 'unrecognized' && unrecognizedPhotos.length > 0
                      ? 'text-[#DC2626] hover:bg-red-50/70'
                      : tab.id === 'review' && reviewPhotos.length > 0
                        ? 'text-[#B45309] hover:bg-amber-50/70'
                        : 'text-[#52525B] hover:text-[#09090B]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {displayedPhotos.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setSelectionMode((prev) => !prev)}
                className={`px-3 py-1.5 font-medium rounded-lg border transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  selectionMode
                    ? 'text-[#2563EB] bg-blue-50 border-blue-200'
                    : 'text-[#52525B] bg-white border-[#E4E4E7] hover:bg-[#F4F4F5] hover:text-[#09090B]'
                }`}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>{selectionMode ? '退出多选模式' : '多选模式'}</span>
              </button>

              <button
                type="button"
                onClick={handleToggleSelectPage}
                className="px-3 py-1.5 font-medium text-[#52525B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] hover:text-[#09090B] rounded-lg transition-colors whitespace-nowrap cursor-pointer font-mono tabular-nums"
              >
                {allPageSelected
                  ? `取消全选本页 (${displayedPhotos.length})`
                  : `全选本页 (${displayedPhotos.length})`}
              </button>
            </>
          )}

          {filters.scope === 'ready' && readyPhotos.length > 0 && (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => {
                if (selectedIds.length > 0) {
                  void handleBulkMoveToReviewSelected(selectedIds);
                } else {
                  setSelectionMode(true);
                }
              }}
              className="px-3 py-1.5 font-medium text-[#B45309] bg-amber-50 border border-amber-200 hover:bg-amber-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer font-mono tabular-nums"
            >
              <Flag className="w-3.5 h-3.5" />
              <span>
                {selectedIds.length > 0
                  ? `移入待复核 (${selectedIds.length})`
                  : '多选移入待复核'}
              </span>
            </button>
          )}

          {conflictPhotos.length > 0 && (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkReverify(conflictPhotos.map((p) => p.id))}
              title="按最新机队库与航司一致规则重新校准当前视图中的冲突档案（零 AI 配额消耗）"
              className="px-3 py-1.5 font-medium text-[#2563EB] bg-blue-50 border border-blue-200 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer font-mono tabular-nums"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${bulkBusy ? 'animate-spin' : ''}`} />
              <span>重校冲突 ({conflictPhotos.length})</span>
            </button>
          )}

          {filters.scope === 'test' && testPhotos.length > 0 && (
            <>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() =>
                  void handleBulkStatus(
                    testPhotos.map((p) => p.id),
                    'archived'
                  )
                }
                className="px-3 py-1.5 font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>将测试记录转正归档</span>
              </button>

              {confirmClearTests ? (
                <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                  <span className="text-[#DC2626] font-medium">
                    确认清空全部 {testPhotos.length} 条测试记录？
                  </span>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleConfirmClearTests()}
                    className="px-2 py-0.5 font-medium text-white bg-[#DC2626] hover:bg-red-700 rounded cursor-pointer"
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearTests(false)}
                    className="px-1.5 py-0.5 text-[#52525B] hover:text-[#09090B] cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setConfirmClearTests(true)}
                  className="px-3 py-1.5 font-medium text-[#71717A] hover:text-[#DC2626] bg-white border border-[#E4E4E7] hover:border-red-200 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清空测试记录</span>
                </button>
              )}
            </>
          )}

          {filters.scope === 'archived' && archivedPhotos.length > 0 && (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() =>
                void handleBulkStatus(
                  archivedPhotos.map((p) => p.id),
                  'test'
                )
              }
              className="px-3 py-1.5 font-medium text-[#D97706] bg-amber-50 hover:bg-amber-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>全部移回测试记录</span>
            </button>
          )}

          {filters.scope === 'unrecognized' && unrecognizedPhotos.length > 0 && (
            confirmClearUnrecognized ? (
              <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                <span className="text-[#DC2626] font-medium">
                  确认删除全部 {unrecognizedPhotos.length} 张未识别照片？
                </span>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() =>
                    void handleConfirmBulkDelete(unrecognizedPhotos.map((p) => p.id))
                  }
                  className="px-2 py-0.5 font-medium text-white bg-[#DC2626] hover:bg-red-700 rounded cursor-pointer"
                >
                  确认清空
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearUnrecognized(false)}
                  className="px-1.5 py-0.5 text-[#52525B] hover:text-[#09090B] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setConfirmClearUnrecognized(true)}
                className="px-3 py-1.5 font-medium text-[#DC2626] bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>一键清空未识别 ({unrecognizedPhotos.length})</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* Workspace Filter Toolbar */}
      <div className="bg-white border border-[#E4E4E7] rounded-xl p-3 sm:p-4 flex flex-col lg:flex-row lg:items-center gap-3">
        {/* Search Input */}
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-[#A1A1AA] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filters.search}
            onChange={(e) => onUpdateFilters({ search: e.target.value })}
            placeholder="搜索注册号（支持省略横杠，如 B-2006 / tcjjy）、机型、航司、MSN 或文件名..."
            className="w-full pl-9 pr-8 py-2 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg text-[#09090B] placeholder:text-[#A1A1AA] focus:outline-none focus:bg-white focus:border-[#2563EB] focus:ring-1 focus:ring-[#2563EB] transition-colors"
          />
          {filters.search && (
            <button
              type="button"
              onClick={() => onUpdateFilters({ search: '' })}
              aria-label="清除搜索"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-[#09090B] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Segmented Format Filter Tabs */}
        <div
          role="tablist"
          aria-label="文件格式筛选"
          className="inline-flex items-center p-1 bg-[#F4F4F5] rounded-lg self-start lg:self-auto"
        >
          {QUICK_TABS.map((tab) => {
            const active = filters.quickFilter === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => onUpdateFilters({ quickFilter: tab.id })}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#09090B] shadow-xs'
                    : 'text-[#52525B] hover:text-[#09090B]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Dropdown Filters & Sort */}
        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            ariaLabel="按航司筛选"
            value={filters.airline}
            allLabel="全部航空公司"
            options={airlineOptions}
            placeholder="搜索航司（如 东航 / China Eastern / MU）"
            maxWidthClass="max-w-[165px]"
            onChange={(next) => onUpdateFilters({ airline: next })}
          />

          <SearchableSelect
            ariaLabel="按机族筛选"
            value={filters.family}
            allLabel="全部机族"
            options={familyOptions}
            placeholder="搜索机型/机族（如 320 / 787 / 空客）"
            maxWidthClass="max-w-[155px]"
            onChange={(next) => onUpdateFilters({ family: next })}
          />

          <select
            aria-label="排序方式"
            value={filters.sortBy}
            onChange={(e) =>
              onUpdateFilters({ sortBy: e.target.value as GalleryFilters['sortBy'] })
            }
            className="px-3 py-2 text-xs font-medium text-[#52525B] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] cursor-pointer"
          >
            <option value="captured_desc">拍摄时间：最新优先</option>
            <option value="captured_asc">拍摄时间：最早优先</option>
            <option value="created_desc">识别时间：最新优先</option>
            <option value="registration_asc">注册号：A–Z</option>
          </select>

          {filters.date && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-blue-50 text-[#2563EB] border border-blue-200 rounded-lg whitespace-nowrap shrink-0">
              <span>当日：{filters.date}</span>
              <button
                type="button"
                onClick={() => onUpdateFilters({ date: '' })}
                aria-label={`清除日期筛选 ${filters.date}`}
                className="text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          )}

          {hasActiveFilter && (
            <button
              type="button"
              onClick={onResetFilters}
              className="px-2.5 py-2 text-xs font-medium text-[#2563EB] hover:bg-blue-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              重置筛选
            </button>
          )}
        </div>
      </div>

      {/* Loading Skeleton Grid */}
      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="bg-white border border-[#E4E4E7] rounded-xl overflow-hidden animate-pulse"
            >
              <div className="aspect-[4/3] bg-[#F4F4F5]" />
              <div className="p-4 space-y-2.5">
                <div className="h-5 w-1/2 bg-[#F4F4F5] rounded" />
                <div className="h-3.5 w-4/5 bg-[#F4F4F5] rounded" />
                <div className="h-3 w-3/5 bg-[#F4F4F5] rounded" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State: Zero photos archived yet */}
      {!loading && photos.length === 0 && (
        <div className="bg-white border border-[#E4E4E7] rounded-2xl p-10 sm:p-16 text-center max-w-2xl mx-auto my-8">
          <div className="w-12 h-12 rounded-xl bg-[#F4F4F5] text-[#2563EB] flex items-center justify-center mx-auto">
            <Plane className="w-6 h-6" />
          </div>
          <h2 className="mt-5 font-display text-xl font-semibold text-[#09090B]">
            还没有已归档的航拍照片
          </h2>
          <p className="mt-2 text-sm text-[#52525B] leading-relaxed max-w-md mx-auto">
            直接导入整个航拍文件夹或单/多张 RAW / JPG 原片，自动按连拍优选最清晰帧识别，并结合全球机队库校准机型与机龄。
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onGoImport}
              className="px-5 py-2.5 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              前往批量导入
            </button>
          </div>
        </div>
      )}

      {/* Empty State: Filter yields 0 results */}
      {!loading && photos.length > 0 && filteredPhotos.length === 0 && (
        <div className="bg-white border border-[#E4E4E7] rounded-2xl p-12 text-center">
          <SlidersHorizontal className="w-6 h-6 text-[#A1A1AA] mx-auto" />
          <p className="mt-3 text-sm font-medium text-[#09090B]">
            {filters.scope === 'archived' && archivedPhotos.length === 0 && testPhotos.length > 0
              ? `当前暂无正式归档记录（有 ${testPhotos.length} 条记录已标记为测试）`
              : filters.scope === 'test' && testPhotos.length === 0 && archivedPhotos.length > 0
                ? '当前没有待处理的测试记录'
                : filters.scope === 'review' && reviewPhotos.length === 0
                  ? '太棒了，当前所有航拍照片均无需复核'
                  : filters.scope === 'ready' && readyPhotos.length === 0
                    ? '当前暂无无需复核的照片'
                    : filters.scope === 'unrecognized' && unrecognizedPhotos.length === 0
                      ? '当前没有未识别的航拍照片'
                      : '没有符合当前筛选条件的航拍记录'}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2.5">
            {filters.scope === 'archived' && testPhotos.length > 0 && (
              <button
                type="button"
                onClick={() => onUpdateFilters({ scope: 'test' })}
                className="px-4 py-2 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer"
              >
                查看测试记录 ({testPhotos.length})
              </button>
            )}
            {hasActiveFilter && (
              <button
                type="button"
                onClick={onResetFilters}
                className="px-4 py-2 text-xs font-medium text-[#52525B] bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-lg transition-colors cursor-pointer"
              >
                清除全部筛选条件
              </button>
            )}
          </div>
        </div>
      )}

      {/* Batch Multi-Select Action Bar */}
      {!loading && displayedPhotos.length > 0 && (selectedIds.length > 0 || selectionMode) && (
        <div className="sticky top-16 z-30 bg-white/95 backdrop-blur-sm border border-[#BFDBFE] shadow-sm rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono font-semibold text-[#1D4ED8] tabular-nums">
              已选择 {selectedIds.length} 张
            </span>
            <span className="text-[#71717A] hidden sm:inline">
              提示：点击右上角复选框直接多选，按住 Shift 可连续框选区间
            </span>
            <button
              type="button"
              onClick={handleToggleSelectPage}
              className="px-2.5 py-1 font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-md transition-colors cursor-pointer"
            >
              {allPageSelected
                ? `取消本页 (${displayedPhotos.length})`
                : `全选当前页 (${displayedPhotos.length})`}
            </button>
            {filteredPhotos.length > displayedPhotos.length && (
              <button
                type="button"
                onClick={handleSelectAllFiltered}
                className="px-2.5 py-1 font-medium text-[#52525B] bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-md transition-colors cursor-pointer"
              >
                {allFilteredSelected
                  ? `取消全部筛选 (${filteredPhotos.length})`
                  : `全选当前筛选 (${filteredPhotos.length})`}
              </button>
            )}
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  setConfirmBulkDelete(false);
                }}
                className="px-2 py-1 text-[#71717A] hover:text-[#09090B] cursor-pointer"
              >
                清空已选
              </button>
            )}
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleBulkReverify(selectedIds)}
                className="px-3 py-1.5 font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${bulkBusy ? 'animate-spin' : ''}`} />
                <span>重校机队库</span>
              </button>

              {filters.scope !== 'ready' && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBulkVerifySelected(selectedIds)}
                  className="px-3 py-1.5 font-medium text-[#15803D] bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>确认免复核</span>
                </button>
              )}

              {filters.scope !== 'review' && filters.scope !== 'unrecognized' && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBulkMoveToReviewSelected(selectedIds)}
                  className="px-3 py-1.5 font-medium text-[#B45309] bg-amber-50 border border-amber-200 hover:bg-amber-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>移入待复核 ({selectedIds.length})</span>
                </button>
              )}

              {filters.scope !== 'archived' && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBulkStatus(selectedIds, 'archived')}
                  className="px-3 py-1.5 font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>设为正式归档</span>
                </button>
              )}

              {confirmBulkDelete ? (
                <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                  <span className="text-[#DC2626] font-medium">
                    确认删除选中的 {selectedIds.length} 张照片？
                  </span>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleConfirmBulkDelete(selectedIds)}
                    className="px-2.5 py-0.5 font-medium text-white bg-[#DC2626] hover:bg-red-700 rounded cursor-pointer"
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmBulkDelete(false)}
                    className="px-1.5 py-0.5 text-[#52525B] hover:text-[#09090B] cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setConfirmBulkDelete(true)}
                  className="px-3 py-1.5 font-medium text-white bg-[#DC2626] hover:bg-red-700 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>快速删除已选 ({selectedIds.length})</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Populated Minimalist Bright Gallery Grid */}
      {!loading && displayedPhotos.length > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {displayedPhotos.map((photo, cardIndex) => {
              const regCount = registrationCounts.get(photo.registration) || 1;
              const conflict = getFleetConflictInfo(photo);
              const isSelected = selectedIdSet.has(photo.id);
              const needsReview = doesPhotoNeedReview(photo);
              const rawFlag = isRawFormat(photo.fileFormat);
              const ageLabel =
                photo.aircraftAgeText ||
                computeAircraftAgeLabel(
                  photo.builtDate || photo.firstFlightDate,
                  photo.capturedDate
                );

              return (
                <article
                  key={photo.id}
                  onClick={(e) => {
                    if (selectionMode || e.ctrlKey || e.metaKey || e.shiftKey) {
                      handleToggleSelectCard(photo.id, cardIndex, e.shiftKey);
                      return;
                    }
                    onSelectPhoto(photo);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (selectionMode) {
                        handleToggleSelectCard(photo.id, cardIndex, e.shiftKey);
                      } else {
                        onSelectPhoto(photo);
                      }
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  className={`group bg-white rounded-xl overflow-hidden text-left transition-all duration-150 hover:-translate-y-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${
                    isSelected
                      ? 'border-2 border-[#2563EB] ring-2 ring-[#2563EB]/20'
                      : conflict.hasConflict
                        ? 'border border-red-300 hover:border-red-400'
                        : 'border border-[#E4E4E7] hover:border-[#D4D4D8]'
                  }`}
                >
                  <div className="aspect-[4/3] bg-[#F4F4F5] overflow-hidden relative">
                    {photo.thumbnailDataUrl ? (
                      <img
                        src={photo.thumbnailDataUrl}
                        alt={`${photo.registration} ${photo.aircraftModel}`}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-[#A1A1AA] gap-2">
                        <Plane className="w-7 h-7" />
                        <span className="text-xs font-mono">{photo.registration}</span>
                      </div>
                    )}
                    <div className="absolute top-2.5 left-2.5 flex flex-wrap gap-1.5 pointer-events-none">
                      {photo.recordStatus !== 'archived' && (
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-[#FEF3C7]/95 text-[#B45309] border border-[#F59E0B]/40 shadow-xs">
                          测试
                        </span>
                      )}
                      {photo.isSmallSubject ? (
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-[#F4F4F5]/95 text-[#3F3F46] border border-[#D4D4D8] shadow-xs">
                          小目标(≤10%)
                        </span>
                      ) : photo.unreadableRegistration ? (
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-[#F4F4F5]/95 text-[#52525B] border border-[#D4D4D8] shadow-xs">
                          不可读 · 免识别
                        </span>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      aria-label={isSelected ? `取消选中 ${photo.fileName}` : `选中 ${photo.fileName}`}
                      aria-pressed={isSelected}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleSelectCard(photo.id, cardIndex, e.shiftKey);
                      }}
                      className={`absolute top-2.5 right-2.5 w-6 h-6 rounded-md flex items-center justify-center border transition-all cursor-pointer shadow-xs ${
                        isSelected
                          ? 'bg-[#2563EB] border-[#2563EB] text-white opacity-100'
                          : selectionMode || filters.scope === 'unrecognized' || selectedIds.length > 0
                            ? 'bg-white/90 border-[#D4D4D8] text-transparent hover:border-[#2563EB] opacity-100'
                            : 'bg-white/85 border-[#D4D4D8] text-transparent hover:border-[#2563EB] opacity-75 group-hover:opacity-100'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                    </button>
                  </div>

                  <div className="p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3
                        className={`font-mono text-base font-semibold tracking-tight truncate tabular-nums ${
                          conflict.hasConflict ? 'text-[#DC2626]' : 'text-[#09090B]'
                        }`}
                      >
                        {photo.registration}
                      </h3>
                      <span className="font-mono text-xs text-[#71717A] whitespace-nowrap shrink-0">
                        {photo.icaoTypeCode || photo.fileFormat}
                      </span>
                    </div>

                    <p className="mt-1 text-sm font-medium text-[#27272A] truncate">
                      {photo.aircraftModel}
                    </p>

                    <div className="mt-2 flex items-center gap-1.5 text-xs text-[#71717A] truncate">
                      <span className="truncate">{photo.airline}</span>
                      {photo.livery && photo.livery !== '标准涂装' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{photo.livery}</span>
                        </>
                      )}
                      {ageLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums shrink-0">机龄 {ageLabel}</span>
                        </>
                      )}
                      {photo.burstCount && photo.burstCount > 1 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums shrink-0 text-[#52525B]">
                            含 {photo.burstCount} 张连拍
                          </span>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onRevealPath) {
                          onRevealPath(photo);
                        }
                      }}
                      title={`点击跳转原文件：${photo.localFilePath || photo.sourceRelativePath || photo.fileName}`}
                      className="mt-2 w-full flex items-center gap-1.5 text-[11px] font-mono text-[#2563EB] hover:text-[#1D4ED8] hover:underline truncate text-left cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {photo.localFilePath || photo.sourceRelativePath || photo.fileName}
                      </span>
                    </button>

                    <div className="mt-2.5 pt-2.5 border-t border-[#F4F4F5] flex items-center justify-between gap-2 text-xs text-[#71717A]">
                      <span className="font-mono tabular-nums truncate">
                        {photo.capturedDate} {photo.capturedAt.slice(11, 16)}
                      </span>

                      <span className="flex items-center gap-1.5 shrink-0 font-mono">
                        {conflict.hasConflict ? (
                          <span className="font-sans font-semibold text-[#DC2626]">
                            {conflict.label}
                          </span>
                        ) : photo.isSmallSubject ? (
                          <span className="font-sans font-medium text-[#52525B]">小目标 · 免识别</span>
                        ) : photo.unreadableRegistration ? (
                          <span className="font-sans font-medium text-[#52525B]">不可读 · 免识别</span>
                        ) : photo.recordStatus !== 'archived' ? (
                          <span className="font-sans font-medium text-[#D97706]">测试</span>
                        ) : needsReview ? (
                          <span className="font-sans font-medium text-[#D97706]">待复核</span>
                        ) : regCount > 1 && photo.registration !== '未识别' ? (
                          <span className="font-sans text-[#2563EB]">拍过 {regCount} 次</span>
                        ) : (
                          <span>{rawFlag ? photo.fileFormat : 'JPG'}</span>
                        )}
                      </span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {filteredPhotos.length > visibleLimit && (
            <div className="text-center pt-4">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + GALLERY_PAGE_SIZE)}
                className="px-5 py-2.5 text-sm font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
              >
                加载更多航拍记录（已显示 {displayedPhotos.length} / {filteredPhotos.length}）
              </button>
            </div>
          )}
        </>
      )}

      {mobileModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
          onClick={() => !mobilePublishing && setMobileModalOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white border border-[#E4E4E7] rounded-2xl p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-[#09090B] flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-[#2563EB]" />
                  <span>发布手机只读图库（Firebase Hosting）</span>
                </h3>
                <p className="text-xs text-[#71717A] mt-1">
                  AES-256 端到端口令加密 · 异地 4G/5G 随时浏览 · 电脑关机也能看
                </p>
              </div>
              <button
                type="button"
                disabled={mobilePublishing}
                onClick={() => setMobileModalOpen(false)}
                className="p-1 text-[#71717A] hover:text-[#09090B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {mobilePublishedInfo && (
              <div className="text-[11px] text-[#52525B] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg px-3 py-2">
                {mobilePublishedInfo}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#27272A]">Firebase Project ID（全球唯一）</span>
                  <button
                    type="button"
                    disabled={mobilePublishing || mobileSavingProjectId}
                    onClick={generateUniqueProjectId}
                    className="text-[11px] font-medium text-[#2563EB] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    随机生成防撞车 ID
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={mobileProjectId}
                    onChange={(e) => setMobileProjectId(e.target.value.toLowerCase())}
                    placeholder="例如 tailog-7k3m9x2p（6-30位小写字母/数字/-）"
                    className="flex-1 min-w-0 px-3 py-2 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                  {mobileAvailableProjects.some(
                    (p) => p.projectId === mobileProjectId.trim().toLowerCase()
                  ) &&
                    mobileProjectId.trim().toLowerCase() !== savedMobileProjectId && (
                      <button
                        type="button"
                        disabled={mobilePublishing || mobileSavingProjectId}
                        onClick={() => void handleSaveMobileProjectId(false, false)}
                        className="px-3 py-2 text-xs font-medium text-[#09090B] bg-[#F4F4F5] hover:bg-[#E4E4E7] disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        切换
                      </button>
                    )}
                </div>
                {mobileAvailableProjects.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-[11px] text-[#71717A]">账号已有项目：</span>
                    {mobileAvailableProjects.map((p) => (
                      <button
                        key={p.projectId}
                        type="button"
                        disabled={mobilePublishing || mobileSavingProjectId}
                        onClick={() => setMobileProjectId(p.projectId)}
                        className={`px-2 py-0.5 rounded font-mono text-[11px] border transition-colors cursor-pointer ${
                          mobileProjectId.trim().toLowerCase() === p.projectId
                            ? 'bg-blue-50 text-[#1D4ED8] border-blue-200 font-medium'
                            : 'bg-[#FAFAFA] text-[#52525B] border-[#E4E4E7] hover:bg-[#F4F4F5]'
                        }`}
                      >
                        {p.projectId}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#27272A]">手机访问口令（至少 4 位）</span>
                  <button
                    type="button"
                    onClick={() => setMobileShowPasscode((v) => !v)}
                    className="text-[11px] text-[#2563EB] hover:underline cursor-pointer"
                  >
                    {mobileShowPasscode ? '隐藏口令' : '显示明文防输错'}
                  </button>
                </div>
                <input
                  type={mobileShowPasscode ? 'text' : 'password'}
                  value={mobilePasscode}
                  onChange={(e) => setMobilePasscode(e.target.value)}
                  placeholder={mobileHasPasscode ? '输入新口令可单独修改，留空保持不变' : '设置手机解锁口令'}
                  className="w-full px-3 py-2 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </label>
            </div>

            {mobileStatusMsg && (
              <div
                className={`text-xs rounded-lg px-3 py-2.5 leading-relaxed ${
                  mobileStatusMsg.tone === 'error'
                    ? 'bg-red-50 text-[#DC2626] border border-red-200/80'
                    : mobileStatusMsg.tone === 'success'
                      ? 'bg-green-50 text-[#15803D] border border-green-200/80'
                      : 'bg-blue-50 text-[#1D4ED8] border border-blue-200/80'
                }`}
              >
                {mobileStatusMsg.text}
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              {(() => {
                const candidate = mobileProjectId.trim().toLowerCase();
                if (!candidate || candidate === savedMobileProjectId) return null;
                const isExisting = mobileAvailableProjects.some((p) => p.projectId === candidate);
                return (
                  <button
                    type="button"
                    disabled={mobilePublishing || mobileSavingProjectId}
                    onClick={() => void handleSaveMobileProjectId(true, !isExisting)}
                    className="w-full py-2.5 px-4 text-xs font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 border border-blue-200 disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                  >
                    {mobileSavingProjectId
                      ? '正在云端创建并部署，请稍候...'
                      : isExisting
                        ? `切换并部署至已有项目 (${candidate})`
                        : `自动创建新项目并部署上线 (${candidate})`}
                  </button>
                );
              })()}

              <button
                type="button"
                disabled={mobilePublishing || mobileSavingProjectId || pendingMobileUploadPhotos.length === 0}
                onClick={() => void handlePublishMobileGallery(false)}
                className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-[#09090B] hover:bg-[#27272A] disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
              >
                {mobilePublishing
                  ? '处理中...'
                  : pendingMobileUploadPhotos.length === 0
                    ? `全部 ${mobileCandidatePhotos.length} 张已同步（无新增，防重复上传）`
                    : `增量发布新增照片到 Firebase（新增 ${pendingMobileUploadPhotos.length} 张 · 跳过 ${mobileUploadedIds.size} 张）`}
              </button>

              <button
                type="button"
                disabled={mobilePublishing || mobilePasscode.trim().length < 4 || mobileUploadedIds.size === 0}
                onClick={() => void handleChangeMobilePasscodeOnly()}
                className="w-full py-2 px-4 text-xs font-semibold text-[#2563EB] bg-blue-50 hover:bg-blue-100 border border-blue-200/80 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
              >
                仅更改访问口令（免重传图片 · 秒级生效）
              </button>

              {onApplyMobileEdits && (
                <button
                  type="button"
                  disabled={mobilePublishing || mobileUploadedIds.size === 0}
                  onClick={() => void handlePullMobileEdits(false)}
                  className="w-full py-2 px-4 text-xs font-semibold text-[#15803D] bg-green-50 hover:bg-green-100 border border-green-200/80 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
                >
                  立即拉取手机修改 · 机队库校核并回传手机
                </button>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={mobilePublishing || pendingMobileUploadPhotos.length === 0}
                  onClick={() => void handlePublishMobileGallery(true)}
                  className="flex-1 py-2 px-3 text-xs font-medium text-[#3F3F46] bg-[#F4F4F5] hover:bg-[#E4E4E7] disabled:opacity-45 rounded-lg cursor-pointer"
                >
                  仅本地增量打包
                </button>
                <a
                  href="/mobile-preview/"
                  target="_blank"
                  rel="noreferrer"
                  className="py-2 px-3 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap"
                >
                  打开本机预览
                </a>
              </div>
            </div>

            {mobileLiveUrl && (
              <div className="pt-2 border-t border-[#F4F4F5] flex items-center justify-between gap-2 text-xs">
                <a
                  href={mobileLiveUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-[#2563EB] hover:underline truncate"
                >
                  {mobileLiveUrl}
                </a>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(mobileLiveUrl);
                    setMobileStatusMsg({ tone: 'success', text: '已复制手机图库固定网址！' });
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-md shrink-0 cursor-pointer"
                >
                  复制链接
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Auto-Audit Archived Photos Modal */}
      {auditModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => !auditRunning && setAuditModalOpen(false)}
        >
          <div
            className="bg-white border border-[#E4E4E7] rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-[#047857] flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#09090B]">
                    已归档照片自动审核（零 API 费用）
                  </h3>
                  <p className="text-xs text-[#71717A]">
                    基于本地 63 万+ 全球民航机队库毫秒级批量核验，自动揪出误读与机族冲突
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={auditRunning}
                onClick={() => setAuditModalOpen(false)}
                aria-label="关闭弹窗"
                className="p-1 text-[#71717A] hover:text-[#09090B] rounded-lg cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 bg-[#FAFAFA] border border-[#E4E4E7] rounded-xl p-3.5 text-xs text-[#27272A]">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={auditSkipVerified}
                  disabled={auditRunning}
                  onChange={(e) => setAuditSkipVerified(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[#047857] rounded cursor-pointer"
                />
                <span>跳过已人工核验的记录（保护您手工校对过的结果）</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={auditAutoFix}
                  disabled={auditRunning}
                  onChange={(e) => setAuditAutoFix(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[#047857] rounded cursor-pointer"
                />
                <span>命中全球机队库且无冲突时，自动补全缺失的机型 / 航司 / ICAO</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={auditFlagSuspicious}
                  disabled={auditRunning}
                  onChange={(e) => setAuditFlagSuspicious(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[#047857] rounded cursor-pointer"
                />
                <span>将疑似错误（查无此号 / 机族严重冲突 / 未识别）自动标为「待复核」</span>
              </label>
            </div>

            {auditRunning && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-[#52525B]">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#047857]" />
                    <span>正在对照 63 万+ 全球民航机队库批量审核...</span>
                  </span>
                  <span className="font-mono tabular-nums">
                    {auditProgress.done} / {auditProgress.total}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[#F4F4F5] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#047857] transition-all duration-200"
                    style={{
                      width: `${
                        auditProgress.total > 0
                          ? Math.round((auditProgress.done / auditProgress.total) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {auditReport && (
              <div
                className={`rounded-xl border p-4 space-y-3 text-xs ${
                  auditReport.error
                    ? 'bg-red-50 border-red-200 text-[#B91C1C]'
                    : 'bg-white border-[#E4E4E7] text-[#27272A]'
                }`}
              >
                {auditReport.error ? (
                  <p>{auditReport.error}</p>
                ) : (
                  <>
                    <div className="flex items-center justify-between font-medium text-[#09090B]">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-[#16A34A]" />
                        <span>自动审核完成（共检 {auditReport.totalChecked} 条）</span>
                      </span>
                      {auditReport.skippedVerified > 0 && (
                        <span className="text-[#71717A] font-normal">
                          已跳过 {auditReport.skippedVerified} 条人工核验
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg bg-emerald-50/70 border border-emerald-200/70 py-2 px-1">
                        <p className="font-mono text-lg font-semibold text-[#15803D] tabular-nums">
                          {auditReport.passedCount}
                        </p>
                        <p className="text-[11px] text-[#52525B]">校验通过</p>
                      </div>
                      <div className="rounded-lg bg-blue-50/70 border border-blue-200/70 py-2 px-1">
                        <p className="font-mono text-lg font-semibold text-[#1D4ED8] tabular-nums">
                          {auditReport.autoFixedCount}
                        </p>
                        <p className="text-[11px] text-[#52525B]">自动补全校准</p>
                      </div>
                      <div className="rounded-lg bg-amber-50/80 border border-amber-200/80 py-2 px-1">
                        <p className="font-mono text-lg font-semibold text-[#B45309] tabular-nums">
                          {auditReport.flaggedCount}
                        </p>
                        <p className="text-[11px] text-[#52525B]">标为待复核</p>
                      </div>
                    </div>
                    {auditReport.flaggedCount > 0 && (
                      <div className="flex items-start gap-2 text-[11px] text-[#92400E] bg-amber-50/60 rounded-lg px-3 py-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#D97706]" />
                        <span>
                          异常明细：机队库查无此号 {auditReport.notFoundCount} 条 · 机族严重冲突{' '}
                          {auditReport.conflictCount} 条 · 未识别 {auditReport.unidentifiedCount} 条
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              {auditReport && !auditReport.error && auditReport.flaggedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setAuditModalOpen(false);
                    onUpdateFilters({ scope: 'review' });
                  }}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#D97706] hover:bg-[#B45309] rounded-lg transition-colors cursor-pointer"
                >
                  查看待复核照片 ({auditReport.flaggedCount})
                </button>
              )}
              <button
                type="button"
                disabled={auditRunning}
                onClick={() => void handleRunAutoAudit()}
                className="px-4 py-2 text-xs font-medium text-white bg-[#047857] hover:bg-[#065F46] disabled:opacity-50 rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5"
              >
                {auditRunning ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>审核中...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{auditReport ? '重新审核' : '开始自动审核'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
