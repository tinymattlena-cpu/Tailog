import { useMemo, useState } from 'react';
import { Calendar, Plane } from 'lucide-react';
import type { AircraftPhoto } from '../types/aviation';

interface TimelineViewProps {
  photos: AircraftPhoto[];
  onSelectPhoto: (photo: AircraftPhoto) => void;
  onGoImport: () => void;
}

interface DayGroup {
  date: string;
  items: AircraftPhoto[];
  uniqueRegistrations: string[];
  airlines: string[];
}

export function TimelineView({ photos, onSelectPhoto, onGoImport }: TimelineViewProps) {
  const [visibleDays, setVisibleDays] = useState(10);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [includeTests, setIncludeTests] = useState(false);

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

  const displayedGroups = groups.slice(0, visibleDays);

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-8 space-y-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B]">
            EXIF 拍摄日期时间轴
          </h1>
          <p className="mt-1.5 text-sm text-[#71717A]">
            共跨 <span className="font-mono tabular-nums text-[#09090B]">{groups.length}</span> 个拍摄日 ·{' '}
            {includeTests ? '当前已包含测试记录' : '仅展示正式归档记录'}
          </p>
        </div>

        {testCount > 0 && (
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] px-3 py-2 rounded-lg cursor-pointer self-start sm:self-auto">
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

      <div className="space-y-10">
        {displayedGroups.map((group) => {
          const isExpanded = Boolean(expandedDays[group.date]);
          const shownItems = isExpanded ? group.items : group.items.slice(0, 24);

          return (
            <section key={group.date} className="space-y-4">
              {/* Day Header */}
              <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-[#E4E4E7] pb-3">
                <div className="flex items-baseline gap-3">
                  <h2 className="font-mono text-xl font-semibold text-[#09090B] tabular-nums">
                    {group.date}
                  </h2>
                  <span className="text-xs text-[#71717A] font-mono tabular-nums">
                    {group.items.length} 张 · {group.uniqueRegistrations.length} 架注册号
                  </span>
                </div>

                {group.airlines.length > 0 && (
                  <p className="text-xs text-[#71717A] truncate max-w-xl">
                    {group.airlines.slice(0, 4).join(' · ')}
                    {group.airlines.length > 4 ? ` 等 ${group.airlines.length} 家航司` : ''}
                  </p>
                )}
              </div>

              {/* Chronological cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {shownItems.map((photo) => {
                  const timeStr = photo.capturedAt.slice(11, 19) || '--:--:--';
                  const exifBrief = [photo.focalLength, photo.aperture, photo.shutterSpeed, photo.iso]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <button
                      key={photo.id}
                      type="button"
                      onClick={() => onSelectPhoto(photo)}
                      className="group flex items-center gap-4 p-3 bg-white border border-[#E4E4E7] hover:border-[#D4D4D8] rounded-xl text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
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

                        <p className="mt-0.5 text-sm text-[#27272A] truncate">{photo.aircraftModel}</p>
                        <p className="mt-0.5 text-xs text-[#71717A] truncate">
                          {photo.airline}
                          {photo.livery && photo.livery !== '标准涂装' ? ` · ${photo.livery}` : ''}
                        </p>

                        <p className="mt-2 font-mono text-[11px] text-[#71717A] truncate tabular-nums">
                          {exifBrief || `${photo.fileFormat} · ${photo.fileName}`}
                        </p>
                      </div>
                    </button>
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

      {groups.length > visibleDays && (
        <div className="text-center pt-2">
          <button
            type="button"
            onClick={() => setVisibleDays((prev) => prev + 10)}
            className="px-5 py-2.5 text-sm font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
          >
            加载更多历史拍摄日（已显示 {displayedGroups.length} / {groups.length} 天）
          </button>
        </div>
      )}
    </div>
  );
}
