import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Check, CheckSquare, Loader2, Plane, Trash2, X } from 'lucide-react';
import type { AircraftPhoto } from '../types/aviation';

interface TimelineViewProps {
  photos: AircraftPhoto[];
  onSelectPhoto: (photo: AircraftPhoto) => void;
  onGoImport: () => void;
  onBulkDeletePhotos: (photoIds: string[]) => Promise<void>;
}

interface DayGroup {
  date: string;
  items: AircraftPhoto[];
  uniqueRegistrations: string[];
  airlines: string[];
}

export function TimelineView({
  photos,
  onSelectPhoto,
  onGoImport,
  onBulkDeletePhotos,
}: TimelineViewProps) {
  const [visibleDays, setVisibleDays] = useState(10);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [selectedDate, setSelectedDate] = useState('');
  const [includeTests, setIncludeTests] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const lastClickedIndexRef = useRef<number | null>(null);

  const testCount = useMemo(
    () => photos.filter((p) => p.recordStatus !== 'archived').length,
    [photos]
  );

  const scopedPhotos = useMemo(
    () => (includeTests ? photos : photos.filter((p) => p.recordStatus === 'archived')),
    [photos, includeTests]
  );

  const groups = useMemo<DayGroup[]>(() => {
    const map = new Map<string, AircraftPhoto[]>();
    for (const p of scopedPhotos) {
      const key = p.capturedDate || '未知日期';
      const arr = map.get(key) || [];
      arr.push(p);
      map.set(key, arr);
    }

    return Array.from(map.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, list]) => {
        const sorted = [...list].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
        const regs = Array.from(
          new Set(sorted.map((i) => i.registration).filter((r) => r && r !== '未识别'))
        );
        const airlines = Array.from(
          new Set(sorted.map((i) => i.airline).filter((a) => a && a !== '未知航司'))
        );
        return { date, items: sorted, uniqueRegistrations: regs, airlines };
      });
  }, [scopedPhotos]);

  useEffect(() => {
    const scopedSet = new Set(scopedPhotos.map((p) => p.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => scopedSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [scopedPhotos]);

  const filteredGroups = useMemo(() => {
    if (!selectedDate) return groups;
    return groups.filter((g) => g.date === selectedDate);
  }, [groups, selectedDate]);

  const nearestAvailableDate = useMemo(() => {
    if (!selectedDate || filteredGroups.length > 0) return null;
    const validDates = groups
      .map((g) => g.date)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (validDates.length === 0) return groups[0]?.date ?? null;
    const targetMs = Date.parse(`${selectedDate}T00:00:00Z`);
    if (Number.isNaN(targetMs)) return validDates[0];
    let best = validDates[0];
    let bestDiff = Math.abs(Date.parse(`${best}T00:00:00Z`) - targetMs);
    for (let i = 1; i < validDates.length; i += 1) {
      const diff = Math.abs(Date.parse(`${validDates[i]}T00:00:00Z`) - targetMs);
      if (diff < bestDiff) {
        best = validDates[i];
        bestDiff = diff;
      }
    }
    return best;
  }, [groups, selectedDate, filteredGroups.length]);

  const displayedGroups = useMemo(
    () => (selectedDate ? filteredGroups : filteredGroups.slice(0, visibleDays)),
    [filteredGroups, selectedDate, visibleDays]
  );

  const visibleOrderedIds = useMemo(() => {
    const ids: string[] = [];
    for (const group of displayedGroups) {
      const isExpanded = Boolean(expandedDays[group.date]) || Boolean(selectedDate);
      const shown = isExpanded ? group.items : group.items.slice(0, 24);
      for (const item of shown) {
        ids.push(item.id);
      }
    }
    return ids;
  }, [displayedGroups, expandedDays, selectedDate]);

  const visibleIndexById = useMemo(() => {
    const map = new Map<string, number>();
    visibleOrderedIds.forEach((id, idx) => map.set(id, idx));
    return map;
  }, [visibleOrderedIds]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const isSelecting = selectionMode || selectedIds.length > 0;

  const handleToggleSelectPhoto = (photoId: string, shiftKey: boolean) => {
    setConfirmBulkDelete(false);
    const currentIndex = visibleIndexById.get(photoId) ?? null;
    setSelectedIds((prev) => {
      const nextSet = new Set(prev);
      if (
        shiftKey &&
        currentIndex !== null &&
        lastClickedIndexRef.current !== null &&
        visibleOrderedIds.length > 0
      ) {
        const start = Math.max(0, Math.min(lastClickedIndexRef.current, currentIndex));
        const end = Math.min(
          visibleOrderedIds.length - 1,
          Math.max(lastClickedIndexRef.current, currentIndex)
        );
        const shouldSelect = !nextSet.has(photoId);
        for (let i = start; i <= end; i += 1) {
          const targetId = visibleOrderedIds[i];
          if (shouldSelect) nextSet.add(targetId);
          else nextSet.delete(targetId);
        }
      } else if (nextSet.has(photoId)) {
        nextSet.delete(photoId);
      } else {
        nextSet.add(photoId);
      }
      return Array.from(nextSet);
    });
    if (currentIndex !== null) {
      lastClickedIndexRef.current = currentIndex;
    }
  };

  const handleToggleDaySelection = (group: DayGroup) => {
    setConfirmBulkDelete(false);
    const dayIds = group.items.map((item) => item.id);
    const allSelected = dayIds.length > 0 && dayIds.every((id) => selectedIdSet.has(id));
    setSelectedIds((prev) => {
      const nextSet = new Set(prev);
      if (allSelected) {
        for (const id of dayIds) nextSet.delete(id);
      } else {
        for (const id of dayIds) nextSet.add(id);
      }
      return Array.from(nextSet);
    });
  };

  const handleClearSelection = () => {
    setSelectedIds([]);
    setConfirmBulkDelete(false);
    lastClickedIndexRef.current = null;
  };

  const handleToggleSelectionMode = () => {
    setConfirmBulkDelete(false);
    setSelectionMode((prev) => {
      if (prev) {
        setSelectedIds([]);
        lastClickedIndexRef.current = null;
      }
      return !prev;
    });
  };

  const handleConfirmBulkDelete = async () => {
    if (selectedIds.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onBulkDeletePhotos(selectedIds);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
      lastClickedIndexRef.current = null;
    } finally {
      setBulkBusy(false);
    }
  };

  if (scopedPhotos.length === 0) {
    return (
      <div className="max-w-[1200px] mx-auto px-4 sm:px-8 py-12">
        <div className="bg-white border border-[#E4E4E7] rounded-2xl p-12 text-center max-w-xl mx-auto">
          <Calendar className="w-6 h-6 text-[#A1A1AA] mx-auto" />
          <h2 className="mt-4 font-display text-lg font-semibold text-[#09090B]">
            {testCount > 0 ? '当前暂无正式归档的时间轴记录' : '暂无拍摄日期时间轴'}
          </h2>
          <p className="mt-2 text-sm text-[#52525B]">
            {testCount > 0
              ? `目前有 ${testCount} 条记录已标记为测试（未归档），不会混入正式时间轴。`
              : '导入照片后，系统将自动读取相机 EXIF 原始拍摄时间，按外拍日期归档整理。'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            {testCount > 0 && (
              <button
                type="button"
                onClick={() => setIncludeTests(true)}
                className="px-4 py-2 text-sm font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer"
              >
                临时包含测试记录 ({testCount})
              </button>
            )}
            <button
              type="button"
              onClick={onGoImport}
              className="px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer"
            >
              导入照片
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-8 space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B]">
            EXIF 拍摄日期时间轴
          </h1>
          <p className="mt-1.5 text-sm text-[#71717A]">
            {selectedDate ? (
              <>
                已筛选日期 <span className="font-mono tabular-nums text-[#09090B]">{selectedDate}</span> ·{' '}
                {filteredGroups[0]
                  ? `共 ${filteredGroups[0].items.length} 张照片 · ${filteredGroups[0].uniqueRegistrations.length} 架注册号`
                  : '当日暂无记录'}
              </>
            ) : (
              <>
                共跨 <span className="font-mono tabular-nums text-[#09090B]">{groups.length}</span> 个拍摄日 ·{' '}
                {includeTests ? '当前已包含测试记录' : '仅展示正式归档记录'}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
          {/* Date Picker Controls */}
          <div className="flex flex-wrap items-center gap-1.5 bg-white border border-[#E4E4E7] rounded-lg px-2 py-1">
            <Calendar className="w-3.5 h-3.5 text-[#71717A] shrink-0 ml-0.5" />
            <select
              aria-label="选择拍摄日期"
              value={groups.some((g) => g.date === selectedDate) ? selectedDate : ''}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                lastClickedIndexRef.current = null;
              }}
              className="text-xs font-medium text-[#09090B] bg-transparent pr-1 py-1 focus:outline-none cursor-pointer font-mono tabular-nums max-w-[210px]"
            >
              <option value="">全部拍摄日 ({groups.length} 天)</option>
              {groups.map((g) => (
                <option key={g.date} value={g.date}>
                  {g.date} ({g.items.length} 张 · {g.uniqueRegistrations.length} 架)
                </option>
              ))}
            </select>
            <span className="h-3.5 w-px bg-[#E4E4E7]" aria-hidden="true" />
            <input
              type="date"
              aria-label="按日历选择日期"
              value={/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) ? selectedDate : ''}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                lastClickedIndexRef.current = null;
              }}
              className="text-xs font-mono tabular-nums text-[#52525B] bg-transparent py-0.5 focus:outline-none cursor-pointer"
            />
            {selectedDate && (
              <button
                type="button"
                onClick={() => {
                  setSelectedDate('');
                  lastClickedIndexRef.current = null;
                }}
                aria-label="清除日期筛选"
                title="查看全部日期"
                className="p-0.5 text-[#71717A] hover:text-[#09090B] hover:bg-[#F4F4F5] rounded transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleSelectionMode}
            className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              isSelecting
                ? 'text-[#2563EB] bg-blue-50 border-blue-200'
                : 'text-[#52525B] bg-white border-[#E4E4E7] hover:bg-[#F4F4F5] hover:text-[#09090B]'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>{isSelecting ? '退出多选模式' : '多选删除'}</span>
          </button>

          {testCount > 0 && (
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] px-3 py-2 rounded-lg cursor-pointer">
              <input
                type="checkbox"
                checked={includeTests}
                onChange={(e) => setIncludeTests(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#2563EB] rounded cursor-pointer"
              />
              <span>包含测试记录 ({testCount})</span>
            </label>
          )}
        </div>
      </div>

      {/* Multi-select sticky action bar */}
      {isSelecting && (
        <div className="sticky top-16 z-30 bg-white/95 backdrop-blur-sm border border-blue-200 shadow-sm rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5 text-[#09090B]">
            <span className="font-medium">
              已选 <span className="font-mono tabular-nums text-[#2563EB]">{selectedIds.length}</span> 张照片
            </span>
            <span className="text-[#71717A] hidden sm:inline">
              （点击卡片或左上角复选框多选，支持 Shift 连选与按日全选）
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.length > 0 && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={handleClearSelection}
                className="px-3 py-1.5 font-medium text-[#52525B] bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                清空已选
              </button>
            )}

            {selectedIds.length > 0 &&
              (confirmBulkDelete ? (
                <div className="inline-flex items-center gap-2 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                  <span className="text-[#DC2626] font-medium">
                    确认删除这 {selectedIds.length} 条记录？
                  </span>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleConfirmBulkDelete()}
                    className="px-2.5 py-1 font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-md transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    {bulkBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Trash2 className="w-3 h-3" />
                    )}
                    <span>确认删除</span>
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => setConfirmBulkDelete(false)}
                    className="px-2 py-1 font-medium text-[#52525B] hover:text-[#09090B] cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setConfirmBulkDelete(true)}
                  className="px-3 py-1.5 font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除已选 ({selectedIds.length})</span>
                </button>
              ))}

            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleToggleSelectionMode}
              aria-label="退出多选模式"
              className="p-1.5 text-[#71717A] hover:text-[#09090B] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {selectedDate && displayedGroups.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-2xl p-10 text-center max-w-xl mx-auto">
          <Calendar className="w-6 h-6 text-[#A1A1AA] mx-auto" />
          <h2 className="mt-3 font-display text-base font-semibold text-[#09090B]">
            <span className="font-mono tabular-nums">{selectedDate}</span> 暂无拍摄记录
          </h2>
          <p className="mt-1.5 text-xs text-[#71717A]">
            当天没有归档的航拍照片，你可以切换其他日期或返回查看全部时间轴。
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {nearestAvailableDate && (
              <button
                type="button"
                onClick={() => setSelectedDate(nearestAvailableDate)}
                className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer font-mono tabular-nums"
              >
                跳转至最近拍摄日 ({nearestAvailableDate})
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedDate('')}
              className="px-4 py-2 text-xs font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
            >
              查看全部拍摄日
            </button>
          </div>
        </div>
      ) : (
      <div className="space-y-10">
        {displayedGroups.map((group) => {
          const isExpanded = Boolean(expandedDays[group.date]) || Boolean(selectedDate);
          const shownItems = isExpanded ? group.items : group.items.slice(0, 24);
          const allDaySelected =
            group.items.length > 0 && group.items.every((item) => selectedIdSet.has(item.id));
          const daySelectedCount = group.items.reduce(
            (acc, item) => acc + (selectedIdSet.has(item.id) ? 1 : 0),
            0
          );

          return (
            <section key={group.date} className="space-y-4">
              {/* Day Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E4E4E7] pb-3">
                <div className="flex flex-wrap items-baseline gap-3">
                  <h2 className="font-mono text-xl font-semibold text-[#09090B] tabular-nums">
                    {group.date}
                  </h2>
                  <span className="text-xs text-[#71717A] font-mono tabular-nums">
                    {group.items.length} 张 · {group.uniqueRegistrations.length} 架注册号
                    {daySelectedCount > 0 ? ` · 已选 ${daySelectedCount} 张` : ''}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {group.airlines.length > 0 && (
                    <p className="text-xs text-[#71717A] truncate max-w-xl">
                      {group.airlines.slice(0, 4).join(' · ')}
                      {group.airlines.length > 4 ? ` 等 ${group.airlines.length} 家航司` : ''}
                    </p>
                  )}

                  {isSelecting && (
                    <button
                      type="button"
                      onClick={() => handleToggleDaySelection(group)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer font-mono tabular-nums ${
                        allDaySelected
                          ? 'text-[#2563EB] bg-blue-50 border-blue-200 hover:bg-blue-100'
                          : 'text-[#52525B] bg-white border-[#E4E4E7] hover:bg-[#F4F4F5] hover:text-[#09090B]'
                      }`}
                    >
                      {allDaySelected
                        ? `取消全选当日 (${group.items.length})`
                        : `全选当日 (${group.items.length})`}
                    </button>
                  )}
                </div>
              </div>

              {/* Chronological cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {shownItems.map((photo) => {
                  const timeStr = photo.capturedAt.slice(11, 19) || '--:--:--';
                  const exifBrief = [photo.focalLength, photo.aperture, photo.shutterSpeed, photo.iso]
                    .filter(Boolean)
                    .join(' · ');
                  const isSelected = selectedIdSet.has(photo.id);

                  return (
                    <div key={photo.id} className="relative group">
                      <button
                        type="button"
                        onClick={(e) => {
                          if (isSelecting || e.shiftKey) {
                            handleToggleSelectPhoto(photo.id, e.shiftKey);
                          } else {
                            onSelectPhoto(photo);
                          }
                        }}
                        className={`w-full flex items-center gap-4 p-3 bg-white border rounded-xl text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${
                          isSelected
                            ? 'border-[#2563EB] ring-2 ring-[#2563EB]/20 bg-blue-50/30'
                            : 'border-[#E4E4E7] hover:border-[#D4D4D8]'
                        }`}
                      >
                        <div className="w-28 h-21 rounded-lg bg-[#F4F4F5] overflow-hidden shrink-0">
                          {photo.thumbnailDataUrl ? (
                            <img
                              src={photo.thumbnailDataUrl}
                              alt={photo.registration}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-[#A1A1AA]">
                              <Plane className="w-5 h-5" />
                            </div>
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-mono text-sm font-semibold text-[#09090B] truncate tabular-nums">
                              {photo.registration}
                            </span>
                            <span className="font-mono text-xs text-[#71717A] tabular-nums shrink-0">
                              {timeStr}
                            </span>
                          </div>

                          <p className="mt-0.5 text-sm text-[#27272A] truncate">
                            {photo.aircraftModel}
                          </p>
                          <p className="mt-0.5 text-xs text-[#71717A] truncate">
                            {photo.airline}
                            {photo.livery && photo.livery !== '标准涂装' ? ` · ${photo.livery}` : ''}
                          </p>

                          <p className="mt-2 font-mono text-[11px] text-[#71717A] truncate tabular-nums">
                            {exifBrief || `${photo.fileFormat} · ${photo.fileName}`}
                          </p>
                        </div>
                      </button>

                      {/* Corner selection checkbox */}
                      <button
                        type="button"
                        aria-label={isSelected ? `取消选中 ${photo.registration}` : `选中 ${photo.registration}`}
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleSelectPhoto(photo.id, e.shiftKey);
                        }}
                        className={`absolute top-2 left-2 w-6 h-6 rounded-md border flex items-center justify-center transition-all cursor-pointer shadow-xs ${
                          isSelected
                            ? 'bg-[#2563EB] border-[#2563EB] text-white opacity-100'
                            : isSelecting
                              ? 'bg-white/95 border-[#D4D4D8] text-transparent hover:border-[#2563EB] opacity-100'
                              : 'bg-white/90 border-[#D4D4D8] text-transparent hover:border-[#2563EB] opacity-0 group-hover:opacity-100 focus:opacity-100'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                      </button>
                    </div>
                  );
                })}
              </div>

              {group.items.length > 24 && !isExpanded && (
                <button
                  type="button"
                  onClick={() => setExpandedDays((prev) => ({ ...prev, [group.date]: true }))}
                  className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
                >
                  展开当日全部 {group.items.length} 张照片
                </button>
              )}
            </section>
          );
        })}
      </div>
      )}

      {!selectedDate && filteredGroups.length > visibleDays && (
        <div className="text-center pt-2">
          <button
            type="button"
            onClick={() => setVisibleDays((prev) => prev + 10)}
            className="px-5 py-2.5 text-sm font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
          >
            加载更多历史拍摄日（已显示 {displayedGroups.length} / {filteredGroups.length} 天）
          </button>
        </div>
      )}
    </div>
  );
}
