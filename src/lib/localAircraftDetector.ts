import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';

export interface LocalAircraftCheckResult {
  hasAircraft: boolean;
  aircraftScore: number;
  topLabel?: string;
  topScore?: number;
  elapsedMs: number;
  fallbackBypass?: boolean;
}

const LABEL_ZH_MAP: Record<string, string> = {
  person: '人像',
  car: '车辆',
  bus: '巴士',
  truck: '卡车',
  train: '列车',
  boat: '船只',
  bird: '飞鸟',
  cat: '猫',
  dog: '狗',
  chair: '座椅',
  dining_table: '餐桌',
  potted_plant: '绿植',
  cell_phone: '手机',
  laptop: '电脑',
  backpack: '背包',
  umbrella: '雨伞',
  bench: '长椅',
  traffic_light: '交通灯',
};

let detectorPromise: Promise<ObjectDetector | null> | null = null;

async function getAircraftDetector(): Promise<ObjectDetector | null> {
  if (detectorPromise) return detectorPromise;
  detectorPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      const detector = await ObjectDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: '/mediapipe/efficientdet_lite0.tflite',
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        scoreThreshold: 0.16,
        maxResults: 10,
      });
      return detector;
    } catch (err) {
      console.warn('[Tailog] 本地轻量飞机检测模型加载失败，将自动放行:', err);
      detectorPromise = null;
      return null;
    }
  })();
  return detectorPromise;
}

function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode thumbnail for local prefilter'));
    img.src = dataUrl;
  });
}

function drawScaledForDetector(img: HTMLImageElement, maxEdge = 480): HTMLCanvasElement {
  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(32, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(img, 0, 0, w, h);
  }
  return canvas;
}

/**
 * 使用内置离线 EfficientDet-Lite0 (COCO) 检测缩略图中是否存在飞机（airplane）。
 * 单张耗时约 25~80ms，零云端 API 消耗；若模型异常则静默放行，绝不阻塞主流程。
 */
export async function detectAircraftInDataUrl(
  dataUrl: string
): Promise<LocalAircraftCheckResult> {
  const startedAt = performance.now();
  if (!dataUrl || typeof window === 'undefined') {
    return { hasAircraft: true, aircraftScore: 0, elapsedMs: 0, fallbackBypass: true };
  }

  try {
    const detector = await getAircraftDetector();
    if (!detector) {
      return {
        hasAircraft: true,
        aircraftScore: 0,
        elapsedMs: Math.round(performance.now() - startedAt),
        fallbackBypass: true,
      };
    }

    const img = await loadImageFromDataUrl(dataUrl);
    const canvas = drawScaledForDetector(img, 480);
    const result = detector.detect(canvas);

    let bestAircraftScore = 0;
    let topLabel = '';
    let topScore = 0;

    for (const det of result.detections || []) {
      for (const cat of det.categories || []) {
        const name = (cat.categoryName || '').trim().toLowerCase();
        const score = typeof cat.score === 'number' ? cat.score : 0;
        if (score > topScore) {
          topScore = score;
          topLabel = name;
        }
        if (name === 'airplane' && score > bestAircraftScore) {
          bestAircraftScore = score;
        }
      }
    }

    // 阈值 0.18：对远距小飞机/局部特写保持高召回，同时精准筛掉风景、人像等无飞机照片
    const hasAircraft = bestAircraftScore >= 0.18;
    const zhTop = topLabel ? LABEL_ZH_MAP[topLabel.replace(/\s+/g, '_')] || topLabel : undefined;

    return {
      hasAircraft,
      aircraftScore: bestAircraftScore,
      topLabel: zhTop,
      topScore,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } catch (err) {
    console.warn('[Tailog] 本地飞机预筛执行异常，自动放行:', err);
    return {
      hasAircraft: true,
      aircraftScore: 0,
      elapsedMs: Math.round(performance.now() - startedAt),
      fallbackBypass: true,
    };
  }
}
