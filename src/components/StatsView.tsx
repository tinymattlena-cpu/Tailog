import { useMemo, useState } from 'react';
import { Award, Calendar, ChevronDown, ChevronUp, Plane, TrendingUp } from 'lucide-react';
import {
  normalizeAircraftFamily,
  normalizeAircraftModel,
  normalizeAirlineName,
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
  secondaryText?: string;
}

type BodyCategory = '宽体客机' | '窄体客机' | '货机' | '支线客机' | '公务机 / 通航';

interface UniqueFleetAircraft {
  registration: string;
  aircraftModel: string;
  aircraftFamily: string;
  icaoTypeCode: string;
  manufacturer: string;
  bodyCategory: BodyCategory;
  airline: string;
  photoCount: number;
  firstCapturedDate: string;
  latestCapturedDate: string;
  latestCapturedAt: string;
  representativePhoto: AircraftPhoto;
}

function inferManufacturer(family: string, model: string, rawMfg?: string): string {
  const check = `${family} ${model} ${rawMfg || ''}`.toUpperCase();
  if (/AIRBUS|空客/.test(check)) return 'Airbus';
  if (/BOEING|波音/.test(check)) return 'Boeing';
  if (/COMAC|商飞|C919|C909|ARJ/.test(check)) return 'COMAC';
  if (/EMBRAER|巴航/.test(check)) return 'Embraer';
  if (/BOMBARDIER|庞巴迪|CRJ/.test(check)) return 'Bombardier';
  if (/ATR|DASH\s*8|DE HAVILLAND|MA60|新舟/.test(check)) return 'ATR / 涡桨';
  if (/GULFSTREAM|CITATION|CESSNA|FALCON|DASSAULT|湾流/.test(check)) return '公务机制造商';
  if (/MCDONNELL|MD-11|MD-80|DC-10|ILYUSHIN|ANTONOV|SUKHOI|FOKKER|BAE|AVRO/.test(check)) return '其他主流厂商';
  return '其他 / 未知';
}

function inferBodyCategory(family: string, model: string, icao: string, airline: string): BodyCategory {
  const check = `${family} ${model} ${icao}`.toUpperCase();
  const isFreighter =
    /\b(?:BCF|BDSF|PCF|ERF|SF|FREIGHTER|CARGO)\b|777F|747-?8F|747-?400F|767-?300F|757-?200F|A330F|A300F|A310F|MD-?11F|IL-?76|AN-?124/.test(
      check
    ) || /货航|货运|CARGO|FREIGHT|UPS|FEDEX|DHL|顺丰|圆通|邮政航空/.test(airline.toUpperCase());
  if (isFreighter) return '货机';

  if (
    /GULFSTREAM|GLOBAL|CHALLENGER|CITATION|FALCON|LEARJET|PHENOM|LEGACY|PILATUS|CESSNA|BEECH|PIPER/.test(
      check
    )
  ) {
    return '公务机 / 通航';
  }

  if (
    /A380|A350|A340|A330|A310|A300|747|787|777|767|MD-?11|DC-?10|IL-?96/.test(check)
  ) {
    return '宽体客机';
  }

  if (
    /C909|ARJ|EMBRAER|CRJ|ATR|DASH\s*8|MA60|SUPERJET|SSJ|FOKKER|BAE 146|AVRO/.test(check)
  ) {
    return '支线客机';
  }

  return '窄体客机';
}

function buildRankedRows(
  items: UniqueFleetAircraft[],
  keyFn: (ac: UniqueFleetAircraft) => string,
  includeShots = false
): RankRow[] {
  const map = new Map<string, { count: number; shots: number }>();
  for (const ac of items) {
    const key = keyFn(ac).trim();
    if (!key || key === '未知' || key === '未分类' || key === '未知航司' || key === '未知机型') {
      continue;
    }
    const cur = map.get(key) || { count: 0, shots: 0 };
    cur.count += 1;
    cur.shots += ac.photoCount;
    map.set(key, cur);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[1].count - a[1].count || b[1].shots - a[1].shots || a[0].localeCompare(b[0]))
    .map(([label, info]) => ({
      label,
      count: info.count,
      secondaryText: includeShots ? `${info.shots} 张` : undefined,
    }));
}

