import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Eye,
  Folder,
  FolderOpen,
  HardDrive,
  Loader2,
  Minus,
  Play,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import {
  collectAllEntriesInNode,
  extractFullFolderPreviewUrl,
  requestFolderThumbnail,
  supportsNativeDirectoryPicker,
  type FolderPhotoEntry,
  type FolderTreeNode,
  type OpenedFolderSession,
} from '../lib/folderAccess';
import type { SavedFolderHandleRecord } from '../lib/localStore';

interface FolderBrowserPanelProps {
  session: OpenedFolderSession | null;
  scanningFolder: boolean;
  scannedCount: number;
  recentFolder: SavedFolderHandleRecord | null;
  archivedRelativePaths: Set<string>;
  onOpenFolderPicker: () => void;
  onRestoreRecentFolder: () => void;
  onRefreshFolder: () => void;
  onCloseFolder: () => void;
  onRecognizeEntries: (entries: FolderPhotoEntry[], label: string) => void;
  onDropFolderData?: (dataTransfer: DataTransfer) => void;
}

const GRID_PAGE_SIZE = 36;

function formatBytesShort(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function collectSubtreeFolderPaths(node: FolderTreeNode): string[] {
  const paths: string[] = [node.path];
  for (const child of node.children) {
    paths.push(...collectSubtreeFolderPaths(child));
  }
  return paths;
}

function getFolderCheckState(
  node: FolderTreeNode,
  checkedFolderPaths: Set<string>
): 'checked' | 'indeterminate' | 'unchecked' {
  const subtreePaths = collectSubtreeFolderPaths(node);
  let checkedCount = 0;
  for (const p of subtreePaths) {
    if (checkedFolderPaths.has(p)) checkedCount++;
  }
  if (checkedCount === 0) return 'unchecked';
  if (checkedCount === subtreePaths.length) return 'checked';
  return 'indeterminate';
}

function collectEntriesFromCheckedFolders(
  root: FolderTreeNode,
  checkedFolderPaths: Set<string>
): FolderPhotoEntry[] {
  if (checkedFolderPaths.size === 0) return [];
  const results: FolderPhotoEntry[] = [];
  const seen = new Set<string>();
  const walk = (node: FolderTreeNode) => {
    if (checkedFolderPaths.has(node.path)) {
      for (const file of node.files) {
        if (!seen.has(file.id)) {
          seen.add(file.id);
          results.push(file);
        }
      }
    }
    for (const child of node.children) {
      walk(child);
    }
  };
  walk(root);
  return results;
}

function FolderTreeItem({
  node,
  depth,
  activePath,
  expandedPaths,
  checkedFolderPaths,
  onToggleExpand,
  onSelectPath,
  onToggleCheckFolder,
}: {
  node: FolderTreeNode;
  depth: number;
  activePath: string;
  expandedPaths: Set<string>;
  checkedFolderPaths: Set<string>;
  onToggleExpand: (path: string) => void;
  onSelectPath: (path: string) => void;
  onToggleCheckFolder: (node: FolderTreeNode) => void;
}) {
  const isSelected = activePath === node.path;
  const hasChildren = node.children.length > 0;
  const isExpanded = expandedPaths.has(node.path);
  const checkState = getFolderCheckState(node, checkedFolderPaths);

  return (
    <div>
      <div
        className={`flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer select-none ${
          checkState === 'checked'
            ? 'bg-[#EFF6FF] text-[#1D4ED8] font-medium'
            : isSelected && checkedFolderPaths.size === 0
              ? 'bg-[#EFF6FF] text-[#2563EB] font-medium'
              : 'text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]'
        }`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => onSelectPath(node.path)}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={isExpanded ? '折叠子目录' : '展开子目录'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(node.path);
            }}
            className="p-0.5 text-[#71717A] hover:text-[#09090B] shrink-0 cursor-pointer"
          >
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}

        <button
          type="button"
          role="checkbox"
          aria-checked={checkState === 'checked' ? true : checkState === 'indeterminate' ? 'mixed' : false}
          aria-label={`勾选子文件夹 ${node.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheckFolder(node);
          }}
          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
            checkState === 'checked' || checkState === 'indeterminate'
              ? 'bg-[#2563EB] border-[#2563EB] text-white'
              : 'bg-white border-[#D4D4D8] hover:border-[#2563EB] text-transparent'
          }`}
        >
          {checkState === 'checked' ? (
            <Check className="w-3 h-3 stroke-[2.5]" />
          ) : checkState === 'indeterminate' ? (
            <Minus className="w-3 h-3 stroke-[2.5]" />
          ) : null}
        </button>

        {isSelected || checkState === 'checked' ? (
          <FolderOpen className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
        ) : (
          <Folder className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
        )}

        <span className="truncate flex-1" title={node.name}>
          {node.name}
        </span>

        <span className="font-mono text-[11px] tabular-nums text-[#71717A] shrink-0">
          {node.totalFileCount}
        </span>
      </div>

      {hasChildren && isExpanded && (
        <div className="mt-0.5 space-y-0.5">
          {node.children.map((child) => (
            <FolderTreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              activePath={activePath}
              expandedPaths={expandedPaths}
              checkedFolderPaths={checkedFolderPaths}
              onToggleExpand={onToggleExpand}
              onSelectPath={onSelectPath}
              onToggleCheckFolder={onToggleCheckFolder}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function LazyFolderPhotoCard({
  entry,
  selected,
  alreadyArchived,
  onToggleSelect,
  onPreview,
}: {
  entry: FolderPhotoEntry;
  selected: boolean;
  alreadyArchived: boolean;
  onToggleSelect: (id: string) => void;
  onPreview: (entry: FolderPhotoEntry, thumbUrl: string) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [sizeBytes, setSizeBytes] = useState<number | undefined>(entry.sizeBytes);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((item) => item.isIntersecting);
        setInView(visible);
      },
      { rootMargin: '160px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || previewUrl) return;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);

    void requestFolderThumbnail(entry, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setPreviewUrl(res.previewUrl);
        if (res.sizeBytes) setSizeBytes(res.sizeBytes);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [inView, entry, previewUrl]);

  return (
    <div
      ref={cardRef}
      onClick={() => onToggleSelect(entry.id)}
      className={`group rounded-xl border bg-white overflow-hidden transition-colors cursor-pointer ${
        selected
          ? 'border-[#2563EB] ring-1 ring-[#2563EB]/25'
          : 'border-[#E4E4E7] hover:border-[#A1A1AA]'
      }`}
    >
      <div className="relative aspect-[4/3] bg-[#F4F4F5] overflow-hidden">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={entry.name}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => setImgLoaded(true)}
            onError={() => {
              setPreviewUrl(null);
              setImgLoaded(false);
            }}
            className={`w-full h-full object-cover transition-opacity duration-150 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-[#71717A] px-2 text-center">
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#A1A1AA]" />
            ) : failed ? (
              <span className="text-[11px] font-mono text-[#71717A]">{entry.format}</span>
            ) : (
              <span className="text-[11px] font-mono text-[#A1A1AA]">{entry.format}</span>
            )}
          </div>
        )}

        {/* Top-left selection checkbox */}
        <button
          type="button"
          aria-label={selected ? '取消选中' : '选中照片'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(entry.id);
          }}
          className={`absolute top-2 left-2 w-6 h-6 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
            selected
              ? 'bg-[#2563EB] text-white'
              : 'bg-black/45 text-white opacity-85 group-hover:opacity-100'
          }`}
        >
          {selected ? (
            <Check className="w-3.5 h-3.5" />
          ) : (
            <span className="w-3 h-3 rounded-xs border border-white/80" />
          )}
        </button>

        {/* Top-right preview lightbox trigger */}
        {previewUrl && (
          <button
            type="button"
            title="查看大图预览"
            aria-label="查看大图预览"
            onClick={(e) => {
              e.stopPropagation();
              onPreview(entry, previewUrl);
            }}
            className="absolute top-2 right-2 w-6 h-6 rounded-md bg-black/45 hover:bg-black/70 text-white opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="px-2.5 py-2 space-y-0.5">
        <p className="text-xs font-mono text-[#09090B] truncate" title={entry.relativePath}>
          {entry.name}
        </p>
        <div className="flex items-center justify-between gap-1 text-[11px] text-[#71717A]">
          <span className="font-mono tabular-nums truncate">
            {entry.format}
            {sizeBytes ? ` · ${formatBytesShort(sizeBytes)}` : ''}
          </span>
          {alreadyArchived && (
            <span className="text-[#16A34A] font-medium shrink-0">已归档</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function FolderBrowserPanel({
  session,
  scanningFolder,
  scannedCount,
  recentFolder,
  archivedRelativePaths,
  onOpenFolderPicker,
  onRestoreRecentFolder,
  onRefreshFolder,
  onCloseFolder,
  onRecognizeEntries,
  onDropFolderData,
}: FolderBrowserPanelProps) {
  const [activePath, setActivePath] = useState<string>('');
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set(['']));
  const [checkedFolderPaths, setCheckedFolderPaths] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(GRID_PAGE_SIZE);
  const [isDragHover, setIsDragHover] = useState(false);
  const [previewModal, setPreviewModal] = useState<{
    entry: FolderPhotoEntry;
    thumbUrl: string;
    hdUrl: string | null;
    loadingHd: boolean;
  } | null>(null);

  // Reset active folder cleanly whenever a new directory session is opened
  useEffect(() => {
    if (!session) {
      setActivePath('');
      setCheckedFolderPaths(new Set());
      setSelectedIds(new Set());
      setPreviewModal(null);
      return;
    }
    const initialExpanded = new Set<string>(['']);
    session.tree.children.slice(0, 6).forEach((c) => initialExpanded.add(c.path));
    setExpandedPaths(initialExpanded);

    if (session.tree.files.length === 0 && session.tree.children.length > 0) {
      setActivePath(session.tree.children[0].path);
    } else {
      setActivePath('');
    }
    setCheckedFolderPaths(new Set());
    setSelectedIds(new Set());
    setVisibleCount(GRID_PAGE_SIZE);
    setPreviewModal(null);
  }, [session]);

  // On-demand high-resolution lightbox loader with strict ObjectURL cleanup
  const activePreviewEntry = previewModal?.entry ?? null;
  useEffect(() => {
    if (!activePreviewEntry) return;
    let cancelled = false;
    let allocatedObjectUrl: string | null = null;

    void extractFullFolderPreviewUrl(activePreviewEntry)
      .then((res) => {
        if (cancelled) {
          if (res.isObjectUrl) URL.revokeObjectURL(res.url);
          return;
        }
        if (res.isObjectUrl) allocatedObjectUrl = res.url;
        setPreviewModal((prev) =>
          prev && prev.entry.id === activePreviewEntry.id
            ? { ...prev, hdUrl: res.url, loadingHd: false }
            : prev
        );
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewModal((prev) =>
            prev && prev.entry.id === activePreviewEntry.id
              ? { ...prev, loadingHd: false }
              : prev
          );
        }
      });

    return () => {
      cancelled = true;
      if (allocatedObjectUrl) {
        URL.revokeObjectURL(allocatedObjectUrl);
      }
    };
  }, [activePreviewEntry]);

  // ESC closes preview modal cleanly
  useEffect(() => {
    if (!previewModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewModal]);

  const activeNode = useMemo(() => {
    if (!session) return null;
    return session.folderMap.get(activePath) || session.tree;
  }, [session, activePath]);

  const activeDirectFiles = useMemo(() => activeNode?.files || [], [activeNode]);
  const activeSubtreeFiles = useMemo(
    () => (activeNode ? collectAllEntriesInNode(activeNode) : []),
    [activeNode]
  );

  const hasCheckedFolders = checkedFolderPaths.size > 0;

  const checkedFolderEntries = useMemo(
    () => (session ? collectEntriesFromCheckedFolders(session.tree, checkedFolderPaths) : []),
    [session, checkedFolderPaths]
  );

  const checkedFolderSummary = useMemo(() => {
    if (!session || checkedFolderPaths.size === 0) return { count: 0, names: [] as string[] };
    const names: string[] = [];
    for (const p of checkedFolderPaths) {
      const node = session.folderMap.get(p);
      if (node && (node.files.length > 0 || node.children.length === 0)) {
        names.push(node.path || session.rootName);
      }
    }
    return {
      count: names.length || checkedFolderPaths.size,
      names,
    };
  }, [session, checkedFolderPaths]);

  const displayedFiles = useMemo(() => {
    if (hasCheckedFolders) return checkedFolderEntries;
    return activeDirectFiles.length > 0 ? activeDirectFiles : activeSubtreeFiles;
  }, [hasCheckedFolders, checkedFolderEntries, activeDirectFiles, activeSubtreeFiles]);

  const visibleFiles = useMemo(
    () => displayedFiles.slice(0, visibleCount),
    [displayedFiles, visibleCount]
  );

  const allEntriesInRoot = useMemo(
    () => (session ? collectAllEntriesInNode(session.tree) : []),
    [session]
  );

  const selectedEntries = useMemo(() => {
    if (selectedIds.size === 0) return [];
    return allEntriesInRoot.filter((e) => selectedIds.has(e.id));
  }, [allEntriesInRoot, selectedIds]);

  const toggleExpand = (path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleSelectPath = (path: string) => {
    setActivePath(path);
    setVisibleCount(GRID_PAGE_SIZE);
  };

  const handleToggleCheckFolder = (node: FolderTreeNode) => {
    setCheckedFolderPaths((prev) => {
      const next = new Set(prev);
      const subtreePaths = collectSubtreeFolderPaths(node);
      const allChecked = subtreePaths.every((p) => next.has(p));
      if (allChecked) {
        for (const p of subtreePaths) next.delete(p);
      } else {
        for (const p of subtreePaths) next.add(p);
      }
      return next;
    });
    setVisibleCount(GRID_PAGE_SIZE);
  };

  const handleToggleCheckAllFolders = () => {
    if (!session) return;
    const allPaths = collectSubtreeFolderPaths(session.tree);
    const allChecked = allPaths.every((p) => checkedFolderPaths.has(p));
    setCheckedFolderPaths(allChecked ? new Set() : new Set(allPaths));
    setVisibleCount(GRID_PAGE_SIZE);
  };

  const handleClearCheckedFolders = () => {
    setCheckedFolderPaths(new Set());
    setVisibleCount(GRID_PAGE_SIZE);
  };

  const handleTogglePhotoSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allDisplayedSelected =
    displayedFiles.length > 0 && displayedFiles.every((f) => selectedIds.has(f.id));

  const handleToggleSelectAllDisplayed = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allDisplayedSelected) {
        displayedFiles.forEach((f) => next.delete(f.id));
      } else {
        displayedFiles.forEach((f) => next.add(f.id));
      }
      return next;
    });
  };

  const handleWorkspaceDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragHover(false);
    if (onDropFolderData && e.dataTransfer) {
      onDropFolderData(e.dataTransfer);
    }
  };

  const nativeSupported = supportsNativeDirectoryPicker();

  // Scanning indicator state
  if (scanningFolder) {
    return (
      <section className="bg-white border border-[#E4E4E7] rounded-xl p-8 flex flex-col items-center justify-center text-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin text-[#2563EB]" />
        <div>
          <p className="text-sm font-medium text-[#09090B]">
            正在建立本地文件夹目录树（只读扫描，不复制原片）...
          </p>
          <p className="mt-1 text-xs text-[#71717A] font-mono tabular-nums">
            已发现 {scannedCount.toLocaleString()} 张航拍 RAW / JPG 文件
          </p>
        </div>
      </section>
    );
  }

  // Empty state: prompt user to open folder or restore last opened handle
  if (!session) {
    return (
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragHover(true);
        }}
        onDragLeave={() => setIsDragHover(false)}
        onDrop={handleWorkspaceDrop}
        className={`bg-white border rounded-xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6 transition-colors ${
          isDragHover ? 'border-[#2563EB] bg-blue-50/30' : 'border-[#E4E4E7]'
        }`}
      >
        <div className="space-y-2 max-w-2xl">
          <div className="flex items-center gap-2 text-xs font-medium text-[#2563EB]">
            <FolderOpen className="w-4 h-4" />
            <span>本地文件夹直览工作台（先看图浏览，再一键识别）</span>
          </div>
          <h2 className="font-display text-lg sm:text-xl font-semibold text-[#09090B] tracking-tight">
            打开或拖入硬盘 / SD 卡中的航拍照片目录
          </h2>
          <p className="text-xs sm:text-sm text-[#52525B] leading-relaxed">
            支持按左侧多级子目录树浏览，右侧后台限流生成轻量缩略图（大目录同样流畅不卡顿）；浏览确认后再一键识别当前目录或全目录。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {recentFolder && nativeSupported && (
            <button
              type="button"
              onClick={onRestoreRecentFolder}
              className="px-4 py-2.5 text-sm font-medium text-[#09090B] bg-[#FAFAFA] hover:bg-[#F4F4F5] border border-[#E4E4E7] rounded-lg transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
            >
              <HardDrive className="w-4 h-4 text-[#2563EB]" />
              <span>恢复上次目录：{recentFolder.name}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenFolderPicker}
            className="px-5 py-2.5 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
          >
            <FolderOpen className="w-4 h-4" />
            <span>打开本地照片文件夹</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      onDragOver={(e) => {
        if (!onDropFolderData) return;
        e.preventDefault();
        setIsDragHover(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragHover(false);
      }}
      onDrop={handleWorkspaceDrop}
      className={`bg-white border rounded-xl overflow-hidden transition-colors ${
        isDragHover ? 'border-[#2563EB] ring-1 ring-[#2563EB]/20' : 'border-[#E4E4E7]'
      }`}
    >
      {/* Top Folder Workspace Action Bar */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-[#E4E4E7] bg-[#FAFAFA] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 text-xs">
          <FolderOpen className="w-4 h-4 text-[#2563EB] shrink-0" />
          {hasCheckedFolders ? (
            <>
              <span
                className="font-semibold text-[#1D4ED8] truncate max-w-[280px]"
                title={checkedFolderSummary.names.join('、')}
              >
                已勾选 {checkedFolderSummary.count} 个子文件夹
              </span>
              <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#52525B]">
                合并 {displayedFiles.length.toLocaleString()} 张
              </span>
              <button
                type="button"
                onClick={handleClearCheckedFolders}
                className="text-[11px] text-[#71717A] hover:text-[#09090B] underline cursor-pointer"
              >
                取消勾选
              </button>
            </>
          ) : (
            <>
              <span className="font-semibold text-[#09090B] truncate max-w-[260px]">
                {session.rootName}
                {activePath ? ` / ${activePath}` : ''}
              </span>
              <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#52525B]">
                当前目录 {displayedFiles.length.toLocaleString()} 张
              </span>
            </>
          )}
          {session.totalPhotos > displayedFiles.length && (
            <>
              <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#71717A]">
                全目录共 {session.totalPhotos.toLocaleString()} 张
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleToggleSelectAllDisplayed}
            className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {allDisplayedSelected ? (
              <CheckSquare className="w-3.5 h-3.5 text-[#2563EB]" />
            ) : (
              <Square className="w-3.5 h-3.5" />
            )}
            <span>{allDisplayedSelected ? '取消全选' : hasCheckedFolders ? '全选已勾目录' : '全选本目录'}</span>
          </button>

          {selectedEntries.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onRecognizeEntries(
                  selectedEntries,
                  `已选 ${selectedEntries.length} 张照片`
                )
              }
              className="px-3 py-1.5 text-xs font-medium text-[#2563EB] bg-[#EFF6FF] hover:bg-blue-100 rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums">
                识别已选 ({selectedEntries.length})
              </span>
            </button>
          )}

          {displayedFiles.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onRecognizeEntries(
                  displayedFiles,
                  hasCheckedFolders
                    ? `已选 ${checkedFolderSummary.count} 个子文件夹`
                    : activePath || session.rootName
                )
              }
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums">
                {hasCheckedFolders
                  ? `识别已选子文件夹 (${displayedFiles.length})`
                  : `识别当前文件夹 (${displayedFiles.length})`}
              </span>
            </button>
          )}

          {session.totalPhotos > displayedFiles.length && (
            <button
              type="button"
              onClick={() =>
                onRecognizeEntries(allEntriesInRoot, `全目录 ${session.rootName}`)
              }
              className="px-3 py-1.5 text-xs font-medium text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <span className="font-mono tabular-nums">
                全目录一键识别 ({session.totalPhotos})
              </span>
            </button>
          )}

          {session.sourceType === 'fs-access' && (
            <button
              type="button"
              onClick={onRefreshFolder}
              title="重新扫描文件夹内容"
              className="p-1.5 text-[#52525B] hover:text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onOpenFolderPicker}
            className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            更换文件夹
          </button>

          <button
            type="button"
            onClick={onCloseFolder}
            title="关闭目录浏览"
            aria-label="关闭目录浏览"
            className="p-1.5 text-[#71717A] hover:text-[#09090B] rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 2-Column Split: Left Folder Tree + Right Lazy Throttled Photo Grid */}
      <div className="flex flex-col lg:flex-row min-h-[380px] max-h-[680px]">
        {/* Left Folder Tree Sidebar */}
        <aside className="w-full lg:w-[270px] shrink-0 border-b lg:border-b-0 lg:border-r border-[#E4E4E7] bg-[#FAFAFA]/60 p-3 overflow-y-auto max-h-[220px] lg:max-h-none">
          <div className="px-2 pb-2 flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-[#71717A]">
              子文件夹结构（可多选）
            </p>
            <div className="flex items-center gap-2 text-[11px]">
              {hasCheckedFolders ? (
                <button
                  type="button"
                  onClick={handleClearCheckedFolders}
                  className="text-[#2563EB] hover:underline cursor-pointer"
                >
                  清空 ({checkedFolderSummary.count})
                </button>
              ) : (
                session.tree.children.length > 0 && (
                  <button
                    type="button"
                    onClick={handleToggleCheckAllFolders}
                    className="text-[#71717A] hover:text-[#09090B] cursor-pointer"
                  >
                    全选
                  </button>
                )
              )}
            </div>
          </div>
          <FolderTreeItem
            node={session.tree}
            depth={0}
            activePath={activePath}
            expandedPaths={expandedPaths}
            checkedFolderPaths={checkedFolderPaths}
            onToggleExpand={toggleExpand}
            onSelectPath={handleSelectPath}
            onToggleCheckFolder={handleToggleCheckFolder}
          />
        </aside>

        {/* Right Lazy Photo Grid */}
        <div className="flex-1 overflow-y-auto p-4 bg-white">
          {displayedFiles.length === 0 ? (
            <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center text-xs text-[#71717A]">
              <p>该目录下没有受支持的 RAW / JPG 航拍照片。</p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
                {visibleFiles.map((entry) => (
                  <LazyFolderPhotoCard
                    key={entry.id}
                    entry={entry}
                    selected={selectedIds.has(entry.id)}
                    alreadyArchived={archivedRelativePaths.has(entry.relativePath)}
                    onToggleSelect={handleTogglePhotoSelect}
                    onPreview={(e, thumbUrl) =>
                      setPreviewModal({
                        entry: e,
                        thumbUrl,
                        hdUrl: null,
                        loadingHd: true,
                      })
                    }
                  />
                ))}
              </div>

              {displayedFiles.length > visibleCount && (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + GRID_PAGE_SIZE)}
                    className="px-4 py-2 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-[#FAFAFA] hover:bg-[#F4F4F5] border border-[#E4E4E7] rounded-lg transition-colors cursor-pointer font-mono tabular-nums"
                  >
                    加载更多照片（已显示 {visibleCount} / {displayedFiles.length} 张）
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* On-Demand High-Res Preview Lightbox */}
      {previewModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewModal(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-4xl w-full max-h-[88vh] overflow-hidden flex flex-col border border-[#E4E4E7]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#E4E4E7] flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-[#09090B] truncate">
                  {previewModal.entry.relativePath}
                </span>
                {previewModal.loadingHd && (
                  <span className="text-[#71717A] inline-flex items-center gap-1 shrink-0">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>加载原图</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onRecognizeEntries([previewModal.entry], previewModal.entry.name);
                    setPreviewModal(null);
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg cursor-pointer whitespace-nowrap"
                >
                  仅识别这一张
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewModal(null)}
                  aria-label="关闭预览"
                  className="p-1 text-[#71717A] hover:text-[#09090B] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 bg-[#F4F4F5] p-4 flex items-center justify-center overflow-auto">
              <img
                src={previewModal.hdUrl || previewModal.thumbUrl}
                alt={previewModal.entry.name}
                referrerPolicy="no-referrer"
                className="max-w-full max-h-[72vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
