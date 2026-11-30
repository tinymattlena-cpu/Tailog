import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '../data');
const TAR1090_CACHE_PATH = path.join(DATA_DIR, 'aircraft.csv.gz');
const RICH_DB_CACHE_PATH = path.join(DATA_DIR, 'basic-ac-db.json.gz');
const CUSTOM_OVERLAY_PATH = path.join(DATA_DIR, 'custom_fleet.json');
const SYNC_META_PATH = path.join(DATA_DIR, 'fleet-sync-meta.json');

const DAILY_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
const AUTO_SYNC_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const AUTO_SYNC_RETRY_COOLDOWN_MS = 60 * 60 * 1000;

// Hardcoded official open aviation database sources (zero user-supplied URL -> no SSRF)
const TAR1090_DB_URL =
  'https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz';
const RICH_AC_DB_URL =
  'https://downloads.adsbexchange.com/downloads/basic-ac-db.json.gz';
const MAX_DOWNLOAD_BYTES = 45 * 1024 * 1024; // 45MB safety cap per archive

export interface LocalFleetRecord {
  registration: string;
  icaoHex?: string;
  icaoTypeCode?: string;
  aircraftModel?: string;
  aircraftFamily?: string;
  manufacturer?: string;
  airline?: string;
  operatorIcao?: string;
  cn?: string;
  msn?: string;
  lineNumber?: string;
  builtDate?: string;
  firstFlightDate?: string;
  engines?: string;
  planespottersLink?: string;
  source: 'seed' | 'tar1090-db' | 'rich-db' | 'custom-csv' | 'online-cache';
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
  autoDailyUpdateEnabled: boolean;
  syncing: boolean;
  nextAutoSyncAt: string | null;
  lastAutoSyncError: string | null;
}

export interface FleetVerifyInput {
  registration: string;
  candidates?: string[];
  visualModel?: string;
  visualFamily?: string;
  visualAirline?: string;
  capturedDate?: string;
  allowOnlineFallback?: boolean;
  forceOnlineRefresh?: boolean;
}

export interface FleetVerifyResult {
  found: boolean;
  registration: string;
  correctedFrom?: string;
  aircraftModel?: string;
  aircraftFamily?: string;
  icaoTypeCode?: string;
  manufacturer?: string;
  airline?: string;
  operatorIcao?: string;
  cn?: string;
  msn?: string;
  lineNumber?: string;
  builtDate?: string;
  firstFlightDate?: string;
  aircraftAgeText?: string;
  icaoHex?: string;
  engines?: string;
  planespottersLink?: string;
  sources: string[];
  visualCorresponds?: boolean;
  conflictDetected: boolean;
  conflictType?: 'family-mismatch' | 'historical-reuse';
  conflictDetail?: string;
  resolutionTrace: string;
  elapsedMs: number;
}

// Primary in-memory O(1) lookup index keyed by normalized registration (e.g. B-209M, JA873A)
const fleetIndex = new Map<string, LocalFleetRecord>();
// Secondary compact index keyed by hyphenless registration (e.g. B209M -> B-209M)
const compactIndex = new Map<string, string>();
// Online negative/positive lookup cache (24h TTL) to avoid hammering public free APIs
const onlineLookupCache = new Map<
  string,
  { record: LocalFleetRecord | null; sources: string[]; expiresAt: number }
>();

const ONLINE_CACHE_MAX = 8000;
const ONLINE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

let tar1090Count = 0;
let richDbCount = 0;
let richDbWithYearCount = 0;
let customCount = 0;
let onlineCachedCount = 0;
let tar1090DiskBytes = 0;
let richDbDiskBytes = 0;
let syncedAt: string | null = null;
let initialized = false;
let autoDailyUpdateEnabled = true;
let lastAutoSyncAttemptMs = 0;
let lastAutoSyncError: string | null = null;
let activeSyncPromise: Promise<FleetDbStatus> | null = null;
let dailySyncTimer: NodeJS.Timeout | null = null;

// Common ICAO type code -> canonical manufacturer, model, family & typical engine config
const ICAO_TYPE_DESCRIPTIONS: Record<
  string,
  { manufacturer: string; model: string; family: string; typicalEngines?: string }
> = {
  B77W: {
    manufacturer: 'Boeing',
    model: 'Boeing 777-300ER',
    family: 'Boeing 777',
    typicalEngines: '2× GE90-115B',
  },
  B77L: {
    manufacturer: 'Boeing',
    model: 'Boeing 777-200LR / 777F',
    family: 'Boeing 777',
    typicalEngines: '2× GE90-110B1 / 115B',
  },
  B772: {
    manufacturer: 'Boeing',
    model: 'Boeing 777-200',
    family: 'Boeing 777',
    typicalEngines: '2× 涡扇发动机',
  },
  B773: {
    manufacturer: 'Boeing',
    model: 'Boeing 777-300',
    family: 'Boeing 777',
    typicalEngines: '2× 涡扇发动机',
  },
  B788: {
    manufacturer: 'Boeing',
    model: 'Boeing 787-8',
    family: 'Boeing 787',
    typicalEngines: '2× GEnx-1B / Trent 1000',
  },
  B789: {
    manufacturer: 'Boeing',
    model: 'Boeing 787-9',
    family: 'Boeing 787',
    typicalEngines: '2× GEnx-1B / Trent 1000',
  },
  B78X: {
    manufacturer: 'Boeing',
    model: 'Boeing 787-10',
    family: 'Boeing 787',
    typicalEngines: '2× GEnx-1B / Trent 1000',
  },
  B744: {
    manufacturer: 'Boeing',
    model: 'Boeing 747-400',
    family: 'Boeing 747',
    typicalEngines: '4× PW4000 / CF6-80C2 / RB211',
  },
  B748: {
    manufacturer: 'Boeing',
    model: 'Boeing 747-8',
    family: 'Boeing 747',
    typicalEngines: '4× GEnx-2B67',
  },
  B738: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-800',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-7B',
  },
  B38M: {
    manufacturer: 'Boeing',
    model: 'Boeing 737 MAX 8',
    family: 'Boeing 737',
    typicalEngines: '2× CFM LEAP-1B',
  },
  B39M: {
    manufacturer: 'Boeing',
    model: 'Boeing 737 MAX 9',
    family: 'Boeing 737',
    typicalEngines: '2× CFM LEAP-1B',
  },
  B737: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-700',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-7B',
  },
  B739: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-900',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-7B',
  },
  B763: {
    manufacturer: 'Boeing',
    model: 'Boeing 767-300',
    family: 'Boeing 767',
    typicalEngines: '2× CF6-80C2 / PW4000',
  },
  B752: {
    manufacturer: 'Boeing',
    model: 'Boeing 757-200',
    family: 'Boeing 757',
    typicalEngines: '2× RB211 / PW2000',
  },
  A359: {
    manufacturer: 'Airbus',
    model: 'Airbus A350-900',
    family: 'Airbus A350',
    typicalEngines: '2× Rolls-Royce Trent XWB-84',
  },
  A35K: {
    manufacturer: 'Airbus',
    model: 'Airbus A350-1000',
    family: 'Airbus A350',
    typicalEngines: '2× Rolls-Royce Trent XWB-97',
  },
  A388: {
    manufacturer: 'Airbus',
    model: 'Airbus A380-800',
    family: 'Airbus A380',
    typicalEngines: '4× Trent 900 / GP7200',
  },
  A332: {
    manufacturer: 'Airbus',
    model: 'Airbus A330-200',
    family: 'Airbus A330',
    typicalEngines: '2× Trent 700 / CF6 / PW4000',
  },
  A333: {
    manufacturer: 'Airbus',
    model: 'Airbus A330-300',
    family: 'Airbus A330',
    typicalEngines: '2× Trent 700 / CF6 / PW4000',
  },
  A339: {
    manufacturer: 'Airbus',
    model: 'Airbus A330-900neo',
    family: 'Airbus A330',
    typicalEngines: '2× Rolls-Royce Trent 7000',
  },
  A320: {
    manufacturer: 'Airbus',
    model: 'Airbus A320',
    family: 'Airbus A320',
    typicalEngines: '2× CFM56-5B / IAE V2500',
  },
  A20N: {
    manufacturer: 'Airbus',
    model: 'Airbus A320neo',
    family: 'Airbus A320',
    typicalEngines: '2× CFM LEAP-1A / PW1100G',
  },
  A321: {
    manufacturer: 'Airbus',
    model: 'Airbus A321',
    family: 'Airbus A320',
    typicalEngines: '2× CFM56-5B / IAE V2500',
  },
  A21N: {
    manufacturer: 'Airbus',
    model: 'Airbus A321neo',
    family: 'Airbus A320',
    typicalEngines: '2× CFM LEAP-1A / PW1100G',
  },
  A319: {
    manufacturer: 'Airbus',
    model: 'Airbus A319',
    family: 'Airbus A320',
    typicalEngines: '2× CFM56-5B / IAE V2500',
  },
  A343: {
    manufacturer: 'Airbus',
    model: 'Airbus A340-300',
    family: 'Airbus A340',
    typicalEngines: '4× CFM56-5C',
  },
  A346: {
    manufacturer: 'Airbus',
    model: 'Airbus A340-600',
    family: 'Airbus A340',
    typicalEngines: '4× Rolls-Royce Trent 556',
  },
  BCS3: {
    manufacturer: 'Airbus',
    model: 'Airbus A220-300',
    family: 'Airbus A220',
    typicalEngines: '2× PW1500G',
  },
  C919: {
    manufacturer: 'COMAC',
    model: 'COMAC C919',
    family: 'COMAC C919',
    typicalEngines: '2× CFM LEAP-1C',
  },
  AJ27: {
    manufacturer: 'COMAC',
    model: 'COMAC C909 (ARJ21)',
    family: 'COMAC C909',
    typicalEngines: '2× GE CF34-10A',
  },
  E190: {
    manufacturer: 'Embraer',
    model: 'Embraer E190',
    family: 'Embraer E-Jet',
    typicalEngines: '2× GE CF34-10E',
  },
  E195: {
    manufacturer: 'Embraer',
    model: 'Embraer E195',
    family: 'Embraer E-Jet',
    typicalEngines: '2× GE CF34-10E',
  },
  B778: {
    manufacturer: 'Boeing',
    model: 'Boeing 777-8',
    family: 'Boeing 777',
    typicalEngines: '2× GE9X',
  },
  B779: {
    manufacturer: 'Boeing',
    model: 'Boeing 777-9',
    family: 'Boeing 777',
    typicalEngines: '2× GE9X',
  },
  B742: {
    manufacturer: 'Boeing',
    model: 'Boeing 747-200',
    family: 'Boeing 747',
    typicalEngines: '4× JT9D / CF6 / RB211',
  },
  B743: {
    manufacturer: 'Boeing',
    model: 'Boeing 747-300',
    family: 'Boeing 747',
    typicalEngines: '4× JT9D / CF6 / RB211',
  },
  B74S: {
    manufacturer: 'Boeing',
    model: 'Boeing 747SP',
    family: 'Boeing 747',
    typicalEngines: '4× JT9D / RB211',
  },
  B733: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-300',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-3',
  },
  B734: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-400',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-3',
  },
  B735: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-500',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-3',
  },
  B736: {
    manufacturer: 'Boeing',
    model: 'Boeing 737-600',
    family: 'Boeing 737',
    typicalEngines: '2× CFM56-7B',
  },
  B37M: {
    manufacturer: 'Boeing',
    model: 'Boeing 737 MAX 7',
    family: 'Boeing 737',
    typicalEngines: '2× CFM LEAP-1B',
  },
  B753: {
    manufacturer: 'Boeing',
    model: 'Boeing 757-300',
    family: 'Boeing 757',
    typicalEngines: '2× RB211 / PW2000',
  },
  B762: {
    manufacturer: 'Boeing',
    model: 'Boeing 767-200',
    family: 'Boeing 767',
    typicalEngines: '2× CF6-80 / JT9D / PW4000',
  },
  B764: {
    manufacturer: 'Boeing',
    model: 'Boeing 767-400ER',
    family: 'Boeing 767',
    typicalEngines: '2× CF6-80C2',
  },
  B712: {
    manufacturer: 'Boeing',
    model: 'Boeing 717-200',
    family: 'Boeing 717',
    typicalEngines: '2× BR715',
  },
  A306: {
    manufacturer: 'Airbus',
    model: 'Airbus A300-600',
    family: 'Airbus A300',
    typicalEngines: '2× CF6-80C2 / PW4000',
  },
  A30B: {
    manufacturer: 'Airbus',
    model: 'Airbus A300B2 / B4',
    family: 'Airbus A300',
    typicalEngines: '2× CF6-50 / JT9D',
  },
  A310: {
    manufacturer: 'Airbus',
    model: 'Airbus A310',
    family: 'Airbus A310',
    typicalEngines: '2× CF6-80 / PW4000',
  },
  A318: {
    manufacturer: 'Airbus',
    model: 'Airbus A318',
    family: 'Airbus A320',
    typicalEngines: '2× CFM56-5B / PW6000',
  },
  A19N: {
    manufacturer: 'Airbus',
    model: 'Airbus A319neo',
    family: 'Airbus A320',
    typicalEngines: '2× CFM LEAP-1A / PW1100G',
  },
  A338: {
    manufacturer: 'Airbus',
    model: 'Airbus A330-800neo',
    family: 'Airbus A330',
    typicalEngines: '2× Rolls-Royce Trent 7000',
  },
  A342: {
    manufacturer: 'Airbus',
    model: 'Airbus A340-200',
    family: 'Airbus A340',
    typicalEngines: '4× CFM56-5C',
  },
  A345: {
    manufacturer: 'Airbus',
    model: 'Airbus A340-500',
    family: 'Airbus A340',
    typicalEngines: '4× Rolls-Royce Trent 553',
  },
  BCS1: {
    manufacturer: 'Airbus',
    model: 'Airbus A220-100',
    family: 'Airbus A220',
    typicalEngines: '2× PW1500G',
  },
  E170: {
    manufacturer: 'Embraer',
    model: 'Embraer E170',
    family: 'Embraer E-Jet',
    typicalEngines: '2× GE CF34-8E',
  },
  E175: {
    manufacturer: 'Embraer',
    model: 'Embraer E175',
    family: 'Embraer E-Jet',
    typicalEngines: '2× GE CF34-8E',
  },
  E290: {
    manufacturer: 'Embraer',
    model: 'Embraer E190-E2',
    family: 'Embraer E-Jet',
    typicalEngines: '2× PW1900G',
  },
  E295: {
    manufacturer: 'Embraer',
    model: 'Embraer E195-E2',
    family: 'Embraer E-Jet',
    typicalEngines: '2× PW1900G',
  },
  AT43: {
    manufacturer: 'ATR',
    model: 'ATR 42-300',
    family: 'ATR',
    typicalEngines: '2× PW120',
  },
  AT45: {
    manufacturer: 'ATR',
    model: 'ATR 42-500 / 600',
    family: 'ATR',
    typicalEngines: '2× PW127',
  },
  AT72: {
    manufacturer: 'ATR',
    model: 'ATR 72-200',
    family: 'ATR',
    typicalEngines: '2× PW124B',
  },
  AT75: {
    manufacturer: 'ATR',
    model: 'ATR 72-500',
    family: 'ATR',
    typicalEngines: '2× PW127F/M',
  },
  AT76: {
    manufacturer: 'ATR',
    model: 'ATR 72-600',
    family: 'ATR',
    typicalEngines: '2× PW127M/XT',
  },
  DH8D: {
    manufacturer: 'De Havilland Canada',
    model: 'Dash 8-400 (Q400)',
    family: 'Dash 8',
    typicalEngines: '2× PW150A',
  },
  CRJ2: {
    manufacturer: 'Bombardier',
    model: 'CRJ-200',
    family: 'Bombardier CRJ',
    typicalEngines: '2× GE CF34-3B1',
  },
  CRJ7: {
    manufacturer: 'Bombardier',
    model: 'CRJ-700',
    family: 'Bombardier CRJ',
    typicalEngines: '2× GE CF34-8C',
  },
  CRJ9: {
    manufacturer: 'Bombardier',
    model: 'CRJ-900',
    family: 'Bombardier CRJ',
    typicalEngines: '2× GE CF34-8C5',
  },
  CRJX: {
    manufacturer: 'Bombardier',
    model: 'CRJ-1000',
    family: 'Bombardier CRJ',
    typicalEngines: '2× GE CF34-8C5A1',
  },
  MD11: {
    manufacturer: 'McDonnell Douglas',
    model: 'MD-11',
    family: 'MD-11',
    typicalEngines: '3× CF6-80C2 / PW4460',
  },
  MD82: {
    manufacturer: 'McDonnell Douglas',
    model: 'MD-82',
    family: 'MD-80',
    typicalEngines: '2× JT8D-217',
  },
  MD83: {
    manufacturer: 'McDonnell Douglas',
    model: 'MD-83',
    family: 'MD-80',
    typicalEngines: '2× JT8D-219',
  },
  MD88: {
    manufacturer: 'McDonnell Douglas',
    model: 'MD-88',
    family: 'MD-80',
    typicalEngines: '2× JT8D-219',
  },
  MD90: {
    manufacturer: 'McDonnell Douglas',
    model: 'MD-90',
    family: 'MD-80',
    typicalEngines: '2× IAE V2500',
  },
  DC10: {
    manufacturer: 'McDonnell Douglas',
    model: 'DC-10',
    family: 'DC-10',
    typicalEngines: '3× CF6 / JT9D',
  },
  IL76: {
    manufacturer: 'Ilyushin',
    model: 'Ilyushin Il-76',
    family: 'Ilyushin Il-76',
    typicalEngines: '4× D-30KP / PS-90A',
  },
  IL96: {
    manufacturer: 'Ilyushin',
    model: 'Ilyushin Il-96',
    family: 'Ilyushin Il-96',
    typicalEngines: '4× PS-90A',
  },
  SU95: {
    manufacturer: 'Sukhoi',
    model: 'Sukhoi Superjet 100',
    family: 'Sukhoi Superjet 100',
    typicalEngines: '2× SaM146',
  },
  A124: {
    manufacturer: 'Antonov',
    model: 'Antonov An-124',
    family: 'Antonov An-124',
    typicalEngines: '4× D-18T',
  },
};

