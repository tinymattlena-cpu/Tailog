import { useMemo, useState } from 'react';
import { Plane, Search, X } from 'lucide-react';
import {
  computeAircraftAgeLabel,
  normalizeAircraftFamily,
  type AircraftPhoto,
} from '../types/aviation';

interface StatsViewProps {
  photos: AircraftPhoto[];
  onSelectPhoto: (photo: AircraftPhoto) => void;
  onGoImport: () => void;
}

interface RankRow {
  label: string;
  count: number;
}

interface UniqueFleetAircraft {
  registration: string;
  aircraftModel: string;
  aircraftFamily: string;
  icaoTypeCode: string;
  manufacturer: string;
  airline: string;
  livery: string;
  seenLiveries: string[];
  builtDate?: string;
  firstFlightDate?: string;
  ageYears: number | null;
  ageLabel: string;
  msn?: string;
  engines?: string;
  verified: boolean;
  photoCount: number;
  latestCapturedDate: string;
  latestCapturedAt: string;
  representativePhoto: AircraftPhoto;
}

type RosterSort = 'latest' | 'registration' | 'age_asc' | 'age_desc' | 'shots_desc';

function parseAgeYears(builtOrFirstFlight?: string): number | null {
  const raw = (builtOrFirstFlight || '').trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/);
  if (!match) return null;
  const year = Number(match[1]);
  if (!Number.isFinite(year) || year < 1930 || year > 2100) return null;
  const hasMonth = Boolean(match[2]);
  const month = hasMonth ? Math.max(1, Math.min(12, Number(match[2]))) : 7;
  const day = match[3] ? Math.max(1, Math.min(31, Number(match[3]))) : 1;
  const builtMs = Date.UTC(year, month - 1, day);
  const diffYears = (Date.now() - builtMs) / (365.2425 * 24 * 3600 * 1000);
  if (diffYears < -0.5) return null;
  return Math.max(0, diffYears);
}

function topFleetCounts(values: string[], limit = 8): RankRow[] {
  const map = new Map<string, number>();
  for (const raw of values) {
    const key = raw.trim();
    if (!key || key === '未知' || key === '未分类' || key === '未知航司' || key === '未知机型') {
      continue;
    }
    map.set(key, (map.get(key) || 0) + 1);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([label, count]) => ({ label, count }));
}

function buildAgeDistribution(fleet: UniqueFleetAircraft[]): RankRow[] {
  const buckets: Array<{ label: string; count: number }> = [
    { label: '0–3 年（新机）', count: 0 },
    { label: '3–8 年', count: 0 },
    { label: '8–15 年', count: 0 },
    { label: '15–25 年', count: 0 },
    { label: '25 年以上', count: 0 },
  ];
  let unknownCount = 0;

  for (const ac of fleet) {
    if (ac.ageYears === null) {
      unknownCount++;
    } else if (ac.ageYears < 3) {
      buckets[0].count++;
    } else if (ac.ageYears < 8) {
      buckets[1].count++;
    } else if (ac.ageYears < 15) {
      buckets[2].count++;
    } else if (ac.ageYears < 25) {
      buckets[3].count++;
    } else {
      buckets[4].count++;
    }
  }

  const nonZero = buckets.filter((b) => b.count > 0);
  if (unknownCount > 0) {
    nonZero.push({ label: '未匹配出厂年份', count: unknownCount });
  }
  return nonZero;
}