function RankedFleetBreakdown({
  title,
  subtitle = '按唯一注册号',
  rows,
  total,
  defaultLimit = 8,
  barColorClass = 'bg-[#2563EB]',
}: {
  title: string;
  subtitle?: string;
  rows: RankRow[];
  total: number;
  defaultLimit?: number;
  barColorClass?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const shownRows = expanded ? rows : rows.slice(0, defaultLimit);
  const max = rows.reduce((m, r) => Math.max(m, r.count), 1);

  return (
    <div className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6 flex flex-col">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-semibold text-[#09090B]">{title}</h2>
        <span className="text-xs text-[#71717A] font-mono tabular-nums">
          {subtitle}
          {rows.length > 0 ? ` · 共 ${rows.length} 项` : ''}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="mt-5 text-sm text-[#71717A]">暂无统计数据</p>
      ) : (
        <div className="mt-5 space-y-3 flex-1">
          {shownRows.map((row) => {
            const pct = Math.round((row.count / max) * 100);
            const share = total > 0 ? ((row.count / total) * 100).toFixed(1).replace(/\.0$/, '') : '0';
            return (
              <div key={row.label}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-[#27272A] truncate" title={row.label}>
                    {row.label}
                  </span>
                  <span className="font-mono text-xs text-[#71717A] tabular-nums shrink-0">
                    <span className="text-[#09090B] font-medium">{row.count} 架</span> ({share}%)
                    {row.secondaryText ? ` · ${row.secondaryText}` : ''}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full bg-[#F4F4F5] rounded-full overflow-hidden">
                  <div
                    className={`h-full ${barColorClass} rounded-full transition-all duration-300`}
                    style={{ width: `${Math.max(3, pct)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {rows.length > defaultLimit && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="mt-4 pt-3 border-t border-[#F4F4F5] text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] flex items-center justify-center gap-1 cursor-pointer"
        >
          {expanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>收起至前 {defaultLimit} 项</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>展开查看全部 {rows.length} 项</span>
            </>
          )}
        </button>
      )}
    </div>
  );
}

/**
 * Picks the canonical aircraft profile when the same registration appears across multiple photos.
 * Priority: manually verified (verified === true) > most recently edited (updatedAtMs) > latest capture time.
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

const MANUFACTURER_COLORS: Record<string, string> = {
  Airbus: 'bg-[#2563EB]',
  Boeing: 'bg-[#0EA5E9]',
  COMAC: 'bg-[#D97706]',
  Embraer: 'bg-[#10B981]',
  Bombardier: 'bg-[#8B5CF6]',
  'ATR / 涡桨': 'bg-[#EC4899]',
  公务机制造商: 'bg-[#6366F1]',
  其他主流厂商: 'bg-[#64748B]',
  '其他 / 未知': 'bg-[#A1A1AA]',
};

export function StatsView({ photos, onSelectPhoto, onGoImport }: StatsViewProps) {
  const [includeTests, setIncludeTests] = useState(false);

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
      const regClean = (p.registration || '')
        .trim()
        .toUpperCase()
        .replace(/[—–－]/g, '-')
        .replace(/\s+/g, '');
      const regKey = regClean.replace(/-/g, '');
      if (!regKey || regClean === '未识别' || regClean === 'UNKNOWN') {
        unknown++;
        continue;
      }
      const list = groups.get(regKey) || [];
      list.push(p);
      groups.set(regKey, list);
    }

    const fleet: UniqueFleetAircraft[] = [];
    for (const [, records] of groups.entries()) {
      const canonical = pickCanonicalPhoto(records);
      const displayReg =
        records
          .map((r) => (r.registration || '').trim().toUpperCase().replace(/[—–－]/g, '-'))
          .find((r) => r.includes('-')) ||
        (canonical.registration || '').trim().toUpperCase().replace(/[—–－]/g, '-');

      const sortedByCapture = [...records].sort((a, b) =>
        (a.capturedAt || '').localeCompare(b.capturedAt || '')
      );
      const earliest = sortedByCapture[0];
      const latest = sortedByCapture[sortedByCapture.length - 1];

      const normModel = normalizeAircraftModel(
        canonical.aircraftModel,
        canonical.icaoTypeCode,
        canonical.aircraftFamily
      );
      const normFamily = normalizeAircraftFamily(
        canonical.aircraftFamily,
        canonical.aircraftModel,
        canonical.icaoTypeCode,
        canonical.manufacturer
      );
      const normAirline = normalizeAirlineName(canonical.airline);
      const normManufacturer = inferManufacturer(normFamily, normModel, canonical.manufacturer);
      const bodyCategory = inferBodyCategory(
        normFamily,
        normModel,
        canonical.icaoTypeCode || '',
        normAirline
      );

      fleet.push({
        registration: displayReg,
        aircraftModel: normModel,
        aircraftFamily: normFamily,
        icaoTypeCode: canonical.icaoTypeCode || '',
        manufacturer: normManufacturer,
        bodyCategory,
        airline: normAirline,
        photoCount: records.length,
        firstCapturedDate: earliest.capturedDate || canonical.capturedDate || '',
        latestCapturedDate: latest.capturedDate || canonical.capturedDate || '',
        latestCapturedAt: latest.capturedAt || canonical.capturedAt || '',
        representativePhoto: canonical,
      });
    }

    return { uniqueFleet: fleet, unidentifiedCount: unknown };
  }, [scopedPhotos]);

  const metrics = useMemo(() => {
    const airlineRank = buildRankedRows(uniqueFleet, (a) => a.airline, true);
    const familyRank = buildRankedRows(uniqueFleet, (a) => a.aircraftFamily, true);
    const modelRank = buildRankedRows(uniqueFleet, (a) => a.aircraftModel, false);
    const manufacturerRank = buildRankedRows(uniqueFleet, (a) => a.manufacturer, false);
    const bodyRank = buildRankedRows(uniqueFleet, (a) => a.bodyCategory, false);

    const widebodyCount = uniqueFleet.filter((a) => a.bodyCategory === '宽体客机').length;
    const narrowbodyCount = uniqueFleet.filter((a) => a.bodyCategory === '窄体客机').length;

    const frequentAircraft = [...uniqueFleet]
      .filter((a) => a.photoCount >= 2)
      .sort((a, b) => b.photoCount - a.photoCount || b.latestCapturedAt.localeCompare(a.latestCapturedAt))
      .slice(0, 5);

    const uniqueDays = new Set(
      scopedPhotos.map((p) => p.capturedDate).filter((d) => Boolean(d) && d !== '未知日期')
    ).size;

    // Monthly new unique aircraft acquired (by first capture month)
    const monthMap = new Map<string, number>();
    for (const ac of uniqueFleet) {
      const m = ac.firstCapturedDate.slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(m)) {
        monthMap.set(m, (monthMap.get(m) || 0) + 1);
      }
    }
    const monthlyAcquisition = Array.from(monthMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-12)
      .map(([month, count]) => ({ month, count }));

    const peakMonth =
      monthlyAcquisition.length > 0
        ? [...monthlyAcquisition].sort((a, b) => b.count - a.count)[0]
        : null;

    return {
      uniqueAircraft: uniqueFleet.length,
      uniqueAirlines: airlineRank.length,
      topAirline: airlineRank[0] || null,
      uniqueFamilies: familyRank.length,
      uniqueModels: modelRank.length,
      widebodyCount,
      narrowbodyCount,
      frequentAircraft,
      uniqueDays,
      avgShotsPerAircraft:
        uniqueFleet.length > 0 ? (scopedPhotos.length / uniqueFleet.length).toFixed(1) : '0',
      airlineRank,
      familyRank,
      modelRank,
      manufacturerRank,
      bodyRank,
      monthlyAcquisition,
      peakMonth,
    };
  }, [uniqueFleet, scopedPhotos]);

  const maxMonthlyCount = useMemo(
    () => metrics.monthlyAcquisition.reduce((m, item) => Math.max(m, item.count), 1),
    [metrics.monthlyAcquisition]
  );

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-8 space-y-7">
      {/* Clean Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B]">
            机队统计
          </h1>
          <p className="mt-1.5 text-sm text-[#71717A]">
            按唯一注册号严格去重的多维度机队分析，归档页校对修改后实时同步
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
              : '导入航拍照片并完成识别后，系统将按唯一注册号自动去重生成多维度机队统计。'}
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
          {/* 4-Column Core Fleet KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              {
                label: '独立飞机总数',
                value: `${metrics.uniqueAircraft}`,
                unit: '架',
                sub: `${scopedPhotos.length} 张 · 均拍 ${metrics.avgShotsPerAircraft} 次`,
              },
              {
                label: '涵盖航空公司',
                value: `${metrics.uniqueAirlines}`,
                unit: '家',
                sub: metrics.topAirline
                  ? `最多：${metrics.topAirline.label} (${metrics.topAirline.count} 架)`
                  : '按唯一注册号去重',
              },
              {
                label: '具体细分机型',
                value: `${metrics.uniqueModels}`,
                unit: '种',
                sub: `涵盖 ${metrics.uniqueFamilies} 个机族`,
              },
              {
                label: '宽体客机规模',
                value: `${metrics.widebodyCount}`,
                unit: '架',
                sub: `占比 ${Math.round((metrics.widebodyCount / metrics.uniqueAircraft) * 100)}% · 窄体 ${metrics.narrowbodyCount} 架`,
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
                    <span className="text-sm font-sans font-normal text-[#71717A]">
                      {kpi.unit}
                    </span>
                  )}
                </p>
                <p className="mt-1.5 text-xs text-[#71717A] truncate" title={kpi.sub}>
                  {kpi.sub}
                </p>
              </div>
            ))}
          </div>

          {/* Manufacturer Share & Body Category Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Manufacturer Stacked Share Bar */}
            <div className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="font-display text-base font-semibold text-[#09090B]">
                    制造商机队份额
                  </h2>
                  <span className="text-xs text-[#71717A] font-mono tabular-nums">
                    共 {metrics.uniqueAircraft} 架
                  </span>
                </div>

                {/* Stacked Bar */}
                <div className="mt-5 h-3.5 w-full rounded-full overflow-hidden flex bg-[#F4F4F5] gap-px">
                  {metrics.manufacturerRank.map((row) => {
                    const widthPct = (row.count / metrics.uniqueAircraft) * 100;
                    const colorClass = MANUFACTURER_COLORS[row.label] || 'bg-[#71717A]';
                    return (
                      <div
                        key={row.label}
                        className={`${colorClass} h-full transition-all duration-300`}
                        style={{ width: `${Math.max(1.5, widthPct)}%` }}
                        title={`${row.label}: ${row.count} 架 (${widthPct.toFixed(1)}%)`}
                      />
                    );
                  })}
                </div>

                {/* Legend Grid */}
                <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                  {metrics.manufacturerRank.map((row) => {
                    const share = ((row.count / metrics.uniqueAircraft) * 100)
                      .toFixed(1)
                      .replace(/\.0$/, '');
                    const colorClass = MANUFACTURER_COLORS[row.label] || 'bg-[#71717A]';
                    return (
                      <div key={row.label} className="flex items-center gap-2 text-xs min-w-0">
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${colorClass}`} />
                        <span className="text-[#27272A] truncate">{row.label}</span>
                        <span className="font-mono text-[#71717A] tabular-nums ml-auto shrink-0">
                          {row.count} ({share}%)
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="mt-5 pt-4 border-t border-[#F4F4F5] flex flex-wrap items-center justify-between gap-2 text-xs text-[#71717A]">
                <span>跨 {metrics.uniqueDays} 个外拍日持续收录</span>
                <span className="font-mono tabular-nums">
                  识别完整度{' '}
                  {scopedPhotos.length > 0
                    ? Math.round(
                        ((scopedPhotos.length - unidentifiedCount) / scopedPhotos.length) * 100
                      )
                    : 0}
                  %
                </span>
              </div>
            </div>

            {/* Body Category Breakdown */}
            <RankedFleetBreakdown
              title="机体构型分类"
              subtitle="宽体 / 窄体 / 货机 / 支线"
              rows={metrics.bodyRank}
              total={metrics.uniqueAircraft}
              defaultLimit={6}
              barColorClass="bg-[#0EA5E9]"
            />
          </div>

          {/* Airlines & Families Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <RankedFleetBreakdown
              title="航空公司分布"
              rows={metrics.airlineRank}
              total={metrics.uniqueAircraft}
              defaultLimit={10}
            />
            <RankedFleetBreakdown
              title="主流机族分布"
              rows={metrics.familyRank}
              total={metrics.uniqueAircraft}
              defaultLimit={10}
            />
          </div>

          {/* Specific Models + Monthly Trend & Top Spotted */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <RankedFleetBreakdown
              title="具体细分机型排行"
              subtitle="精确至子型号"
              rows={metrics.modelRank}
              total={metrics.uniqueAircraft}
              defaultLimit={10}
              barColorClass="bg-[#6366F1]"
            />

            <div className="space-y-5">
              {/* Monthly New Unique Aircraft Trend */}
              <div className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-[#2563EB]" />
                    <h2 className="font-display text-base font-semibold text-[#09090B]">
                      月度新机首拍趋势
                    </h2>
                  </div>
                  {metrics.peakMonth && (
                    <span className="text-xs text-[#71717A] font-mono tabular-nums">
                      峰值 {metrics.peakMonth.month} (+{metrics.peakMonth.count} 架)
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-[#71717A]">
                  按每架飞机首次入库月份统计（近 {metrics.monthlyAcquisition.length} 个活跃月份）
                </p>

                {metrics.monthlyAcquisition.length === 0 ? (
                  <p className="mt-6 text-sm text-[#71717A]">暂无带拍摄日期的首拍统计数据</p>
                ) : (
                  <div className="mt-5 flex items-end gap-2 h-36 pt-3">
                    {metrics.monthlyAcquisition.map((item) => {
                      const heightPct = Math.max(8, Math.round((item.count / maxMonthlyCount) * 100));
                      return (
                        <div
                          key={item.month}
                          className="flex-1 min-w-0 flex flex-col items-center justify-end h-full gap-1.5"
                          title={`${item.month}: 首拍新增 ${item.count} 架`}
                        >
                          <span className="font-mono text-[10px] text-[#52525B] tabular-nums">
                            {item.count}
                          </span>
                          <div className="w-full max-w-[32px] flex-1 flex items-end">
                            <div
                              className="w-full bg-[#2563EB]/85 hover:bg-[#2563EB] rounded-t-md transition-all"
                              style={{ height: `${heightPct}%` }}
                            />
                          </div>
                          <span className="font-mono text-[10px] text-[#71717A] tabular-nums truncate w-full text-center">
                            {item.month.slice(2)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Compact Top 5 Frequent Aircraft */}
              <div className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Award className="w-4 h-4 text-[#D97706]" />
                    <h2 className="font-display text-base font-semibold text-[#09090B]">
                      高频拍摄「老熟人」Top 5
                    </h2>
                  </div>
                  <span className="text-xs text-[#71717A]">点击可查看详情</span>
                </div>

                {metrics.frequentAircraft.length === 0 ? (
                  <p className="mt-3 text-xs text-[#71717A]">
                    当前机队均为单次首拍，重复拍到同一架飞机后将自动上榜。
                  </p>
                ) : (
                  <div className="mt-3 divide-y divide-[#F4F4F5]">
                    {metrics.frequentAircraft.map((ac, idx) => (
                      <button
                        key={ac.registration}
                        type="button"
                        onClick={() => onSelectPhoto(ac.representativePhoto)}
                        className="w-full py-2 flex items-center justify-between gap-3 text-left hover:bg-[#FAFAFA] rounded-lg px-2 -mx-2 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono text-xs text-[#A1A1AA] w-4 shrink-0">
                            {idx + 1}.
                          </span>
                          <span className="font-mono text-xs font-semibold text-[#09090B] shrink-0">
                            {ac.registration}
                          </span>
                          <span className="text-xs text-[#52525B] truncate">
                            {ac.aircraftModel} · {ac.airline}
                          </span>
                        </div>
                        <span className="font-mono text-xs font-medium text-[#2563EB] tabular-nums shrink-0">
                          {ac.photoCount} 次
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="mt-4 pt-3 border-t border-[#F4F4F5] flex items-center gap-2 text-xs text-[#71717A]">
                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    如需查阅或检索单架飞机归档记录，请前往「图库归档」页面筛选。
                  </span>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