// Note: All aircraft records come strictly from the authentic tar1090-db & ADSBexchange
// global registries (635,000+ aircraft), live online aviation registries, and user CSV/edits.
// No hardcoded synthetic seed airframes are injected so real registrations (e.g. B-209M B737-800)
// are never overwritten with inaccurate data.

// OCR character confusion map for 1-edit-distance offline aircraft registration auto-correction
const OCR_CONFUSIONS: Record<string, string[]> = {
  '0': ['O', 'D', 'Q'],
  O: ['0', 'D', 'Q'],
  D: ['0', 'O', 'B'],
  '8': ['B', 'S', '3', '6', '9'],
  B: ['8', 'R', 'D'],
  '1': ['I', 'L', '7'],
  I: ['1', 'L', 'T', 'U'],
  L: ['1', 'I'],
  '5': ['S', '6', '3'],
  S: ['5'],
  '2': ['Z'],
  Z: ['2'],
  '3': ['8', '9', '5'],
  '6': ['G', '8', '9', '5'],
  '9': ['6', '8', '3', '7'],
  G: ['6', 'C'],
  C: ['G', 'O'],
  H: ['N', 'M'],
  N: ['H', 'M'],
  M: ['N', 'H'],
  F: ['E', 'P'],
  E: ['F'],
  K: ['X', 'R'],
  X: ['K'],
  P: ['R', 'F'],
  R: ['P', 'B', 'K'],
  V: ['U', 'Y'],
  Y: ['V', 'T'],
  U: ['V', 'I'],
  Q: ['O', '0'],
  '7': ['1', 'T', '9'],
  T: ['7', 'I'],
};

// High-frequency twin-character confusions allowed for 2-edit-distance OCR correction
const HIGH_CONFUSION_OCR_TWINS: Record<string, string[]> = {
  '0': ['O', 'D', 'Q'],
  O: ['0', 'D', 'Q'],
  D: ['0', 'O'],
  Q: ['0', 'O'],
  '1': ['I', 'L', '7'],
  I: ['1', 'L'],
  L: ['1', 'I'],
  '8': ['B'],
  B: ['8'],
  '5': ['S'],
  S: ['5'],
  '2': ['Z'],
  Z: ['2'],
  '6': ['G'],
  G: ['6'],
};

