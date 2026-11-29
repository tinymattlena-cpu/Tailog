/**
 * Tailog Local Historical Livery Timeline Database (100% Offline, Zero Rate-Limit / Ban Risk)
 *
 * Matches aircraft registration + photo EXIF capturedDate (YYYY-MM-DD) against local
 * historical livery date intervals. When no interval covers capturedDate, Tailog preserves
 * the visually recognized livery from the photograph itself (which inherently captures
 * the exact paint scheme worn on the day the shutter fired).
 *
 * Also auto-learns verified sightings whenever a user edits/confirms a photo in the archive,
 * and supports optional CSV import (registration, startDate, endDate, airline, livery).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeReg } from './fleetDb.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const LIVERY_HISTORY_PATH = path.join(DATA_DIR, 'livery-history.json');

export type LiveryEntrySource = 'seed' | 'user-verified' | 'custom-csv';

export interface HistoricalLiveryEntry {
  registration: string;
  startDate?: string; // YYYY-MM-DD (inclusive, open-ended if omitted)
  endDate?: string; // YYYY-MM-DD (inclusive, open-ended if omitted)
  sightedDate?: string; // YYYY-MM-DD (for single-day user-verified sightings)
  airline?: string;
  livery: string;
  source: LiveryEntrySource;
  updatedAt: string;
}

export interface LiveryLookupMatch {
  livery: string;
  airline?: string;
  periodLabel: string;
  source: LiveryEntrySource;
}

export interface LiveryHistoryStatus {
  totalEntries: number;
  userVerifiedCount: number;
  customCsvCount: number;
  seedCount: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SEED_LIVERY_TIMELINE: HistoricalLiveryEntry[] = [
  {
    registration: 'JA873A',
    startDate: '2015-09-12',
    endDate: '2025-08-31',
    airline: '全日空 (All Nippon Airways)',
    livery: '星球大战 R2-D2 彩绘 (Star Wars R2-D2)',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    registration: 'JA873A',
    startDate: '2025-09-01',
    airline: '全日空 (All Nippon Airways)',
    livery: '标准涂装',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    registration: 'B-919A',
    startDate: '2022-05-01',
    airline: '中国东方航空 (China Eastern Airlines)',
    livery: '全球首架 C919 主题涂装',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    registration: 'B-2006',
    startDate: '2014-09-25',
    airline: '中国国际航空 (Air China)',
    livery: '爱 China 彩绘',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    registration: 'B-2032',
    startDate: '2011-08-01',
    airline: '中国国际航空 (Air China)',
    livery: '微笑中国彩绘 (Smiling China)',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    registration: 'B-2002',
    startDate: '2020-07-02',
    airline: '中国东方航空 (China Eastern Airlines)',
    livery: '进博号彩绘 (CIIE Special Livery)',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    registration: 'B-18901',
    startDate: '2016-09-01',
    airline: '中华航空 (China Airlines)',
    livery: '帝雉号 / 蓝鹊碳纤维彩绘',
    source: 'seed',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

// registration -> entries
const historyByReg = new Map<string, HistoricalLiveryEntry[]>();
let initialized = false;

function clamp(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function normalizeDateToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 10);
  if (DATE_RE.test(trimmed)) return trimmed;
  // Support YYYY-MM -> YYYY-MM-01 or YYYY -> YYYY-01-01
  if (/^\d{4}-\d{2}$/.test(trimmed)) return `${trimmed}-01`;
  if (/^\d{4}$/.test(trimmed)) return `${trimmed}-01-01`;
  return undefined;
}

function toEpochDays(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86_400_000);
}

function addEntryInMemory(entry: HistoricalLiveryEntry) {
  const reg = normalizeReg(entry.registration);
  if (reg === '未识别' || !entry.livery.trim()) return;

  const clean: HistoricalLiveryEntry = {
    registration: reg,
    startDate: normalizeDateToken(entry.startDate),
    endDate: normalizeDateToken(entry.endDate),
    sightedDate: normalizeDateToken(entry.sightedDate),
    airline: clamp(entry.airline, 100) || undefined,
    livery: clamp(entry.livery, 120),
    source: entry.source,
    updatedAt: entry.updatedAt || new Date().toISOString(),
  };

  const list = historyByReg.get(reg) || [];
  const dupIdx = list.findIndex(
    (item) =>
      item.source === clean.source &&
      (item.startDate || '') === (clean.startDate || '') &&
      (item.endDate || '') === (clean.endDate || '') &&
      (item.sightedDate || '') === (clean.sightedDate || '')
  );
  if (dupIdx >= 0) {
    list[dupIdx] = clean;
  } else {
    list.push(clean);
  }
  historyByReg.set(reg, list);
}

async function persistDynamicEntries(): Promise<void> {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const dynamic: HistoricalLiveryEntry[] = [];
    for (const entries of historyByReg.values()) {
      for (const e of entries) {
        if (e.source !== 'seed') dynamic.push(e);
      }
    }
    const tmp = `${LIVERY_HISTORY_PATH}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: 1, entries: dynamic }, null, 2), 'utf8');
    await fs.rename(tmp, LIVERY_HISTORY_PATH);
  } catch (err) {
    console.warn(
      '[Tailog] Failed to persist livery history:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function initLiveryHistoryDb(): Promise<void> {
  if (initialized) return;
  initialized = true;

  for (const seed of SEED_LIVERY_TIMELINE) {
    addEntryInMemory(seed);
  }

  try {
    const raw = await fs.readFile(LIVERY_HISTORY_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { entries?: HistoricalLiveryEntry[] };
    if (Array.isArray(parsed?.entries)) {
      for (const entry of parsed.entries) {
        if (entry && entry.registration && entry.livery) {
          addEntryInMemory({
            ...entry,
            source:
              entry.source === 'custom-csv' || entry.source === 'user-verified'
                ? entry.source
                : 'user-verified',
          });
        }
      }
    }
  } catch {
    // No persisted dynamic entries yet
  }
}

export function getLiveryHistoryStatus(): LiveryHistoryStatus {
  let totalEntries = 0;
  let userVerifiedCount = 0;
  let customCsvCount = 0;
  let seedCount = 0;

  for (const list of historyByReg.values()) {
    for (const e of list) {
      totalEntries++;
      if (e.source === 'user-verified') userVerifiedCount++;
      else if (e.source === 'custom-csv') customCsvCount++;
      else seedCount++;
    }
  }

  return { totalEntries, userVerifiedCount, customCsvCount, seedCount };
}

/**
 * Looks up historical livery for (registration, capturedDate).
 * Strictly respects capturedDate so historical photos get the livery worn on that date:
 * 1) Explicit date-interval entries (startDate <= capturedDate <= endDate)
 * 2) User-verified sightings on the exact date or within ±120 days (when no interval overrides)
 * Returns null if no historical record covers that date (so visual livery from the photo wins).
 */
