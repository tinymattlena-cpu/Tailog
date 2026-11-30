import type {
  ConfidenceLevel,
  FleetVerifyResponse,
  LocalPrecisionStrategy,
  RecognitionResult,
} from '../types/aviation';
import {
  buildFallbackFuselageCrops,
  cropAndEnhanceFromOriginal,
  type NormalizedBox,
} from './rawParser';

const STAGE1_LOCATE_SYSTEM_PROMPT = `You are a precision aviation spotting detector & classifier.
Analyze the aircraft photo and return a single JSON object with:
1. "aircraft_bbox": [x1, y1, x2, y2] bounding box tightly around the main aircraft in pixel coordinates of this input image.
2. "reg_bbox": [x1, y1, x2, y2] bounding box around the painted registration / tail number text on the rear fuselage, tail fin, underwing, or nose gear door (null if not visible).
3. "registration": Best reading of the registration (uppercase ASCII letters/digits/hyphens, e.g. B-209M, JA873A, D-AIAP, B-HUI, 18055). If unreadable return "未识别".
4. "candidates": Array of up to 2 alternative readings if any letter/digit is ambiguous (e.g. ["B-HUI", "B-HU1"]).
5. "aircraftModel", "aircraftFamily", "icaoTypeCode", "manufacturer": Best aircraft ID.
6. "airline", "livery": Concise Chinese + English airline name & livery.
7. "confidence": "high", "medium", or "low".
8. "recognitionNotes": Brief Chinese note (<60 chars).
Respond ONLY with valid JSON.`;

const STAGE2_CROP_OCR_SYSTEM_PROMPT = `You are an ultra-focused aircraft registration OCR specialist looking at a high-resolution zoomed close-up crop of an aircraft fuselage/tail.
Read ONLY the exact painted aircraft registration (tail number) visible in this zoomed crop.
Pay extreme attention to easily confused characters:
- 0 vs O vs D
- 8 vs B
- 1 vs I vs L vs 7
- 5 vs S
- 2 vs Z
- 6 vs G
- H vs N vs M
- F vs E
- K vs X
Rules:
1. Uppercase ASCII letters, digits, and hyphen ONLY (e.g. B-209M, JA873A, D-AIAP, B-919A, B-HUI, N787BA, 18055).
2. Do NOT invent a registration if no characters are clearly legible — return "未识别".
3. Provide up to 2 plausible alternative spellings in "candidates" if any character is slightly blurry.
Respond ONLY with valid JSON matching keys: registration, candidates, confidence, location.`;

function sanitizePort(port: number): number {
  const num = Math.round(Number(port));
  if (!Number.isFinite(num) || num < 1024 || num > 65535) {
    return 11434;
  }
  return num;
}

function buildLocalOrigin(port: number): string {
  return `http://127.0.0.1:${sanitizePort(port)}`;
}

function normalizeReg(raw: unknown): string {
  if (typeof raw !== 'string') return '未识别';
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!cleaned || cleaned === 'UNKNOWN' || cleaned === 'NONE' || cleaned === 'N/A') {
    return '未识别';
  }
  return cleaned.slice(0, 32);
}

function clamp(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function parseJsonLoose(content: string): Record<string, unknown> {
  const cleaned = content
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error(`本地模型返回内容不是有效 JSON：${cleaned.slice(0, 120)}`);
  }
}