function clampStr(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

export function normalizeReg(raw: string): string {
  const upper = raw
    .trim()
    .toUpperCase()
    .replace(/[－—–]/g, '-')
    .replace(/\s+/g, '');
  if (/^\d{2}\+\d{2}$/.test(upper)) {
    return upper;
  }
  const cleaned = upper.replace(/[^A-Z0-9-]/g, '');
  if (!cleaned || cleaned === 'UNKNOWN' || cleaned === 'NONE' || cleaned === 'N/A') {
    return '未识别';
  }
  return cleaned.slice(0, 32);
}

/**
 * Formats standard hyphenated civil registrations when entered without hyphen
 * (e.g. B2006 -> B-2006, B308M -> B-308M, DAIAP -> D-AIAP, VHOQA -> VH-OQA)
 * while leaving non-hyphenated schemes (N787BA, JA873A, HL7614) untouched.
 */
function canonicalizeHyphenatedReg(raw: string): string {
  const reg = normalizeReg(raw);
  if (reg === '未识别' || reg.includes('-')) return reg;
  if (/^[BDFGIC][A-Z0-9]{3,5}$/.test(reg)) {
    return `${reg[0]}-${reg.slice(1)}`;
  }
  if (
    /^(VH|ZK|9V|9M|9H|9A|9K|9G|9J|9L|9N|HS|PK|RP|VN|VT|SU|TC|OH|OY|LN|SE|PH|OO|OE|HB|EC|EI|CS|SP|OK|HA|YR|LZ|SX|A6|A7|A4|A9|HZ|ET|ZS|CC|LV|PR|PP|PT|XA|XB|XC|RA|RF|UR|EW|UP|UK|EP|AP|S2|S5|OM|YU|4O|4R|4X|JY|OD|CN|TS|5A|7T|5H|5Y|5N|HK|HC|HP|YV|OB|CX|TF|YL|ES|LY|T7|P4)[A-Z0-9]{2,5}$/.test(
      reg
    )
  ) {
    return `${reg.slice(0, 2)}-${reg.slice(2)}`;
  }
  return reg;
}

export function computeAircraftAgeText(
  builtOrFirstFlight?: string,
  referenceDate?: string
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

function decodeShortTypeToEngines(shortType: string): string {
  const s = shortType.trim().toUpperCase();
  if (!/^[A-Z]\d[JTPER]$/.test(s)) return '';
  const count = s[1];
  const propMap: Record<string, string> = {
    J: '涡扇/喷气发动机',
    T: '涡桨发动机',
    P: '活塞发动机',
    E: '电驱推进',
    R: '火箭推进',
  };
  return `${count}× ${propMap[s[2]] || '发动机'}`;
}

export function deriveAircraftFamilyFromText(model: string, manufacturer = ''): string {
  const m = model.trim();
  if (!m) return '未分类';
  if (/A350|A35[9K]/i.test(m)) return 'Airbus A350';
  if (/A380|A388/i.test(m)) return 'Airbus A380';
  if (/A330|A33[2389]/i.test(m)) return 'Airbus A330';
  if (/A340|A34[2356]/i.test(m)) return 'Airbus A340';
  if (/A32[01]|A31[89]|A20N|A21N/i.test(m)) return 'Airbus A320';
  if (/A220|BCS[13]/i.test(m)) return 'Airbus A220';
  if (/787|B78[89X]/i.test(m)) return 'Boeing 787';
  if (/777|B77[23WL]/i.test(m)) return 'Boeing 777';
  if (/747|B74[12348]/i.test(m)) return 'Boeing 747';
  if (/767|B76[234]/i.test(m)) return 'Boeing 767';
  if (/757|B75[23]/i.test(m)) return 'Boeing 757';
  if (/737|B73[23456789]|B3[789]M/i.test(m)) return 'Boeing 737';
  if (/C919/i.test(m)) return 'COMAC C919';
  if (/ARJ21|C909|AJ27/i.test(m)) return 'COMAC C909';
  if (/E19[05]|E17[05]|ERJ/i.test(m)) return 'Embraer E-Jet';
  if (/MD-?11/i.test(m)) return 'MD-11';
  if (/CRJ/i.test(m)) return 'Bombardier CRJ';
  if (/ATR/i.test(m)) return 'ATR';
  const parts = m.split(/\s+/);
  if (parts.length >= 2) return `${parts[0]} ${parts[1].split('-')[0]}`.slice(0, 64);
  return (manufacturer ? `${manufacturer} ${m.split('-')[0]}` : m).slice(0, 64);
}

function extractCanonicalFamilyKey(text: string): string {
  const s = text.toUpperCase();
  if (!s || s === '未分类' || s === '未知机型') return '';
  if (/747|B74[12348S]/.test(s)) return 'B747';
  if (/777|B77[2389WL]/.test(s)) return 'B777';
  if (/787|B78[89X]/.test(s)) return 'B787';
  if (/737|B73[2-9]|B3[789]M/.test(s)) return 'B737';
  if (/767|B76[234]/.test(s)) return 'B767';
  if (/757|B75[23]/.test(s)) return 'B757';
  if (/717|B712/.test(s)) return 'B717';
  if (/A350|A35[9K]/.test(s)) return 'A350';
  if (/A380|A388/.test(s)) return 'A380';
  if (/A330|A33[2389]/.test(s)) return 'A330';
  if (/A340|A34[2356]/.test(s)) return 'A340';
  if (/A32[01]|A31[89]|A19N|A20N|A21N/.test(s)) return 'A320';
  if (/A310/.test(s)) return 'A310';
  if (/A300|A30[6B]/.test(s)) return 'A300';
  if (/A220|BCS[13]/.test(s)) return 'A220';
  if (/C919/.test(s)) return 'C919';
  if (/C909|ARJ21|AJ27/.test(s)) return 'C909';
  if (/E19[05]|E17[05]|E29[05]|EMBRAER|ERJ/.test(s)) return 'EJET';
  if (/MD-?11/.test(s)) return 'MD11';
  if (/MD-?8[0-9]|MD-?90/.test(s)) return 'MD80';
  if (/DC-?10/.test(s)) return 'DC10';
  if (/CRJ/.test(s)) return 'CRJ';
  if (/ATR|AT4[35]|AT7[256]/.test(s)) return 'ATR';
  if (/DASH\s*8|Q400|DH8[A-D]/.test(s)) return 'DASH8';
  if (/SU95|SUPERJET/.test(s)) return 'SU95';
  if (/IL-?76/.test(s)) return 'IL76';
  if (/IL-?96/.test(s)) return 'IL96';
  if (/AN-?124|A124/.test(s)) return 'AN124';
  if (/GLF[2-7]|GULFSTREAM|GLEX|GLOBAL\s*[5678]\d{3}|CL[36]0|CHALLENGER|C56X|C680|CITATION|F2TH|FA7X|FA8X|FALCON|E55P|PHENOM|LJ45|LEARJET|PC12|HAWKER|LEGACY/.test(s)) {
    return 'BIZJET';
  }
  if (/C172|C182|C208|CESSNA|PA28|PA44|PIPER|CIRRUS|SR2[02]|DIAMOND|DA4[02]|BEECH|BE20|KING\s*AIR/.test(s)) {
    return 'GA_PROP';
  }
  if (/HELI|R44|R66|EC135|EC145|H135|H145|AS350|S76|S92|AW139|BELL\s*\d|MI-?8|MI-?17/.test(s)) {
    return 'HELI';
  }
  return '';
}

function detectFamilyConflict(
  visualFamily: string | undefined,
  visualModel: string | undefined,
  record: LocalFleetRecord
): { conflict: boolean; detail?: string } {
  const visKey = extractCanonicalFamilyKey(`${visualFamily || ''} ${visualModel || ''}`);
  const dbKey = extractCanonicalFamilyKey(
    `${record.aircraftFamily || ''} ${record.aircraftModel || ''} ${record.icaoTypeCode || ''}`
  );
  if (!visKey || !dbKey) return { conflict: false };
  if (visKey !== dbKey) {
    return {
      conflict: true,
      detail: `机型冲突：视觉判别为 ${visKey}，但机队库登记为 ${dbKey} (${record.aircraftModel || record.icaoTypeCode})`,
    };
  }
  return { conflict: false };
}

/**
 * Checks historical registration reuse: rejects a database record whose aircraft
 * was built/first-flown AFTER the photograph's EXIF capture date (with a 180-day
 * pre-delivery/test-flight grace window when month/day is present).
 */
function detectHistoricalDateConflict(
  capturedDate: string | undefined,
  record: LocalFleetRecord
): { conflict: boolean; detail?: string } {
  const capRaw = (capturedDate || '').trim();
  const capMatch = capRaw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!capMatch) return { conflict: false };

  const capYear = Number(capMatch[1]);
  const capMonth = Number(capMatch[2]);
  const capDay = Number(capMatch[3]);
  if (!Number.isFinite(capYear) || capYear < 1930 || capYear > 2100) return { conflict: false };
  const capMs = Date.UTC(capYear, capMonth - 1, capDay);

  const builtRaw = (record.firstFlightDate || record.builtDate || '').trim();
  const builtMatch = builtRaw.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/);
  if (!builtMatch) return { conflict: false };

  const builtYear = Number(builtMatch[1]);
  if (!Number.isFinite(builtYear) || builtYear < 1930 || builtYear > 2100) return { conflict: false };

  const hasMonth = Boolean(builtMatch[2]);
  if (!hasMonth) {
    // Only build year known: strictly reject if photo was captured in an earlier calendar year
    if (capYear < builtYear) {
      return {
        conflict: true,
        detail: `历史注册号重用冲突：照片拍摄于 ${capRaw.slice(0, 10)}，早于当前库中 ${record.registration} (${record.aircraftModel || record.icaoTypeCode || '现役机'}) 出厂年份 ${builtYear}（该注册号当时可能属于更早的旧机）`,
      };
    }
    return { conflict: false };
  }

  const builtMonth = Math.max(1, Math.min(12, Number(builtMatch[2])));
  const builtDay = builtMatch[3] ? Math.max(1, Math.min(31, Number(builtMatch[3]))) : 1;
  const builtMs = Date.UTC(builtYear, builtMonth - 1, builtDay);
  const graceMs = 180 * 24 * 3600 * 1000;
  if (capMs < builtMs - graceMs) {
    return {
      conflict: true,
      detail: `历史注册号重用冲突：照片拍摄于 ${capRaw.slice(0, 10)}，早于当前库中 ${record.registration} (${record.aircraftModel || record.icaoTypeCode || '现役机'}) 首飞/出厂日期 ${builtRaw}（该注册号当时可能属于更早的旧机）`,
    };
  }
  return { conflict: false };
}

function airlineOverlapScore(visualAirline: string | undefined, dbAirline: string | undefined): number {
  if (!visualAirline || !dbAirline) return 0;
  const v = visualAirline.toLowerCase();
  const d = dbAirline.toLowerCase();
  if (v.includes('未知') || d.includes('未知')) return 0;
  const tokens = v.match(/[a-z]{4,}/g) || [];
  for (const tok of tokens) {
    if (tok === 'airlines' || tok === 'airways' || tok === 'air' || tok === 'cargo') continue;
    if (d.includes(tok)) return 5;
  }
  const pairs: Array<[string, string]> = [
    ['国航', 'air china'],
    ['国际航空', 'air china'],
    ['东航', 'china eastern'],
    ['东方航空', 'china eastern'],
    ['南航', 'china southern'],
    ['南方航空', 'china southern'],
    ['国泰', 'cathay'],
    ['国泰货运', 'cathay'],
    ['海航', 'hainan'],
    ['厦航', 'xiamen'],
    ['深航', 'shenzhen'],
    ['川航', 'sichuan'],
    ['全日空', 'nippon'],
    ['ana', 'all nippon'],
    ['日航', 'japan airlines'],
    ['jal', 'japan airlines'],
    ['汉莎', 'lufthansa'],
    ['新航', 'singapore'],
    ['新加坡', 'singapore'],
    ['阿联酋', 'emirates'],
    ['卡塔尔', 'qatar'],
    ['大韩', 'korean'],
    ['韩亚', 'asiana'],
    ['长荣', 'eva'],
    ['中华航空', 'china airlines'],
    ['华航', 'china airlines'],
    ['香港航空', 'hong kong airlines'],
    ['香港货运航空', 'hong kong air cargo'],
    ['香港快运', 'hk express'],
    ['顺丰', 'sf airlines'],
    ['吉祥', 'juneyao'],
    ['春秋', 'spring'],
    ['联航', 'united'],
    ['美联航', 'united'],
    ['达美', 'delta'],
    ['美航', 'american'],
    ['英航', 'british'],
    ['法航', 'air france'],
    ['荷航', 'klm'],
    ['联邦快递', 'fedex'],
    ['ups', 'ups'],
    ['usaf', 'united states air force'],
    ['raf', 'royal air force'],
    ['jasdf', 'japan air self'],
  ];
  for (const [zh, en] of pairs) {
    if ((v.includes(zh) && d.includes(en)) || (d.includes(zh) && v.includes(en))) return 5;
  }
  const equivGroups: string[][] = [
    ['luftwaffe', 'german air force', 'german government', 'bundesrepublik', 'flugbereitschaft', 'gaf', '德国政府', '德国空军'],
  ];
  for (const group of equivGroups) {
    if (group.some((alias) => v.includes(alias)) && group.some((alias) => d.includes(alias))) {
      return 5;
    }
  }
  return 0;
}

function getVisualSilhouetteClass(familyKey: string): string {
  switch (familyKey) {
    case 'A350':
    case 'A330':
    case 'A310':
    case 'A300':
    case 'A340':
    case 'A380':
    case 'B787':
    case 'B777':
    case 'B767':
    case 'B747':
    case 'MD11':
    case 'DC10':
    case 'IL96':
      return 'WIDEBODY';
    case 'A320':
    case 'A220':
    case 'B737':
    case 'B757':
    case 'B717':
    case 'C919':
    case 'C909':
    case 'EJET':
    case 'CRJ':
    case 'MD80':
    case 'SU95':
      return 'NARROWBODY';
    case 'ATR':
    case 'DASH8':
      return 'TURBOPROP';
    case 'BIZJET':
      return 'BIZJET';
    case 'IL76':
    case 'AN124':
      return 'HEAVY_PROP';
    default:
      return familyKey || '';
  }
}

function areFamiliesVisuallyConfusable(visKey: string, dbKey: string): boolean {
  if (!visKey || !dbKey) return true;
  if (visKey === dbKey) return true;
  const visCls = getVisualSilhouetteClass(visKey);
  const dbCls = getVisualSilhouetteClass(dbKey);
  return Boolean(visCls && dbCls && visCls === dbCls);
}

function hasExplicitAirlineConflict(visualAirline: string | undefined, dbAirline: string | undefined): boolean {
  const v = (visualAirline || '').trim().toLowerCase();
  const d = (dbAirline || '').trim().toLowerCase();
  if (!v || !d || v === '未知航司' || d === '未知航司' || v.includes('unknown') || d.includes('unknown') || v.includes('private') || d.includes('private')) {
    return false;
  }
  if (airlineOverlapScore(visualAirline, dbAirline) > 0) return false;
  const stopWords = new Set(['air', 'airline', 'airlines', 'airways', 'aviation', 'cargo', 'express', 'international', 'fleet', 'force', 'government', 'services', 'service', 'corp', 'ltd', 'inc']);
  const vWords = (v.match(/[a-z]{3,}/g) || []).filter((w) => !stopWords.has(w));
  const dWords = (d.match(/[a-z]{3,}/g) || []).filter((w) => !stopWords.has(w));
  for (const vw of vWords) {
    if (dWords.some((dw) => dw.includes(vw) || vw.includes(dw))) return false;
  }
  return true;
}

/**
 * Merges incoming record into fleetIndex while preserving rich metadata fields
 * (builtDate, firstFlightDate, msn, lineNumber, icaoHex, engines, operatorIcao)
 * from previously loaded sources instead of clobbering them with undefined.
 */
