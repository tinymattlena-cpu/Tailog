import { useEffect, useRef } from 'react';
import {
  CheckCircle2,
  Cloud,
  Database,
  FolderOpen,
  HardDrive,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { EnvCheckStatus, VisionEngineConfig } from '../types/aviation';
import { supportsNativeDirectoryPicker } from '../lib/folderAccess';

interface WelcomeSetupModalProps {
  open: boolean;
  envCheck: EnvCheckStatus | null;
  checkingEnv: boolean;
  syncingFleetDb: boolean;
  visionEngineInfo: VisionEngineConfig | null;
  user: User | null;
  signingIn: boolean;
  isFirebaseConfigured: boolean;
  onSignIn: () => void;
  onQuickSyncFleetDb: () => Promise<void>;
  onAcceptAndSelectFolder: () => void;
  onDismiss: () => void;
}

export function WelcomeSetupModal({
  open,
  envCheck,
  checkingEnv,
  syncingFleetDb,
  visionEngineInfo,
  user,
  signingIn,
  isFirebaseConfigured,
  onSignIn,
  onQuickSyncFleetDb,
  onAcceptAndSelectFolder,
  onDismiss,
}: WelcomeSetupModalProps) {
  const autoSyncedRef = useRef(false);
  const nativePickerSupported = supportsNativeDirectoryPicker();

  // Automatically download/sync the global 635k fleet & age DB if missing when the modal opens
  useEffect(() => {
    if (!open || autoSyncedRef.current || syncingFleetDb || checkingEnv || !envCheck) return;
    if (!envCheck.fleetDbReady || !envCheck.richFleetDbReady) {
      autoSyncedRef.current = true;
      void onQuickSyncFleetDb();
    }
  }, [open, envCheck, checkingEnv, syncingFleetDb, onQuickSyncFleetDb]);

  if (!open) return null;

  const visionReady = Boolean(
    envCheck?.hasGeminiKey ||
      visionEngineInfo?.hasGeminiKey ||
      envCheck?.ollamaReachable ||
      visionEngineInfo?.localVlmConfigured
  );
  const fleetReady = Boolean(envCheck?.fleetDbReady && envCheck?.richFleetDbReady);
  const fleetPartial = Boolean(envCheck?.fleetDbReady || envCheck?.richFleetDbReady);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Tailog 启动环境检测与文件夹授权"
    >
      <div className="bg-white border border-[#E4E4E7] rounded-2xl w-full max-w-[580px] overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-[#F4F4F5] flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-semibold text-[#09090B] tracking-tight [text-wrap:balance]">
              欢迎使用 Tailog · 快速环境自检与目录授权
            </h2>
            <p className="mt-1.5 text-xs text-[#52525B] leading-relaxed">
              网页版已内置高精度视觉识别与全球机队库，无需安装或配置本机 Ollama；同意只读权限后即可直接浏览电脑文件夹并一键识别。
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="关闭引导"
            className="p-1.5 rounded-lg text-[#71717A] hover:text-[#09090B] hover:bg-[#F4F4F5] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-5">
          {/* Step 1: Automatic Environment Check & Auto-Download */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#09090B]">
                1. 自动组件检测与数据准备
              </h3>
              {(checkingEnv || syncingFleetDb) && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[#2563EB]">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>{syncingFleetDb ? '正在自动下载全球机队库...' : '检测中...'}</span>
                </span>
              )}
            </div>

            <div className="divide-y divide-[#F4F4F5] border border-[#E4E4E7] rounded-xl bg-[#FAFAFA] px-4">
              {/* Check 1: Vision Engine */}
              <div className="py-3 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Sparkles className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#09090B]">
                      极速 AI 视觉引擎（零本机配置 · 8 路并发）
                    </p>
                    <p className="text-[11px] text-[#71717A] mt-0.5">
                      默认单轮极速高精度识别，远距或逆光难片支持单张按需「高清复核」。
                    </p>
                  </div>
                </div>
                <span
                  className={`text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                    visionReady ? 'text-[#16A34A]' : 'text-[#D97706]'
                  }`}
                >
                  {visionReady ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>已就绪</span>
                    </>
                  ) : checkingEnv ? (
                    <span>检测中</span>
                  ) : (
                    <span>待配置</span>
                  )}
                </span>
              </div>

              {/* Check 2: Global Fleet & Age DB */}
              <div className="py-3 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Database className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#09090B]">
                      全球 63 万+ 民航机队与机龄库（每日自动更新）
                    </p>
                    <p className="text-[11px] text-[#71717A] mt-0.5 font-mono tabular-nums">
                      {fleetReady && envCheck
                        ? `已载入 ${envCheck.fleetDbLoadedCount.toLocaleString()} 架档案 · ${envCheck.fleetDbDiskMb} MB`
                        : syncingFleetDb
                          ? '正在自动拉取 tar1090 与 ADSBexchange 双库 (~24 MB)...'
                          : fleetPartial
                            ? '正在自动补齐机龄详库...'
                            : '未检测到缓存，正在自动下载...'}
                    </p>
                  </div>
                </div>
                <div className="shrink-0 flex items-center">
                  {syncingFleetDb ? (
                    <span className="text-xs font-medium text-[#2563EB] inline-flex items-center gap-1 whitespace-nowrap">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>自动下载中</span>
                    </span>
                  ) : fleetReady ? (
                    <span className="text-xs font-medium text-[#16A34A] inline-flex items-center gap-1 whitespace-nowrap">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>已就绪</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onQuickSyncFleetDb()}
                      className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      立即同步
                    </button>
                  )}
                </div>
              </div>

              {/* Check 3: Local Folder Access */}
              <div className="py-3 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <FolderOpen className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#09090B]">
                      本地文件夹直览与只读权限
                    </p>
                    <p className="text-[11px] text-[#71717A] mt-0.5">
                      {nativePickerSupported
                        ? '支持原生目录句柄，可按左侧目录树流式预览 RAW/JPG 并记住上次文件夹。'
                        : '当前浏览器将使用兼容目录树模式，同样支持先浏览子目录再一键识别。'}
                    </p>
                  </div>
                </div>
                <span className="text-xs font-medium text-[#16A34A] inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{nativePickerSupported ? '原生支持' : '兼容就绪'}</span>
                </span>
              </div>
            </div>
          </section>

          {/* Step 2: Account & Storage Mode */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-semibold text-[#09090B]">
              2. 档案保存方式（可选登录）
            </h3>
            <div className="border border-[#E4E4E7] rounded-xl p-3.5 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {user ? (
                <div className="flex items-center gap-2.5 min-w-0">
                  <Cloud className="w-4 h-4 text-[#16A34A] shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#09090B] truncate">
                      已登录 Google 账号：{user.email || user.displayName}
                    </p>
                    <p className="text-[11px] text-[#71717A]">
                      识别归档将自动同步至个人云端图库，多设备随时查看。
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-start gap-2.5 min-w-0">
                    <HardDrive className="w-4 h-4 text-[#52525B] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[#09090B]">
                        免登录自动保存在本地浏览器
                      </p>
                      <p className="text-[11px] text-[#71717A] mt-0.5">
                        无需账号即可直接识别并持久保存在本机；如需跨设备云端同步可登录 Google。
                      </p>
                    </div>
                  </div>
                  {isFirebaseConfigured && (
                    <button
                      type="button"
                      disabled={signingIn}
                      onClick={onSignIn}
                      className="px-3 py-1.5 text-xs font-medium text-[#09090B] bg-[#FAFAFA] hover:bg-[#F4F4F5] border border-[#E4E4E7] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {signingIn ? '登录中...' : 'Google 登录'}
                    </button>
                  )}
                </>
              )}
            </div>
          </section>

          {/* Privacy Assurance */}
          <div className="flex items-start gap-2 text-[11px] text-[#52525B]">
            <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              权限说明：选择文件夹仅授予网页<strong>只读访问权</strong>，绝不会删除、覆盖或改写您的硬盘原片；识别时仅在本地提取小尺寸预览图用于读号。
            </p>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-[#FAFAFA] border-t border-[#E4E4E7] flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={onDismiss}
            className="px-3.5 py-2 text-xs font-medium text-[#52525B] hover:text-[#09090B] transition-colors cursor-pointer whitespace-nowrap"
          >
            稍后再选，先进入界面
          </button>
          <button
            type="button"
            onClick={onAcceptAndSelectFolder}
            className="px-5 py-2.5 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <FolderOpen className="w-4 h-4" />
            <span>同意权限并选择照片文件夹</span>
          </button>
        </div>
      </div>
    </div>
  );
}