function normalizeResult(raw: Record<string, unknown>): RecognitionResult {
  const registration =
    raw.registration === '未识别' ? '未识别' : normalizeReg(raw.registration);
  const confRaw =
    typeof raw.confidence === 'string' ? raw.confidence.toLowerCase().trim() : 'low';
  const confidence: ConfidenceLevel =
    confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'low';

  return {
    registration,
    aircraftModel: clamp(raw.aircraftModel, 120, '未知机型'),
    aircraftFamily: clamp(raw.aircraftFamily, 64, '未分类'),
    icaoTypeCode: clamp(raw.icaoTypeCode, 16, '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
    manufacturer: clamp(raw.manufacturer, 64, '未知'),
    airline: clamp(raw.airline, 100, '未知航司'),
    livery: '',
    confidence: registration === '未识别' && confidence === 'high' ? 'low' : confidence,
    recognitionNotes: clamp(raw.recognitionNotes, 500, '本机视觉模型识别完成。'),
  };
}

/**
 * Normalizes bounding boxes returned by Qwen2.5-VL (absolute pixel coords of aligned input),
 * Qwen2-VL ([0..1000] scale), or [0..1] normalized coordinates into [x1, y1, x2, y2] in [0, 1].
 */
function parseNormalizedBox(
  rawBox: unknown,
  refWidth: number,
  refHeight: number
): NormalizedBox | null {
  if (!Array.isArray(rawBox) || rawBox.length !== 4) return null;
  const nums = rawBox.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return null;

  let [x1, y1, x2, y2] = nums;
  const maxVal = Math.max(x1, y1, x2, y2);

  if (maxVal <= 1.05) {
    // Already normalized [0..1]
  } else if (refWidth > 0 && refHeight > 0 && x2 <= refWidth * 1.08 && y2 <= refHeight * 1.08) {
    // Qwen2.5-VL native absolute pixel space of the 28px-aligned input frame
    x1 /= refWidth;
    x2 /= refWidth;
    y1 /= refHeight;
    y2 /= refHeight;
  } else if (maxVal <= 1005) {
    // Qwen2-VL [0..1000] normalized scale
    x1 /= 1000;
    x2 /= 1000;
    y1 /= 1000;
    y2 /= 1000;
  } else {
    return null;
  }

  const nx1 = Math.max(0, Math.min(1, Math.min(x1, x2)));
  const ny1 = Math.max(0, Math.min(1, Math.min(y1, y2)));
  const nx2 = Math.max(0, Math.min(1, Math.max(x1, x2)));
  const ny2 = Math.max(0, Math.min(1, Math.max(y1, y2)));

  if (nx2 - nx1 < 0.015 || ny2 - ny1 < 0.015) return null;
  return [nx1, ny1, nx2, ny2];
}

async function callLocalChatJson(
  port: number,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  imageBase64: string,
  mimeType = 'image/jpeg'
): Promise<{ parsed: Record<string, unknown>; elapsedMs: number }> {
  const origin = buildLocalOrigin(port);
  const startedAt = performance.now();
  let content = '';

  if (sanitizePort(port) === 11434) {
    const res = await fetch(`${origin}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: 'json',
        options: { num_ctx: 8192, temperature: 0, top_p: 0.8 },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt, images: [imageBase64] },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`本机模型返回错误 (${res.status}): ${errText.slice(0, 180)}`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    content = data.message?.content || '';
  } else {
    const res = await fetch(`${origin}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ollama',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        top_p: 0.8,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: userPrompt },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mimeType};base64,${imageBase64}`,
                },
              },
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`本机模型返回错误 (${res.status}): ${errText.slice(0, 180)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    content = data.choices?.[0]?.message?.content || '';
  }

  const parsed = parseJsonLoose(content);
  return {
    parsed,
    elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}

export async function verifyFleetWithServer(params: {
  registration: string;
  candidates: string[];
  visualModel: string;
  visualFamily: string;
  visualAirline: string;
  capturedDate?: string;
  allowOnlineFallback: boolean;
}): Promise<FleetVerifyResponse> {
  const res = await fetch('/api/verify-fleet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => null)) as FleetVerifyResponse | null;
  if (!res.ok || !data) {
    return {
      found: false,
      registration: params.registration,
      sources: [],
      conflictDetected: false,
      resolutionTrace: '本地库核验未响应',
      elapsedMs: 0,
    };
  }
  return data;
}

export interface DirectLocalProbeResult {
  reachable: boolean;
  origin: string;
  latencyMs: number;
  models: string[];
  error?: string;
}

export async function probeDirectLocalOllama(port: number): Promise<DirectLocalProbeResult> {
  const origin = buildLocalOrigin(port);
  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

  try {
    const modelsRes = await fetch(`${origin}/v1/models`, {
      signal: controller.signal,
    }).catch(() => null);

    if (modelsRes && modelsRes.ok) {
      const json = (await modelsRes.json()) as { data?: Array<{ id?: string }> };
      const models = (json.data || [])
        .map((m) => (typeof m.id === 'string' ? m.id.trim() : ''))
        .filter(Boolean);
      return {
        reachable: true,
        origin,
        latencyMs: Math.round(performance.now() - startedAt),
        models,
      };
    }

    const tagsRes = await fetch(`${origin}/api/tags`, {
      signal: controller.signal,
    });
    if (!tagsRes.ok) {
      throw new Error(`HTTP ${tagsRes.status}`);
    }
    const json = (await tagsRes.json()) as { models?: Array<{ name?: string }> };
    const models = (json.models || [])
      .map((m) => (typeof m.name === 'string' ? m.name.trim() : ''))
      .filter(Boolean);
    return {
      reachable: true,
      origin,
      latencyMs: Math.round(performance.now() - startedAt),
      models,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const hint =
      rawMsg.includes('Failed to fetch') || rawMsg.includes('NetworkError')
        ? '无法直连 127.0.0.1（请确认本机 Ollama 已启动，且设置 OLLAMA_ORIGINS="*" 允许浏览器跨域，或使用本地部署 http://localhost:3000）'
        : rawMsg;
    return {
      reachable: false,
      origin,
      latencyMs: Math.round(performance.now() - startedAt),
      models: [],
      error: hint,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface LocalPrecisionPipelineResult {
  result: RecognitionResult;
  elapsedMs: number;
  stage1Ms: number;
  stage2Ms: number;
  verifyMs: number;
  engine: string;
  pipelineTrace: string;
  initialRegistration: string;
  correctedFrom?: string;
  conflictDetected: boolean;
  conflictDetail?: string;
  registrySources: string[];
  planespottersLink?: string;
  cropPreviewDataUrl?: string;
}

/**
 * Full Zero-AI-Quota Local Precision Pipeline:
 * - single-fast: 1 pass temp=0 + optional fleet verification
 * - two-stage-crop: Stage 1 (1008px 28-aligned locate) -> Native-res 1:1 crop & Unsharp Mask -> Stage 2 focused OCR -> 566k Fleet DB + Conflict-triggered P网/ADSBdb/HexDB
 * - three-zone-hd: Same as two-stage-crop + opposite-half fuselage fallback crop if still unverified!
 */
export async function runLocalPrecisionPipeline(params: {
  port: number;
  model: string;
  strategy: LocalPrecisionStrategy;
  allowOnlineFallback: boolean;
  skipFleetVerify?: boolean;
  fileName: string;
  capturedDate?: string;
  alignedFrameBase64: string;
  alignedWidth: number;
  alignedHeight: number;
  sourceImage?: HTMLImageElement;
}): Promise<LocalPrecisionPipelineResult> {
  const totalStart = performance.now();
  const {
    port,
    model,
    strategy,
    allowOnlineFallback,
    skipFleetVerify,
    fileName,
    capturedDate,
    alignedFrameBase64,
    alignedWidth,
    alignedHeight,
    sourceImage,
  } = params;

  // --- STAGE 1: Full-frame aircraft/registration localization & coarse classification ---
  const stage1Prompt = fileName
    ? `Locate aircraft_bbox and reg_bbox (in pixels of this ${alignedWidth}x${alignedHeight} image), and identify registration, model, airline, livery. File: ${fileName}`
    : `Locate aircraft_bbox and reg_bbox (in pixels of this ${alignedWidth}x${alignedHeight} image), and identify registration, model, airline, livery.`;

  const stage1 = await callLocalChatJson(
    port,
    model,
    STAGE1_LOCATE_SYSTEM_PROMPT,
    stage1Prompt,
    alignedFrameBase64,
    'image/jpeg'
  );

  let merged = normalizeResult(stage1.parsed);
  const initialRegistration = merged.registration;
  const candidateSet = new Set<string>();
  if (merged.registration !== '未识别') candidateSet.add(merged.registration);
  if (Array.isArray(stage1.parsed.candidates)) {
    for (const c of stage1.parsed.candidates) {
      const n = normalizeReg(c);
      if (n !== '未识别') candidateSet.add(n);
    }
  }

  let stage2Ms = 0;
  let cropPreviewDataUrl: string | undefined;

  // --- STAGE 2: Native-Resolution 1:1 Crop + Unsharp Mask + Focused OCR ---
  if (strategy !== 'single-fast' && sourceImage) {
    const aircraftBox = parseNormalizedBox(
      stage1.parsed.aircraft_bbox,
      alignedWidth,
      alignedHeight
    );
    const regBox = parseNormalizedBox(stage1.parsed.reg_bbox, alignedWidth, alignedHeight);

    const cropsToRun = [];
    if (regBox) {
      // Exact localized registration crop from native full-resolution image!
      cropsToRun.push(
        cropAndEnhanceFromOriginal(sourceImage, regBox, {
          paddingRatio: 0.35,
          maxEdge: 896,
          enhance: true,
        })
      );
      if (strategy === 'three-zone-hd') {
        // Also prepare fallback fuselage crops in case regBox was slightly off
        cropsToRun.push(...buildFallbackFuselageCrops(sourceImage, aircraftBox).slice(0, 2));
      }
    } else {
      // No reg_bbox detected -> crop left & right fuselage halves at native resolution!
      const fallbacks = buildFallbackFuselageCrops(sourceImage, aircraftBox);
      cropsToRun.push(...(strategy === 'three-zone-hd' ? fallbacks : fallbacks.slice(0, 2)));
    }

    for (let idx = 0; idx < cropsToRun.length; idx++) {
      const crop = cropsToRun[idx];
      if (!cropPreviewDataUrl) cropPreviewDataUrl = crop.dataUrl;

      try {
        const cropPrompt = `Read the exact aircraft registration text from this zoomed high-resolution crop (Stage 1 initial hint: "${merged.registration}", airline: "${merged.airline}"). Verify every single letter carefully.`;
        const stage2 = await callLocalChatJson(
          port,
          model,
          STAGE2_CROP_OCR_SYSTEM_PROMPT,
          cropPrompt,
          crop.base64,
          'image/jpeg'
        );
        stage2Ms += stage2.elapsedMs;

        const cropReg = normalizeReg(stage2.parsed.registration);
        const cropConfRaw =
          typeof stage2.parsed.confidence === 'string'
            ? stage2.parsed.confidence.toLowerCase().trim()
            : 'low';
        const cropConf: ConfidenceLevel =
          cropConfRaw === 'high' || cropConfRaw === 'medium' || cropConfRaw === 'low'
            ? cropConfRaw
            : 'low';

        if (Array.isArray(stage2.parsed.candidates)) {
          for (const c of stage2.parsed.candidates) {
            const n = normalizeReg(c);
            if (n !== '未识别') candidateSet.add(n);
          }
        }

        if (cropReg !== '未识别') {
          candidateSet.add(cropReg);
          cropPreviewDataUrl = crop.dataUrl;
          merged = {
            ...merged,
            registration: cropReg,
            confidence: cropConf,
            recognitionNotes: `${merged.recognitionNotes} · 原图裁剪精读 ${cropReg}`.slice(0, 500),
          };
          // If first crop already yielded high/medium confidence, no need to scan fallback halves
          if (cropConf === 'high' || (idx === 0 && regBox)) {
            break;
          }
        }
      } catch {
        // Keep best reading so far
      }
    }
  }

  // --- STAGE 3: Zero-AI-Quota 566k Local Fleet DB + Conflict-Triggered P网/ADSBdb/HexDB ---
  let verifyMs = 0;
  let correctedFrom: string | undefined;
  let conflictDetected = false;
  let conflictDetail: string | undefined;
  let registrySources: string[] = [];
  let planespottersLink: string | undefined;
  let resolutionTrace =
    strategy === 'single-fast' ? '单次全图本地识别' : '两阶段裁剪精读';

  if (!skipFleetVerify && (merged.registration !== '未识别' || candidateSet.size > 0)) {
    const verifyStart = performance.now();
    const verified = await verifyFleetWithServer({
      registration: merged.registration,
      candidates: Array.from(candidateSet),
      visualModel: merged.aircraftModel,
      visualFamily: merged.aircraftFamily,
      visualAirline: merged.airline,
      capturedDate,
      allowOnlineFallback,
    });
    verifyMs = Math.max(1, Math.round(performance.now() - verifyStart));
    conflictDetected = verified.conflictDetected;
    conflictDetail = verified.conflictDetail;
    registrySources = verified.sources;
    planespottersLink = verified.planespottersLink;
    resolutionTrace = verified.resolutionTrace;

    if (verified.found) {
      correctedFrom = verified.correctedFrom;
      const mergedAirline =
        !merged.airline || merged.airline === '未知航司'
          ? verified.airline || '未知航司'
          : verified.airline &&
              !merged.airline.toLowerCase().includes(verified.airline.toLowerCase()) &&
              !merged.airline.includes('(') &&
              merged.airline.length + verified.airline.length + 3 <= 100
            ? `${merged.airline} (${verified.airline})`
            : merged.airline;

      merged = {
        ...merged,
        registration: verified.registration || merged.registration,
        aircraftModel: verified.aircraftModel || merged.aircraftModel,
        aircraftFamily: verified.aircraftFamily || merged.aircraftFamily,
        icaoTypeCode: verified.icaoTypeCode || merged.icaoTypeCode,
        manufacturer: verified.manufacturer || merged.manufacturer,
        airline: mergedAirline,
        livery: verified.livery || merged.livery,
        confidence: 'high',
        fleetVerified: Boolean(!verified.conflictDetected && verified.visualCorresponds !== false),
        fleetConflict: false,
        fleetConflictDetail: undefined,
        invalidRegistrationFormat: false,
        invalidRegistrationReason: undefined,
        recognitionNotes: `${merged.recognitionNotes} · ${verified.resolutionTrace}${verified.visualCorresponds !== false ? ' · 机队库已核实且视觉一致' : ''}`.slice(0, 500),
        builtDate: verified.builtDate || merged.builtDate,
        firstFlightDate: verified.firstFlightDate || merged.firstFlightDate,
        aircraftAgeText: verified.aircraftAgeText || merged.aircraftAgeText,
        msn: verified.msn || verified.cn || merged.msn,
        lineNumber: verified.lineNumber || merged.lineNumber,
        icaoHex: verified.icaoHex || merged.icaoHex,
        engines: verified.engines || merged.engines,
        operatorIcao: verified.operatorIcao || merged.operatorIcao,
      };
    } else if (verified.conflictDetected) {
      const prefix =
        verified.conflictType === 'historical-reuse'
          ? '[历史注册号重用冲突·待复核]'
          : '[机型冲突·待复核]';
      const detail = verified.conflictDetail || verified.resolutionTrace;
      const preferDbFields =
        verified.conflictType !== 'historical-reuse' &&
        Boolean(verified.aircraftModel || verified.aircraftFamily || verified.airline || verified.icaoHex);
      merged = {
        ...merged,
        registration: preferDbFields ? verified.registration || merged.registration : merged.registration,
        aircraftModel: preferDbFields ? verified.aircraftModel || merged.aircraftModel : merged.aircraftModel,
        aircraftFamily: preferDbFields ? verified.aircraftFamily || merged.aircraftFamily : merged.aircraftFamily,
        icaoTypeCode: preferDbFields ? verified.icaoTypeCode || merged.icaoTypeCode : merged.icaoTypeCode,
        manufacturer: preferDbFields ? verified.manufacturer || merged.manufacturer : merged.manufacturer,
        airline: preferDbFields && verified.airline ? verified.airline : merged.airline,
        builtDate: preferDbFields ? verified.builtDate || merged.builtDate : merged.builtDate,
        firstFlightDate: preferDbFields
          ? verified.firstFlightDate || merged.firstFlightDate
          : merged.firstFlightDate,
        aircraftAgeText: preferDbFields
          ? verified.aircraftAgeText || merged.aircraftAgeText
          : merged.aircraftAgeText,
        msn: preferDbFields ? verified.msn || verified.cn || merged.msn : merged.msn,
        lineNumber: preferDbFields ? verified.lineNumber || merged.lineNumber : merged.lineNumber,
        icaoHex: preferDbFields ? verified.icaoHex || merged.icaoHex : merged.icaoHex,
        engines: preferDbFields ? verified.engines || merged.engines : merged.engines,
        operatorIcao: preferDbFields ? verified.operatorIcao || merged.operatorIcao : merged.operatorIcao,
        confidence: 'low',
        fleetConflict: true,
        fleetConflictType: verified.conflictType || 'family-mismatch',
        fleetConflictDetail: detail.slice(0, 260),
        recognitionNotes: `${prefix} ${detail} · ${merged.recognitionNotes}`.slice(0, 500),
      };
    }
  }

  const strategyLabel =
    strategy === 'single-fast'
      ? '单次全图'
      : strategy === 'three-zone-hd'
        ? '三区精扫'
        : '裁剪精读';

  return {
    result: merged,
    elapsedMs: Math.max(1, Math.round(performance.now() - totalStart)),
    stage1Ms: stage1.elapsedMs,
    stage2Ms,
    verifyMs,
    engine: `Local (${model} · ${strategyLabel})`,
    pipelineTrace: `${strategyLabel} · ${resolutionTrace}`,
    initialRegistration,
    correctedFrom,
    conflictDetected,
    conflictDetail,
    registrySources,
    planespottersLink,
    cropPreviewDataUrl,
  };
}