function indexRecord(record: LocalFleetRecord, preferIncoming = true) {
  const rawNorm = normalizeReg(record.registration);
  if (rawNorm === '未识别') return;
  const compactIncoming = rawNorm.replace(/[-+]/g, '');
  const existingCanonical = compactIncoming ? compactIndex.get(compactIncoming) : undefined;
  const reg =
    existingCanonical &&
    ((existingCanonical.includes('+') && !rawNorm.includes('+')) ||
      (/[-+]/.test(existingCanonical) && !/[-+]/.test(rawNorm)))
      ? existingCanonical
      : rawNorm;
  const existing = fleetIndex.get(reg);

  const incomingFamily = extractCanonicalFamilyKey(
    `${record.aircraftFamily || ''} ${record.aircraftModel || ''} ${record.icaoTypeCode || ''}`
  );
  const existingFamily = existing
    ? extractCanonicalFamilyKey(
        `${existing.aircraftFamily || ''} ${existing.aircraftModel || ''} ${existing.icaoTypeCode || ''}`
      )
    : '';
  const familyOverriddenByIncoming = Boolean(
    existing &&
      preferIncoming &&
      incomingFamily &&
      existingFamily &&
      incomingFamily !== existingFamily
  );

  const pick = (inc?: string, cur?: string): string | undefined => {
    const iVal = inc?.trim();
    const cVal = cur?.trim();
    if (preferIncoming) return iVal || cVal || undefined;
    return cVal || iVal || undefined;
  };

  const pickTypeField = (inc?: string, cur?: string): string | undefined => {
    if (familyOverriddenByIncoming) {
      return inc?.trim() || undefined;
    }
    return pick(inc, cur);
  };

  const merged: LocalFleetRecord = existing
    ? {
        registration: reg,
        icaoHex: pick(record.icaoHex, existing.icaoHex)?.toUpperCase(),
        icaoTypeCode: pickTypeField(record.icaoTypeCode, existing.icaoTypeCode),
        aircraftModel: pickTypeField(record.aircraftModel, existing.aircraftModel),
        aircraftFamily: pickTypeField(record.aircraftFamily, existing.aircraftFamily),
        manufacturer: pickTypeField(record.manufacturer, existing.manufacturer),
        airline: familyOverriddenByIncoming
          ? record.airline?.trim() || existing.airline
          : pick(record.airline, existing.airline),
        operatorIcao: familyOverriddenByIncoming
          ? record.operatorIcao?.trim().toUpperCase() || undefined
          : pick(record.operatorIcao, existing.operatorIcao)?.toUpperCase(),
        cn: familyOverriddenByIncoming ? record.cn || record.msn : pick(record.cn || record.msn, existing.cn || existing.msn),
        msn: familyOverriddenByIncoming ? record.msn || record.cn : pick(record.msn || record.cn, existing.msn || existing.cn),
        lineNumber: familyOverriddenByIncoming ? record.lineNumber : pick(record.lineNumber, existing.lineNumber),
        builtDate: familyOverriddenByIncoming ? record.builtDate : pick(record.builtDate, existing.builtDate),
        firstFlightDate: familyOverriddenByIncoming ? record.firstFlightDate : pick(record.firstFlightDate, existing.firstFlightDate),
        engines: pickTypeField(record.engines, existing.engines),
        planespottersLink: pick(record.planespottersLink, existing.planespottersLink),
        source: preferIncoming ? record.source : existing.source,
      }
    : {
        ...record,
        registration: reg,
        icaoHex: record.icaoHex?.trim().toUpperCase() || undefined,
        operatorIcao: record.operatorIcao?.trim().toUpperCase() || undefined,
        cn: record.cn || record.msn || undefined,
        msn: record.msn || record.cn || undefined,
      };

  fleetIndex.set(reg, merged);
  const compact = reg.replace(/[-+]/g, '');
  if (compact.length >= 3) {
    compactIndex.set(compact, reg);
  }
}

function lookupDirectInLocalIndex(rawReg: string): LocalFleetRecord | null {
  const reg = normalizeReg(rawReg);
  if (reg === '未识别') return null;
  const exact = fleetIndex.get(reg);
  if (exact) return exact;
  const canonical = canonicalizeHyphenatedReg(reg);
  if (canonical !== reg) {
    const canonExact = fleetIndex.get(canonical);
    if (canonExact) return canonExact;
  }
  const compact = reg.replace(/[-+]/g, '');
  const canonicalKey = compactIndex.get(compact);
  if (canonicalKey) {
    return fleetIndex.get(canonicalKey) || null;
  }
  return null;
}

function buildVerifyRichFields(rec: LocalFleetRecord, capturedDate?: string) {
  const knownType = rec.icaoTypeCode ? ICAO_TYPE_DESCRIPTIONS[rec.icaoTypeCode] : undefined;
  const builtOrFirst = rec.builtDate || rec.firstFlightDate;
  const ageText = computeAircraftAgeText(builtOrFirst, capturedDate);
  return {
    aircraftModel: rec.aircraftModel || knownType?.model,
    aircraftFamily:
      rec.aircraftFamily ||
      knownType?.family ||
      (rec.aircraftModel ? deriveAircraftFamilyFromText(rec.aircraftModel, rec.manufacturer) : undefined),
    icaoTypeCode: rec.icaoTypeCode,
    manufacturer: rec.manufacturer || knownType?.manufacturer,
    airline: rec.airline,
    operatorIcao: rec.operatorIcao,
    cn: rec.cn || rec.msn,
    msn: rec.msn || rec.cn,
    lineNumber: rec.lineNumber,
    builtDate: rec.builtDate,
    firstFlightDate: rec.firstFlightDate,
    aircraftAgeText: ageText || undefined,
    icaoHex: rec.icaoHex,
    engines: rec.engines || knownType?.typicalEngines,
    planespottersLink: rec.planespottersLink,
  };
}

interface OcrCandidate {
  reg: string;
  editDistance: 0 | 1 | 2;
}

/**
 * Generates controlled OCR confusion candidates up to edit distance 2:
 * - editDistance 0: pure hyphen canonicalization (B2006 -> B-2006)
 * - editDistance 1: full OCR confusion map substitutions
 * - editDistance 2: high-confusion twin substitutions (O/0/D/Q, I/1/L, B/8, S/5, Z/2, G/6)
 *   so 2-char mistakes like B-2OO6 -> B-2006 resolve accurately while staying bounded (<140 candidates).
 */
function generateOcrConfusionCandidates(rawReg: string): OcrCandidate[] {
  const reg = canonicalizeHyphenatedReg(rawReg);
  if (reg === '未识别' || reg.length < 3) return [];
  const seen = new Map<string, 0 | 1 | 2>();

  const addCand = (cand: string, dist: 0 | 1 | 2) => {
    if (cand === normalizeReg(rawReg)) return;
    const prev = seen.get(cand);
    if (prev === undefined || dist < prev) {
      seen.set(cand, dist);
    }
  };

  if (reg !== normalizeReg(rawReg)) {
    addCand(reg, 0);
  }

  // 1-edit candidates
  for (let i = 0; i < reg.length; i++) {
    const ch = reg[i];
    if (ch === '-') continue;
    const alts = OCR_CONFUSIONS[ch];
    if (!alts) continue;
    for (const alt of alts) {
      const candidate = reg.slice(0, i) + alt + reg.slice(i + 1);
      if (candidate !== reg) {
        addCand(candidate, 1);
      }
    }
  }

  // 2-edit candidates restricted to high-confusion visual twin pairs (e.g. B-2OO6 -> B-2006)
  const twinPositions: Array<{ idx: number; alts: string[] }> = [];
  for (let i = 0; i < reg.length; i++) {
    const ch = reg[i];
    if (ch === '-') continue;
    const alts = HIGH_CONFUSION_OCR_TWINS[ch];
    if (alts && alts.length > 0) {
      twinPositions.push({ idx: i, alts });
    }
  }

  let twoEditCount = 0;
  const MAX_TWO_EDIT = 120;
  for (let a = 0; a < twinPositions.length && twoEditCount < MAX_TWO_EDIT; a++) {
    for (let b = a + 1; b < twinPositions.length && twoEditCount < MAX_TWO_EDIT; b++) {
      const posA = twinPositions[a];
      const posB = twinPositions[b];
      for (const altA of posA.alts) {
        for (const altB of posB.alts) {
          if (twoEditCount >= MAX_TWO_EDIT) break;
          const candidate =
            reg.slice(0, posA.idx) +
            altA +
            reg.slice(posA.idx + 1, posB.idx) +
            altB +
            reg.slice(posB.idx + 1);
          if (candidate !== reg && !seen.has(candidate)) {
            addCand(candidate, 2);
            twoEditCount++;
          }
        }
      }
    }
  }

  return Array.from(seen.entries())
    .map(([candReg, editDistance]) => ({ reg: candReg, editDistance }))
    .sort((x, y) => x.editDistance - y.editDistance);
}

function parseTar1090CsvBuffer(gzBuffer: Buffer): number {
  const text = zlib.gunzipSync(gzBuffer).toString('utf8');
  const lines = text.split(/\r?\n/);
  let count = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const parts = line.split(';');
    if (parts.length < 2) continue;
    const regRaw = parts[1]?.trim();
    if (!regRaw) continue;
    const reg = normalizeReg(regRaw);
    if (reg === '未识别') continue;

    const icaoHex = parts[0]?.trim().toUpperCase().slice(0, 16) || '';
    const icaoType = (parts[2]?.trim() || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    const desc = (parts[4]?.trim() || '').slice(0, 120);
    const col5 = (parts[5]?.trim() || '').slice(0, 100);
    const col6 = (parts[6]?.trim() || '').slice(0, 100);
    const builtDate = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(col5) ? col5 : '';
    const operator = col6 || (!builtDate ? col5 : '');

    const knownType = icaoType ? ICAO_TYPE_DESCRIPTIONS[icaoType] : undefined;
    const model = desc || knownType?.model || icaoType || '';
    const manufacturer =
      knownType?.manufacturer ||
      (model.toLowerCase().includes('boeing')
        ? 'Boeing'
        : model.toLowerCase().includes('airbus')
          ? 'Airbus'
          : model.toLowerCase().includes('comac')
            ? 'COMAC'
            : model.toLowerCase().includes('embraer')
              ? 'Embraer'
              : '');
    const family = knownType?.family || (model ? deriveAircraftFamilyFromText(model, manufacturer) : '');

    indexRecord(
      {
        registration: reg,
        icaoHex: icaoHex || undefined,
        icaoTypeCode: icaoType || undefined,
        aircraftModel: model || undefined,
        aircraftFamily: family || undefined,
        manufacturer: manufacturer || undefined,
        airline: operator || undefined,
        builtDate: builtDate || undefined,
        engines: knownType?.typicalEngines,
        source: 'tar1090-db',
      },
      true
    );
    count++;
  }
  return count;
}

/**
 * Parses ADSBexchange basic-ac-db.json.gz (~15.6 MB, 648k+ aircraft, 333k+ with build year,
 * registered owner/operator, manufacturer, model, ICAO24 hex, and engine class short_type).
 */
function parseRichAcDbBuffer(gzBuffer: Buffer): { total: number; withYear: number } {
  const text = zlib.gunzipSync(gzBuffer).toString('utf8');
  const lines = text.split(/\r?\n/);
  let total = 0;
  let withYear = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line[0] !== '{') continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const regRaw = typeof obj.reg === 'string' ? obj.reg.trim() : '';
    if (!regRaw || regRaw === 'GND') continue;
    const reg = normalizeReg(regRaw);
    if (reg === '未识别') continue;

    const icaoHex = clampStr(obj.icao, 16).toUpperCase();
    const icaoType = clampStr(obj.icaotype, 16)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const yearRaw =
      typeof obj.year === 'number'
        ? String(obj.year)
        : typeof obj.year === 'string'
          ? obj.year.trim()
          : '';
    const builtDate = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(yearRaw) ? yearRaw : '';
    if (builtDate) withYear++;

    const mfg = clampStr(obj.manufacturer, 64);
    const modelRaw = clampStr(obj.model, 100);
    const ownop = clampStr(obj.ownop, 100);
    const shortType = clampStr(obj.short_type, 8);

    const knownType = icaoType ? ICAO_TYPE_DESCRIPTIONS[icaoType] : undefined;
    const combinedModel =
      modelRaw && mfg && !modelRaw.toLowerCase().startsWith(mfg.toLowerCase())
        ? `${mfg} ${modelRaw}`.slice(0, 120)
        : modelRaw || knownType?.model || icaoType;
    const family =
      knownType?.family || (combinedModel ? deriveAircraftFamilyFromText(combinedModel, mfg) : '');
    const engines = knownType?.typicalEngines || decodeShortTypeToEngines(shortType);

    indexRecord(
      {
        registration: reg,
        icaoHex: icaoHex || undefined,
        icaoTypeCode: icaoType || undefined,
        aircraftModel: combinedModel || undefined,
        aircraftFamily: family || undefined,
        manufacturer: mfg || knownType?.manufacturer || undefined,
        airline: ownop || undefined,
        builtDate: builtDate || undefined,
        engines: engines || undefined,
        source: 'rich-db',
      },
      // Prefer rich-db fields where tar1090 lacked them (year, ownop, mfg), while preserving cleaner tar1090 descriptions
      false
    );

    // Ensure newly available year/owner/engines are always merged in
    const current = fleetIndex.get(reg);
    if (current) {
      if (builtDate && !current.builtDate) current.builtDate = builtDate;
      if (ownop && !current.airline) current.airline = ownop;
      if (engines && !current.engines) current.engines = engines;
      if (icaoHex && !current.icaoHex) current.icaoHex = icaoHex;
    }

    total++;
  }

  return { total, withYear };
}