export function lookupHistoricalLivery(
  rawReg: string,
  capturedDate?: string
): LiveryLookupMatch | null {
  const reg = normalizeReg(rawReg || '');
  if (reg === '未识别') return null;

  const entries = historyByReg.get(reg);
  if (!entries || entries.length === 0) return null;

  const targetDate = normalizeDateToken(capturedDate);
  if (!targetDate) return null;

  const sourcePriority: Record<LiveryEntrySource, number> = {
    'user-verified': 3,
    'custom-csv': 2,
    seed: 1,
  };

  // 1) Explicit date-interval match (startDate <= targetDate <= endDate)
  const intervalMatches = entries.filter((e) => {
    if (!e.startDate && !e.endDate) return false;
    if (e.startDate && targetDate < e.startDate) return false;
    if (e.endDate && targetDate > e.endDate) return false;
    return true;
  });

  if (intervalMatches.length > 0) {
    intervalMatches.sort((a, b) => {
      const pDiff = sourcePriority[b.source] - sourcePriority[a.source];
      if (pDiff !== 0) return pDiff;
      const spanA =
        a.startDate && a.endDate
          ? Math.abs(toEpochDays(a.endDate) - toEpochDays(a.startDate))
          : 99_999;
      const spanB =
        b.startDate && b.endDate
          ? Math.abs(toEpochDays(b.endDate) - toEpochDays(b.startDate))
          : 99_999;
      return spanA - spanB;
    });
    const best = intervalMatches[0];
    const periodLabel =
      best.startDate && best.endDate
        ? `${best.startDate} ~ ${best.endDate}`
        : best.startDate
          ? `${best.startDate} 起`
          : `至 ${best.endDate}`;
    return {
      livery: best.livery,
      airline: best.airline,
      periodLabel,
      source: best.source,
    };
  }

  // 2) Single-day user-verified sightings within ±120 days
  const targetDays = toEpochDays(targetDate);
  let closest: { entry: HistoricalLiveryEntry; diffDays: number } | null = null;
  for (const e of entries) {
    if (!e.sightedDate) continue;
    const diff = Math.abs(toEpochDays(e.sightedDate) - targetDays);
    if (diff <= 120 && (!closest || diff < closest.diffDays)) {
      closest = { entry: e, diffDays: diff };
    }
  }

  if (closest) {
    return {
      livery: closest.entry.livery,
      airline: closest.entry.airline,
      periodLabel:
        closest.diffDays === 0
          ? `${closest.entry.sightedDate} 人工核验`
          : `参考 ${closest.entry.sightedDate} 人工核验`,
      source: closest.entry.source,
    };
  }

  return null;
}

