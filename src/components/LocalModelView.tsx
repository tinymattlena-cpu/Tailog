import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  WifiOff,
} from 'lucide-react';
import type {
  AircraftPhoto,
  EngineRouteMode,
  FleetDbStatus,
  FleetVerifyResponse,
  LiveryHistoryStatus,
  LocalDirectSettings,
  LocalPrecisionStrategy,
  SelfCheckReport,
  StageApiProvider,
  VisionEngineConfig,
} from '../types/aviation';
import {
  probeDirectLocalOllama,
  verifyFleetWithServer,
  type DirectLocalProbeResult,
} from '../lib/localVlmClient';

const CLOUD_API_PRESETS = [
  {
    id: 'zhipu',
    label: '智谱 BigModel',
    tag: '推荐 · 有免费额度',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    fastModel: 'glm-4.1v-thinking-flash',
    hdModel: 'glm-4.6v-flash',
    hint: '注册即赠免费视觉额度：glm-4.1v-thinking-flash 适合初筛，glm-4.6v-flash 适合高清复核。',
  },
  {
    id: 'dashscope',
    label: '阿里云百炼 Qwen-VL',
    tag: '国内稳定',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    fastModel: 'qwen-vl-plus',
    hdModel: 'qwen-vl-max',
    hint: '通义千问 DashScope OpenAI 兼容视觉接口，中文与机号 OCR 准确度高。',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    tag: '开源高配',
    baseUrl: 'https://api.siliconflow.cn/v1',
    fastModel: 'Qwen/Qwen2.5-VL-7B-Instruct',
    hdModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    hint: '托管开源 Qwen2.5-VL 7B / 72B 大参数视觉模型，按量计费。',
  },
  {
    id: 'openai',
    label: 'OpenAI GPT-4o',
    tag: '海外旗舰',
    baseUrl: 'https://api.openai.com/v1',
    fastModel: 'gpt-4o-mini',
    hdModel: 'gpt-4o',
    hint: 'OpenAI 官方视觉接口，也兼容填写任意中转站 Base URL。',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter 聚合',
    tag: '多模型切换',
    baseUrl: 'https://openrouter.ai/api/v1',
    fastModel: 'qwen/qwen2.5-vl-72b-instruct',
    hdModel: 'openai/gpt-4o',
    hint: '一个 API Key 自由调用 Qwen-VL / GPT-4o / Gemini / Claude。',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    tag: '原生 Messages',
    baseUrl: 'https://api.anthropic.com',
    fastModel: 'claude-sonnet-4-20250514',
    hdModel: 'claude-sonnet-4-20250514',
    hint: '原生适配 Anthropic Claude Vision 多模态请求协议。',
  },
  {
    id: 'volcengine',
    label: '火山方舟 Doubao',
    tag: '豆包视觉',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    fastModel: 'doubao-1-5-vision-pro-32k',
    hdModel: 'doubao-1-5-vision-pro-32k',
    hint: '字节火山引擎方舟视觉模型（支持模型名或控制台接入点 ep-xxxx）。',
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    tag: 'OneAPI / 中转',
    baseUrl: '',
    fastModel: '',
    hdModel: '',
    hint: '适配 OneAPI、NewAPI、自建 vLLM 或任意第三方兼容接口地址。',
  },
] as const;

const LOCAL_ENGINE_PRESETS = [
  {
    id: 'ollama',
    label: 'Ollama (11434)',
    port: 11434,
    baseUrl: 'http://127.0.0.1:11434/v1',
    fastModel: 'qwen3-vl:8b',
    hdModel: 'qwen3-vl:8b',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (1234)',
    port: 1234,
    baseUrl: 'http://127.0.0.1:1234/v1',
    fastModel: 'qwen2.5-vl-7b-instruct',
    hdModel: 'qwen2.5-vl-7b-instruct',
  },
  {
    id: 'vllm',
    label: 'vLLM / SGLang (8000)',
    port: 8000,
    baseUrl: 'http://127.0.0.1:8000/v1',
    fastModel: 'Qwen/Qwen2.5-VL-7B-Instruct',
    hdModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
  },
] as const;

interface LocalModelViewProps {
  photos: AircraftPhoto[];
  visionEngineInfo: VisionEngineConfig | null;
  localDirect: LocalDirectSettings;
  onUpdateLocalDirect: (patch: Partial<LocalDirectSettings>) => void;
  onSwitchImportZeroQuota: (strategy: LocalPrecisionStrategy) => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
  engineMode: EngineRouteMode;
  onUpdateEngineMode: (mode: EngineRouteMode) => void;
  onRefreshEnv: () => Promise<void> | void;
}

interface ServerLocalVlmHealth {
  configured: boolean;
  reachable: boolean;
  latencyMs?: number;
  configuredModel: string;
  configuredHdModel?: string;
  availableModels: string[];
  fleetDbCount?: number;
  message: string;
}

