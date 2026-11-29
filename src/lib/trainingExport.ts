import type { AircraftPhoto } from '../types/aviation';

function triggerTextDownload(content: string, fileName: string, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Exports ShareGPT / Unsloth multimodal JSONL fine-tuning dataset for Qwen2.5-VL.
 */
export function exportQwenDatasetJsonl(
  photos: AircraftPhoto[],
  onlyVerified: boolean
): number {
  const eligible = photos.filter((p) => {
    if (!p.registration || p.registration === '未识别') return false;
    if (onlyVerified) return p.verified;
    return p.verified || p.confidence === 'high';
  });

  const lines = eligible.map((p) => {
    const targetJson = JSON.stringify({
      registration: p.registration,
      aircraftModel: p.aircraftModel,
      aircraftFamily: p.aircraftFamily,
      icaoTypeCode: p.icaoTypeCode,
      manufacturer: p.manufacturer,
      airline: p.airline,
      livery: p.livery,
      confidence: 'high',
      recognitionNotes: p.recognitionNotes || `确认注册号 ${p.registration}`,
    });

    return JSON.stringify({
      id: p.id,
      images: [`images/${p.fileName}`],
      messages: [
        {
          role: 'system',
          content:
            'You are a precision aviation spotting registration reader. Respond ONLY with a valid JSON object containing registration, aircraftModel, aircraftFamily, icaoTypeCode, manufacturer, airline, livery, confidence, recognitionNotes.',
        },
        {
          role: 'user',
          content: '<image>\n读取飞机注册号、机型、航司与涂装。',
        },
        {
          role: 'assistant',
          content: targetJson,
        },
      ],
    });
  });

  triggerTextDownload(
    lines.join('\n') + (lines.length ? '\n' : ''),
    `taillog_qwen25vl_train_${eligible.length}samples.jsonl`,
    'application/x-ndjson;charset=utf-8'
  );
  return eligible.length;
}

/**
 * Exports a complete Unsloth 4-bit QLoRA training + Ollama GGUF export script for Qwen2.5-VL.
 */
export function exportQwenTrainingScript(baseModel: 'Qwen/Qwen2.5-VL-7B-Instruct' | 'Qwen/Qwen2.5-VL-3B-Instruct') {
  const script = `#!/usr/bin/env python3
"""
Tailog — Qwen2.5-VL Aviation Spotting LoRA Fine-Tuning Script (Unsloth 4-bit QLoRA)
Usage:
  1. pip install "unsloth[colab-new] @ git+https://github.com/unslothai/unsloth.git" datasets pillow
  2. Put your JPG previews (matching the file names in JSONL) inside ./images/
  3. python train_taillog_qwen25vl.py --dataset taillog_qwen25vl_train.jsonl
  4. Import the exported model into Ollama using the companion Modelfile.
"""

import argparse
import json
from pathlib import Path
from PIL import Image
from unsloth import FastVisionModel
from unsloth.trainer import UnslothVisionDataCollator
from trl import SFTTrainer, SFTConfig


def load_samples(jsonl_path: Path, image_root: Path):
    rows = []
    with jsonl_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            img_rel = rec["images"][0]
            img_path = image_root / Path(img_rel).name
            if not img_path.exists():
                print(f"[Skip] Missing image: {img_path}")
                continue
            image = Image.open(img_path).convert("RGB")
            image.thumbnail((1280, 1280))
            assistant_text = rec["messages"][-1]["content"]
            rows.append({
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "image", "image": image},
                            {"type": "text", "text": "读取飞机注册号、机型、航司与涂装，并严格输出 JSON。"},
                        ],
                    },
                    {
                        "role": "assistant",
                        "content": [{"type": "text", "text": assistant_text}],
                    },
                ]
            })
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", required=True, help="Path to taillog_qwen25vl_train.jsonl")
    parser.add_argument("--images", default="./images", help="Directory containing corresponding JPG previews")
    parser.add_argument("--model", default="${baseModel}")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--output", default="./taillog_qwen25vl_lora")
    args = parser.parse_args()

    model, tokenizer = FastVisionModel.from_pretrained(
        args.model,
        load_in_4bit=True,
        use_gradient_checkpointing="unsloth",
    )

    model = FastVisionModel.get_peft_model(
        model,
        finetune_vision_layers=True,
        finetune_language_layers=True,
        finetune_attention_modules=True,
        finetune_mlp_modules=True,
        r=16,
        lora_alpha=16,
        lora_dropout=0.05,
        bias="none",
        random_state=3407,
    )

    samples = load_samples(Path(args.dataset), Path(args.images))
    if not samples:
        raise RuntimeError("No matched image samples found. Check --images folder.")
    print(f"Loaded {len(samples)} aviation spotting samples for QLoRA training.")

    FastVisionModel.for_training(model)
    trainer = SFTTrainer(
        model=model,
        tokenizer=tokenizer,
        data_collator=UnslothVisionDataCollator(model, tokenizer),
        train_dataset=samples,
        args=SFTConfig(
            per_device_train_batch_size=2,
            gradient_accumulation_steps=4,
            warmup_steps=10,
            num_train_epochs=args.epochs,
            learning_rate=2e-4,
            logging_steps=5,
            optim="adamw_8bit",
            output_dir=args.output,
            remove_unused_columns=False,
            dataset_text_field="",
            dataset_kwargs={"skip_prepare_dataset": True},
        ),
    )

    trainer.train()
    model.save_pretrained(args.output)
    tokenizer.save_pretrained(args.output)
    print(f"LoRA adapter saved to {args.output}")
    print("Optional: merge & export GGUF for Ollama -> model.save_pretrained_gguf('taillog_gguf', tokenizer, quantization_method='q4_k_m')")


if __name__ == "__main__":
    main()
`;

  triggerTextDownload(script, 'train_taillog_qwen25vl.py', 'text/x-python;charset=utf-8');
}

/**
 * Exports an Ollama Modelfile pre-tuned with Tailog's structured aviation prompt.
 */
export function exportOllamaModelfile(baseOllamaModel = 'qwen2.5vl:7b') {
  const content = `# Tailog — Ollama Offline Aviation Spotting Modelfile
# Usage:
#   ollama pull ${baseOllamaModel}
#   ollama create taillog-qwen25vl -f Modelfile
#   # Then set LOCAL_VLM_MODEL="taillog-qwen25vl" in Tailog .env

FROM ${baseOllamaModel}

PARAMETER temperature 0.1
PARAMETER top_p 0.9
PARAMETER num_ctx 4096

SYSTEM """You are a precision offline aviation spotting registration reader.
Read the aircraft registration (tail number), exact aircraft model, ICAO type code, manufacturer, airline, and livery from the photo.
Pay extreme attention to easily confused characters (0/O, 8/B, 5/S, 1/I, D/0).
If unreadable or absent, return "未识别" with confidence "low". Never guess a fake registration.
Respond ONLY with a valid JSON object matching keys:
registration, aircraftModel, aircraftFamily, icaoTypeCode, manufacturer, airline, livery, confidence, recognitionNotes."""
`;
  triggerTextDownload(content, 'Modelfile');
}

/**
 * Exports LLaMA-Factory dataset_info.json entry.
 */
export function exportLlamaFactoryConfig() {
  const json = JSON.stringify(
    {
      taillog_aviation_spotting: {
        file_name: 'taillog_qwen25vl_train.jsonl',
        formatting: 'sharegpt',
        columns: {
          messages: 'messages',
          images: 'images',
        },
        tags: {
          role_tag: 'role',
          content_tag: 'content',
          user_tag: 'user',
          assistant_tag: 'assistant',
          system_tag: 'system',
        },
      },
    },
    null,
    2
  );
  triggerTextDownload(json, 'dataset_info.json', 'application/json;charset=utf-8');
}

/**
 * Exports a 100% air-gapped Python CLI speed & accuracy benchmark script.
 * Works directly on local RAW (CR2/CR3/NEF/ARW/RAF/DNG...) and JPG folders without internet or rawpy!
 */
export function exportOfflineBenchmarkScript(defaultModel = 'qwen2.5vl:7b') {
  const script = `#!/usr/bin/env python3
"""
Tailog — 100% 离线本地模型速度与精准度压测脚本 (Zero Internet Required)
直接读取本地文件夹中的 RAW / JPG 原片（自动零解码提取 RAW 内嵌 JPEG 预览），
调用本机 Ollama (http://127.0.0.1:11434) 实测单张耗时、吞吐量与注册号/机型准确率。

前置条件：
  1. 安装依赖: pip install pillow requests
  2. 拉取离线模型: ollama pull ${defaultModel}
  3. 运行压测（可完全断开外网）:
     python benchmark_offline_vlm.py --folder "C:\\Users\\你的目录\\planeproject" --model ${defaultModel}
  4. 可选：传入 Tailog 导出的台账 CSV 作为标准答案计算精确准确率:
     python benchmark_offline_vlm.py --folder "./photos" --model ${defaultModel} --ground-truth "./taillog_logbook.csv"
"""

import argparse
import base64
import csv
import io
import json
import statistics
import struct
import time
from pathlib import Path
from PIL import Image
import requests

ALLOWED_EXTS = {
    ".cr2", ".cr3", ".crw", ".nef", ".nrw", ".arw", ".sr2",
    ".raf", ".rw2", ".orf", ".dng", ".pef", ".srw", ".3fr",
    ".jpg", ".jpeg", ".png", ".webp",
}

SYSTEM_PROMPT = (
    "You are an offline aviation spotting registration reader. "
    "Read registration, aircraftModel, aircraftFamily, icaoTypeCode, manufacturer, airline, livery, confidence, recognitionNotes. "
    "If unreadable return 未识别. Respond ONLY with a valid JSON object."
)


def extract_embedded_jpeg_bytes(file_path: Path) -> bytes:
    ext = file_path.suffix.lower()
    if ext in {".jpg", ".jpeg", ".png", ".webp"}:
        return file_path.read_bytes()

    data = file_path.read_bytes()
    if ext == ".raf" and len(data) >= 128 and data[:15] == b"FUJIFILMCCD-RAW":
        offset, length = struct.unpack(">II", data[84:92])
        if offset > 0 and length > 10000 and offset + length <= len(data):
            return data[offset : offset + length]

    # Universal largest embedded JPEG finder (fast, zero Bayer demosaicing)
    best = b""
    idx = 0
    scan_limit = min(len(data), 36 * 1024 * 1024)
    while idx < scan_limit - 4:
        start = data.find(b"\\xff\\xd8\\xff", idx, scan_limit)
        if start == -1:
            break
        end = data.find(b"\\xff\\xd9", start + 4, min(scan_limit, start + 14 * 1024 * 1024))
        if end == -1:
            idx = start + 3
            continue
        candidate = data[start : end + 2]
        if len(candidate) > len(best):
            best = candidate
        idx = end + 2
    if len(best) < 10000:
        raise RuntimeError("No embedded JPEG preview found in RAW")
    return best


def prepare_base64(file_path: Path, max_edge: int) -> tuple[str, float]:
    t0 = time.perf_counter()
    raw_bytes = extract_embedded_jpeg_bytes(file_path)
    img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=80)
    b64 = base64.b64encode(out.getvalue()).decode("ascii")
    return b64, (time.perf_counter() - t0) * 1000.0


def load_ground_truth(csv_path: Path | None) -> dict[str, dict[str, str]]:
    if not csv_path or not csv_path.exists():
        return {}
    truth = {}
    with csv_path.open("r", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for row in reader:
            fname = (row.get("文件名") or row.get("fileName") or "").strip()
            if fname:
                truth[fname.lower()] = {
                    "registration": (row.get("注册号") or row.get("registration") or "").strip().upper(),
                    "aircraftModel": (row.get("具体机型") or row.get("aircraftModel") or "").strip(),
                    "airline": (row.get("航空公司") or row.get("airline") or "").strip(),
                }
    return truth


def query_ollama_offline(base_url: str, model: str, b64: str, file_name: str, system_prompt: str = SYSTEM_PROMPT) -> tuple[dict, float]:
    t0 = time.perf_counter()
    resp = requests.post(
        f"{base_url.rstrip('/')}/v1/chat/completions",
        headers={"Content-Type": "application/json", "Authorization": "Bearer ollama"},
        json={
            "model": model,
            "temperature": 0,
            "top_p": 0.8,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": f"读取飞机注册号、机型、航司与涂装。文件名: {file_name}"},
                        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
                    ],
                },
            ],
        },
        timeout=120,
    )
    resp.raise_for_status()
    content = resp.json()["choices"][0]["message"]["content"].strip()
    start = content.find("{")
    end = content.rfind("}")
    parsed = json.loads(content[start : end + 1] if start >= 0 and end > start else content)
    return parsed, (time.perf_counter() - t0) * 1000.0


def verify_free_public_registry(reg: str) -> dict | None:
    """Zero-AI-quota public Planespotters + ADSBdb verification when local model is uncertain."""
    if not reg or reg == "未识别":
        return None
    try:
        r = requests.get(f"https://api.adsbdb.com/v0/aircraft/{reg}", timeout=2.5, headers={"User-Agent": "Tailog/1.0"})
        if r.ok:
            ac = r.json().get("response", {}).get("aircraft")
            if ac:
                return {"model": f"{ac.get('manufacturer', '')} {ac.get('type', '')}".strip(), "airline": ac.get("registered_owner", ""), "source": "ADSBdb"}
    except Exception:
        pass
    try:
        r = requests.get(f"https://api.planespotters.net/pub/photos/reg/{reg}", timeout=2.5, headers={"User-Agent": "TailogAviation/2.0 (+https://taillog.app/contact)"})
        if r.ok:
            photos = r.json().get("photos") or []
            if photos:
                return {"model": photos[0].get("icaotype", ""), "airline": photos[0].get("airline", ""), "source": "Planespotters"}
    except Exception:
        pass
    return None


def main():
    parser = argparse.ArgumentParser(description="Tailog 本地视觉模型速度与精准度评测")
    parser.add_argument("--folder", required=True, help="本地照片目录路径（只读，不改动原文件）")
    parser.add_argument("--model", default="${defaultModel}", help="Ollama 模型名，例如 qwen2.5vl:7b / qwen2.5vl:3b")
    parser.add_argument("--base-url", default="http://127.0.0.1:11434", help="本机 Ollama 地址")
    parser.add_argument("--max-edge", type=int, default=1008, help="初定位长边像素（建议 28 倍数如 1008）")
    parser.add_argument("--verify-web", action="store_true", help="开启 P网/ADSBdb 公开机队接口复核")
    parser.add_argument("--limit", type=int, default=50, help="最多测试张数（默认 50 张）")
    parser.add_argument("--ground-truth", default="", help="可选：Tailog 导出的标准答案 CSV 路径")
    parser.add_argument("--out", default="offline_benchmark_result.csv", help="输出评测报告 CSV 文件名")
    args = parser.parse_args()

    folder = Path(args.folder)
    files = sorted([p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in ALLOWED_EXTS])[: args.limit]
    if not files:
        print("目录中未找到支持的 RAW / JPG 文件。")
        return

    truth_map = load_ground_truth(Path(args.ground_truth) if args.ground_truth else None)
    print(f"=== Tailog 本地模型评测开始 | 模型: {args.model} | 样本数: {len(files)} | 长边: {args.max_edge}px ===")

    infer_times = []
    reg_checked = 0
    reg_exact = 0
    results = []

    for idx, fpath in enumerate(files, 1):
        try:
            b64, parse_ms = prepare_base64(fpath, args.max_edge)
            pred, infer_ms = query_ollama_offline(args.base_url, args.model, b64, fpath.name)
            infer_times.append(infer_ms)
            pred_reg = str(pred.get("registration", "未识别")).strip().upper()
            web_note = ""
            if args.verify_web and pred_reg != "未识别":
                verified = verify_free_public_registry(pred_reg)
                if verified:
                    pred["aircraftModel"] = verified["model"] or pred.get("aircraftModel", "")
                    pred["airline"] = verified["airline"] or pred.get("airline", "")
                    web_note = f"[{verified['source']}校验]"
            gt = truth_map.get(fpath.name.lower())
            matched = ""
            if gt and gt.get("registration"):
                reg_checked += 1
                is_ok = pred_reg == gt["registration"]
                if is_ok:
                    reg_exact += 1
                matched = "MATCH" if is_ok else f"DIFF(期望:{gt['registration']})"
            print(
                f"[{idx}/{len(files)}] {fpath.name} -> {pred_reg} | {pred.get('aircraftModel', '')} "
                f"| 提取 {parse_ms:.0f}ms + 推理 {infer_ms:.0f}ms {web_note} {matched}"
            )
            results.append({
                "fileName": fpath.name,
                "predRegistration": pred_reg,
                "expectedRegistration": gt["registration"] if gt else "",
                "regMatch": matched,
                "predModel": pred.get("aircraftModel", ""),
                "predAirline": pred.get("airline", ""),
                "confidence": pred.get("confidence", ""),
                "parseMs": round(parse_ms, 1),
                "inferenceMs": round(infer_ms, 1),
            })
        except Exception as exc:
            print(f"[{idx}/{len(files)}] {fpath.name} FAILED: {exc}")

    if infer_times:
        avg_ms = statistics.mean(infer_times)
        p95_ms = sorted(infer_times)[int(len(infer_times) * 0.95) - 1]
        per_hour = 3_600_000 / avg_ms
        hours_10k = 10_000 / per_hour
        print("\\n=== 本地模型压测汇总 ===")
        print(f"成功推理: {len(infer_times)} / {len(files)} 张")
        print(f"平均单张耗时: {avg_ms:.0f} ms | P95: {p95_ms:.0f} ms")
        print(f"预估单并发吞吐: {per_hour:.0f} 张/小时 (10,000 张约需 {hours_10k:.1f} 小时)")
        if reg_checked > 0:
            print(f"注册号精准匹配率: {reg_exact}/{reg_checked} ({reg_exact / reg_checked * 100:.1f}%)")

    with open(args.out, "w", newline="", encoding="utf-8-sig") as out_f:
        if results:
            writer = csv.DictWriter(out_f, fieldnames=list(results[0].keys()))
            writer.writeheader()
            writer.writerows(results)
            print(f"详细报告已写入: {args.out}")


if __name__ == "__main__":
    main()
`;
  triggerTextDownload(script, 'benchmark_offline_vlm.py', 'text/x-python;charset=utf-8');
}

export interface BenchmarkRowExport {
  fileName: string;
  expectedRegistration: string;
  predictedRegistration: string;
  registrationExactMatch: boolean | null;
  expectedModel: string;
  predictedModel: string;
  modelMatch: boolean | null;
  expectedAirline: string;
  predictedAirline: string;
  confidence: string;
  parseMs: number;
  inferenceMs: number;
  engine: string;
}

export function exportBenchmarkReportCsv(rows: BenchmarkRowExport[], modelLabel: string) {
  const headers = [
    '文件名',
    '标准注册号',
    '模型预测注册号',
    '注册号匹配',
    '标准机型',
    '模型预测机型',
    '机型匹配',
    '标准航司',
    '模型预测航司',
    '置信度',
    '提取耗时(ms)',
    '纯推理耗时(ms)',
    '引擎',
  ];
  const escapeCsv = (val: string | number | boolean | null) => {
    const s = val === null ? '' : String(val);
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.fileName,
        r.expectedRegistration,
        r.predictedRegistration,
        r.registrationExactMatch === null ? '无标准答案' : r.registrationExactMatch ? '一致' : '偏差',
        r.expectedModel,
        r.predictedModel,
        r.modelMatch === null ? '无标准答案' : r.modelMatch ? '一致' : '偏差',
        r.expectedAirline,
        r.predictedAirline,
        r.confidence,
        r.parseMs,
        r.inferenceMs,
        r.engine,
      ]
        .map(escapeCsv)
        .join(',')
    ),
  ];
  const safeModel = modelLabel.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 32) || 'local';
  triggerTextDownload('\uFEFF' + lines.join('\n'), `taillog_offline_benchmark_${safeModel}.csv`, 'text/csv;charset=utf-8');
}
