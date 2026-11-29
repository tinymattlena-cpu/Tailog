#!/usr/bin/env node
/**
 * Tailog Full Auto-Setup & Environment Inspector
 * Runs on startup to automatically inspect and install missing local components:
 *   [1/4] Node.js runtime version check
 *   [2/4] Ollama local vision engine (auto-install per OS if missing + auto-start)
 *   [3/4] Vision model (auto-pull qwen2.5vl:7b if no vision model installed)
 *   [4/4] Global civil aircraft & age local DBs (tar1090-db + ADSBexchange ~24 MB)
 * Also generates/updates .env for zero-config local desktop usage.
 */
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const ENV_PATH = path.join(ROOT_DIR, '.env');

const OLLAMA_API_TAGS = 'http://127.0.0.1:11434/api/tags';
const RECOMMENDED_MODEL = 'qwen2.5vl:7b';

const FLEET_DB_SOURCES = [
  {
    name: '全球民航主库 (tar1090-db)',
    url: 'https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz',
    filePath: path.join(DATA_DIR, 'aircraft.csv.gz'),
    minBytes: 500_000,
    approxLabel: '约 8.8 MB',
  },
  {
    name: '全球机龄与运营方详库 (ADSBexchange)',
    url: 'https://downloads.adsbexchange.com/downloads/basic-ac-db.json.gz',
    filePath: path.join(DATA_DIR, 'basic-ac-db.json.gz'),
    minBytes: 1_000_000,
    approxLabel: '约 15.6 MB',
  },
];

const VISION_MODEL_HINTS = [
  'qwen2.5vl',
  'qwen2.5-vl',
  'qwen2-vl',
  'qwen3-vl',
  'minicpm-v',
  'llama3.2-vision',
  'internvl',
  'llava',
  'gemma3',
  'pixtral',
  'taillog',
];

function isVisionModelName(name) {
  const lower = String(name || '').toLowerCase();
  return VISION_MODEL_HINTS.some((hint) => lower.includes(hint));
}

function estimateParamRank(name) {
  const lower = String(name || '').toLowerCase();
  const match = lower.match(/(\d+(?:\.\d+)?)b/);
  if (match) return parseFloat(match[1]);
  if (lower.includes('taillog')) return 100;
  return 7;
}

function canExecute(bin, args = ['--version']) {
  try {
    const res = spawnSync(bin, args, { stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  }
}

function resolveOllamaBinary() {
  if (canExecute('ollama', ['--version'])) return 'ollama';

  const candidates = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'),
      'C:\\Program Files\\Ollama\\ollama.exe'
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/usr/local/bin/ollama',
      '/opt/homebrew/bin/ollama',
      '/Applications/Ollama.app/Contents/Resources/ollama'
    );
  } else {
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama', path.join(os.homedir(), '.local/bin/ollama'));
  }

  for (const candidate of candidates) {
    if (existsSync(candidate) && canExecute(candidate, ['--version'])) {
      return candidate;
    }
  }
  return null;
}

async function fetchOllamaModels() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(OLLAMA_API_TAGS, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.models) ? data.models : [];
    return list.map((m) => String(m?.name || m?.model || '').trim()).filter(Boolean);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function tryAutoInstallOllama() {
  console.log('[2/4] 本机未检测到 Ollama，正在尝试全自动下载安装...');

  if (process.platform === 'win32') {
    if (canExecute('winget', ['--version'])) {
      console.log('      正在通过 winget 安装 Ollama（无需手动操作）...');
      const wg = spawnSync(
        'winget',
        [
          'install',
          '-e',
          '--id',
          'Ollama.Ollama',
          '--accept-package-agreements',
          '--accept-source-agreements',
        ],
        { stdio: 'inherit' }
      );
      if (wg.status === 0) {
        const bin = resolveOllamaBinary();
        if (bin) return bin;
      }
    }

    console.log('      正在通过 PowerShell 下载官方 OllamaSetup.exe 并静默安装...');
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$installer = Join-Path $env:TEMP 'OllamaSetup.exe'",
      "Invoke-WebRequest -Uri 'https://ollama.com/download/OllamaSetup.exe' -OutFile $installer",
      "Start-Process -FilePath $installer -ArgumentList '/VERYSILENT','/NORESTART' -Wait",
    ].join('; ');
    const ps = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { stdio: 'inherit' }
    );
    if (ps.status === 0) {
      return resolveOllamaBinary();
    }
    return null;
  }

  if (process.platform === 'darwin') {
    if (canExecute('brew', ['--version'])) {
      console.log('      正在通过 Homebrew 安装 Ollama...');
      const brew = spawnSync('brew', ['install', 'ollama'], { stdio: 'inherit' });
      if (brew.status === 0) {
        const bin = resolveOllamaBinary();
        if (bin) return bin;
      }
    }
    console.log('      正在下载官方 Ollama macOS 客户端并解压到 /Applications...');
    const sh = spawnSync(
      'bash',
      [
        '-lc',
        'curl -fL "https://ollama.com/download/Ollama-darwin.zip" -o /tmp/Ollama-darwin.zip && unzip -oq /tmp/Ollama-darwin.zip -d /Applications && rm -f /tmp/Ollama-darwin.zip',
      ],
      { stdio: 'inherit' }
    );
    if (sh.status === 0) {
      return resolveOllamaBinary();
    }
    return null;
  }

  // Linux
  console.log('      正在运行官方 Linux 安装脚本安装 Ollama...');
  const sh = spawnSync('sh', ['-c', 'curl -fsSL https://ollama.com/install.sh | sh'], {
    stdio: 'inherit',
  });
  if (sh.status === 0) {
    return resolveOllamaBinary();
  }
  return null;
}