export function LocalModelView({
  visionEngineInfo,
  localDirect,
  onUpdateLocalDirect,
  onSwitchImportZeroQuota,
  onNotify,
  engineMode,
  onUpdateEngineMode,
  onRefreshEnv,
}: LocalModelViewProps) {
  const [zhipuKeyInput, setZhipuKeyInput] = useState('');
  const [zhipuBaseUrlInput, setZhipuBaseUrlInput] = useState(
    visionEngineInfo?.cloudVlmBaseUrl || 'https://open.bigmodel.cn/api/paas/v4'
  );
  const [zhipuModelInput, setZhipuModelInput] = useState(
    visionEngineInfo?.cloudVlmModel || 'glm-4.1v-thinking-flash'
  );
  const [zhipuHdModelInput, setZhipuHdModelInput] = useState(
    visionEngineInfo?.cloudVlmHdModel || 'glm-4.6v-flash'
  );
  const [cloudModels, setCloudModels] = useState<string[]>([]);
  const [loadingCloudModels, setLoadingCloudModels] = useState(false);
  const [cloudModelsHint, setCloudModelsHint] = useState('');
  const [customCloudModelMode, setCustomCloudModelMode] = useState(false);
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [localBaseUrlInput, setLocalBaseUrlInput] = useState(
    visionEngineInfo?.localVlmBaseUrl || 'http://127.0.0.1:11434/v1'
  );
  const [localModelInput, setLocalModelInput] = useState(
    visionEngineInfo?.localVlmModel || 'qwen3-vl:8b'
  );
  const [localHdModelInput, setLocalHdModelInput] = useState(
    visionEngineInfo?.localVlmHdModel || visionEngineInfo?.localVlmModel || 'qwen3-vl:8b'
  );
  const [showGeminiConfig, setShowGeminiConfig] = useState(
    Boolean(visionEngineInfo?.hasDirectGeminiKey)
  );
  const [activePresetHint, setActivePresetHint] = useState(
    '点选主流平台即可自动填入接口地址与推荐模型；再粘贴您的 API Key 即可开始使用。'
  );
  const [selfCheckReport, setSelfCheckReport] = useState<SelfCheckReport | null>(null);
  const [runningSelfCheck, setRunningSelfCheck] = useState(false);
  const [localRoots, setLocalRoots] = useState<string[]>([]);
  const [newRootInput, setNewRootInput] = useState('');
  const [savingRoot, setSavingRoot] = useState(false);
  const [stagePrimaryProvider, setStagePrimaryProvider] = useState<StageApiProvider>(
    visionEngineInfo?.stageProviders?.primary || 'auto-gemini-first'
  );
  const [stageCropProvider, setStageCropProvider] = useState<StageApiProvider>(
    visionEngineInfo?.stageProviders?.crop || 'local'
  );
  const [stageHdProvider, setStageHdProvider] = useState<StageApiProvider>(
    visionEngineInfo?.stageProviders?.hd || 'auto-gemini-first'
  );
  const [savingApiConfig, setSavingApiConfig] = useState(false);

  const [fleetStatus, setFleetStatus] = useState<FleetDbStatus | null>(
    visionEngineInfo?.fleetDbStatus || null
  );
  const [syncingFleet, setSyncingFleet] = useState(false);
  const [togglingAutoSync, setTogglingAutoSync] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const csvImportRef = useRef<HTMLInputElement | null>(null);

  const [liveryStatus, setLiveryStatus] = useState<LiveryHistoryStatus | null>(null);
  const [importingLiveryCsv, setImportingLiveryCsv] = useState(false);
  const liveryCsvImportRef = useRef<HTMLInputElement | null>(null);

  const [testRegInput, setTestRegInput] = useState('B-2006');
  const [testVisualHint, setTestVisualHint] = useState('Boeing 777');
  const [testCapturedDate, setTestCapturedDate] = useState('');
  const [testingFleet, setTestingFleet] = useState(false);
  const [testFleetResult, setTestFleetResult] = useState<FleetVerifyResponse | null>(null);

  const [serverHealth, setServerHealth] = useState<ServerLocalVlmHealth | null>(null);
  const [checkingServer, setCheckingServer] = useState(false);
  const [directProbe, setDirectProbe] = useState<DirectLocalProbeResult | null>(null);
  const [probingDirect, setProbingDirect] = useState(false);

  useEffect(() => {
    if (visionEngineInfo?.stageProviders) {
      setStagePrimaryProvider(visionEngineInfo.stageProviders.primary);
      setStageCropProvider(visionEngineInfo.stageProviders.crop);
      setStageHdProvider(visionEngineInfo.stageProviders.hd);
    }
    if (visionEngineInfo?.localVlmBaseUrl) setLocalBaseUrlInput(visionEngineInfo.localVlmBaseUrl);
    if (visionEngineInfo?.localVlmModel) setLocalModelInput(visionEngineInfo.localVlmModel);
    if (visionEngineInfo?.localVlmHdModel) setLocalHdModelInput(visionEngineInfo.localVlmHdModel);
    if (visionEngineInfo?.hasDirectGeminiKey) setShowGeminiConfig(true);
  }, [visionEngineInfo]);

  const activeCloudPreset = useMemo(() => {
    const cleanUrl = zhipuBaseUrlInput.trim().replace(/\/+$/, '');
    return CLOUD_API_PRESETS.find((p) => p.baseUrl && p.baseUrl === cleanUrl) || null;
  }, [zhipuBaseUrlInput]);

  const activeCloudLabel = activeCloudPreset ? activeCloudPreset.label : '自定义云端视觉 API';

  const runSelfCheck = useCallback(async () => {
    setRunningSelfCheck(true);
    try {
      const res = await fetch('/api/env/self-check', { method: 'POST' });
      const data = (await res.json()) as SelfCheckReport;
      if (res.ok && Array.isArray(data.items)) {
        setSelfCheckReport(data);
      }
    } catch {
      onNotify('自动环境完整性自检失败，请确认后台服务正在运行', 'error');
    } finally {
      setRunningSelfCheck(false);
    }
  }, [onNotify]);

  const loadLocalRoots = useCallback(async () => {
    try {
      const res = await fetch('/api/local/roots');
      if (res.ok) {
        const data = (await res.json()) as { roots?: string[] };
        if (Array.isArray(data.roots)) setLocalRoots(data.roots);
      }
    } catch {
      // Ignore in cloud mode
    }
  }, []);

  const loadFleetStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/fleet-db/status');
      if (res.ok) {
        const data = (await res.json()) as FleetDbStatus;
        setFleetStatus(data);
      }
    } catch {
      // Ignore
    }
  }, []);

  const loadLiveryStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/livery-history/status');
      if (res.ok) {
        const data = (await res.json()) as LiveryHistoryStatus;
        setLiveryStatus(data);
      }
    } catch {
      // Ignore
    }
  }, []);

  const checkServerHealth = useCallback(async () => {
    setCheckingServer(true);
    try {
      const res = await fetch('/api/local-vlm/health');
      if (res.ok) {
        const data = (await res.json()) as ServerLocalVlmHealth;
        setServerHealth(data);
      }
    } catch {
      setServerHealth(null);
    } finally {
      setCheckingServer(false);
    }
  }, []);

  const fetchCloudModels = useCallback(
    async (opts?: { apiKey?: string; baseUrl?: string; silent?: boolean }) => {
      const targetKey = (opts?.apiKey ?? zhipuKeyInput).trim();
      const targetBaseUrl = (opts?.baseUrl ?? zhipuBaseUrlInput).trim();
      if (!targetKey && !visionEngineInfo?.hasCloudVlmKey) return;
      setLoadingCloudModels(true);
      try {
        const res = await fetch('/api/cloud-vlm/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apiKey: targetKey || undefined,
            baseUrl: targetBaseUrl || undefined,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          models?: string[];
          fallback?: boolean;
          message?: string;
          error?: string;
        };
        if (res.ok && Array.isArray(data.models) && data.models.length > 0) {
          setCloudModels(data.models);
          setCloudModelsHint(data.message || `已拉取 ${data.models.length} 个模型`);
          setCustomCloudModelMode(false);
          if (!opts?.silent) {
            onNotify(data.message || `已拉取 ${data.models.length} 个可用模型`, 'success');
          }
        } else if (!opts?.silent) {
          setCloudModelsHint(data.error || '未能拉取模型列表，可手动输入');
          onNotify(data.error || '未能拉取模型列表', 'error');
        }
      } catch (err) {
        if (!opts?.silent) {
          onNotify(err instanceof Error ? err.message : '拉取模型列表失败', 'error');
        }
      } finally {
        setLoadingCloudModels(false);
      }
    },
    [zhipuKeyInput, zhipuBaseUrlInput, visionEngineInfo?.hasCloudVlmKey, onNotify]
  );

  useEffect(() => {
    void loadLocalRoots();
    void loadFleetStatus();
    void loadLiveryStatus();
    void checkServerHealth();
    if (visionEngineInfo?.hasCloudVlmKey) {
      void fetchCloudModels({ silent: true });
    }
  }, [loadLocalRoots, loadFleetStatus, loadLiveryStatus, checkServerHealth, visionEngineInfo?.hasCloudVlmKey]);

  const handleSaveApiConfig = async (overrideProviders?: {
    primary?: StageApiProvider;
    crop?: StageApiProvider;
    hd?: StageApiProvider;
  }) => {
    setSavingApiConfig(true);
    try {
      const res = await fetch('/api/env/ai-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          zhipuApiKey: zhipuKeyInput.trim() || undefined,
          zhipuBaseUrl: zhipuBaseUrlInput.trim() || undefined,
          zhipuModel: zhipuModelInput.trim() || undefined,
          zhipuHdModel: zhipuHdModelInput.trim() || undefined,
          geminiApiKey: geminiKeyInput.trim() || undefined,
          localVlmBaseUrl: localBaseUrlInput.trim() || undefined,
          localVlmModel: localModelInput.trim() || undefined,
          localVlmHdModel: localHdModelInput.trim() || undefined,
          stagePrimaryProvider: overrideProviders?.primary ?? stagePrimaryProvider,
          stageCropProvider: overrideProviders?.crop ?? stageCropProvider,
          stageHdProvider: overrideProviders?.hd ?? stageHdProvider,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error || '保存失败');
      setZhipuKeyInput('');
      setGeminiKeyInput('');
      await onRefreshEnv();
      await checkServerHealth();
      if (zhipuKeyInput.trim() || visionEngineInfo?.hasCloudVlmKey) {
        void fetchCloudModels({
          apiKey: zhipuKeyInput.trim() || undefined,
          baseUrl: zhipuBaseUrlInput.trim() || undefined,
          silent: true,
        });
      }
      onNotify('视觉 API 与本地模型配置已保存并生效', 'success');
      void runSelfCheck();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存 API 配置失败', 'error');
    } finally {
      setSavingApiConfig(false);
    }
  };

  const applyAllThreeStages = async (
    provider: StageApiProvider,
    mode?: EngineRouteMode,
    label?: string
  ) => {
    if (mode) onUpdateEngineMode(mode);
    setStagePrimaryProvider(provider);
    setStageCropProvider(provider);
    setStageHdProvider(provider);
    await handleSaveApiConfig({ primary: provider, crop: provider, hd: provider });
    if (label) {
      onNotify(`已一键切换全部识别环节为「${label}」`, 'success');
    }
  };

  const handleAddLocalRoot = async () => {
    const clean = newRootInput.trim();
    if (!clean) return;
    setSavingRoot(true);
    try {
      const res = await fetch('/api/local/roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: clean }),
      });
      const data = (await res.json()) as { ok?: boolean; roots?: string[]; error?: string };
      if (!res.ok) throw new Error(data.error || '目录绑定失败');
      if (Array.isArray(data.roots)) setLocalRoots(data.roots);
      setNewRootInput('');
      onNotify('已绑定原片源目录，直接导入的照片也可点击跳转原文件', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '绑定原片目录失败', 'error');
    } finally {
      setSavingRoot(false);
    }
  };

  const handleSyncGlobalFleet = async () => {
    if (syncingFleet) return;
    setSyncingFleet(true);
    try {
      const res = await fetch('/api/fleet-db/sync', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: FleetDbStatus;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || '同步全球民航库失败');
      }
      setFleetStatus(data.status);
      onNotify(data.message || '全球民航机队与机龄双库同步成功', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '同步失败', 'error');
    } finally {
      setSyncingFleet(false);
    }
  };

  const handleToggleDailyAutoSync = async (enabled: boolean) => {
    if (togglingAutoSync) return;
    setTogglingAutoSync(true);
    try {
      const res = await fetch('/api/fleet-db/auto-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: FleetDbStatus;
        error?: string;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || '切换每日自动更新失败');
      }
      setFleetStatus(data.status);
      onNotify(
        enabled ? '已开启全球机队库每日自动更新（每 24 小时）' : '已暂停全球机队库每日自动更新',
        'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '更新设置失败', 'error');
    } finally {
      setTogglingAutoSync(false);
    }
  };

  const handleImportFleetCsv = async (file: File) => {
    setImportingCsv(true);
    try {
      const csvText = await file.text();
      const res = await fetch('/api/fleet-db/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvText }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        imported?: number;
        status?: FleetDbStatus;
        error?: string;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || '导入 CSV 失败');
      }
      setFleetStatus(data.status);
      onNotify(`已成功导入 ${data.imported?.toLocaleString() || 0} 条机队记录到本地库`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入 CSV 失败', 'error');
    } finally {
      setImportingCsv(false);
    }
  };

  const handleImportLiveryCsv = async (file: File) => {
    setImportingLiveryCsv(true);
    try {
      const csvText = await file.text();
      const res = await fetch('/api/livery-history/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvText }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        imported?: number;
        status?: LiveryHistoryStatus;
        error?: string;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || '导入历史涂装 CSV 失败');
      }
      setLiveryStatus(data.status);
      onNotify(
        `已导入 ${data.imported?.toLocaleString() || 0} 条按日历史涂装时间线记录`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入历史涂装 CSV 失败', 'error');
    } finally {
      setImportingLiveryCsv(false);
    }
  };

  const runFleetVerifyTest = async (reg: string, visualHint: string, capturedDate: string) => {
    if (!reg.trim() || testingFleet) return;
    setTestingFleet(true);
    try {
      const res = await verifyFleetWithServer({
        registration: reg.trim(),
        candidates: [],
        visualModel: visualHint.trim(),
        visualFamily: visualHint.trim(),
        visualAirline: '',
        capturedDate: capturedDate.trim() || undefined,
        allowOnlineFallback: true,
      });
      setTestFleetResult(res);
      void loadFleetStatus();
    } finally {
      setTestingFleet(false);
    }
  };

  const handleTestFleetVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    await runFleetVerifyTest(testRegInput, testVisualHint, testCapturedDate);
  };

  const handleProbeDirect = useCallback(async () => {
    setProbingDirect(true);
    try {
      const result = await probeDirectLocalOllama(localDirect.port);
      setDirectProbe(result);
      if (result.reachable) {
        if (result.models.length > 0 && !result.models.includes(localDirect.model)) {
          const preferred =
            result.models.find((m) => /qwen3-vl|qwen2\.5vl|vl|vision|gemma3/i.test(m)) ||
            result.models[0];
          onUpdateLocalDirect({ enabled: true, model: preferred });
          setLocalModelInput(preferred);
          setLocalHdModelInput(preferred);
        } else {
          onUpdateLocalDirect({ enabled: true });
        }
        onNotify(
          `已直连本机 ${result.origin}（检测到 ${result.models.length} 个模型，延迟 ${result.latencyMs}ms）`,
          'success'
        );
      } else {
        onNotify(result.error || '未能连接本机 127.0.0.1 模型服务', 'error');
      }
    } finally {
      setProbingDirect(false);
    }
  }, [localDirect.port, localDirect.model, onUpdateLocalDirect, onNotify]);

  const detectedModels = useMemo(() => {
    const set = new Set<string>();
    if (localModelInput) set.add(localModelInput);
    if (localDirect.model) set.add(localDirect.model);
    directProbe?.models.forEach((m) => set.add(m));
    serverHealth?.availableModels.forEach((m) => set.add(m));
    ['qwen3-vl:8b', 'qwen2.5vl:7b', 'qwen2.5vl:3b'].forEach((m) => set.add(m));
    return Array.from(set);
  }, [localModelInput, localDirect.model, directProbe, serverHealth]);

  const copyCommand = async (cmd: string, label: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      onNotify(`已复制 ${label}`, 'success');
    } catch {
      onNotify('复制失败，请手动选中命令复制', 'error');
    }
  };

  const describeProvider = (prov: StageApiProvider, isHd = false) => {
    if (prov === 'zhipu') {
      const model = isHd
        ? visionEngineInfo?.cloudVlmHdModel || zhipuHdModelInput
        : visionEngineInfo?.cloudVlmModel || zhipuModelInput;
      return `${activeCloudLabel} · ${model}`;
    }
    if (prov === 'gemini') {
      const model = isHd
        ? visionEngineInfo?.accurateModel || 'gemini-4-hydrogen'
        : visionEngineInfo?.fastModel || 'Flash Lite';
      return `Google Gemini · ${model}`;
    }
    if (prov === 'local') {
      const model = isHd
        ? visionEngineInfo?.localVlmHdModel || localHdModelInput
        : visionEngineInfo?.localVlmModel || localModelInput;
      return `本机模型 · ${model}`;
    }
    return isHd ? '自动 (Gemini 高清优先 → 云端 → 本机)' : '自动 (Gemini 优先 → 云端 → 本机)';
  };

  const isKnownFreeCloudModel = (modelId: string) => {
    const id = modelId.trim().toLowerCase();
    if (!id) return false;
    if (/[:\-]free$/i.test(id)) return true;
    // 严格白名单：仅标注智谱官方明确永久免费的型号（绝不误标 glm-5.3 / flashx 等付费模型）
    const ZHIPU_FREE_MODELS = new Set([
      'glm-4.6v-flash',
      'glm-4.1v-thinking-flash',
      'glm-4v-flash',
      'glm-4-flash',
      'glm-4-flash-250414',
      'glm-4.5-flash',
      'glm-z1-flash',
      'cogview-3-flash',
    ]);
    return ZHIPU_FREE_MODELS.has(id);
  };

  const formatCloudModelLabel = (modelId: string) =>
    isKnownFreeCloudModel(modelId) ? `${modelId}（免费）` : modelId;

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-8 py-8 sm:py-10 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#09090B] [text-wrap:balance]">
            视觉引擎、API 配置与全球机队库
          </h1>
          <p className="mt-1.5 text-sm text-[#52525B] max-w-2xl leading-relaxed">
            支持任意主流云端视觉 API（智谱、百炼 Qwen-VL、硅基流动、GPT-4o、Claude、Gemini 等）与本地开源引擎，配合 63 万+ 全球民航档案自动校号。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={runningSelfCheck}
            onClick={() => void runSelfCheck()}
            className="px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer flex items-center gap-2"
          >
            {runningSelfCheck ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <ShieldCheck className="w-4 h-4" />
            )}
            <span>{runningSelfCheck ? '正在检查...' : '一键检查完整度'}</span>
          </button>

          <button
            type="button"
            onClick={() => onSwitchImportZeroQuota('two-stage-crop')}
            className="px-4 py-2 text-sm font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors whitespace-nowrap cursor-pointer flex items-center gap-2"
          >
            <WifiOff className="w-4 h-4 text-[#52525B]" />
            <span>前往批量导入</span>
          </button>
        </div>
      </div>

      {/* Live Self-Check Results Banner */}
      {selfCheckReport && (
        <section
          className={`rounded-xl border p-4 sm:p-5 space-y-3 ${
            selfCheckReport.overallReady
              ? 'bg-emerald-50/70 border-emerald-200'
              : 'bg-amber-50/80 border-amber-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="font-semibold text-[#09090B] flex items-center gap-1.5">
              {selfCheckReport.overallReady ? (
                <CheckCircle2 className="w-4 h-4 text-[#16A34A]" />
              ) : (
                <AlertCircle className="w-4 h-4 text-[#D97706]" />
              )}
              <span>
                {selfCheckReport.overallReady
                  ? '环境完整度检查通过：当前选用的识别 API、本地引擎与全球机队库均已就绪'
                  : '发现未就绪项：请按下方提示补全密钥 / 模型或调整分环节路由'}
              </span>
            </div>
            <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
              {new Date(selfCheckReport.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {selfCheckReport.items.map((item) => (
              <div
                key={item.id}
                className="bg-white border border-[#E4E4E7] rounded-lg p-3 space-y-1 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#09090B] truncate">{item.title}</span>
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-medium rounded shrink-0 ${
                      item.status === 'ok'
                        ? 'bg-emerald-100 text-[#15803D]'
                        : item.status === 'warn'
                          ? 'bg-amber-100 text-[#B45309]'
                          : 'bg-red-100 text-[#DC2626]'
                    }`}
                  >
                    {item.status === 'ok' ? '完整' : item.status === 'warn' ? '待完善' : '异常'}
                    {item.latencyMs !== undefined ? ` · ${item.latencyMs}ms` : ''}
                  </span>
                </div>
                <p className="text-[#27272A] leading-snug">{item.summary}</p>
                {item.detail && <p className="text-[11px] text-[#71717A] break-all">{item.detail}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Section 1: Clear 3-Step Visual Engine & API Selector */}
      <section className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6 space-y-6">
        {/* Live Active Summary Bar */}
        <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            <span className="font-semibold text-[#09090B] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>当前生效路线</span>
            </span>
            <span className="text-[#52525B]">
              初筛：<strong className="text-[#09090B] font-mono">{describeProvider(stagePrimaryProvider)}</strong>
            </span>
            <span className="text-[#52525B]">
              裁剪：<strong className="text-[#09090B] font-mono">{describeProvider(stageCropProvider)}</strong>
            </span>
            <span className="text-[#52525B]">
              高清复核：<strong className="text-[#09090B] font-mono">{describeProvider(stageHdProvider, true)}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
            <span
              className={`px-2 py-0.5 rounded-full font-medium ${
                visionEngineInfo?.hasCloudVlmKey
                  ? 'bg-emerald-50 text-[#15803D] border border-emerald-200'
                  : 'bg-[#F4F4F5] text-[#71717A]'
              }`}
            >
              云端 API：{visionEngineInfo?.hasCloudVlmKey ? `${visionEngineInfo.zhipuKeyMasked || '已填'}` : '未配置'}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full font-medium ${
                serverHealth?.reachable || directProbe?.reachable
                  ? 'bg-emerald-50 text-[#15803D] border border-emerald-200'
                  : 'bg-[#F4F4F5] text-[#71717A]'
              }`}
            >
              本机模型：{serverHealth?.reachable || directProbe?.reachable ? '在线' : '未运行'}
            </span>
            {visionEngineInfo?.hasDirectGeminiKey && (
              <span className="px-2 py-0.5 rounded-full font-medium bg-blue-50 text-[#1D4ED8] border border-blue-200">
                Gemini {visionEngineInfo.geminiKeyMasked}
              </span>
            )}
          </div>
        </div>

        {/* Step 1: Primary Mode (One-click presets) */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-[#09090B]">
              第一步 · 选择运行方式（想省心推荐直接点「全云端视觉识别」）
            </h2>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <button
                type="button"
                disabled={savingApiConfig}
                onClick={() => void applyAllThreeStages('zhipu', 'cloud-fast', activeCloudLabel)}
                className="px-2.5 py-1 font-medium text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 rounded-md transition-colors cursor-pointer"
              >
                全流程固定用「{activeCloudLabel}」
              </button>
              <button
                type="button"
                disabled={savingApiConfig}
                onClick={() => void applyAllThreeStages('local', 'local-zero-quota', '纯本机模型')}
                className="px-2.5 py-1 font-medium text-[#52525B] bg-[#F4F4F5] hover:bg-[#E4E4E7] rounded-md transition-colors cursor-pointer"
              >
                全流程固定用「本机模型」
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {(
              [
                { value: 'cloud-fast', title: '全云端视觉识别', desc: '最快最准，直接使用上方选定的云端 API' },
                { value: 'hybrid', title: '本机 + 云端混合', desc: '本机先初筛，遇难片自动由云端高清兜底' },
                { value: 'local-zero-quota', title: '仅本机 + 查号联网', desc: '零云端 AI 消耗，仅联网查 P网/ADSBdb' },
                { value: 'local-offline', title: '100% 断网离线', desc: '纯本机视觉模型 + 本地 63 万民航双库' },
              ] as const
            ).map((item) => {
              const active = engineMode === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => {
                    onUpdateEngineMode(item.value);
                    onNotify(`已切换默认运行方式为「${item.title}」`, 'success');
                  }}
                  className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'border-[#2563EB] bg-[#EFF6FF]'
                      : 'border-[#E4E4E7] bg-white hover:border-[#D4D4D8]'
                  }`}
                >
                  <div className={`text-xs font-semibold ${active ? 'text-[#1D4ED8]' : 'text-[#09090B]'}`}>
                    {item.title}
                  </div>
                  <div className="text-[11px] text-[#71717A] mt-0.5 leading-snug">{item.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 2: Clean 2-Card Split (Cloud Vision API vs Local VLM Engine) */}
        <div className="space-y-3 pt-2 border-t border-[#F4F4F5]">
          <h2 className="font-display text-sm font-semibold text-[#09090B]">
            第二步 · 配置您的视觉模型接口（支持主流云端 API 与本地部署）
          </h2>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Cloud Provider Card (7 cols) */}
            <div className="lg:col-span-7 bg-[#FAFAFA] border border-[#E4E4E7] rounded-xl p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#09090B]">
                  A. 云端视觉 API（支持 OpenAI 兼容 / Anthropic / 智谱 / 百炼）
                </span>
                <span className="text-[11px] font-medium text-[#2563EB]">{activeCloudLabel}</span>
              </div>

              {/* Preset Grid */}
              <div className="flex flex-wrap gap-1.5">
                {CLOUD_API_PRESETS.map((preset) => {
                  const selected =
                    preset.baseUrl !== '' &&
                    zhipuBaseUrlInput.replace(/\/+$/, '') === preset.baseUrl;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        if (preset.baseUrl) setZhipuBaseUrlInput(preset.baseUrl);
                        if (preset.fastModel) setZhipuModelInput(preset.fastModel);
                        if (preset.hdModel) setZhipuHdModelInput(preset.hdModel);
                        setActivePresetHint(preset.hint);
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer flex items-center gap-1 ${
                        selected
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-white border-[#E4E4E7] text-[#3F3F46] hover:border-[#2563EB] hover:text-[#2563EB]'
                      }`}
                    >
                      <span>{preset.label}</span>
                      <span
                        className={`text-[10px] ${
                          selected ? 'text-blue-100' : 'text-[#A1A1AA]'
                        }`}
                      >
                        · {preset.tag}
                      </span>
                    </button>
                  );
                })}
              </div>

              <p className="text-[11px] text-[#52525B] bg-white border border-[#E4E4E7] rounded-md px-3 py-1.5">
                {activePresetHint}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1 block">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#52525B]">API Key（密钥）</span>
                    <button
                      type="button"
                      onClick={() => void fetchCloudModels()}
                      disabled={loadingCloudModels || (!zhipuKeyInput.trim() && !visionEngineInfo?.hasCloudVlmKey)}
                      className="text-[11px] font-medium text-[#2563EB] hover:underline disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingCloudModels ? 'animate-spin' : ''}`} />
                      {loadingCloudModels ? '拉取中...' : '拉取可用模型'}
                    </button>
                  </div>
                  <input
                    type="password"
                    value={zhipuKeyInput}
                    onChange={(e) => setZhipuKeyInput(e.target.value)}
                    onBlur={() => {
                      if (zhipuKeyInput.trim().length >= 10) {
                        void fetchCloudModels({ silent: true });
                      }
                    }}
                    placeholder={
                      visionEngineInfo?.hasCloudVlmKey
                        ? `已保存 (${visionEngineInfo.zhipuKeyMasked})，留空不变`
                        : '粘贴 API Key（失焦自动拉取模型）'
                    }
                    className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium text-[#52525B]">接口地址 (Base URL)</span>
                  <input
                    type="text"
                    value={zhipuBaseUrlInput}
                    onChange={(e) => setZhipuBaseUrlInput(e.target.value)}
                    placeholder="https://open.bigmodel.cn/api/paas/v4"
                    className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </label>

                <label className="space-y-1 block">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#52525B]">初筛快速模型</span>
                    {cloudModels.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCustomCloudModelMode((v) => !v)}
                        className="text-[10px] text-[#71717A] hover:text-[#09090B] cursor-pointer"
                      >
                        {customCloudModelMode ? '切回下拉选择' : '手动输入'}
                      </button>
                    )}
                  </div>
                  {cloudModels.length > 0 && !customCloudModelMode ? (
                    <select
                      value={zhipuModelInput}
                      onChange={(e) => setZhipuModelInput(e.target.value)}
                      className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] cursor-pointer"
                    >
                      {!cloudModels.includes(zhipuModelInput) && zhipuModelInput && (
                        <option value={zhipuModelInput}>{formatCloudModelLabel(zhipuModelInput)}（当前配置）</option>
                      )}
                      {cloudModels.map((m) => (
                        <option key={m} value={m}>
                          {formatCloudModelLabel(m)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={zhipuModelInput}
                      onChange={(e) => setZhipuModelInput(e.target.value)}
                      placeholder="例如 glm-4.1v-thinking-flash"
                      className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                    />
                  )}
                </label>

                <label className="space-y-1 block">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#52525B]">高清 / 小注册号复核模型</span>
                    {cloudModelsHint && (
                      <span className="text-[10px] text-[#16A34A] truncate max-w-[160px]" title={cloudModelsHint}>
                        {cloudModelsHint}
                      </span>
                    )}
                  </div>
                  {cloudModels.length > 0 && !customCloudModelMode ? (
                    <select
                      value={zhipuHdModelInput}
                      onChange={(e) => setZhipuHdModelInput(e.target.value)}
                      className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB] cursor-pointer"
                    >
                      {!cloudModels.includes(zhipuHdModelInput) && zhipuHdModelInput && (
                        <option value={zhipuHdModelInput}>{formatCloudModelLabel(zhipuHdModelInput)}（当前配置）</option>
                      )}
                      {cloudModels.map((m) => (
                        <option key={m} value={m}>
                          {formatCloudModelLabel(m)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={zhipuHdModelInput}
                      onChange={(e) => setZhipuHdModelInput(e.target.value)}
                      placeholder="例如 glm-4.6v-flash"
                      className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                    />
                  )}
                </label>
              </div>

              {/* Optional Gemini Secondary Channel */}
              <div className="pt-2 border-t border-[#E4E4E7]">
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => setShowGeminiConfig((v) => !v)}
                    className="font-medium text-[#52525B] hover:text-[#09090B] cursor-pointer flex items-center gap-1.5"
                  >
                    <span>Google Gemini 专属通道（可选，内置免费额度防超锁）</span>
                    <span className="text-[11px] text-[#2563EB]">
                      {showGeminiConfig ? '收起' : '展开填 Key'}
                    </span>
                  </button>
                  {visionEngineInfo?.hasDirectGeminiKey && (
                    <span className="font-mono text-[11px] text-[#16A34A]">
                      已配置 {visionEngineInfo.geminiKeyMasked}
                    </span>
                  )}
                </div>
                {showGeminiConfig && (
                  <div className="mt-2.5 flex flex-col sm:flex-row sm:items-center gap-2 text-xs">
                    <input
                      type="password"
                      value={geminiKeyInput}
                      onChange={(e) => setGeminiKeyInput(e.target.value)}
                      placeholder={
                        visionEngineInfo?.hasDirectGeminiKey
                          ? `已配置 (${visionEngineInfo.geminiKeyMasked})，留空保留原密钥`
                          : '粘贴 Google Gemini API Key (AIza / AQ...)'
                      }
                      className="flex-1 px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                    />
                    <span className="text-[11px] text-[#71717A] shrink-0">
                      达每日安全上限自动切回上方云端 API
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Local Engine Card (5 cols) */}
            <div className="lg:col-span-5 bg-[#FAFAFA] border border-[#E4E4E7] rounded-xl p-4 space-y-3.5 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#09090B]">
                    B. 本地视觉引擎（无需账号 · 离线可用）
                  </span>
                  <div className="flex gap-1">
                    {LOCAL_ENGINE_PRESETS.map((lp) => {
                      const active =
                        localBaseUrlInput.replace(/\/+$/, '') === lp.baseUrl;
                      return (
                        <button
                          key={lp.id}
                          type="button"
                          onClick={() => {
                            setLocalBaseUrlInput(lp.baseUrl);
                            setLocalModelInput(lp.fastModel);
                            setLocalHdModelInput(lp.hdModel);
                            onUpdateLocalDirect({ port: lp.port, model: lp.fastModel });
                          }}
                          className={`px-2 py-0.5 text-[10px] font-medium rounded border cursor-pointer ${
                            active
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : 'bg-white border-[#E4E4E7] text-[#52525B] hover:border-[#2563EB]'
                          }`}
                        >
                          {lp.label.split(' ')[0]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium text-[#52525B]">本机服务地址 (Base URL)</span>
                    <input
                      type="text"
                      value={localBaseUrlInput}
                      onChange={(e) => setLocalBaseUrlInput(e.target.value)}
                      placeholder="http://127.0.0.1:11434/v1"
                      className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-[#52525B]">本机初筛模型</span>
                      <input
                        type="text"
                        list="taillog-local-models"
                        value={localModelInput}
                        onChange={(e) => {
                          setLocalModelInput(e.target.value);
                          onUpdateLocalDirect({ model: e.target.value });
                        }}
                        placeholder="qwen3-vl:8b"
                        className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-[#52525B]">本机复核模型</span>
                      <input
                        type="text"
                        list="taillog-local-models"
                        value={localHdModelInput}
                        onChange={(e) => setLocalHdModelInput(e.target.value)}
                        placeholder="qwen3-vl:8b"
                        className="w-full px-3 py-1.5 font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </label>
                    <datalist id="taillog-local-models">
                      {detectedModels.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </div>
                </div>

                {/* Live Local Connection & Quick Probe */}
                <div className="bg-white border border-[#E4E4E7] rounded-lg p-3 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-medium text-[#09090B]">
                        {serverHealth?.reachable
                          ? `已连通 ${serverHealth.configuredModel}`
                          : directProbe?.reachable
                            ? `已直连 (${directProbe.latencyMs}ms)`
                            : '未检测到本地推理服务'}
                      </div>
                      {(directProbe?.models.length || serverHealth?.availableModels.length) ? (
                        <div className="text-[11px] text-[#71717A] font-mono truncate max-w-[260px]">
                          可用：
                          {(directProbe?.models.length
                            ? directProbe.models
                            : serverHealth?.availableModels || []
                          ).join(', ')}
                        </div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleProbeDirect()}
                      disabled={probingDirect}
                      className="px-2.5 py-1 text-[11px] font-medium text-[#2563EB] bg-blue-50 hover:bg-blue-100 rounded-md flex items-center gap-1 cursor-pointer"
                    >
                      {probingDirect ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      <span>探测本机</span>
                    </button>
                  </div>

                  <label className="flex items-center gap-2 text-[11px] text-[#52525B] cursor-pointer pt-1 border-t border-[#F4F4F5]">
                    <input
                      type="checkbox"
                      checked={localDirect.enabled}
                      onChange={(e) => onUpdateLocalDirect({ enabled: e.target.checked })}
                      className="w-3.5 h-3.5 accent-[#2563EB] rounded"
                    />
                    <span>允许浏览器直连本机端口 {localDirect.port}（纯本地加速）</span>
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 bg-white border border-[#E4E4E7] rounded-md px-3 py-1.5 text-[11px] font-mono">
                <span className="truncate text-[#52525B]">ollama pull qwen3-vl:8b</span>
                <button
                  type="button"
                  onClick={() => void copyCommand('ollama pull qwen3-vl:8b', '拉取模型命令')}
                  className="text-[#71717A] hover:text-[#2563EB] shrink-0 cursor-pointer flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Step 3: Per-stage Routing + Primary Save Button */}
        <div className="pt-3 border-t border-[#F4F4F5] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-[#09090B]">
                第三步 · 分环节精细指定（下拉切换即保存）
              </h2>
              <p className="text-[11px] text-[#71717A] mt-0.5">
                一般无需调整；如需“本机/智谱初筛 + Gemini 高清复核”，可直接按环节分开选。
              </p>
            </div>
            <button
              type="button"
              disabled={savingApiConfig}
              onClick={() => void handleSaveApiConfig()}
              className="px-5 py-2 text-xs font-medium text-white bg-[#09090B] hover:bg-[#27272A] disabled:opacity-60 rounded-lg transition-colors cursor-pointer shrink-0"
            >
              {savingApiConfig ? '保存与检测中...' : '保存全部配置并自检'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[#27272A]">1. 初筛识别环节</span>
              <select
                value={stagePrimaryProvider}
                disabled={savingApiConfig}
                onChange={(e) => {
                  const val = e.target.value as StageApiProvider;
                  setStagePrimaryProvider(val);
                  void handleSaveApiConfig({ primary: val });
                }}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] focus:outline-none focus:border-[#2563EB] cursor-pointer"
              >
                <option value="zhipu">{activeCloudLabel} ({visionEngineInfo?.cloudVlmModel || zhipuModelInput})</option>
                <option value="local">本机视觉引擎 ({visionEngineInfo?.localVlmModel || localModelInput})</option>
                <option value="gemini">Google Gemini ({visionEngineInfo?.fastModel || 'Flash Lite'})</option>
                <option value="auto-gemini-first">自动：Gemini 优先 → 超额切云端 → 本机</option>
              </select>
            </label>

            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[#27272A]">2. 局部裁剪特写 OCR</span>
              <select
                value={stageCropProvider}
                disabled={savingApiConfig}
                onChange={(e) => {
                  const val = e.target.value as StageApiProvider;
                  setStageCropProvider(val);
                  void handleSaveApiConfig({ crop: val });
                }}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] focus:outline-none focus:border-[#2563EB] cursor-pointer"
              >
                <option value="zhipu">{activeCloudLabel} ({visionEngineInfo?.cloudVlmModel || zhipuModelInput})</option>
                <option value="local">本机视觉引擎 ({visionEngineInfo?.localVlmModel || localModelInput})</option>
                <option value="gemini">Google Gemini ({visionEngineInfo?.fastModel || 'Flash Lite'})</option>
                <option value="auto-gemini-first">自动：Gemini 优先 → 超额切云端</option>
              </select>
            </label>

            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[#27272A]">3. 高清 / 小注册号 / 规则复核</span>
              <select
                value={stageHdProvider}
                disabled={savingApiConfig}
                onChange={(e) => {
                  const val = e.target.value as StageApiProvider;
                  setStageHdProvider(val);
                  void handleSaveApiConfig({ hd: val });
                }}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] focus:outline-none focus:border-[#2563EB] cursor-pointer"
              >
                <option value="zhipu">{activeCloudLabel}高清 ({visionEngineInfo?.cloudVlmHdModel || zhipuHdModelInput})</option>
                <option value="local">本机高清模型 ({visionEngineInfo?.localVlmHdModel || localHdModelInput})</option>
                <option value="gemini">Google Gemini 高清 ({visionEngineInfo?.accurateModel || 'gemini-4-hydrogen'})</option>
                <option value="auto-gemini-first">自动：Gemini 高清优先 → 超额切云端 → 本机</option>
              </select>
            </label>
          </div>
        </div>

        {/* Direct-Import Photo Root Binder */}
        <div className="pt-3 border-t border-[#F4F4F5] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-semibold text-[#09090B] flex items-center gap-1.5">
              <FolderOpen className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>直接导入原片路径自动关联（已绑定 {localRoots.length} 个根目录）</span>
            </div>
            <p className="text-[11px] text-[#71717A]">
              直接拖拽/选文件夹导入的图片点击路径时会自动检索各盘符并匹配字节大小；如原片在深层子目录，可在此绑定一次根目录。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="text"
              value={newRootInput}
              onChange={(e) => setNewRootInput(e.target.value)}
              placeholder="粘贴源照片根目录（例如 D:\航拍原片）"
              className="w-60 px-3 py-1.5 text-xs font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
            />
            <button
              type="button"
              disabled={savingRoot || !newRootInput.trim()}
              onClick={() => void handleAddLocalRoot()}
              className="px-3 py-1.5 text-xs font-medium text-[#09090B] bg-[#FAFAFA] border border-[#E4E4E7] hover:bg-[#F4F4F5] disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
            >
              {savingRoot ? '绑定中...' : '绑定源目录'}
            </button>
          </div>
        </div>
      </section>

      {/* Section 2: Global Civil Aircraft Local Database */}
      <section className="bg-white border border-[#E4E4E7] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#F4F4F5] pb-4">
          <div>
            <h2 className="font-display text-base font-semibold text-[#09090B] flex items-center gap-2">
              <Database className="w-4 h-4 text-[#2563EB]" />
              <span>全球民航本地机队库与历史涂装线（63 万+ · 查号 &lt; 1ms）</span>
            </h2>
            <p className="mt-1 text-xs text-[#71717A]">
              融合 tar1090-db 与 ADSBexchange 详表，支持按机龄/涂装区间校准、1~2 位 OCR 纠错与冲突仲裁，未命中时自动联动 P网 + ADSBdb + HexDB。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleSyncGlobalFleet()}
              disabled={syncingFleet}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
            >
              {syncingFleet ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>
                {syncingFleet
                  ? '正在同步全球双库 (~24MB)...'
                  : fleetStatus?.tar1090Loaded && fleetStatus?.richDbLoaded
                    ? '更新全球机队与机龄库'
                    : '一键同步全球机队与机龄库'}
              </span>
            </button>

            <input
              ref={csvImportRef}
              type="file"
              accept=".csv,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleImportFleetCsv(file);
                  e.target.value = '';
                }
              }}
              className="hidden"
            />
            <button
              type="button"
              disabled={importingCsv}
              onClick={() => csvImportRef.current?.click()}
              className="px-3 py-2 text-xs font-medium text-[#09090B] bg-[#FAFAFA] border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{importingCsv ? '导入中...' : '导入 OpenSky / 自定义 CSV'}</span>
            </button>
          </div>
        </div>

        {/* Fleet DB Stats Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg p-3.5">
            <p className="text-xs text-[#71717A]">当前本地已索引飞机数</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-[#09090B] tabular-nums">
              {fleetStatus ? fleetStatus.loadedCount.toLocaleString() : '—'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#71717A]">
              {fleetStatus?.tar1090Loaded && fleetStatus?.richDbLoaded
                ? '已载入 tar1090 + ADSBexchange 双库'
                : fleetStatus?.tar1090Loaded
                  ? '已载入 tar1090，点击同步补全机龄库'
                  : '当前仅内置种子，点击上方一键同步'}
            </p>
          </div>

          <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg p-3.5">
            <p className="text-xs text-[#71717A]">含出厂年份 / 机龄档案</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-[#09090B] tabular-nums">
              {fleetStatus ? (fleetStatus.richDbWithYearCount || 0).toLocaleString() : '0'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#71717A]">归档时自动换算拍摄时与当前机龄</p>
          </div>

          <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg p-3.5">
            <p className="text-xs text-[#71717A]">双库本地磁盘体积</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-[#09090B] tabular-nums">
              {fleetStatus && fleetStatus.diskSizeBytes > 0
                ? `${(fleetStatus.diskSizeBytes / 1024 / 1024).toFixed(1)} MB`
                : '0 MB'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#71717A]">gzip 压缩缓存，低占用免维护</p>
          </div>

          <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg p-3.5">
            <p className="text-xs text-[#71717A]">联网三源复核与增量缓存</p>
            <p className="mt-1 font-mono text-sm font-semibold text-[#09090B]">
              P网 · ADSBdb · HexDB
            </p>
            <p className="mt-1.5 text-[11px] text-[#16A34A] font-medium font-mono tabular-nums">
              已沉淀{' '}
              {fleetStatus
                ? (fleetStatus.onlineCachedCount + fleetStatus.customCount).toLocaleString()
                : '0'}{' '}
              条增量详档
            </p>
          </div>
        </div>

        {/* Daily Automatic Sync Schedule Strip */}
        <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#52525B]">
            <label className="inline-flex items-center gap-2 font-medium text-[#09090B] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={fleetStatus?.autoDailyUpdateEnabled !== false}
                disabled={togglingAutoSync}
                onChange={(e) => void handleToggleDailyAutoSync(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#2563EB] rounded"
              />
              <span>每日自动更新全球机队库（每 24 小时）</span>
            </label>
            <span className="text-[#D4D4D8] hidden sm:inline">·</span>
            <span className="font-mono tabular-nums text-[11px]">
              {fleetStatus?.syncing
                ? '正在后台自动同步双库...'
                : fleetStatus?.syncedAt
                  ? `上次同步：${new Date(fleetStatus.syncedAt).toLocaleString('zh-CN', { hour12: false })}`
                  : '等待首次同步'}
            </span>
          </div>
          <span className="text-[11px] text-[#71717A] shrink-0">
            启动及满 24h 自动静默刷新，断网保留缓存
          </span>
        </div>

        {/* Local Historical Livery Timeline Strip */}
        <div className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-[#09090B]">
                官方历史涂装按日时间线库
              </span>
              <span className="font-mono text-[#52525B] tabular-nums">
                当前 {liveryStatus ? liveryStatus.totalEntries.toLocaleString() : '—'} 条时间线
                {liveryStatus && liveryStatus.userVerifiedCount > 0
                  ? ` · 人工沉淀 ${liveryStatus.userVerifiedCount} 条`
                  : ''}
              </span>
            </div>
            <p className="text-[11px] text-[#71717A] leading-relaxed">
              仅在命中本地官方涂装库时显示“彩绘/官方涂装”字段，绝不显示 AI 猜测形容词；手动核验后会自动沉淀至此库。
            </p>
          </div>
          <div className="shrink-0">
            <input
              ref={liveryCsvImportRef}
              type="file"
              accept=".csv,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleImportLiveryCsv(file);
                  e.target.value = '';
                }
              }}
              className="hidden"
            />
            <button
              type="button"
              disabled={importingLiveryCsv}
              onClick={() => liveryCsvImportRef.current?.click()}
              className="px-3 py-1.5 text-xs font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] disabled:opacity-60 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{importingLiveryCsv ? '导入中...' : '导入历史涂装 CSV'}</span>
            </button>
          </div>
        </div>

        {/* Instant Fleet Lookup Sandbox */}
        <form
          onSubmit={handleTestFleetVerify}
          className="bg-[#FAFAFA] border border-[#E4E4E7] rounded-lg p-3.5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#09090B]">
              即时测试「本地双库 + 三源核验 / 冲突仲裁」
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { label: '1001 → 10+01', reg: '1001', hint: 'Airbus A310', date: '' },
                { label: 'B-2006 补全', reg: 'B-2006', hint: 'Boeing 777', date: '' },
                { label: 'B-2OO6 纠错', reg: 'B-2OO6', hint: 'Boeing 777', date: '' },
                { label: 'B-LXA 拦截', reg: 'B-LXA', hint: 'Airbus A321', date: '' },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={testingFleet}
                  onClick={() => {
                    setTestRegInput(preset.reg);
                    setTestVisualHint(preset.hint);
                    setTestCapturedDate(preset.date);
                    void runFleetVerifyTest(preset.reg, preset.hint, preset.date);
                  }}
                  className="px-2 py-0.5 text-[11px] font-medium text-[#52525B] bg-white border border-[#E4E4E7] hover:border-[#2563EB] hover:text-[#2563EB] rounded transition-colors cursor-pointer disabled:opacity-50"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={testRegInput}
              onChange={(e) => setTestRegInput(e.target.value)}
              placeholder="注册号（如 B-2006 / 1001）"
              className="sm:w-44 px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
            />
            <input
              type="text"
              value={testCapturedDate}
              onChange={(e) => setTestCapturedDate(e.target.value)}
              placeholder="拍摄日（可选，如 2023-06-15）"
              className="sm:w-48 px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
            />
            <input
              type="text"
              value={testVisualHint}
              onChange={(e) => setTestVisualHint(e.target.value)}
              placeholder="视觉机型线索（可选，如 Boeing 777）"
              className="flex-1 px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-lg focus:outline-none focus:border-[#2563EB]"
            />
            <button
              type="submit"
              disabled={testingFleet}
              className="px-4 py-1.5 text-xs font-medium text-white bg-[#09090B] hover:bg-[#27272A] disabled:opacity-60 rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              {testingFleet ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Search className="w-3.5 h-3.5" />
              )}
              <span>测试机队核验</span>
            </button>
          </div>

          {testFleetResult && (
            <div
              className={`rounded-lg px-3.5 py-2.5 text-xs flex flex-wrap items-start justify-between gap-3 border ${
                testFleetResult.conflictDetected && !testFleetResult.found
                  ? 'bg-red-50 border-red-200'
                  : 'bg-white border-[#E4E4E7]'
              }`}
            >
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-semibold text-sm text-[#09090B]">
                    {testFleetResult.registration}
                  </span>
                  {testFleetResult.conflictDetected && !testFleetResult.found && (
                    <span className="inline-flex items-center gap-1 text-[#DC2626] font-semibold">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {testFleetResult.conflictType === 'historical-reuse'
                          ? '历史注册号重用冲突 · 已拦截（保留视觉机型）'
                          : '视觉机型冲突 · 已拦截（保留视觉机型）'}
                      </span>
                    </span>
                  )}
                  {testFleetResult.correctedFrom && (
                    <span className="text-[#2563EB] font-mono">
                      (原 {testFleetResult.correctedFrom} → 自动纠错)
                    </span>
                  )}
                  {(!testFleetResult.conflictDetected || testFleetResult.found) && (
                    <span className="text-[#52525B] font-medium">
                      {testFleetResult.aircraftModel || '未查到具体机型'}
                      {testFleetResult.icaoTypeCode ? ` (${testFleetResult.icaoTypeCode})` : ''}
                    </span>
                  )}
                  {testFleetResult.airline && (
                    <span className="text-[#09090B]">
                      · {testFleetResult.airline}
                      {testFleetResult.operatorIcao ? ` (${testFleetResult.operatorIcao})` : ''}
                    </span>
                  )}
                  {testFleetResult.livery && (
                    <span className="text-[#2563EB] font-medium">
                      · 官方涂装：{testFleetResult.livery}
                      {testFleetResult.liveryPeriod ? ` (${testFleetResult.liveryPeriod})` : ''}
                    </span>
                  )}
                </div>
                {testFleetResult.conflictDetected && testFleetResult.conflictDetail && (
                  <p className="text-[#DC2626] leading-relaxed">
                    {testFleetResult.conflictDetail}
                  </p>
                )}
                {(testFleetResult.aircraftAgeText ||
                  testFleetResult.builtDate ||
                  testFleetResult.msn ||
                  testFleetResult.engines ||
                  testFleetResult.icaoHex) && (
                  <p className="text-[11px] text-[#52525B] font-mono tabular-nums">
                    {[
                      testFleetResult.aircraftAgeText
                        ? `机龄 ${testFleetResult.aircraftAgeText}`
                        : '',
                      testFleetResult.builtDate ? `出厂 ${testFleetResult.builtDate}` : '',
                      testFleetResult.msn ? `MSN ${testFleetResult.msn}` : '',
                      testFleetResult.engines || '',
                      testFleetResult.icaoHex ? `Hex ${testFleetResult.icaoHex}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                <p className="text-[11px] text-[#71717A]">
                  轨迹：{testFleetResult.resolutionTrace} · 耗时{' '}
                  <span className="font-mono tabular-nums">{testFleetResult.elapsedMs}ms</span>
                  {testFleetResult.sources.length > 0 &&
                    ` · 数据源：${testFleetResult.sources.join(' + ')}`}
                </p>
              </div>
              {testFleetResult.planespottersLink && (
                <a
                  href={testFleetResult.planespottersLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#2563EB] hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <span>P 网实拍页</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}
        </form>
      </section>
    </div>
  );
}