export async function recordVerifiedLiverySighting(input: {
  registration: string;
  capturedDate?: string;
  airline?: string;
  livery: string;
}): Promise<LiveryHistoryStatus> {
  await initLiveryHistoryDb();
  const reg = normalizeReg(input.registration || '');
  const sightedDate = normalizeDateToken(input.capturedDate);
  const livery = clamp(input.livery, 120);
  const airline = clamp(input.airline, 100);

  if (reg !== '未识别' && sightedDate && livery) {
    addEntryInMemory({
      registration: reg,
      sightedDate,
      airline: airline || undefined,
      livery,
      source: 'user-verified',
      updatedAt: new Date().toISOString(),
    });
    await persistDynamicEntries();
  }
  return getLiveryHistoryStatus();
}

function splitCsvRow(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Imports a user-supplied offline historical livery CSV:
 * Supports columns: registration / 注册号, startDate / 起始日期, endDate / 结束日期, airline / 航空公司, livery / 涂装
 */
export async function importLiveryHistoryCsv(
  csvText: string
): Promise<{ imported: number; status: LiveryHistoryStatus }> {
  await initLiveryHistoryDb();
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new Error('CSV 文件为空');
  }

  const delim = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const headerCells = splitCsvRow(lines[0], delim).map((c) => c.toLowerCase().trim());

  const findCol = (aliases: string[]): number =>
    headerCells.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));

  let regIdx = findCol(['registration', 'reg', 'tail', '注册号', '机号']);
  let startIdx = findCol(['startdate', 'start_date', 'from', '起始日期', '开始日期', '开始时间']);
  let endIdx = findCol(['enddate', 'end_date', 'until', 'to', '结束日期', '结束时间']);
  let airlineIdx = findCol(['airline', 'operator', '航空公司', '航司']);
  let liveryIdx = findCol(['livery', 'scheme', 'paint', '涂装', '彩绘']);

  let startRow = 1;
  if (regIdx < 0 && liveryIdx < 0) {
    // Assume headerless: registration, startDate, endDate, airline, livery
    regIdx = 0;
    startIdx = 1;
    endIdx = 2;
    airlineIdx = 3;
    liveryIdx = 4;
    startRow = 0;
  }

  if (regIdx < 0 || liveryIdx < 0) {
    throw new Error('未识别到「注册号」或「涂装」列，请检查表头（如 registration,startDate,endDate,airline,livery）。');
  }

  let imported = 0;
  const nowIso = new Date().toISOString();

  for (let i = startRow; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i], delim);
    const reg = normalizeReg(cells[regIdx] || '');
    const livery = clamp(cells[liveryIdx] || '', 120);
    if (reg === '未识别' || !livery) continue;

    const startDate = startIdx >= 0 ? normalizeDateToken(cells[startIdx]) : undefined;
    const endDate = endIdx >= 0 ? normalizeDateToken(cells[endIdx]) : undefined;
    const airline = airlineIdx >= 0 ? clamp(cells[airlineIdx] || '', 100) : '';

    addEntryInMemory({
      registration: reg,
      startDate,
      endDate,
      sightedDate: !startDate && !endDate ? nowIso.slice(0, 10) : undefined,
      airline: airline || undefined,
      livery,
      source: 'custom-csv',
      updatedAt: nowIso,
    });
    imported++;
  }

  if (imported === 0) {
    throw new Error('未解析到有效的历史涂装记录。');
  }

  await persistDynamicEntries();
  return { imported, status: getLiveryHistoryStatus() };
}