export async function initFleetDatabase(): Promise<void> {
  if (initialized) return;
  initialized = true;

  // 1. Load persisted daily auto-update preference if present
  try {
    const metaRaw = await fs.readFile(SYNC_META_PATH, 'utf8');
    const meta = JSON.parse(metaRaw) as {
      autoDailyUpdateEnabled?: boolean;
      lastSyncedAt?: string;
    };
    if (typeof meta.autoDailyUpdateEnabled === 'boolean') {
      autoDailyUpdateEnabled = meta.autoDailyUpdateEnabled;
    }
    if (typeof meta.lastSyncedAt === 'string' && meta.lastSyncedAt) {
      syncedAt = meta.lastSyncedAt;
    }
  } catch {
    // Use defaults (autoDailyUpdateEnabled = true)
  }

  // 3. Load cached tar1090-db from disk if already synced
  try {
    const stat = await fs.stat(TAR1090_CACHE_PATH);
    if (stat.size > 1000) {
      const gzBuf = await fs.readFile(TAR1090_CACHE_PATH);
      tar1090Count = parseTar1090CsvBuffer(gzBuf);
      tar1090DiskBytes = stat.size;
      if (!syncedAt || stat.mtime.toISOString() > syncedAt) {
        syncedAt = stat.mtime.toISOString();
      }
      console.log(
        `[Tailog FleetDB] Loaded ${tar1090Count} global aircraft from tar1090-db (${(stat.size / 1024 / 1024).toFixed(1)} MB)`
      );
    }
  } catch {
    // Not synced yet
  }

  // 4. Load cached ADSBexchange rich metadata DB (built year, owner, engines) if present
  try {
    const stat = await fs.stat(RICH_DB_CACHE_PATH);
    if (stat.size > 1000) {
      const gzBuf = await fs.readFile(RICH_DB_CACHE_PATH);
      const parsed = parseRichAcDbBuffer(gzBuf);
      richDbCount = parsed.total;
      richDbWithYearCount = parsed.withYear;
      richDbDiskBytes = stat.size;
      if (!syncedAt || stat.mtime.toISOString() > syncedAt) {
        syncedAt = stat.mtime.toISOString();
      }
      console.log(
        `[Tailog FleetDB] Enriched ${richDbCount} records (${richDbWithYearCount} with built year) from local rich DB (${(stat.size / 1024 / 1024).toFixed(1)} MB)`
      );
    }
  } catch {
    // Not synced yet
  }

  // 4. Load user custom CSV & online cache overlay records (sanitizing legacy unhyphenated keys)
  try {
    const overlayText = await fs.readFile(CUSTOM_OVERLAY_PATH, 'utf8');
    const items = JSON.parse(overlayText) as LocalFleetRecord[];
    if (Array.isArray(items)) {
      for (const item of items) {
        if (!item || !item.registration) continue;
        const normalizedKey = canonicalizeHyphenatedReg(item.registration);
        if (normalizedKey === '未识别') continue;
        // Never allow an incomplete online-cache stub (without model/icaoTypeCode) to clobber real tar1090/richDb types
        const hasTypeInfo = Boolean(item.aircraftModel || item.icaoTypeCode);
        const sanitizedItem: LocalFleetRecord = {
          ...item,
          registration: normalizedKey,
        };
        indexRecord(sanitizedItem, item.source === 'custom-csv' || hasTypeInfo);
        if (item.source === 'custom-csv') customCount++;
        else if (item.source === 'online-cache') onlineCachedCount++;
      }
    }
  } catch {
    // No custom overlay yet
  }
}

async function persistSyncMeta(): Promise<void> {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(
      SYNC_META_PATH,
      JSON.stringify(
        {
          autoDailyUpdateEnabled,
          lastSyncedAt: syncedAt,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // Non-fatal on read-only FS
  }
}

function computeNextAutoSyncAt(): string | null {
  if (!autoDailyUpdateEnabled) return null;
  if (!syncedAt || tar1090Count === 0 || richDbCount === 0) {
    return new Date().toISOString();
  }
  const lastMs = Date.parse(syncedAt);
  if (!Number.isFinite(lastMs)) return new Date().toISOString();
  return new Date(lastMs + DAILY_SYNC_INTERVAL_MS).toISOString();
}

export function getFleetDbStatus(): FleetDbStatus {
  return {
    loadedCount: fleetIndex.size,
    tar1090Count,
    richDbCount,
    richDbWithYearCount,
    customCount,
    onlineCachedCount,
    diskSizeBytes: tar1090DiskBytes + richDbDiskBytes,
    richDbDiskBytes,
    syncedAt,
    tar1090Loaded: tar1090Count > 0,
    richDbLoaded: richDbCount > 0,
    autoDailyUpdateEnabled,
    syncing: Boolean(activeSyncPromise),
    nextAutoSyncAt: computeNextAutoSyncAt(),
    lastAutoSyncError,
  };
}

async function downloadGzipArchive(url: string, label: string, timeoutMs = 45_000): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Tailog-Aviation-Archive/2.0',
      },
    });
    if (!res.ok) {
      throw new Error(`下载 ${label} 失败 (HTTP ${res.status})`);
    }
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`${label} 文件体积超出安全上限`);
    }
    const gzBuf = Buffer.from(arrayBuf);
    if (gzBuf.length < 100 || gzBuf[0] !== 0x1f || gzBuf[1] !== 0x8b) {
      throw new Error(`${label} 不是有效的 gzip 压缩包`);
    }
    return gzBuf;
  } finally {
    clearTimeout(timer);
  }
}

async function writeFileAtomic(targetPath: string, data: Buffer): Promise<void> {
  const tmpPath = `${targetPath}.tmp`;
  await fs.writeFile(tmpPath, data);
  await fs.rename(tmpPath, targetPath);
}

/**
 * Downloads & caches both official open global aircraft archives:
 * 1) tar1090-db aircraft.csv.gz (~8.8 MB, 596k+ civil aircraft)
 * 2) ADSBexchange basic-ac-db.json.gz (~15.6 MB, 648k+ aircraft with 333k+ build years, owners & engine classes)
 * Total disk footprint ~24 MB gzipped (far under 1 GB). Strictly hardcoded URLs -> zero SSRF.
 */
export async function syncGlobalFleetDb(): Promise<FleetDbStatus> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    await initFleetDatabase();
    await fs.mkdir(DATA_DIR, { recursive: true });

    const [tarResult, richResult] = await Promise.allSettled([
      downloadGzipArchive(TAR1090_DB_URL, '全球民航基础库 (tar1090-db)', 35_000),
      downloadGzipArchive(RICH_AC_DB_URL, '全球机龄与深度档案库 (ADSBexchange)', 45_000),
    ]);

    if (tarResult.status === 'fulfilled') {
      const gzBuf = tarResult.value;
      tar1090Count = parseTar1090CsvBuffer(gzBuf);
      tar1090DiskBytes = gzBuf.byteLength;
      await writeFileAtomic(TAR1090_CACHE_PATH, gzBuf);
    }

    if (richResult.status === 'fulfilled') {
      const gzBuf = richResult.value;
      const parsed = parseRichAcDbBuffer(gzBuf);
      richDbCount = parsed.total;
      richDbWithYearCount = parsed.withYear;
      richDbDiskBytes = gzBuf.byteLength;
      await writeFileAtomic(RICH_DB_CACHE_PATH, gzBuf);
    }

    if (tarResult.status === 'rejected' && richResult.status === 'rejected') {
      const errMsg =
        tarResult.reason instanceof Error ? tarResult.reason.message : '全球机队库下载失败';
      lastAutoSyncError = errMsg;
      throw new Error(errMsg);
    }

    syncedAt = new Date().toISOString();
    lastAutoSyncError = null;
    await persistSyncMeta();
    return getFleetDbStatus();
  })();

  try {
    return await activeSyncPromise;
  } finally {
    activeSyncPromise = null;
  }
}

function isDailySyncDue(): boolean {
  if (!autoDailyUpdateEnabled) return false;
  if (activeSyncPromise) return false;
  const now = Date.now();
  if (lastAutoSyncAttemptMs > 0 && now - lastAutoSyncAttemptMs < AUTO_SYNC_RETRY_COOLDOWN_MS) {
    return false;
  }
  if (tar1090Count === 0 || richDbCount === 0 || !syncedAt) {
    return true;
  }
  const lastMs = Date.parse(syncedAt);
  if (!Number.isFinite(lastMs)) return true;
  return now - lastMs >= DAILY_SYNC_INTERVAL_MS;
}