async function tryStartOllamaServe(ollamaBin) {
  console.log('[2/4] 检测到 Ollama 已安装但服务未运行，正在后台启动...');
  try {
    const child = spawn(ollamaBin, ['serve'], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        OLLAMA_ORIGINS: process.env.OLLAMA_ORIGINS || '*',
      },
    });
    child.unref();
  } catch (err) {
    console.log('[2/4] 启动 Ollama 失败:', err instanceof Error ? err.message : String(err));
    return null;
  }

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 600));
    const models = await fetchOllamaModels();
    if (models !== null) return models;
  }
  return null;
}

function pullOllamaModelSync(ollamaBin, modelName) {
  console.log(`[3/4] 本机尚未安装视觉识别模型，正在自动下载 ${modelName}（首次约需几分钟）...`);
  const res = spawnSync(ollamaBin, ['pull', modelName], { stdio: 'inherit' });
  return res.status === 0;
}

async function ensureFleetDbFiles() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const DAILY_TTL_MS = 24 * 60 * 60 * 1000;
  let totalBytes = 0;

  for (const src of FLEET_DB_SOURCES) {
    let existingSize = 0;
    let existingAgeMs = Infinity;
    try {
      const st = await fs.stat(src.filePath);
      existingSize = st.size;
      existingAgeMs = Date.now() - st.mtimeMs;
    } catch {
      existingSize = 0;
    }

    const hasValidLocal = existingSize >= src.minBytes;
    if (hasValidLocal && existingAgeMs < DAILY_TTL_MS) {
      totalBytes += existingSize;
      console.log(
        `[4/4] ${src.name} 已就绪且为 24 小时内最新缓存（${(existingSize / 1024 / 1024).toFixed(1)} MB）`
      );
      continue;
    }

    console.log(
      hasValidLocal
        ? `[4/4] ${src.name} 缓存已满 24 小时，正在执行每日自动更新（${src.approxLabel}）...`
        : `[4/4] 正在自动下载 ${src.name}（${src.approxLabel}）...`
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch(src.url, {
        headers: { 'User-Agent': 'TailogAviation/2.0 (+https://taillog.app/contact)' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < src.minBytes) {
        throw new Error(`文件过小 (${buf.length} bytes)`);
      }
      const tmpPath = `${src.filePath}.tmp`;
      await fs.writeFile(tmpPath, buf);
      await fs.rename(tmpPath, src.filePath);
      totalBytes += buf.length;
      console.log(
        `[4/4] ${src.name} ${hasValidLocal ? '每日更新完成' : '下载完成'}（${(buf.length / 1024 / 1024).toFixed(1)} MB）`
      );
    } catch (err) {
      if (hasValidLocal) {
        totalBytes += existingSize;
        console.log(
          `[4/4] ${src.name} 暂未联网更新（${err instanceof Error ? err.message : String(err)}），继续使用现有本地缓存。`
        );
      } else {
        console.log(
          `[4/4] ${src.name} 暂未下载成功（${err instanceof Error ? err.message : String(err)}），稍后可在应用内一键重试同步。`
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (totalBytes > 0) {
    console.log(
      `[4/4] 全球民航本地机队与机龄双库缓存总计 ${(totalBytes / 1024 / 1024).toFixed(1)} MB（已开启每 24 小时自动更新）。`
    );
  }
}

function parseEnvLines(text) {
  const map = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1');
    map.set(key, val);
  }
  return map;
}

async function ensureEnvFile(primaryModel, hdModel, ollamaReady) {
  let exists = false;
  let existingText = '';
  try {
    existingText = await fs.readFile(ENV_PATH, 'utf8');
    exists = true;
  } catch {
    exists = false;
  }

  if (!exists) {
    const content = [
      '# Tailog 自动生成的本机默认配置（无需手动修改，下载后即开即用）',
      'PORT="3000"',
      'APP_URL="http://127.0.0.1:3000"',
      '',
      '# 本机照片文件夹只读直扫（仅限本机回环访问，绝不改动原片）',
      'ENABLE_LOCAL_FS_SCAN="true"',
      '',
      '# 本机 Ollama 视觉模型配置（无需登录账号）',
      ollamaReady
        ? 'LOCAL_VLM_BASE_URL="http://127.0.0.1:11434/v1"'
        : '# LOCAL_VLM_BASE_URL="http://127.0.0.1:11434/v1"',
      `LOCAL_VLM_MODEL="${primaryModel}"`,
      `LOCAL_VLM_HD_MODEL="${hdModel}"`,
      'LOCAL_VLM_API_KEY="ollama"',
      '',
      '# 可选：如需启用云端 AI 识别通道，可在此填写密钥（留空则纯本机运行）',
      '# GEMINI_API_KEY=""',
      '',
    ].join('\n');
    await fs.writeFile(ENV_PATH, content, 'utf8');
    console.log('[Tailog] 已自动生成本机配置文件 .env（已开启本机路径只读直扫）。');
    return;
  }

  const parsed = parseEnvLines(existingText);
  const additions = [];
  if (!parsed.has('ENABLE_LOCAL_FS_SCAN')) {
    additions.push('ENABLE_LOCAL_FS_SCAN="true"');
  }
  if (ollamaReady && !parsed.has('LOCAL_VLM_BASE_URL')) {
    additions.push('LOCAL_VLM_BASE_URL="http://127.0.0.1:11434/v1"');
  }
  if (ollamaReady && !parsed.has('LOCAL_VLM_MODEL')) {
    additions.push(`LOCAL_VLM_MODEL="${primaryModel}"`);
  }
  if (ollamaReady && !parsed.has('LOCAL_VLM_HD_MODEL')) {
    additions.push(`LOCAL_VLM_HD_MODEL="${hdModel}"`);
  }
  if (additions.length > 0) {
    const suffix = `\n# Tailog 自动补充配置\n${additions.join('\n')}\n`;
    await fs.appendFile(ENV_PATH, suffix, 'utf8');
    console.log('[Tailog] 已自动补全 .env 中的本机直扫与本地模型参数。');
  }
}

async function main() {
  console.log('');
  console.log('====================================================');
  console.log('  Tailog 航拍识别归档 · 自动环境检查与组件安装');
  console.log('====================================================');

  // [1/4] Node.js check
  const nodeMajor = Number(process.versions.node.split('.')[0] || 0);
  if (nodeMajor >= 18) {
    console.log(`[1/4] Node.js 运行环境正常 (v${process.versions.node})`);
  } else {
    console.log(`[1/4] 警告：当前 Node.js 版本为 v${process.versions.node}，建议升级至 Node.js 20 LTS`);
  }

  // [2/4] Ollama detection (non-intrusive by default; pass --with-ollama to auto-install & pull 6GB model)
  const autoInstallOllama =
    process.argv.includes('--with-ollama') || process.env.TAILOG_AUTO_INSTALL_OLLAMA === 'true';
  let ollamaBin = resolveOllamaBinary();
  let models = await fetchOllamaModels();

  if (models === null && !ollamaBin && autoInstallOllama) {
    ollamaBin = tryAutoInstallOllama();
  }
  if (models === null && ollamaBin) {
    models = await tryStartOllamaServe(ollamaBin);
  }

  // [3/4] Vision model detection (only auto-pull if user explicitly opted into --with-ollama)
  let ollamaReady = false;
  let primaryModel = RECOMMENDED_MODEL;
  let hdModel = RECOMMENDED_MODEL;

  if (models !== null) {
    ollamaReady = true;
    let visionModels = models.filter(isVisionModelName);

    if (visionModels.length === 0 && ollamaBin && autoInstallOllama) {
      const ok = pullOllamaModelSync(ollamaBin, RECOMMENDED_MODEL);
      if (ok) {
        const refreshed = await fetchOllamaModels();
        visionModels = (refreshed || [RECOMMENDED_MODEL]).filter(isVisionModelName);
      }
    }

    if (visionModels.length > 0) {
      const sorted = [...visionModels].sort((a, b) => estimateParamRank(a) - estimateParamRank(b));
      primaryModel = sorted[0];
      hdModel = sorted[sorted.length - 1];
      console.log(
        `[3/4] 本机视觉模型已就绪：初筛 ${primaryModel}` +
          (hdModel !== primaryModel ? ` · 高清复核 ${hdModel}` : '（支持 1500px 裁剪高清二次复核）')
      );
    } else {
      console.log(`[3/4] 已检测到 Ollama，暂未安装视觉模型。如需纯离线识别可运行：ollama pull ${RECOMMENDED_MODEL}，或在网页「模型与 API」配置云端 API。`);
    }
  } else {
    console.log('[2/4] 未检测到本机 Ollama（可选）。你可以直接在网页「模型与 API」填写智谱/OpenAI/Gemini 等云端 API，或安装 Ollama (https://ollama.com) 后使用离线识别。');
  }

  await ensureEnvFile(primaryModel, hdModel, ollamaReady);

  // [4/4] Global Civil Aircraft & Rich Age DB check / auto-download
  await ensureFleetDbFiles();

  console.log('[Tailog] 全部环境检查与组件配置完毕，即将打开 http://127.0.0.1:3000');
  console.log('====================================================');
  console.log('');
}

main().catch((err) => {
  console.error('[Tailog 自动配置异常]', err instanceof Error ? err.message : String(err));
  process.exit(0); // Never block app launch
});
