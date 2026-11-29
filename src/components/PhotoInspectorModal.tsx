import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderOpen,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getCachedHdPreview } from '../lib/localStore';
import {
  buildStandardFileName,
  computeAircraftAgeLabel,
  FIELD_LIMITS,
  getFleetConflictInfo,
  type AircraftPhoto,
  type RecordStatus,
} from '../types/aviation';
import type { EditablePhotoMetadata } from '../lib/firebase';

interface PhotoInspectorModalProps {
  photo: AircraftPhoto;
  sameRegCount: number;
  sameDateCount?: number;
  hasPrev: boolean;
  hasNext: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSaveEdit: (photoId: string, updates: EditablePhotoMetadata) => Promise<void>;
  onToggleRecordStatus: (photoId: string, nextStatus: RecordStatus) => Promise<void>;
  onReRecognize: (photo: AircraftPhoto, imageDataUrl: string) => Promise<void>;
  onDelete: (photoId: string) => Promise<void>;
  onFilterByRegistration: (registration: string) => void;
  onFilterByDate?: (date: string) => void;
  onRevealPath?: (photo: AircraftPhoto) => Promise<void> | void;
  onCopyPath?: (photo: AircraftPhoto) => Promise<boolean> | void;
  onRefreshExif?: (photo: AircraftPhoto) => Promise<void>;
}

function formatFileSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function PhotoInspectorModal({
  photo,
  sameRegCount,
  sameDateCount = 1,
  hasPrev,
  hasNext,
  onClose,
  onPrev,
  onNext,
  onSaveEdit,
  onToggleRecordStatus,
  onReRecognize,
  onDelete,
  onFilterByRegistration,
  onFilterByDate,
  onRevealPath,
  onCopyPath,
  onRefreshExif,
}: PhotoInspectorModalProps) {
  const [hdPreview, setHdPreview] = useState<string | null>(null);
  const [zoom, setZoom] = useState<1 | 2 | 3>(1);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [lookingUpReg, setLookingUpReg] = useState(false);
  const [reRecognizing, setReRecognizing] = useState(false);
  const [refreshingExif, setRefreshingExif] = useState(false);
  const [revealingPath, setRevealingPath] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copiedName, setCopiedName] = useState(false);
  const [copiedSourcePath, setCopiedSourcePath] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lookupInfo, setLookupInfo] = useState<string | null>(null);

  const [form, setForm] = useState<EditablePhotoMetadata>({
    registration: photo.registration,
    aircraftModel: photo.aircraftModel,
    aircraftFamily: photo.aircraftFamily,
    icaoTypeCode: photo.icaoTypeCode,
    manufacturer: photo.manufacturer,
    airline: photo.airline,
    livery: photo.livery,
    airportTag: photo.airportTag,
    verified: photo.verified,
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

  useEffect(() => {
    setForm({
      registration: photo.registration,
      aircraftModel: photo.aircraftModel,
      aircraftFamily: photo.aircraftFamily,
      icaoTypeCode: photo.icaoTypeCode,
      manufacturer: photo.manufacturer,
      airline: photo.airline,
      livery: photo.livery,
      airportTag: photo.airportTag,
      verified: photo.verified,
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
    setEditing(false);
    setConfirmDelete(false);
    setZoom(1);
    setActionError(null);

    let cancelled = false;
    setHdPreview(null);
    void getCachedHdPreview(photo.id).then((cached) => {
      if (!cancelled && cached) setHdPreview(cached);
    });
    return () => {
      cancelled = true;
    };
  }, [photo]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (editing) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && hasPrev) onPrev();
      if (e.key === 'ArrowRight' && hasNext) onNext();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [editing, hasPrev, hasNext, onClose, onPrev, onNext]);

  const activeImageSrc = hdPreview || photo.thumbnailDataUrl;
  const recommendedName = buildStandardFileName(photo);

  const handleSave = async () => {
    setSaving(true);
    setActionError(null);
    try {
      const normalizedDate = form.capturedAt.slice(0, 10) || form.capturedDate;
      await onSaveEdit(photo.id, {
        ...form,
        registration: form.registration.trim().toUpperCase() || '未识别',
        icaoTypeCode: form.icaoTypeCode.trim().toUpperCase(),
        capturedDate: normalizedDate,
        verified: true,
      });
      setEditing(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  const handleLookupRegistry = async () => {
    const reg = form.registration.trim().toUpperCase();
    if (!reg || reg === '未识别') {
      setActionError('请先输入有效的飞机注册号（如 B-209M、JA873A）。');
      return;
    }
    setLookingUpReg(true);
    setActionError(null);
    setLookupInfo(null);
    try {
      const refDate = (form.capturedAt || photo.capturedDate || '').slice(0, 10);
      const res = await fetch(
        `/api/lookup-reg?reg=${encodeURIComponent(reg)}&capturedDate=${encodeURIComponent(refDate)}`
      );
      const data = (await res.json()) as {
        found?: boolean;
        aircraftModel?: string;
        aircraftFamily?: string;
        icaoTypeCode?: string;
        manufacturer?: string;
        airline?: string;
        livery?: string;
        liverySource?: string;
        liveryPeriod?: string;
        builtDate?: string;
        firstFlightDate?: string;
        aircraftAgeText?: string;
        msn?: string;
        lineNumber?: string;
        icaoHex?: string;
        engines?: string;
        operatorIcao?: string;
        sources?: string[];
        conflictDetected?: boolean;
        conflictDetail?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '查询失败');
      if (data.conflictDetected && !data.found) {
        setActionError(
          data.conflictDetail || '该注册号与拍摄日期或机型存在冲突，已拦截自动覆写，请人工核对。'
        );
        return;
      }
      if (!data.found && !data.livery) {
        setLookupInfo('未在本地库 / P网 / ADSBdb 中找到该注册号记录');
        return;
      }
      setForm((prev) => ({
        ...prev,
        registration: reg,
        aircraftModel: data.aircraftModel || prev.aircraftModel,
        aircraftFamily: data.aircraftFamily || prev.aircraftFamily,
        icaoTypeCode: data.icaoTypeCode || prev.icaoTypeCode,
        manufacturer: data.manufacturer || prev.manufacturer,
        airline: data.airline || prev.airline,
        livery: data.livery || prev.livery,
        builtDate: data.builtDate || prev.builtDate,
        firstFlightDate: data.firstFlightDate || prev.firstFlightDate,
        aircraftAgeText: data.aircraftAgeText || prev.aircraftAgeText,
        msn: data.msn || prev.msn,
        lineNumber: data.lineNumber || prev.lineNumber,
        icaoHex: data.icaoHex || prev.icaoHex,
        engines: data.engines || prev.engines,
        operatorIcao: data.operatorIcao || prev.operatorIcao,
      }));
      const extras = [
        data.aircraftAgeText ? `机龄 ${data.aircraftAgeText}` : '',
        data.livery ? `历史涂装「${data.livery}」` : '',
      ].filter(Boolean);
      const sourceText =
        data.sources && data.sources.length > 0 ? data.sources.join(' + ') : '本地历史涂装库';
      setLookupInfo(
        `已从 ${sourceText} 补全${extras.length > 0 ? ` · ${extras.join(' · ')}` : '机型与详档'}`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '机队档案查询失败');
    } finally {
      setLookingUpReg(false);
    }
  };

  const handleReRecognizeClick = async () => {
    if (!activeImageSrc) return;
    setReRecognizing(true);
    setActionError(null);
    try {
      await onReRecognize(photo, activeImageSrc);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '重新识别失败。');
    } finally {
      setReRecognizing(false);
    }
  };

  const handleToggleStatusClick = async () => {
    setTogglingStatus(true);
    setActionError(null);
    try {
      const next: RecordStatus = photo.recordStatus === 'archived' ? 'test' : 'archived';
      await onToggleRecordStatus(photo.id, next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '更新状态失败，请重试。');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleDeleteClick = async () => {
    setDeleting(true);
    setActionError(null);
    try {
      await onDelete(photo.id);
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '删除失败，请重试。');
      setDeleting(false);
    }
  };

  const handleCopyFilename = async () => {
    try {
      await navigator.clipboard.writeText(recommendedName);
      setCopiedName(true);
      setTimeout(() => setCopiedName(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const fleetConflict = getFleetConflictInfo(photo);
  const confidenceLabel = photo.verified
    ? { text: '已人工核验', color: 'text-[#16A34A]' }
    : fleetConflict.hasConflict
      ? { text: fleetConflict.label, color: 'text-[#DC2626]' }
      : photo.confidence === 'high'
        ? { text: '高置信度识别', color: 'text-[#16A34A]' }
        : photo.confidence === 'medium'
          ? { text: '中等置信度', color: 'text-[#D97706]' }
          : { text: '低置信度 · 建议核对', color: 'text-[#D97706]' };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`${photo.registration} 照片详情`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-[#E4E4E7] rounded-2xl w-full max-w-[1320px] h-[92vh] sm:h-[86vh] overflow-hidden flex flex-col lg:flex-row shadow-2xl">
        {/* Left: Unobstructed Photography Lightbox Viewport */}
        <div className="relative flex-1 bg-[#F4F4F5] flex flex-col min-h-[260px] lg:min-h-0 overflow-hidden">
          <div className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8">
            {activeImageSrc ? (
              <img
                src={activeImageSrc}
                alt={`${photo.registration} ${photo.aircraftModel}`}
                referrerPolicy="no-referrer"
                onClick={() => setZoom((z) => (z === 1 ? 2 : z === 2 ? 3 : 1))}
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: 'center center',
                }}
                className="max-w-full max-h-full object-contain rounded-lg transition-transform duration-200 cursor-zoom-in select-none"
              />
            ) : (
              <p className="text-sm text-[#71717A]">暂无预览图</p>
            )}
          </div>

          {/* Bottom Lightbox Controls */}
          <div className="px-4 py-3 bg-white/90 backdrop-blur-sm border-t border-[#E4E4E7] flex items-center justify-between gap-3 text-xs text-[#52525B]">
            <div className="flex items-center gap-2 truncate">
              <span className="font-mono text-[#09090B] truncate">{photo.fileName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono shrink-0">{photo.fileFormat}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums shrink-0">
                {formatFileSize(photo.fileSizeBytes)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setZoom((z) => (z === 1 ? 2 : z === 2 ? 3 : 1))}
                className="px-2.5 py-1.5 rounded-md border border-[#E4E4E7] bg-white hover:bg-[#F4F4F5] text-[#09090B] flex items-center gap-1 cursor-pointer"
                title="缩放查看注册号细节"
              >
                {zoom > 1 ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
                <span className="font-mono tabular-nums">{zoom}x</span>
              </button>

              <button
                type="button"
                disabled={!hasPrev}
                onClick={onPrev}
                aria-label="上一张"
                className="p-1.5 rounded-md border border-[#E4E4E7] bg-white hover:bg-[#F4F4F5] disabled:opacity-40 text-[#09090B] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={onNext}
                aria-label="下一张"
                className="p-1.5 rounded-md border border-[#E4E4E7] bg-white hover:bg-[#F4F4F5] disabled:opacity-40 text-[#09090B] cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Right: Structured Aviation & EXIF Inspector */}
        <aside className="w-full lg:w-[420px] xl:w-[450px] border-t lg:border-t-0 lg:border-l border-[#E4E4E7] flex flex-col bg-white overflow-hidden">
          {/* Inspector Header */}
          <div className="px-6 py-4 border-b border-[#E4E4E7] flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <div className="flex items-baseline gap-2.5">
                <h2 className="font-mono text-xl font-semibold text-[#09090B] tracking-tight truncate tabular-nums">
                  {photo.registration}
                </h2>
                {photo.icaoTypeCode && (
                  <span className="font-mono text-xs text-[#71717A]">{photo.icaoTypeCode}</span>
                )}
              </div>
              <p className="text-xs mt-0.5 flex flex-wrap items-center gap-2">
                <span
                  className={`font-medium ${
                    photo.recordStatus === 'archived' ? 'text-[#16A34A]' : 'text-[#D97706]'
                  }`}
                >
                  {photo.isSmallSubject
                    ? '小目标(≤10%) · 免识别'
                    : photo.unreadableRegistration
                      ? `不可读 · 免识别`
                      : photo.recordStatus === 'archived'
                        ? '正式归档'
                        : '测试（已入归档）'}
                </span>
                <span className="text-[#D4D4D8]">·</span>
                <span className={`font-medium ${confidenceLabel.color}`}>{confidenceLabel.text}</span>
                {photo.capturedDate && onFilterByDate && (
                  <>
                    <span className="text-[#D4D4D8]">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        onFilterByDate(photo.capturedDate);
                        onClose();
                      }}
                      title={`点击查看 ${photo.capturedDate} 当日全部拍摄照片`}
                      className="inline-flex items-center gap-1 font-mono text-[#2563EB] hover:text-[#1D4ED8] hover:underline cursor-pointer tabular-nums"
                    >
                      <Calendar className="w-3 h-3 shrink-0" />
                      <span>{photo.capturedDate}</span>
                      <span className="font-sans text-[11px]">
                        ({sameDateCount > 1 ? `当日 ${sameDateCount} 张` : '查看当日'})
                      </span>
                    </button>
                  </>
                )}
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭灯箱"
              className="p-2 rounded-lg text-[#52525B] hover:text-[#09090B] hover:bg-[#F4F4F5] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
            {fleetConflict.hasConflict && (
              <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626] space-y-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{fleetConflict.label}（已拒绝机队库错配，保留视觉机型）</span>
                </div>
                <p className="leading-relaxed text-[#B91C1C]">{fleetConflict.detail}</p>
              </div>
            )}

            {actionError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                {actionError}
              </div>
            )}

            {/* Aviation Identity Section */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#71717A]">航空识别档案</h3>
                {!editing ? (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] flex items-center gap-1 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>编辑校对</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="text-xs font-medium text-[#71717A] hover:text-[#09090B] cursor-pointer"
                  >
                    取消编辑
                  </button>
                )}
              </div>

              {editing ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="text-xs text-[#71717A]">飞机注册号</span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.registration}
                        value={form.registration}
                        onChange={(e) => setForm({ ...form, registration: e.target.value })}
                        className="mt-1 w-full px-3 py-1.5 text-sm font-mono bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#71717A]">ICAO 机型码</span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.icaoTypeCode}
                        value={form.icaoTypeCode}
                        onChange={(e) => setForm({ ...form, icaoTypeCode: e.target.value })}
                        placeholder="如 B77W / A359"
                        className="mt-1 w-full px-3 py-1.5 text-sm font-mono bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={lookingUpReg}
                      onClick={handleLookupRegistry}
                      className="px-3 py-1.5 text-xs font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {lookingUpReg ? '正在查询机队档案...' : '按注册号查本地库 / P网补全机型与机龄'}
                    </button>
                    {lookupInfo && (
                      <span className="text-[11px] text-[#16A34A] truncate">{lookupInfo}</span>
                    )}
                  </div>

                  <label className="block">
                    <span className="text-xs text-[#71717A]">具体机型</span>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.aircraftModel}
                      value={form.aircraftModel}
                      onChange={(e) => setForm({ ...form, aircraftModel: e.target.value })}
                      className="mt-1 w-full px-3 py-1.5 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="text-xs text-[#71717A]">机族归类</span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.aircraftFamily}
                        value={form.aircraftFamily}
                        onChange={(e) => setForm({ ...form, aircraftFamily: e.target.value })}
                        className="mt-1 w-full px-3 py-1.5 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#71717A]">制造商</span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.manufacturer}
                        value={form.manufacturer}
                        onChange={(e) => setForm({ ...form, manufacturer: e.target.value })}
                        className="mt-1 w-full px-3 py-1.5 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </label>
                  </div>

                  <label className="block">
                    <span className="text-xs text-[#71717A]">航空公司</span>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.airline}
                      value={form.airline}
                      onChange={(e) => setForm({ ...form, airline: e.target.value })}
                      className="mt-1 w-full px-3 py-1.5 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                    />
                  </label>

                  <label className="block">
                    <span className="text-xs text-[#71717A]">机身涂装</span>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.livery}
                      value={form.livery}
                      onChange={(e) => setForm({ ...form, livery: e.target.value })}
                      className="mt-1 w-full px-3 py-1.5 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                    />
                    <span className="mt-1 block text-[11px] text-[#71717A]">
                      保存后将自动按拍摄日期沉淀至本地历史涂装库，并在机队统计页即时同步。
                    </span>
                  </label>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="text-xs text-[#71717A]">拍摄机场 / 机位备注</span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.airportTag}
                        value={form.airportTag}
                        onChange={(e) => setForm({ ...form, airportTag: e.target.value })}
                        placeholder="如 ZBAA 36R"
                        className="mt-1 w-full px-3 py-1.5 text-sm bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#71717A]">拍摄时间 (ISO)</span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.capturedAt}
                        value={form.capturedAt}
                        onChange={(e) => setForm({ ...form, capturedAt: e.target.value })}
                        className="mt-1 w-full px-3 py-1.5 text-xs font-mono bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSave}
                    className="w-full py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    {saving ? '保存中...' : '保存并标记为已核验'}
                  </button>
                </div>
              ) : (
                <dl className="divide-y divide-[#F4F4F5] text-sm">
                  <div className="py-2 flex justify-between gap-4">
                    <dt className="text-[#71717A] shrink-0">具体机型</dt>
                    <dd className="text-[#09090B] font-medium text-right">{photo.aircraftModel}</dd>
                  </div>
                  <div className="py-2 flex justify-between gap-4">
                    <dt className="text-[#71717A] shrink-0">制造商 / 机族</dt>
                    <dd className="text-[#09090B] text-right">
                      {photo.manufacturer} · {photo.aircraftFamily}
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-4">
                    <dt className="text-[#71717A] shrink-0">航空公司</dt>
                    <dd className="text-[#09090B] text-right">{photo.airline}</dd>
                  </div>
                  {photo.livery && photo.livery !== '标准涂装' && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">官方涂装</dt>
                      <dd className="text-[#09090B] text-right">{photo.livery}</dd>
                    </div>
                  )}
                  {(() => {
                    const ageAtCapture =
                      computeAircraftAgeLabel(
                        photo.builtDate || photo.firstFlightDate,
                        photo.capturedDate
                      ) ||
                      photo.aircraftAgeText ||
                      '';
                    const ageNow = computeAircraftAgeLabel(
                      photo.builtDate || photo.firstFlightDate
                    );
                    if (!ageAtCapture && !ageNow) return null;
                    return (
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-[#71717A] shrink-0">机龄</dt>
                        <dd className="text-[#09090B] font-mono tabular-nums text-right">
                          {ageAtCapture || ageNow}
                          {ageAtCapture && ageNow && ageNow !== ageAtCapture
                            ? `（当前 ${ageNow}）`
                            : ''}
                        </dd>
                      </div>
                    );
                  })()}
                  {(photo.builtDate || photo.firstFlightDate) && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">出厂 / 首飞</dt>
                      <dd className="text-[#09090B] font-mono tabular-nums text-right">
                        {[photo.builtDate, photo.firstFlightDate]
                          .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
                          .join(' · ')}
                      </dd>
                    </div>
                  )}
                  {(photo.msn || photo.lineNumber) && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">出厂序列号</dt>
                      <dd className="text-[#09090B] font-mono tabular-nums text-right">
                        {[
                          photo.msn ? `MSN ${photo.msn}` : '',
                          photo.lineNumber ? `LN ${photo.lineNumber}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </dd>
                    </div>
                  )}
                  {photo.engines && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">发动机</dt>
                      <dd className="text-[#09090B] text-right">{photo.engines}</dd>
                    </div>
                  )}
                  {photo.icaoHex && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">Mode-S (ICAO24)</dt>
                      <dd className="text-[#09090B] font-mono uppercase tabular-nums text-right">
                        {photo.icaoHex}
                      </dd>
                    </div>
                  )}
                  {photo.airportTag && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">机场 / 机位</dt>
                      <dd className="text-[#09090B] text-right">{photo.airportTag}</dd>
                    </div>
                  )}
                  {sameRegCount > 1 && photo.registration !== '未识别' && (
                    <div className="py-2 flex justify-between gap-4">
                      <dt className="text-[#71717A] shrink-0">历史拍机记录</dt>
                      <dd className="text-right">
                        <button
                          type="button"
                          onClick={() => {
                            onFilterByRegistration(photo.registration);
                            onClose();
                          }}
                          className="text-[#2563EB] hover:underline font-medium cursor-pointer"
                        >
                          已拍 {sameRegCount} 次 · 查看全部
                        </button>
                      </dd>
                    </div>
                  )}
                </dl>
              )}

              {photo.recognitionNotes && !editing && (
                <p className="text-xs text-[#52525B] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg p-3 leading-relaxed">
                  判读依据：{photo.recognitionNotes}
                </p>
              )}
            </section>

            {/* Burst Consolidation Manifest (when multiple consecutive shots collapsed into sharpest frame) */}
            {((photo.burstCount && photo.burstCount > 1) ||
              (photo.burstFileNames && photo.burstFileNames.length > 1)) && (
              <section className="pt-2 border-t border-[#E4E4E7]">
                <details className="group">
                  <summary className="text-xs font-semibold text-[#09090B] cursor-pointer select-none flex items-center justify-between gap-2 py-1">
                    <span>
                      同组连拍原片清单（共{' '}
                      <span className="font-mono tabular-nums">
                        {photo.burstCount || photo.burstFileNames?.length || 1}
                      </span>{' '}
                      张 · 已优选最清晰帧归档）
                    </span>
                    <span className="text-[#2563EB] font-normal shrink-0 group-open:hidden">
                      展开
                    </span>
                    <span className="text-[#71717A] font-normal shrink-0 hidden group-open:inline">
                      收起
                    </span>
                  </summary>
                  <ul className="mt-2 max-h-44 overflow-y-auto divide-y divide-[#F4F4F5] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg px-3 py-1 text-[11px] font-mono text-[#52525B]">
                    {(photo.burstFileNames && photo.burstFileNames.length > 0
                      ? photo.burstFileNames
                      : [photo.sourceRelativePath || photo.fileName]
                    ).map((entry, idx) => {
                      const isCover =
                        entry === photo.sourceRelativePath || entry === photo.fileName;
                      return (
                        <li
                          key={`${entry}_${idx}`}
                          className="py-1.5 flex items-center justify-between gap-2"
                        >
                          <span className="truncate" title={entry}>
                            {entry}
                          </span>
                          {isCover && (
                            <span className="font-sans text-[11px] font-medium text-[#16A34A] shrink-0">
                              已选最清晰帧
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              </section>
            )}

            {/* Camera EXIF Section */}
            <section className="space-y-3 pt-2 border-t border-[#E4E4E7]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#71717A]">拍摄时间与相机 EXIF</h3>
                {onRefreshExif &&
                  (photo.localFilePath || photo.sourceRelativePath || photo.fileName) &&
                  (!photo.cameraModel || !photo.lensModel || !photo.focalLength) && (
                    <button
                      type="button"
                      disabled={refreshingExif}
                      onClick={() => {
                        setRefreshingExif(true);
                        setActionError(null);
                        void onRefreshExif(photo)
                          .catch((err) => {
                            setActionError(
                              err instanceof Error ? err.message : '读取原片 EXIF 失败'
                            );
                          })
                          .finally(() => {
                            setRefreshingExif(false);
                          });
                      }}
                      className="text-[11px] font-medium text-[#2563EB] hover:text-[#1D4ED8] inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      title="直接从硬盘原始照片文件头/内嵌预览重新提取相机型号、镜头与曝光 EXIF"
                    >
                      {refreshingExif ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      <span>{refreshingExif ? '读取中...' : '重读原片 EXIF'}</span>
                    </button>
                  )}
              </div>
              <dl className="divide-y divide-[#F4F4F5] text-xs">
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-[#71717A] shrink-0">拍摄时间</dt>
                  <dd className="font-mono text-[#09090B] tabular-nums text-right flex flex-wrap items-center justify-end gap-1.5">
                    {photo.capturedDate && onFilterByDate ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onFilterByDate(photo.capturedDate);
                            onClose();
                          }}
                          title={`点击查看 ${photo.capturedDate} 当日全部拍摄照片`}
                          className="text-[#2563EB] hover:text-[#1D4ED8] hover:underline font-medium cursor-pointer"
                        >
                          {photo.capturedDate}
                        </button>
                        {photo.capturedAt.length > 10 && (
                          <span className="text-[#52525B]">
                            {photo.capturedAt.slice(11)}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onFilterByDate(photo.capturedDate);
                            onClose();
                          }}
                          className="font-sans text-[11px] text-[#2563EB] bg-blue-50 hover:bg-blue-100 px-1.5 py-0.5 rounded cursor-pointer"
                        >
                          当日全部 ({sameDateCount})
                        </button>
                      </>
                    ) : (
                      photo.capturedAt.replace('T', ' ')
                    )}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-[#71717A]">相机机身</dt>
                  <dd className="text-[#09090B] text-right">
                    {photo.cameraModel || photo.cameraMake || '未记录'}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-[#71717A]">镜头型号</dt>
                  <dd className="text-[#09090B] text-right truncate max-w-[240px]">
                    {photo.lensModel || '未记录'}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-[#71717A]">曝光参数</dt>
                  <dd className="font-mono text-[#09090B] tabular-nums text-right">
                    {[photo.focalLength, photo.aperture, photo.shutterSpeed, photo.iso]
                      .filter(Boolean)
                      .join(' · ') || '未记录'}
                  </dd>
                </div>
                {(photo.localFilePath || photo.sourceRelativePath || photo.fileName) && (
                  <div className="py-2 flex justify-between gap-4">
                    <dt className="text-[#71717A] shrink-0">原始路径</dt>
                    <dd className="min-w-0 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={revealingPath}
                        onClick={() => {
                          if (!onRevealPath) return;
                          setRevealingPath(true);
                          void Promise.resolve(onRevealPath(photo)).finally(() => {
                            setRevealingPath(false);
                          });
                        }}
                        className="inline-flex items-center gap-1.5 font-mono text-[#2563EB] hover:text-[#1D4ED8] hover:underline truncate max-w-[215px] cursor-pointer disabled:opacity-60"
                        title={`点击在资源管理器跳转原文件并复制路径：${photo.localFilePath || photo.sourceRelativePath || photo.fileName}`}
                      >
                        {revealingPath ? (
                          <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">
                          {photo.localFilePath || photo.sourceRelativePath || photo.fileName}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const target =
                            photo.localFilePath || photo.sourceRelativePath || photo.fileName;
                          if (!target) return;
                          let ok = false;
                          if (onCopyPath) {
                            ok = Boolean(await onCopyPath(photo));
                          } else {
                            try {
                              await navigator.clipboard.writeText(target);
                              ok = true;
                            } catch {
                              ok = false;
                            }
                          }
                          if (ok) {
                            setCopiedSourcePath(true);
                            setTimeout(() => setCopiedSourcePath(false), 1800);
                          }
                        }}
                        title="复制原始路径到剪贴板"
                        className="text-[#71717A] hover:text-[#2563EB] shrink-0 cursor-pointer"
                      >
                        {copiedSourcePath ? (
                          <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </dd>
                  </div>
                )}
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-[#71717A] shrink-0">标准命名</dt>
                  <dd className="flex items-center gap-1.5 min-w-0">
                    <span className="font-mono text-[#09090B] truncate">{recommendedName}</span>
                    <button
                      type="button"
                      onClick={handleCopyFilename}
                      title="复制标准归档文件名"
                      className="text-[#71717A] hover:text-[#2563EB] shrink-0 cursor-pointer"
                    >
                      {copiedName ? (
                        <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          {/* Inspector Footer Actions */}
          <div className="px-6 py-3.5 border-t border-[#E4E4E7] bg-[#FAFAFA] flex items-center justify-between gap-2 shrink-0 flex-wrap">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={reRecognizing}
                onClick={handleReRecognizeClick}
                className="px-3 py-1.5 text-xs font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {reRecognizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{reRecognizing ? '识别中...' : '重新识别'}</span>
              </button>

              <button
                type="button"
                disabled={togglingStatus}
                onClick={() => void handleToggleStatusClick()}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  photo.recordStatus === 'archived'
                    ? 'text-[#D97706] bg-amber-50 hover:bg-amber-100'
                    : 'text-[#2563EB] bg-blue-50 hover:bg-blue-100'
                }`}
              >
                {togglingStatus
                  ? '更新中...'
                  : photo.recordStatus === 'archived'
                    ? '移回测试'
                    : '转为正式归档'}
              </button>

              {fleetConflict.hasConflict && (
                <button
                  type="button"
                  onClick={() =>
                    void onSaveEdit(photo.id, {
                      registration: photo.registration,
                      aircraftModel: photo.aircraftModel,
                      aircraftFamily: photo.aircraftFamily,
                      icaoTypeCode: photo.icaoTypeCode,
                      manufacturer: photo.manufacturer,
                      airline: photo.airline,
                      livery: photo.livery,
                      airportTag: photo.airportTag,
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
                    })
                  }
                  className="px-3 py-1.5 text-xs font-medium text-[#16A34A] bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  确认机号无误（忽略库冲突）
                </button>
              )}
            </div>

            {confirmDelete ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2.5 py-1.5 text-xs text-[#52525B] hover:text-[#09090B] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDeleteClick}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#DC2626] hover:bg-red-700 disabled:opacity-50 rounded-lg cursor-pointer"
                >
                  {deleting ? '删除中...' : '确认删除'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="px-3 py-1.5 text-xs font-medium text-[#71717A] hover:text-[#DC2626] flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除记录</span>
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