function RankedFleetBreakdown({
  title,
  rows,
  total,
}: {
  title: string;
  rows: RankRow[];
  total: number;
}) {
  const max = rows.reduce((m, r) => Math.max(m, r.count), 1);
  return (
    <div className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-semibold text-[#09090B]">{title}</h2>
        <span className="text-xs text-[#71717A] font-mono tabular-nums">按唯一注册号</span>
      </div>
      {rows.length === 0 ? (
        <p className="mt-5 text-sm text-[#71717A]">暂无统计数据</p>
      ) : (
        <div className="mt-5 space-y-3.5">
          {rows.map((row) => {
            const pct = Math.round((row.count / max) * 100);
            const share = total > 0 ? ((row.count / total) * 100).toFixed(0) : '0';
            return (
              <div key={row.label}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-[#27272A] truncate" title={row.label}>
                    {row.label}
                  </span>
                  <span className="font-mono text-xs text-[#71717A] tabular-nums shrink-0">
                    {row.count} 架 ({share}%)
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full bg-[#F4F4F5] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Picks the canonical aircraft profile when the same registration appears across multiple photos.
 * Priority: manually verified (verified === true) > most recently edited (updatedAtMs) > latest capture time.
 * This ensures any manual edit in the Gallery/Inspector immediately updates Fleet Stats.
 */
function pickCanonicalPhoto(records: AircraftPhoto[]): AircraftPhoto {
  return [...records].sort((a, b) => {
    const vDiff = Number(Boolean(b.verified)) - Number(Boolean(a.verified));
    if (vDiff !== 0) return vDiff;
    const updDiff = (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
    if (updDiff !== 0) return updDiff;
    return (b.capturedAt || '').localeCompare(a.capturedAt || '');
  })[0];
}

export function StatsView({ photos, onSelectPhoto, onGoImport }: StatsViewProps) {
  const [includeTests, setIncludeTests] = useState(false);
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterAirline, setRosterAirline] = useState('all');
  const [rosterFamily, setRosterFamily] = useState('all');
  const [rosterSort, setRosterSort] = useState<RosterSort>('latest');

  const testCount = useMemo(
    () => photos.filter((p) => p.recordStatus !== 'archived').length,
    [photos]
  );

  const scopedPhotos = useMemo(
    () => (includeTests ? photos : photos.filter((p) => p.recordStatus === 'archived')),
    [photos, includeTests]
  );

  // Deduplicate strictly by normalized registration (1 registration = 1 aircraft in the fleet)
  const { uniqueFleet, unidentifiedCount } = useMemo(() => {
    const groups = new Map<string, AircraftPhoto[]>();
    let unknown = 0;

    for (const p of scopedPhotos) {
      const reg = (p.registration || '').trim().toUpperCase();
      if (!reg || reg === '未识别' || reg === 'UNKNOWN') {
        unknown++;
        continue;
      }
      const list = groups.get(reg) || [];
      list.push(p);
      groups.set(reg, list);
    }

    const fleet: UniqueFleetAircraft[] = [];
    for (const [reg, records] of groups.entries()) {
      const canonical = pickCanonicalPhoto(records);
      const latestByDate = [...records].sort((a, b) =>
        (b.capturedAt || '').localeCompare(a.capturedAt || '')
      )[0];

      // Merge any rich fields present on sibling records if canonical is missing them
      const builtDate = canonical.builtDate || records.find((r) => r.builtDate)?.builtDate;
      const firstFlightDate =
        canonical.firstFlightDate || records.find((r) => r.firstFlightDate)?.firstFlightDate;
      const msn = canonical.msn || records.find((r) => r.msn)?.msn;
      const engines = canonical.engines || records.find((r) => r.engines)?.engines;

      const seenLiveries = Array.from(
        new Set(
          records
            .map((r) => (r.livery || '').trim())
            .filter((l) => Boolean(l) && l !== '未知涂装' && l !== '标准涂装')
        )
      );

      const ageYears = parseAgeYears(builtDate || firstFlightDate);
      const ageLabel =
        computeAircraftAgeLabel(builtDate || firstFlightDate) ||
        canonical.aircraftAgeText ||
        '';

      fleet.push({
        registration: reg,
        aircraftModel: canonical.aircraftModel || '未知机型',
        aircraftFamily: normalizeAircraftFamily(
          canonical.aircraftFamily,
          canonical.aircraftModel,
          canonical.icaoTypeCode,
          canonical.manufacturer
        ),
        icaoTypeCode: canonical.icaoTypeCode || '',
        manufacturer: canonical.manufacturer || '未知',
        airline: canonical.airline || '未知航司',
        livery: seenLiveries[0] || '',
        seenLiveries,
        builtDate,
        firstFlightDate,
        ageYears,
        ageLabel,
        msn,
        engines,
        verified: Boolean(canonical.verified),
        photoCount: records.length,
        latestCapturedDate: latestByDate.capturedDate || canonical.capturedDate,
        latestCapturedAt: latestByDate.capturedAt || canonical.capturedAt,
        representativePhoto: canonical,
      });
    }

    return { uniqueFleet: fleet, unidentifiedCount: unknown };
  }, [scopedPhotos]);

  const metrics = useMemo(() => {
    const uniqueAirlines = new Set(
      uniqueFleet.map((a) => a.airline).filter((v) => v && v !== '未知航司')
    );
    const uniqueModels = new Set(
      uniqueFleet.map((a) => a.aircraftModel).filter((v) => v && v !== '未知机型')
    );
    const agedFleet = uniqueFleet.filter((a) => a.ageYears !== null);
    const avgAge =
      agedFleet.length > 0
        ? agedFleet.reduce((sum, a) => sum + (a.ageYears || 0), 0) / agedFleet.length
        : null;

    return {
      uniqueAircraft: uniqueFleet.length,
      uniqueAirlines: uniqueAirlines.size,
      uniqueModels: uniqueModels.size,
      agedCount: agedFleet.length,
      avgAgeText: avgAge !== null ? `${avgAge.toFixed(1)} 年` : '—',
      airlineRank: topFleetCounts(uniqueFleet.map((a) => a.airline)),
      familyRank: topFleetCounts(uniqueFleet.map((a) => a.aircraftFamily)),
      ageDistribution: buildAgeDistribution(uniqueFleet),
    };
  }, [uniqueFleet]);

  const airlineOptions = useMemo(
    () =>
      Array.from(
        new Set(uniqueFleet.map((a) => a.airline).filter((v) => v && v !== '未知航司'))
      ).sort((a, b) => a.localeCompare(b)),
    [uniqueFleet]
  );

  const familyOptions = useMemo(
    () =>
      Array.from(
        new Set(uniqueFleet.map((a) => a.aircraftFamily).filter((v) => v && v !== '未分类'))
      ).sort((a, b) => a.localeCompare(b)),
    [uniqueFleet]
  );

  const filteredRoster = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    const list = uniqueFleet.filter((ac) => {
      if (rosterAirline !== 'all' && ac.airline !== rosterAirline) return false;
      if (rosterFamily !== 'all' && ac.aircraftFamily !== rosterFamily) return false;
      if (q) {
        const hay = [
          ac.registration,
          ac.aircraftModel,
          ac.aircraftFamily,
          ac.icaoTypeCode,
          ac.airline,
          ac.livery,
          ac.msn || '',
          ac.builtDate || '',
          ...ac.seenLiveries,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      if (rosterSort === 'registration') return a.registration.localeCompare(b.registration);
      if (rosterSort === 'shots_desc') {
        return b.photoCount - a.photoCount || b.latestCapturedAt.localeCompare(a.latestCapturedAt);
      }
      if (rosterSort === 'age_asc') {
        if (a.ageYears === null && b.ageYears === null) return a.registration.localeCompare(b.registration);
        if (a.ageYears === null) return 1;
        if (b.ageYears === null) return -1;
        return a.ageYears - b.ageYears;
      }
      if (rosterSort === 'age_desc') {
        if (a.ageYears === null && b.ageYears === null) return a.registration.localeCompare(b.registration);
        if (a.ageYears === null) return 1;
        if (b.ageYears === null) return -1;
        return b.ageYears - a.ageYears;
      }
      return b.latestCapturedAt.localeCompare(a.latestCapturedAt);
    });
  }, [uniqueFleet, rosterSearch, rosterAirline, rosterFamily, rosterSort]);

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-8 space-y-7">
      {/* Clean Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B]">
            机队统计
          </h1>
          <p className="mt-1.5 text-sm text-[#71717A]">
            按唯一注册号严格去重统计个人机队资产，归档页手动修改后即时同步更新
            {unidentifiedCount > 0 ? ` · 另有 ${unidentifiedCount} 条未识别注册号记录未计入` : ''}
            {!includeTests && testCount > 0 ? ` · 已排除 ${testCount} 条测试记录` : ''}
          </p>
        </div>

        {testCount > 0 && (
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] px-3 py-2 rounded-lg cursor-pointer self-start sm:self-auto whitespace-nowrap">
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

      {/* Empty State */}
      {uniqueFleet.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-2xl p-12 text-center max-w-xl mx-auto">
          <Plane className="w-6 h-6 text-[#A1A1AA] mx-auto" />
          <h2 className="mt-4 font-display text-lg font-semibold text-[#09090B]">
            {testCount > 0 && !includeTests ? '当前暂无正式归档的机队记录' : '尚未建立个人机队档案'}
          </h2>
          <p className="mt-2 text-sm text-[#52525B]">
            {testCount > 0 && !includeTests
              ? `当前有 ${testCount} 条记录处于测试状态，可将其转正归档，或先临时勾选包含测试记录预览机队分布。`
              : '导入航拍照片并完成识别后，系统将按唯一注册号自动去重生成机队统计与清单。'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            {testCount > 0 && !includeTests && (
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
              前往导入识别
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* 4-Column Pure Fleet KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              {
                label: '独立飞机总数',
                value: `${metrics.uniqueAircraft}`,
                unit: '架',
                sub: `对应 ${scopedPhotos.length} 条归档记录`,
              },
              {
                label: '涵盖航空公司',
                value: `${metrics.uniqueAirlines}`,
                unit: '家',
                sub: '按唯一注册号去重统计',
              },
              {
                label: '涵盖具体机型',
                value: `${metrics.uniqueModels}`,
                unit: '种',
                sub: '精确至子型号变体',
              },
              {
                label: '机队平均机龄',
                value: metrics.avgAgeText,
                unit: '',
                sub:
                  metrics.agedCount > 0
                    ? `基于 ${metrics.agedCount} 架已匹配出厂年份`
                    : '同步本地机龄库后自动计算',
              },
            ].map((kpi) => (
              <div
                key={kpi.label}
                className="bg-white border border-[#E4E4E7] rounded-xl p-5"
              >
                <p className="text-xs font-medium text-[#71717A]">{kpi.label}</p>
                <p className="mt-2 font-mono text-3xl font-semibold text-[#09090B] tabular-nums flex items-baseline gap-1">
                  <span>{kpi.value}</span>
                  {kpi.unit && (
                    <span className="text-sm font-sans font-normal text-[#71717A]">{kpi.unit}</span>
                  )}
                </p>
                <p className="mt-1 text-xs text-[#71717A]">{kpi.sub}</p>
              </div>
            ))}
          </div>

          {/* 3-Column Pure Fleet Distributions */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <RankedFleetBreakdown
              title="航空公司分布"
              rows={metrics.airlineRank}
              total={metrics.uniqueAircraft}
            />
            <RankedFleetBreakdown
              title="主流机族分布"
              rows={metrics.familyRank}
              total={metrics.uniqueAircraft}
            />
            <RankedFleetBreakdown
              title="机龄结构分布"
              rows={metrics.ageDistribution}
              total={metrics.uniqueAircraft}
            />
          </div>

          {/* Deduplicated Unique Fleet Roster Table */}
          <section className="bg-white border border-[#E4E4E7] rounded-xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-[#E4E4E7] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-[#09090B]">
                  去重机队清单
                  <span className="ml-2 font-mono text-xs font-normal text-[#71717A] tabular-nums">
                    {filteredRoster.length} / {uniqueFleet.length} 架
                  </span>
                </h2>
                <p className="mt-0.5 text-xs text-[#71717A]">
                  同一注册号仅计一架，点击任意一行可直接打开详情灯箱校对并实时刷新本页
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1 sm:flex-initial">
                  <Search className="w-3.5 h-3.5 text-[#A1A1AA] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={rosterSearch}
                    onChange={(e) => setRosterSearch(e.target.value)}
                    placeholder="筛选注册号、机型、航司、涂装..."
                    className="w-full pl-8 pr-7 py-1.5 text-xs bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg text-[#09090B] placeholder:text-[#A1A1AA] focus:outline-none focus:bg-white focus:border-[#2563EB]"
                  />
                  {rosterSearch && (
                    <button
                      type="button"
                      onClick={() => setRosterSearch('')}
                      aria-label="清除筛选"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-[#09090B] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <select
                  aria-label="按航司筛选机队"
                  value={rosterAirline}
                  onChange={(e) => setRosterAirline(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] max-w-[150px] cursor-pointer"
                >
                  <option value="all">全部航司</option>
                  {airlineOptions.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="按机族筛选机队"
                  value={rosterFamily}
                  onChange={(e) => setRosterFamily(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] max-w-[140px] cursor-pointer"
                >
                  <option value="all">全部机族</option>
                  {familyOptions.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="机队排序"
                  value={rosterSort}
                  onChange={(e) => setRosterSort(e.target.value as RosterSort)}
                  className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] cursor-pointer"
                >
                  <option value="latest">最近拍摄优先</option>
                  <option value="registration">注册号 A–Z</option>
                  <option value="age_asc">机龄：最新优先</option>
                  <option value="age_desc">机龄：最老优先</option>
                  <option value="shots_desc">拍摄次数优先</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              {(() => {
                const hasAnyOfficialLivery = filteredRoster.some((ac) => Boolean(ac.livery));
                return (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E4E4E7] bg-[#FAFAFA] text-[11px] font-semibold text-[#71717A]">
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">注册号</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">机型</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">航空公司</th>
                    {hasAnyOfficialLivery && (
                      <th className="py-2.5 px-3 whitespace-nowrap">官方涂装</th>
                    )}
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">机龄 / 出厂</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">拍过次数</th>
                    <th className="py-2.5 pl-3 pr-5 whitespace-nowrap text-right">最近拍摄日</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F4F4F5] text-xs">
                  {filteredRoster.length === 0 ? (
                    <tr>
                      <td colSpan={hasAnyOfficialLivery ? 7 : 6} className="py-10 text-center text-[#71717A]">
                        没有符合筛选条件的独立飞机记录
                      </td>
                    </tr>
                  ) : (
                    filteredRoster.map((ac) => (
                      <tr
                        key={ac.registration}
                        onClick={() => onSelectPhoto(ac.representativePhoto)}
                        className="hover:bg-[#FAFAFA] transition-colors cursor-pointer"
                      >
                        <td className="py-2.5 pl-5 pr-3 whitespace-nowrap">
                          <span className="font-mono font-semibold text-[#09090B] tabular-nums">
                            {ac.registration}
                          </span>
                          {ac.verified && (
                            <span className="ml-2 text-[11px] text-[#16A34A]">已核验</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 max-w-[220px]">
                          <div className="text-[#09090B] font-medium truncate" title={ac.aircraftModel}>
                            {ac.aircraftModel}
                          </div>
                          {ac.icaoTypeCode && (
                            <div className="font-mono text-[11px] text-[#71717A]">
                              {ac.icaoTypeCode}
                              {ac.msn ? ` · MSN ${ac.msn}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-[#27272A] max-w-[200px] truncate" title={ac.airline}>
                          {ac.airline}
                        </td>
                        {hasAnyOfficialLivery && (
                          <td className="py-2.5 px-3 text-[#52525B] max-w-[200px] truncate" title={ac.seenLiveries.join(' / ')}>
                            {ac.livery || '—'}
                            {ac.seenLiveries.length > 1 && (
                              <span className="ml-1.5 text-[11px] text-[#71717A] font-mono tabular-nums">
                                (共 {ac.seenLiveries.length} 种涂装)
                              </span>
                            )}
                          </td>
                        )}
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-[#27272A]">
                          {ac.ageLabel || '—'}
                          {ac.builtDate && (
                            <span className="block text-[11px] text-[#71717A]">{ac.builtDate}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-[#52525B]">
                          {ac.photoCount} 次
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-right font-mono tabular-nums whitespace-nowrap text-[#71717A]">
                          {ac.latestCapturedDate}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
                );
              })()}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