async function runDailySyncCheckIfDue(reason: 'startup' | 'scheduled' | 'toggle'): Promise<void> {
  if (!isDailySyncDue()) return;
  lastAutoSyncAttemptMs = Date.now();
  try {
    console.log(`[Tailog FleetDB] Triggering daily automatic global fleet DB sync (${reason})...`);
    const status = await syncGlobalFleetDb();
    console.log(
      `[Tailog FleetDB] Daily auto-sync complete: ${status.loadedCount.toLocaleString()} aircraft (${status.richDbWithYearCount.toLocaleString()} with year)`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastAutoSyncError = msg;
    console.warn(`[Tailog FleetDB] Daily auto-sync skipped (${reason}): ${msg}`);
  }
}

export function startDailyFleetSyncScheduler(): void {
  if (dailySyncTimer) return;
  // Non-blocking startup freshness check (syncs immediately if missing or >24h old)
  void runDailySyncCheckIfDue('startup');
  // Hourly check to automatically refresh once 24 hours elapse while app stays open
  dailySyncTimer = setInterval(() => {
    void runDailySyncCheckIfDue('scheduled');
  }, AUTO_SYNC_CHECK_INTERVAL_MS);
  dailySyncTimer.unref?.();
}

export async function setAutoDailyUpdateEnabled(enabled: boolean): Promise<FleetDbStatus> {
  await initFleetDatabase();
  autoDailyUpdateEnabled = Boolean(enabled);
  await persistSyncMeta();
  if (autoDailyUpdateEnabled) {
    void runDailySyncCheckIfDue('toggle');
  }
  return getFleetDbStatus();
}

function splitCsvLine(line: string, delimiter: ',' | ';'): string[] {
  const result: string[] = [];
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
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

async function persistOverlayRecord(record: LocalFleetRecord): Promise<void> {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    let existing: LocalFleetRecord[] = [];
    try {
      const raw = await fs.readFile(CUSTOM_OVERLAY_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = [];
    }
    const map = new Map<string, LocalFleetRecord>();
    for (const item of existing) {
      if (item && item.registration) {
        const cleanReg = canonicalizeHyphenatedReg(item.registration);
        if (cleanReg !== '未识别') {
          map.set(cleanReg, { ...item, registration: cleanReg });
        }
      }
    }
    const cleanRecReg = canonicalizeHyphenatedReg(record.registration);
    if (cleanRecReg !== '未识别') {
      map.set(cleanRecReg, { ...record, registration: cleanRecReg });
    }
    const arr = Array.from(map.values()).slice(-50_000);
    await fs.writeFile(CUSTOM_OVERLAY_PATH, JSON.stringify(arr), 'utf8');
  } catch {
    // Non-fatal if read-only container filesystem
  }
}

/**
 * Safely imports user CSV (TailLog logbook CSV, OpenSky aircraftDatabase.csv with built/firstflightdate/serialnumber/engines,
 * or semicolon tar1090 CSV).
 */
export async function importCustomFleetCsv(
  csvText: string
): Promise<{ imported: number; status: FleetDbStatus }> {
  await initFleetDatabase();
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new Error('CSV 内容为空');
  }

  const firstLine = lines[0];
  const delimiter: ',' | ';' =
    (firstLine.match(/;/g)?.length || 0) > (firstLine.match(/,/g)?.length || 0) ? ';' : ',';
  const headers = splitCsvLine(firstLine, delimiter).map((h) =>
    h.toLowerCase().replace(/[\s_'-]+/g, '')
  );

  const findCol = (names: string[]) => headers.findIndex((h) => names.includes(h));

  const regCol = findCol(['registration', '注册号', 'reg', 'tailnumber', 'r']);
  const modelCol = findCol(['aircraftmodel', '具体机型', 'model', 'description', 'type']);
  const icaoCol = findCol(['icaotypecode', 'icao机型', 'typecode', 'icaotype', 't']);
  const mfgCol = findCol(['manufacturer', 'manufacturername', '制造商']);
  const airlineCol = findCol(['airline', '航空公司', 'operator', 'registeredowner', 'owner']);
  const operatorIcaoCol = findCol(['operatoricao', '航司icao']);
  const hexCol = findCol(['icao24', 'icaohex', 'hex', 'modes']);
  const builtCol = findCol(['built', 'builtdate', 'year', '出厂年份', '制造日期']);
  const firstFlightCol = findCol(['firstflightdate', '首飞日期']);
  const msnCol = findCol(['serialnumber', 'msn', 'cn', '出厂序列号']);
  const lineNumCol = findCol(['linenumber', 'ln', '生产线号']);
  const enginesCol = findCol(['engines', 'engine', '发动机']);

  let startIdx = 1;
  let effectiveRegCol = regCol;
  let effectiveIcaoCol = icaoCol;
  let effectiveModelCol = modelCol;
  let effectiveAirlineCol = airlineCol;
  let effectiveHexCol = hexCol;

  if (regCol === -1 && delimiter === ';') {
    startIdx = 0;
    effectiveHexCol = 0;
    effectiveRegCol = 1;
    effectiveIcaoCol = 2;
    effectiveModelCol = 4;
    effectiveAirlineCol = 5;
  }

  if (effectiveRegCol === -1) {
    throw new Error('未在 CSV 表头中找到「注册号 / registration」列');
  }

  let imported = 0;
  const newlyImported: LocalFleetRecord[] = [];
  const maxLines = Math.min(lines.length, 600_000);

  for (let i = startIdx; i < maxLines; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    const rawReg = cols[effectiveRegCol];
    if (!rawReg) continue;
    const reg = normalizeReg(rawReg);
    if (reg === '未识别') continue;

    const icao =
      effectiveIcaoCol >= 0
        ? (cols[effectiveIcaoCol] || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
        : '';
    const modelRaw = effectiveModelCol >= 0 ? (cols[effectiveModelCol] || '').slice(0, 120) : '';
    const mfg = mfgCol >= 0 ? (cols[mfgCol] || '').slice(0, 64) : '';
    const airline = effectiveAirlineCol >= 0 ? (cols[effectiveAirlineCol] || '').slice(0, 100) : '';
    const operatorIcao =
      operatorIcaoCol >= 0
        ? (cols[operatorIcaoCol] || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
        : '';
    const icaoHex =
      effectiveHexCol >= 0
        ? (cols[effectiveHexCol] || '').toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 16)
        : '';
    const builtDate = builtCol >= 0 ? (cols[builtCol] || '').slice(0, 32) : '';
    const firstFlightDate = firstFlightCol >= 0 ? (cols[firstFlightCol] || '').slice(0, 32) : '';
    const msn = msnCol >= 0 ? (cols[msnCol] || '').slice(0, 40) : '';
    const lineNumber = lineNumCol >= 0 ? (cols[lineNumCol] || '').slice(0, 32) : '';
    const engines = enginesCol >= 0 ? (cols[enginesCol] || '').slice(0, 120) : '';

    const knownType = icao ? ICAO_TYPE_DESCRIPTIONS[icao] : undefined;
    const model = modelRaw || knownType?.model || icao;
    const family = knownType?.family || (model ? deriveAircraftFamilyFromText(model, mfg) : '');

    const rec: LocalFleetRecord = {
      registration: reg,
      icaoHex: icaoHex || undefined,
      icaoTypeCode: icao || undefined,
      aircraftModel: model || undefined,
      aircraftFamily: family || undefined,
      manufacturer: mfg || knownType?.manufacturer || undefined,
      airline: airline || undefined,
      operatorIcao: operatorIcao || undefined,
      msn: msn || undefined,
      cn: msn || undefined,
      lineNumber: lineNumber || undefined,
      builtDate: builtDate || undefined,
      firstFlightDate: firstFlightDate || undefined,
      engines: engines || knownType?.typicalEngines || undefined,
      source: 'custom-csv',
    };
    indexRecord(rec, true);
    if (newlyImported.length < 20_000) newlyImported.push(rec);
    imported++;
  }

  customCount += imported;

  if (newlyImported.length > 0 && newlyImported.length <= 20_000) {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      await fs.writeFile(CUSTOM_OVERLAY_PATH, JSON.stringify(newlyImported), 'utf8');
    } catch {
      // Ignore if disk unavailable
    }
  }

  return { imported, status: getFleetDbStatus() };
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 2600): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'TailogAviationCatalog/2.0 (+https://tailog.app/contact)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Normalizes raw ADSBdb / HexDB aircraft model strings such as
 * "Boeing 777 39LER" -> "Boeing 777-39L(ER)" and "Boeing 737NG 800/W" -> "Boeing 737-800 (WL)".
 */
function formatCleanAircraftModel(rawModel: string): string {
  const s = rawModel.trim().replace(/\s+/g, ' ');
  if (!s) return '';
  // e.g. "Boeing 777 39LER" -> "Boeing 777-39L(ER)"
  const boeingEr = s.match(/^(Boeing\s+7\d7)\s+(\d[A-Z0-9]{2})(ER|LR|F)$/i);
  if (boeingEr) {
    return `${boeingEr[1]}-${boeingEr[2].toUpperCase()}(${boeingEr[3].toUpperCase()})`;
  }
  // e.g. "Boeing 737NG 800/W" -> "Boeing 737-800 (WL)"
  const boeingNg = s.match(/^(Boeing\s+737)NG\s+(\d{3})(\/W)?$/i);
  if (boeingNg) {
    return `${boeingNg[1]}-${boeingNg[2]}${boeingNg[3] ? ' (WL)' : ''}`;
  }
  // e.g. "Boeing 737 89P" -> "Boeing 737-89P"
  const boeingSimple = s.match(/^(Boeing\s+7\d7)\s+(\d[A-Z0-9]{2})$/i);
  if (boeingSimple) {
    return `${boeingSimple[1]}-${boeingSimple[2].toUpperCase()}`;
  }
  return s.slice(0, 120);
}

/**
 * Extracts exact operating airline and customer-code model variant from Planespotters.net photo URL slugs,
 * e.g. ".../b-2006-air-china-boeing-777-39ler" -> { airline: "Air China", model: "Boeing 777-39L(ER)" }
 * e.g. ".../b-209m-china-united-airlines-boeing-737-89p-wl" -> { airline: "China United Airlines", model: "Boeing 737-89P(WL)" }
 */
function parsePlanespottersLinkMeta(
  link: string,
  expectedReg: string
): { airline?: string; manufacturer?: string; model?: string } {
  if (!link) return {};
  const slugMatch = link.match(/\/photo\/\d+\/([^/?#]+)/i);
  if (!slugMatch) return {};
  const slug = slugMatch[1].toLowerCase();
  const regSlug = expectedReg.toLowerCase();
  const regCompactSlug = regSlug.replace(/-/g, '');

  let rest = '';
  if (slug.startsWith(`${regSlug}-`)) {
    rest = slug.slice(regSlug.length + 1);
  } else if (slug.startsWith(`${regCompactSlug}-`)) {
    rest = slug.slice(regCompactSlug.length + 1);
  } else {
    return {};
  }

  const mfgPatterns: Array<{ key: string; label: string }> = [
    { key: '-boeing-', label: 'Boeing' },
    { key: '-airbus-', label: 'Airbus' },
    { key: '-comac-', label: 'COMAC' },
    { key: '-embraer-', label: 'Embraer' },
    { key: '-bombardier-', label: 'Bombardier' },
    { key: '-mcdonnell-douglas-', label: 'McDonnell Douglas' },
    { key: '-de-havilland-canada-', label: 'De Havilland Canada' },
    { key: '-atr-', label: 'ATR' },
    { key: '-antonov-', label: 'Antonov' },
    { key: '-ilyushin-', label: 'Ilyushin' },
    { key: '-sukhoi-', label: 'Sukhoi' },
    { key: '-gulfstream-', label: 'Gulfstream' },
    { key: '-dassault-', label: 'Dassault' },
    { key: '-cessna-', label: 'Cessna' },
  ];

  const acronyms = new Set(['ana', 'jal', 'klm', 'sas', 'tap', 'lot', 'ups', 'dhl', 'twa', 'fedex', 'eva', 'sf', 'vip', 'usaf', 'raf']);

  for (const mfg of mfgPatterns) {
    const idx = rest.indexOf(mfg.key);
    if (idx <= 0) continue;
    const rawAirline = rest.slice(0, idx);
    const rawModelSlug = rest.slice(idx + mfg.key.length);

    const airline = rawAirline
      .split('-')
      .filter(Boolean)
      .map((word) => {
        if (acronyms.has(word)) return word.toUpperCase();
        if (word === 'of' || word === 'de' || word === 'and') return word;
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join(' ')
      .slice(0, 100);

    let modelSuffix = rawModelSlug
      .replace(/-wl$/i, '(WL)')
      .replace(/-sf$/i, '(SF)')
      .replace(/-bcf$/i, '(BCF)')
      .replace(/-dreamliner$/i, ' Dreamliner')
      .replace(/-neo$/i, 'neo');

    const boeingEr = modelSuffix.match(/^(\d{3})-(\d[a-z0-9]{2})(er|lr|f)(\([^)]+\))?(.*)$/i);
    const boeingStd = modelSuffix.match(/^(\d{3})-([a-z0-9]+)(\([^)]+\))?(.*)$/i);
    const airbusStd = modelSuffix.match(/^(a\d{3})-([a-z0-9]+)(.*)$/i);

    if (boeingEr) {
      modelSuffix = `${boeingEr[1]}-${boeingEr[2].toUpperCase()}(${boeingEr[3].toUpperCase()})${boeingEr[4] || ''}${boeingEr[5].replace(/-/g, ' ')}`.trim();
    } else if (boeingStd) {
      modelSuffix = `${boeingStd[1]}-${boeingStd[2].toUpperCase()}${boeingStd[3] || ''}${boeingStd[4].replace(/-/g, ' ')}`.trim();
    } else if (airbusStd) {
      modelSuffix = `${airbusStd[1].toUpperCase()}-${airbusStd[2].toUpperCase()}${airbusStd[3].replace(/-/g, ' ')}`.trim();
    } else {
      modelSuffix = modelSuffix.replace(/-/g, ' ').trim();
    }

    const model = modelSuffix ? `${mfg.label} ${modelSuffix}`.slice(0, 120) : undefined;
    return {
      airline: airline || undefined,
      manufacturer: mfg.label,
      model,
    };
  }

  return {};
}

function needsOnlineEnrichment(rec: LocalFleetRecord): boolean {
  return !rec.airline || !rec.planespottersLink || !rec.operatorIcao;
}

/**
 * Parallel free public aviation lookup:
 * Planespotters.net (P网) + ADSBdb + HexDB (prefers v1 by Mode-S Hex when known for higher hit rate).
 */
export async function lookupOnlineFreeSources(
  rawReg: string,
  knownIcaoHex?: string,
  forceRefresh = false
): Promise<{ record: LocalFleetRecord | null; sources: string[] }> {
  const normalizedInput = normalizeReg(rawReg);
  const reg = canonicalizeHyphenatedReg(normalizedInput);
  if (reg === '未识别') return { record: null, sources: [] };

  if (!forceRefresh) {
    const cached = onlineLookupCache.get(reg);
    if (cached && cached.expiresAt > Date.now()) {
      return { record: cached.record, sources: cached.sources };
    }
  }

  const encoded = encodeURIComponent(reg);
  const cleanHex = (knownIcaoHex || '').trim().toUpperCase().replace(/[^A-F0-9]/g, '');
  const hexUrl =
    cleanHex.length === 6
      ? `https://hexdb.io/api/v1/aircraft/${encodeURIComponent(cleanHex)}`
      : `https://hexdb.io/api/v2/aircraft?registration=${encoded}`;

  const [adsbData, psData, hexDbData] = await Promise.all([
    fetchJsonWithTimeout(`https://api.adsbdb.com/v0/aircraft/${encoded}`, 5000),
    fetchJsonWithTimeout(`https://api.planespotters.net/pub/photos/reg/${encoded}`, 5000),
    fetchJsonWithTimeout(hexUrl, 5000),
  ]);

  const sources: string[] = [];
  let aircraftModel = '';
  let icaoTypeCode = '';
  let manufacturer = '';
  let airline = '';
  let operatorIcao = '';
  let icaoHex = cleanHex;
  let planespottersLink = '';
  let cn = '';

  const adsbAircraft = (adsbData as { response?: { aircraft?: Record<string, unknown> } } | null)
    ?.response?.aircraft;
  if (adsbAircraft && typeof adsbAircraft === 'object') {
    sources.push('ADSBdb');
    const mfg = clampStr(adsbAircraft.manufacturer, 64);
    const type = clampStr(adsbAircraft.type, 100);
    manufacturer = mfg;
    if (mfg && type && !type.toLowerCase().startsWith(mfg.toLowerCase())) {
      aircraftModel = formatCleanAircraftModel(`${mfg} ${type}`);
    } else {
      aircraftModel = formatCleanAircraftModel(type || mfg);
    }
    icaoTypeCode = clampStr(adsbAircraft.icao_type, 16).toUpperCase().replace(/[^A-Z0-9]/g, '');
    airline = clampStr(adsbAircraft.registered_owner, 100);
    const adsbHex = clampStr(adsbAircraft.mode_s, 16).toUpperCase().replace(/[^A-F0-9]/g, '');
    if (adsbHex) icaoHex = adsbHex;
    operatorIcao = clampStr(adsbAircraft.registered_owner_operator_flag_code, 16)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
  }

  const psPhotos = (psData as { photos?: Array<Record<string, unknown>> } | null)?.photos;
  let psParsedOperator = '';
  let psParsedModel = '';
  if (Array.isArray(psPhotos) && psPhotos.length > 0) {
    sources.push('Planespotters');
    const first = psPhotos[0];
    planespottersLink = clampStr(first.link, 240);
    cn = clampStr(first.cn, 32);
    if (!icaoTypeCode) {
      icaoTypeCode = clampStr(first.icaotype, 16).toUpperCase().replace(/[^A-Z0-9]/g, '');
    }
    const slugMeta = parsePlanespottersLinkMeta(planespottersLink, reg);
    if (slugMeta.airline) psParsedOperator = slugMeta.airline;
    if (slugMeta.model) psParsedModel = slugMeta.model;
    if (!manufacturer && slugMeta.manufacturer) manufacturer = slugMeta.manufacturer;
    if (!airline) {
      airline = clampStr(first.airline, 100) || psParsedOperator;
    } else if (
      psParsedOperator &&
      psParsedOperator.toLowerCase() !== airline.toLowerCase()
    ) {
      // Prefer Planespotters actual operating carrier (e.g. China United Airlines vs parent owner China Eastern)
      airline = psParsedOperator;
    }
    if (psParsedModel && (!aircraftModel || psParsedModel.length >= aircraftModel.length)) {
      aircraftModel = psParsedModel;
    }
  }

  const hexV2Results = (hexDbData as { results?: Array<Record<string, unknown>> } | null)?.results;
  const hexObj: Record<string, unknown> | undefined =
    Array.isArray(hexV2Results) && hexV2Results.length > 0
      ? hexV2Results[0]
      : Array.isArray(hexDbData)
        ? (hexDbData[0] as Record<string, unknown> | undefined)
        : (hexDbData as Record<string, unknown> | null) || undefined;

  if (
    hexObj &&
    typeof hexObj === 'object' &&
    (hexObj.registration ||
      hexObj.type ||
      hexObj.registered_owner ||
      hexObj.icao_type_code ||
      hexObj.Registration ||
      hexObj.Type ||
      hexObj.RegisteredOwners ||
      hexObj.ICAOTypeCode)
  ) {
    // Verify HexDB returned the same registration if registration field is present
    const hexReg = normalizeReg(clampStr(hexObj.registration || hexObj.Registration, 32));
    const regMatches =
      hexReg === '未识别' || hexReg.replace(/-/g, '') === reg.replace(/-/g, '');
    if (regMatches) {
      sources.push('HexDB');
      if (!icaoHex) {
        icaoHex = clampStr(hexObj.hex || hexObj.ModeS, 16)
          .toUpperCase()
          .replace(/[^A-F0-9]/g, '');
      }
      if (!icaoTypeCode) {
        icaoTypeCode = clampStr(hexObj.icao_type_code || hexObj.ICAOTypeCode, 16)
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
      }
      if (!manufacturer) {
        manufacturer = clampStr(hexObj.manufacturer || hexObj.Manufacturer, 64);
      }
      if (!aircraftModel) {
        const hType = clampStr(hexObj.type || hexObj.Type, 100);
        aircraftModel = formatCleanAircraftModel(
          manufacturer && hType && !hType.toLowerCase().startsWith(manufacturer.toLowerCase())
            ? `${manufacturer} ${hType}`
            : hType
        );
      }
      if (!airline) {
        airline = clampStr(hexObj.registered_owner || hexObj.RegisteredOwners, 100);
      }
      if (!operatorIcao) {
        operatorIcao = clampStr(hexObj.operator_flag_code || hexObj.OperatorFlagCode, 16)
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
      }
    }
  }

  let record: LocalFleetRecord | null = null;
  if (sources.length > 0) {
    const knownType = icaoTypeCode ? ICAO_TYPE_DESCRIPTIONS[icaoTypeCode] : undefined;
    const finalModel = aircraftModel || knownType?.model || icaoTypeCode;
    const finalMfg = manufacturer || knownType?.manufacturer || '';
    const incoming: LocalFleetRecord = {
      registration: reg,
      icaoHex: icaoHex || undefined,
      icaoTypeCode: icaoTypeCode || undefined,
      aircraftModel: finalModel || undefined,
      aircraftFamily:
        knownType?.family || (finalModel ? deriveAircraftFamilyFromText(finalModel, finalMfg) : undefined),
      manufacturer: finalMfg || undefined,
      airline: airline || undefined,
      operatorIcao: operatorIcao || undefined,
      cn: cn || undefined,
      msn: cn || undefined,
      engines: knownType?.typicalEngines,
      planespottersLink: planespottersLink || undefined,
      source: 'online-cache',
    };

    // Only prefer incoming over local when incoming actually contains authoritative type/airline info
    const hasAuthoritativeInfo = Boolean(incoming.aircraftModel || incoming.icaoTypeCode);
    indexRecord(incoming, hasAuthoritativeInfo);
    const mergedRecord = fleetIndex.get(reg) || incoming;
    record = mergedRecord;
    onlineCachedCount++;
    void persistOverlayRecord(mergedRecord);
  }

  // Only cache positive hits for 24h; never lock out transient timeouts/misses as 24h negative cache
  if (record) {
    if (onlineLookupCache.size >= ONLINE_CACHE_MAX) {
      const oldest = onlineLookupCache.keys().next().value;
      if (oldest) onlineLookupCache.delete(oldest);
    }
    onlineLookupCache.set(reg, {
      record,
      sources,
      expiresAt: Date.now() + ONLINE_CACHE_TTL_MS,
    });
  } else {
    onlineLookupCache.delete(reg);
  }

  return { record, sources };
}

function checkRecordConflicts(
  input: FleetVerifyInput,
  rec: LocalFleetRecord
): { conflict: boolean; type?: 'family-mismatch' | 'historical-reuse'; detail?: string } {
  const familyCheck = detectFamilyConflict(input.visualFamily, input.visualModel, rec);
  if (familyCheck.conflict) {
    return { conflict: true, type: 'family-mismatch', detail: familyCheck.detail };
  }
  const dateCheck = detectHistoricalDateConflict(input.capturedDate, rec);
  if (dateCheck.conflict) {
    return { conflict: true, type: 'historical-reuse', detail: dateCheck.detail };
  }
  return { conflict: false };
}

/**
 * Full 2-Layer Verification & Strict Historical Accuracy Engine:
 * Layer 1: Local Global Civil Fleet DB + Rich Age/Owner DB (< 1ms) + Family & Historical-Reuse Gates
 *          + Strict Family-Gated 1~2 Edit OCR Correction (e.g. B-2OO6 -> B-2006)
 * Layer 2: Automatic free Planespotters.net (P网) + ADSBdb + HexDB enrichment (when local record is
 *          missing airline/operator/P网 link, OR when local DB misses) with identical conflict gates.
 */
export async function verifyFleetZeroAiQuota(
  input: FleetVerifyInput
): Promise<FleetVerifyResult> {
  await initFleetDatabase();
  const startedAt = Date.now();

  const primaryReg = normalizeReg(input.registration || '');
  const extraCandidates = (input.candidates || [])
    .map((c) => normalizeReg(c))
    .filter((c) => c !== '未识别' && c !== primaryReg);

  if (primaryReg === '未识别' && extraCandidates.length === 0) {
    return {
      found: false,
      registration: '未识别',
      sources: [],
      conflictDetected: false,
      resolutionTrace: '未读出注册号',
      elapsedMs: Date.now() - startedAt,
    };
  }

  const effectivePrimary = primaryReg !== '未识别' ? primaryReg : extraCandidates[0];
  const canonicalPrimary = canonicalizeHyphenatedReg(effectivePrimary);
  const visFamilyKey = extractCanonicalFamilyKey(
    `${input.visualFamily || ''} ${input.visualModel || ''}`
  );

  // Whether the DB aircraft truly corresponds with visual aircraft family & airline
  // (used to exempt non-standard/military/prototype registrations from format rule errors).
  const doesDbRecordCorrespondToVision = (rec: LocalFleetRecord): boolean => {
    const dbKey = extractCanonicalFamilyKey(
      `${rec.aircraftFamily || ''} ${rec.aircraftModel || ''} ${rec.icaoTypeCode || ''}`
    );
    if (!dbKey) return false;
    if (hasExplicitAirlineConflict(input.visualAirline, rec.airline)) return false;

    const airlineMatched = airlineOverlapScore(input.visualAirline, rec.airline) > 0;
    if (!visFamilyKey) {
      return airlineMatched;
    }
    if (visFamilyKey === dbKey) {
      return true;
    }
    const confusable = areFamiliesVisuallyConfusable(visFamilyKey, dbKey);
    const isMilitaryPlus = /^\d{2}\+\d{2}$/.test(rec.registration);
    return Boolean(confusable && (airlineMatched || isMilitaryPlus));
  };
  const allowOnline = input.allowOnlineFallback !== false;

  let conflictDetected = false;
  let conflictType: 'family-mismatch' | 'historical-reuse' | undefined;
  let conflictDetail: string | undefined;

  const enrichMatchedLocalRecord = async (
    baseRec: LocalFleetRecord,
    correctedFrom: string | undefined,
    baseTrace: string
  ): Promise<FleetVerifyResult> => {
    let activeRec = baseRec;
    const sources: string[] = [
      baseRec.source === 'tar1090-db' || baseRec.source === 'rich-db'
        ? '本地全球机队库'
        : '本机档案库',
    ];
    let trace = baseTrace;

    if (allowOnline && needsOnlineEnrichment(activeRec)) {
      const online = await lookupOnlineFreeSources(
        activeRec.registration,
        activeRec.icaoHex,
        Boolean(input.forceOnlineRefresh)
      );
      if (online.record && online.sources.length > 0) {
        const postEnrichConflict = checkRecordConflicts(input, online.record);
        if (postEnrichConflict.conflict) {
          return {
            found: false,
            registration: effectivePrimary,
            sources: [],
            conflictDetected: true,
            conflictType: postEnrichConflict.type,
            conflictDetail: postEnrichConflict.detail,
            resolutionTrace: `已拦截错配 (${postEnrichConflict.detail || '冲突'})，保留视觉机型待复核`,
            elapsedMs: Date.now() - startedAt,
          };
        }
        activeRec = online.record;
        for (const s of online.sources) {
          if (!sources.includes(s)) sources.push(s);
        }
        trace = `${baseTrace} · 已通过 ${online.sources.join('+')} 补全详档`;
      }
    }

    const rich = buildVerifyRichFields(activeRec, input.capturedDate);
    const finalTrace =
      rich.aircraftAgeText && !trace.includes('机龄')
        ? `${trace}（机龄 ${rich.aircraftAgeText}）`
        : trace;

    return {
      found: true,
      registration: activeRec.registration,
      correctedFrom,
      ...rich,
      sources,
      visualCorresponds: doesDbRecordCorrespondToVision(activeRec),
      conflictDetected: false,
      resolutionTrace: finalTrace,
      elapsedMs: Date.now() - startedAt,
    };
  };

  // --- LAYER 1A: Exact lookup in local fleet index (< 1ms) ---
  const exactLocal =
    lookupDirectInLocalIndex(effectivePrimary) ||
    (canonicalPrimary !== effectivePrimary ? lookupDirectInLocalIndex(canonicalPrimary) : null);

  if (exactLocal) {
    const check = checkRecordConflicts(input, exactLocal);
    if (!check.conflict) {
      return enrichMatchedLocalRecord(exactLocal, undefined, '本地机队库秒查命中');
    }
    conflictDetected = true;
    conflictType = check.type;
    conflictDetail = check.detail;
  }

  let onlinePrimaryResult: { record: LocalFleetRecord | null; sources: string[] } | null = null;
  let onlinePrimaryFetched = false;

  const tryExactRegistrationArbitration = (
    arbitrationRec: LocalFleetRecord | null,
    onlineSources?: string[]
  ): FleetVerifyResult | null => {
    if (!arbitrationRec || conflictType === 'historical-reuse') return null;
    const dateCheck = detectHistoricalDateConflict(input.capturedDate, arbitrationRec);
    if (dateCheck.conflict) return null;

    const dbKey = extractCanonicalFamilyKey(
      `${arbitrationRec.aircraftFamily || ''} ${arbitrationRec.aircraftModel || ''} ${arbitrationRec.icaoTypeCode || ''}`
    );
    const localKey = exactLocal
      ? extractCanonicalFamilyKey(
          `${exactLocal.aircraftFamily || ''} ${exactLocal.aircraftModel || ''} ${exactLocal.icaoTypeCode || ''}`
        )
      : '';
    const confusable = areFamiliesVisuallyConfusable(visFamilyKey, dbKey);
    const airlineMatched = airlineOverlapScore(input.visualAirline, arbitrationRec.airline) > 0;
    const explicitAirlineMismatch = hasExplicitAirlineConflict(
      input.visualAirline,
      arbitrationRec.airline
    );
    const isMilitaryPlus = /^\d{2}\+\d{2}$/.test(arbitrationRec.registration);
    const multiSourceAgreed = Boolean(
      exactLocal && onlinePrimaryResult?.record && localKey && localKey === dbKey
    );

    if (
      !confusable ||
      explicitAirlineMismatch ||
      (!airlineMatched && !(isMilitaryPlus && (!allowOnline || multiSourceAgreed)))
    ) {
      return null;
    }

    const sources: string[] = [];
    if (exactLocal) {
      sources.push(
        exactLocal.source === 'tar1090-db' || exactLocal.source === 'rich-db'
          ? '本地全球机队库'
          : '本机档案库'
      );
    }
    if (onlineSources?.length) {
      for (const s of onlineSources) {
        if (!sources.includes(s)) sources.push(s);
      }
    }
    const rich = buildVerifyRichFields(arbitrationRec, input.capturedDate);
    return {
      found: true,
      registration: arbitrationRec.registration,
      ...(arbitrationRec.registration !== effectivePrimary
        ? { correctedFrom: effectivePrimary }
        : {}),
      ...rich,
      sources,
      visualCorresponds: doesDbRecordCorrespondToVision(arbitrationRec),
      conflictDetected: false,
      resolutionTrace: airlineMatched
        ? `航司一致 (${arbitrationRec.airline}) · 机队库校准视觉机型 (${visFamilyKey || '未知'} → ${dbKey || arbitrationRec.icaoTypeCode || '以库为准'})`
        : `军用编号与多源库一致 · 校准视觉机型 (${visFamilyKey || '未知'} → ${dbKey || arbitrationRec.icaoTypeCode || '以库为准'})`,
      elapsedMs: Date.now() - startedAt,
    };
  };

  // --- LAYER 1A-ARB: Enrich & arbitrate exact-match aircraft BEFORE fuzzy OCR rewriting ---
  // Prevents a real exact-match aircraft (e.g. Air Serbia A330 YU-ARC visually misread as A320,
  // or Edelweiss A340 HB-JMC visually misread as A330) from being silently overwritten by a 1-edit
  // neighbor (e.g. YU-APC / HB-JHC) in Layer 1B before its airline is even checked.
  if (exactLocal && conflictType === 'family-mismatch') {
    if (allowOnline && (!exactLocal.airline || needsOnlineEnrichment(exactLocal))) {
      onlinePrimaryResult = await lookupOnlineFreeSources(
        exactLocal.registration,
        exactLocal.icaoHex,
        Boolean(input.forceOnlineRefresh)
      );
      onlinePrimaryFetched = true;
      if (onlinePrimaryResult.record) {
        const onlineCheck = checkRecordConflicts(input, onlinePrimaryResult.record);
        if (!onlineCheck.conflict) {
          const rich = buildVerifyRichFields(onlinePrimaryResult.record, input.capturedDate);
          return {
            found: true,
            registration: onlinePrimaryResult.record.registration,
            ...rich,
            sources: onlinePrimaryResult.sources,
            visualCorresponds: doesDbRecordCorrespondToVision(onlinePrimaryResult.record),
            conflictDetected: false,
            resolutionTrace: `已通过 ${onlinePrimaryResult.sources.join('+')} 复核确认`,
            elapsedMs: Date.now() - startedAt,
          };
        }
        conflictDetected = true;
        conflictType = onlineCheck.type;
        conflictDetail = onlineCheck.detail;
      }
    }

    const preOcrArbitrated = tryExactRegistrationArbitration(
      onlinePrimaryResult?.record || exactLocal,
      onlinePrimaryResult?.sources
    );
    if (preOcrArbitrated) {
      return preOcrArbitrated;
    }
  }

  // If the exact registration ALREADY EXISTS as a real aircraft AND has no explicit airline conflict
  // (e.g. same airline like Air Serbia YU-ARC, or offline mode without airline metadata), never allow
  // fuzzy 1~2-edit OCR rewriting to silently overwrite it into a different registration.
  // Only allow OCR rewriting when the exact registration does not exist (e.g. B-2OO6) or explicitly
  // belongs to a DIFFERENT airline (e.g. B-LXA Cathay Pacific vs Hong Kong Airlines).
  const primaryForProtection = onlinePrimaryResult?.record || exactLocal;
  const protectExactConfusableMatch = Boolean(
    primaryForProtection &&
      conflictType === 'family-mismatch' &&
      !hasExplicitAirlineConflict(input.visualAirline, primaryForProtection.airline)
  );

  // --- LAYER 1B: Extra VLM candidates + Strict Family-Gated 1~2 Edit OCR Correction ---
  const ocrCandidates = generateOcrConfusionCandidates(effectivePrimary);
  const candidateEntries: Array<{ reg: string; editDistance: 0 | 1 | 2; fromExtra: boolean }> = [];
  const seenCand = new Set<string>([effectivePrimary, canonicalPrimary]);

  for (const extra of extraCandidates) {
    const canon = canonicalizeHyphenatedReg(extra);
    if (!seenCand.has(canon)) {
      seenCand.add(canon);
      candidateEntries.push({ reg: canon, editDistance: 1, fromExtra: true });
    }
  }
  for (const ocr of ocrCandidates) {
    if (!seenCand.has(ocr.reg)) {
      seenCand.add(ocr.reg);
      candidateEntries.push({ reg: ocr.reg, editDistance: ocr.editDistance, fromExtra: false });
    }
  }

  let bestLocalOcr: {
    record: LocalFleetRecord;
    score: number;
    editDistance: 0 | 1 | 2;
  } | null = null;

  for (const entry of candidateEntries) {
    const hit = lookupDirectInLocalIndex(entry.reg);
    if (!hit) continue;

    // Strictly reject any candidate with family conflict or historical registration-reuse conflict
    const hitCheck = checkRecordConflicts(input, hit);
    if (hitCheck.conflict) continue;

    const isPureFormatting =
      hit.registration.replace(/[-+]/g, '') === effectivePrimary.replace(/[-+]/g, '');

    if (!isPureFormatting && protectExactConfusableMatch) {
      continue;
    }
    if (!isPureFormatting && hasExplicitAirlineConflict(input.visualAirline, hit.airline)) {
      continue;
    }

    const dbFamilyKey = extractCanonicalFamilyKey(
      `${hit.aircraftFamily || ''} ${hit.aircraftModel || ''} ${hit.icaoTypeCode || ''}`
    );
    const strictFamilyMatched = Boolean(visFamilyKey && dbFamilyKey && visFamilyKey === dbFamilyKey);

    // CRITICAL SAFETY GATE:
    // Any OCR rewrite (1-edit or 2-edit) MUST have an explicit matching visual aircraft family!
    if (!isPureFormatting && !strictFamilyMatched) {
      continue;
    }

    let score = strictFamilyMatched ? 20 : 12;
    if (entry.editDistance === 0) score += 10;
    else if (entry.editDistance === 1) score += 6;
    else if (entry.editDistance === 2) score += 2;
    if (entry.fromExtra) score += 4;
    score += airlineOverlapScore(input.visualAirline, hit.airline);

    if (!bestLocalOcr || score > bestLocalOcr.score) {
      bestLocalOcr = { record: hit, score, editDistance: entry.editDistance };
    }
  }

  if (bestLocalOcr) {
    const rec = bestLocalOcr.record;
    const isRewritten =
      rec.registration.replace(/[-+]/g, '') !== effectivePrimary.replace(/[-+]/g, '');
    const trace = isRewritten
      ? `本地机队库 ${bestLocalOcr.editDistance} 位纠错 (${effectivePrimary} → ${rec.registration} · 机族一致)`
      : '本地机队库秒查命中';
    return enrichMatchedLocalRecord(
      rec,
      isRewritten ? effectivePrimary : undefined,
      trace
    );
  }

  // --- LAYER 2: Online Multi-Source Verification (Planespotters + ADSBdb + HexDB) ---
  if (allowOnline) {
    // Only query primary online if not already fetched in Layer 1A-ARB
    if (!onlinePrimaryFetched) {
      onlinePrimaryResult = await lookupOnlineFreeSources(
        exactLocal?.registration || canonicalPrimary,
        exactLocal?.icaoHex,
        Boolean(input.forceOnlineRefresh)
      );
      onlinePrimaryFetched = true;
      if (onlinePrimaryResult.record) {
        const onlineCheck = checkRecordConflicts(input, onlinePrimaryResult.record);
        if (!onlineCheck.conflict) {
          const rich = buildVerifyRichFields(onlinePrimaryResult.record, input.capturedDate);
          return {
            found: true,
            registration: onlinePrimaryResult.record.registration,
            ...rich,
            sources: onlinePrimaryResult.sources,
            visualCorresponds: doesDbRecordCorrespondToVision(onlinePrimaryResult.record),
            conflictDetected: false,
            resolutionTrace: conflictDetected
              ? `已通过 ${onlinePrimaryResult.sources.join('+')} 复核确认`
              : `本地库未收录 · 已通过 ${onlinePrimaryResult.sources.join('+')} 查获`,
            elapsedMs: Date.now() - startedAt,
          };
        }
        conflictDetected = true;
        conflictType = onlineCheck.type;
        conflictDetail = onlineCheck.detail;
      }
    }

    // Online OCR candidates only if visual family is explicitly known (strict family gate)
    // and exact confusable match is not protected.
    if (visFamilyKey && !protectExactConfusableMatch) {
      const onlineCandidatesToTry = candidateEntries
        .filter((e) => e.editDistance <= 2)
        .slice(0, 3);

      for (const entry of onlineCandidatesToTry) {
        const onlineCand = await lookupOnlineFreeSources(entry.reg);
        if (!onlineCand.record) continue;
        const candCheck = checkRecordConflicts(input, onlineCand.record);
        if (candCheck.conflict) continue;
        if (hasExplicitAirlineConflict(input.visualAirline, onlineCand.record.airline)) continue;

        const dbFamilyKey = extractCanonicalFamilyKey(
          `${onlineCand.record.aircraftFamily || ''} ${onlineCand.record.aircraftModel || ''} ${onlineCand.record.icaoTypeCode || ''}`
        );
        if (!dbFamilyKey || dbFamilyKey !== visFamilyKey) continue;

        const rich = buildVerifyRichFields(onlineCand.record, input.capturedDate);
        return {
          found: true,
          registration: onlineCand.record.registration,
          correctedFrom: effectivePrimary,
          ...rich,
          sources: onlineCand.sources,
          visualCorresponds: doesDbRecordCorrespondToVision(onlineCand.record),
          conflictDetected: false,
          resolutionTrace: `${onlineCand.sources.join('+')} ${entry.editDistance} 位纠错复核 (${effectivePrimary} → ${onlineCand.record.registration} · 机族一致)`,
          elapsedMs: Date.now() - startedAt,
        };
      }
    }
  }

  // --- LAYER 3: Exact-Registration Visual-Confusion Arbitration ---
  const postOnlineArbitrated = tryExactRegistrationArbitration(
    onlinePrimaryResult?.record || exactLocal,
    onlinePrimaryResult?.sources
  );
  if (postOnlineArbitrated) {
    return postOnlineArbitrated;
  }

  const conflictRecord = onlinePrimaryResult?.record || exactLocal;
  if (conflictDetected && conflictType !== 'historical-reuse' && conflictRecord) {
    const sources: string[] = [];
    if (exactLocal) {
      sources.push(
        exactLocal.source === 'tar1090-db' || exactLocal.source === 'rich-db'
          ? '本地全球机队库'
          : '本机档案库'
      );
    }
    if (onlinePrimaryResult?.sources?.length) {
      for (const s of onlinePrimaryResult.sources) {
        if (!sources.includes(s)) sources.push(s);
      }
    }
    const rich = buildVerifyRichFields(conflictRecord, input.capturedDate);
    return {
      found: false,
      registration: conflictRecord.registration,
      ...rich,
      sources,
      visualCorresponds: false,
      conflictDetected: true,
      conflictType,
      conflictDetail,
      resolutionTrace: `视觉与机队库冲突（${conflictDetail || '机型差异'}），已优先保留机队库信息并标红待复核`,
      elapsedMs: Date.now() - startedAt,
    };
  }

  return {
    found: false,
    registration: effectivePrimary,
    sources: [],
    conflictDetected,
    conflictType,
    conflictDetail,
    resolutionTrace: conflictDetected
      ? `已拒绝错配（${conflictDetail || '机型或历史年份冲突'}），保留视觉机型并标红待复核`
      : '民航库与在线源查无此机，已保留视觉精读结果',
    elapsedMs: Date.now() - startedAt,
  };
}
