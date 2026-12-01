import { getFileExtension, parseAviationPhotoFile } from './rawParser';
import { isRawFormat } from '../types/aviation';

const SUPPORTED_EXTS = new Set([
  'CR2',
  'CR3',
  'CRW',
  'NEF',
  'NRW',
  'ARW',
  'SR2',
  'RAF',
  'RW2',
  'ORF',
  'DNG',
  'PEF',
  'SRW',
  '3FR',
  'JPG',
  'JPEG',
  'PNG',
  'WEBP',
  'HEIC',
]);

export interface FolderPhotoEntry {
  id: string;
  name: string;
  relativePath: string;
  folderPath: string;
  format: string;
  sizeBytes?: number;
  lastModified?: number;
  fileHandle?: FileSystemFileHandle;
  file?: File;
}

export interface FolderTreeNode {
  path: string; // '' for root, or 'sub/dir'
  name: string;
  files: FolderPhotoEntry[];
  children: FolderTreeNode[];
  totalFileCount: number;
}

export interface OpenedFolderSession {
  rootName: string;
  sourceType: 'fs-access' | 'webkitdirectory' | 'drop';
  rootHandle?: FileSystemDirectoryHandle;
  tree: FolderTreeNode;
  totalPhotos: number;
  folderMap: Map<string, FolderTreeNode>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<FileSystemDirectoryHandle>;
}

interface PermissionCapableHandle extends FileSystemDirectoryHandle {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

interface WebkitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}

interface WebkitFileEntry extends WebkitFileSystemEntry {
  file: (success: (file: File) => void, error?: (err: unknown) => void) => void;
}

interface WebkitDirectoryReader {
  readEntries: (
    success: (entries: WebkitFileSystemEntry[]) => void,
    error?: (err: unknown) => void
  ) => void;
}

interface WebkitDirectoryEntry extends WebkitFileSystemEntry {
  createReader: () => WebkitDirectoryReader;
}

function getWebkitEntryFromItem(item: DataTransferItem): WebkitFileSystemEntry | null {
  if (typeof item.webkitGetAsEntry !== 'function') return null;
  return item.webkitGetAsEntry() as unknown as WebkitFileSystemEntry | null;
}

export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function supportsNativeDirectoryPicker(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof (window as DirectoryPickerWindow).showDirectoryPicker !== 'function') {
    return false;
  }
  // Chromium blocks window.showDirectoryPicker() inside cross-origin iframes (SecurityError).
  try {
    if (window.self !== window.top) {
      if (window.top?.location.origin !== window.location.origin) {
        return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

export async function openNativeDirectoryPicker(): Promise<FileSystemDirectoryHandle> {
  const win = window as DirectoryPickerWindow;
  if (!win.showDirectoryPicker) {
    throw new Error('当前浏览器不支持原生文件夹句柄，请使用兼容目录选择模式。');
  }
  return win.showDirectoryPicker({
    id: 'tailog-spotting-root',
    mode: 'read',
  });
}

export async function verifyDirectoryHandlePermission(
  handle: FileSystemDirectoryHandle,
  requestIfPrompt = true
): Promise<boolean> {
  const permHandle = handle as PermissionCapableHandle;
  try {
    if (typeof permHandle.queryPermission === 'function') {
      const current = await permHandle.queryPermission({ mode: 'read' });
      if (current === 'granted') return true;
    }
    if (requestIfPrompt && typeof permHandle.requestPermission === 'function') {
      const next = await permHandle.requestPermission({ mode: 'read' });
      return next === 'granted';
    }
    return false;
  } catch {
    return false;
  }
}

export function isSupportedPhotoName(name: string): boolean {
  if (!name || name.startsWith('.')) return false;
  const ext = getFileExtension(name);
  return SUPPORTED_EXTS.has(ext);
}

function sortEntriesNatural(a: FolderPhotoEntry, b: FolderPhotoEntry): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

function sortFoldersNatural(a: FolderTreeNode, b: FolderTreeNode): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Safely attaches tailogRelativePath as a writable/configurable property on a File instance
 * without throwing strict-mode TypeError on repeated assignments.
 */
export function attachRelativePathToFile(file: File, relativePath: string): File {
  const descriptor = Object.getOwnPropertyDescriptor(file, 'tailogRelativePath');
  if (!descriptor) {
    Object.defineProperty(file, 'tailogRelativePath', {
      value: relativePath,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } else if (descriptor.writable) {
    (file as File & { tailogRelativePath?: string }).tailogRelativePath = relativePath;
  } else if (descriptor.configurable) {
    Object.defineProperty(file, 'tailogRelativePath', {
      value: relativePath,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  return file;
}

/**
 * Recursively walks a FileSystemDirectoryHandle without reading file bytes,
 * building a fast browsable directory tree even for 10,000+ photo drives.
 */
export async function scanDirectoryHandleToTree(
  rootHandle: FileSystemDirectoryHandle,
  onProgress?: (discoveredCount: number) => void
): Promise<OpenedFolderSession> {
  const folderMap = new Map<string, FolderTreeNode>();
  let discovered = 0;

  async function walk(
    dirHandle: FileSystemDirectoryHandle,
    relFolderPath: string,
    displayName: string
  ): Promise<FolderTreeNode> {
    const node: FolderTreeNode = {
      path: relFolderPath,
      name: displayName,
      files: [],
      children: [],
      totalFileCount: 0,
    };

    const subDirs: Array<{ name: string; handle: FileSystemDirectoryHandle }> = [];
    const SKIPPED_SYSTEM_DIRS = new Set([
      'system volume information',
      '$recycle.bin',
      'recycler',
      'config.msi',
      'msocache',
      'recovery',
      'found.000',
    ]);

    try {
      for await (const [entryName, entryHandle] of dirHandle.entries()) {
        if (typeof entryName !== 'string' || entryName.startsWith('.')) continue;
        if (entryHandle.kind === 'directory') {
          if (SKIPPED_SYSTEM_DIRS.has(entryName.trim().toLowerCase())) continue;
          subDirs.push({ name: entryName, handle: entryHandle as FileSystemDirectoryHandle });
        } else if (entryHandle.kind === 'file' && isSupportedPhotoName(entryName)) {
          const format = getFileExtension(entryName);
          const relPath = relFolderPath ? `${relFolderPath}/${entryName}` : entryName;
          node.files.push({
            id: `fs_${relPath}`,
            name: entryName,
            relativePath: relPath,
            folderPath: relFolderPath,
            format,
            fileHandle: entryHandle as FileSystemFileHandle,
          });
          discovered++;
          if (discovered % 120 === 0) {
            onProgress?.(discovered);
            await yieldToMain();
          }
        }
      }
    } catch (dirErr) {
      // 子目录因权限/只读状态/系统保护无法枚举时直接跳过，不中断整个文件夹导入
      if (relFolderPath === '') {
        throw dirErr;
      }
      console.warn('[Tailog] 跳过不可读子目录:', relFolderPath, dirErr);
    }

    node.files.sort(sortEntriesNatural);

    for (const sub of subDirs) {
      const childPath = relFolderPath ? `${relFolderPath}/${sub.name}` : sub.name;
      try {
        const childNode = await walk(sub.handle, childPath, sub.name);
        if (childNode.totalFileCount > 0) {
          node.children.push(childNode);
        }
      } catch (subErr) {
        console.warn('[Tailog] 跳过受保护子目录:', childPath, subErr);
      }
    }

    node.children.sort(sortFoldersNatural);
    node.totalFileCount =
      node.files.length + node.children.reduce((acc, c) => acc + c.totalFileCount, 0);
    folderMap.set(relFolderPath, node);
    return node;
  }

  const tree = await walk(rootHandle, '', rootHandle.name || '本地照片根目录');
  onProgress?.(tree.totalFileCount);

  return {
    rootName: rootHandle.name || '本地照片根目录',
    sourceType: 'fs-access',
    rootHandle,
    tree,
    totalPhotos: tree.totalFileCount,
    folderMap,
  };
}

/**
 * Shared tree builder for FileList (webkitdirectory) or dropped folder file arrays.
 * Yields periodically to the browser event loop so thousands of files never freeze the UI.
 */
async function buildTreeFromRelFilesAsync(
  items: Array<{ file: File; rawRelativePath: string }>,
  sourceType: 'webkitdirectory' | 'drop',
  fallbackRootName: string,
  onProgress?: (discoveredCount: number) => void
): Promise<OpenedFolderSession> {
  const folderMap = new Map<string, FolderTreeNode>();

  let rootName = fallbackRootName;
  let hasCommonRoot = false;
  if (items.length > 0) {
    const firstNormalized = items[0].rawRelativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (firstNormalized.includes('/')) {
      const candidateRoot = firstNormalized.split('/')[0];
      if (
        candidateRoot &&
        items.every((it) => {
          const norm = it.rawRelativePath.replace(/\\/g, '/').replace(/^\/+/, '');
          return norm.startsWith(`${candidateRoot}/`);
        })
      ) {
        rootName = candidateRoot;
        hasCommonRoot = true;
      }
    }
  }

  const rootNode: FolderTreeNode = {
    path: '',
    name: rootName,
    files: [],
    children: [],
    totalFileCount: 0,
  };
  folderMap.set('', rootNode);

  const ensureFolder = (folderPath: string): FolderTreeNode => {
    const existing = folderMap.get(folderPath);
    if (existing) return existing;
    const parts = folderPath.split('/');
    const name = parts[parts.length - 1] || folderPath;
    const parentPath = parts.slice(0, -1).join('/');
    const parent = ensureFolder(parentPath);
    const node: FolderTreeNode = {
      path: folderPath,
      name,
      files: [],
      children: [],
      totalFileCount: 0,
    };
    parent.children.push(node);
    folderMap.set(folderPath, node);
    return node;
  };

  let processed = 0;
  for (const { file, rawRelativePath } of items) {
    const normalized = rawRelativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    const innerParts = hasCommonRoot && parts.length > 1 ? parts.slice(1) : parts;
    const relPath = innerParts.join('/') || file.name;
    const folderPath = innerParts.length > 1 ? innerParts.slice(0, -1).join('/') : '';
    const folder = ensureFolder(folderPath);

    folder.files.push({
      id: `${sourceType === 'drop' ? 'dr' : 'wk'}_${relPath}_${file.size}_${file.lastModified}`,
      name: file.name,
      relativePath: relPath,
      folderPath,
      format: getFileExtension(file.name),
      sizeBytes: file.size,
      lastModified: file.lastModified,
      file,
    });

    processed++;
    if (processed % 250 === 0) {
      onProgress?.(processed);
      await yieldToMain();
    }
  }

  const finalize = (node: FolderTreeNode): number => {
    node.files.sort(sortEntriesNatural);
    node.children.sort(sortFoldersNatural);
    let total = node.files.length;
    for (const child of node.children) {
      total += finalize(child);
    }
    node.totalFileCount = total;
    return total;
  };
  finalize(rootNode);
  onProgress?.(rootNode.totalFileCount);

  return {
    rootName,
    sourceType,
    tree: rootNode,
    totalPhotos: rootNode.totalFileCount,
    folderMap,
  };
}

/**
 * Non-blocking async builder for <input type="file" webkitdirectory />.
 */
export async function buildFolderSessionFromFileListAsync(
  files: FileList | File[],
  onProgress?: (discoveredCount: number) => void
): Promise<OpenedFolderSession> {
  const rawArr = Array.from(files);
  const supported: Array<{ file: File; rawRelativePath: string }> = [];

  for (let i = 0; i < rawArr.length; i++) {
    const f = rawArr[i];
    if (isSupportedPhotoName(f.name) && f.size > 0) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      supported.push({ file: f, rawRelativePath: rel });
    }
    if (i > 0 && i % 400 === 0) {
      onProgress?.(supported.length);
      await yieldToMain();
    }
  }

  return buildTreeFromRelFilesAsync(supported, 'webkitdirectory', '已选照片文件夹', onProgress);
}

/**
 * Detects whether a browser DragEvent DataTransfer includes at least one directory entry.
 */
export function hasDirectoryInDataTransfer(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer || !dataTransfer.items) return false;
  for (let i = 0; i < dataTransfer.items.length; i++) {
    const entry = getWebkitEntryFromItem(dataTransfer.items[i]);
    if (entry?.isDirectory) return true;
  }
  return false;
}

function readAllDirectoryEntries(reader: WebkitDirectoryReader): Promise<WebkitFileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const results: WebkitFileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(results);
          } else {
            results.push(...batch);
            readBatch();
          }
        },
        (err) => reject(err)
      );
    };
    readBatch();
  });
}

function readWebkitFile(entry: WebkitFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

/**
 * Recursively scans dropped folders (and optional sibling files) from a DragEvent DataTransfer
 * into a unified browsable OpenedFolderSession.
 * IMPORTANT: Call extractDroppedEntriesSnapshot(e.dataTransfer) synchronously inside onDrop
 * before awaiting anything, because browsers clear DataTransfer items after the event tick.
 */
export function extractDroppedEntriesSnapshot(
  dataTransfer: DataTransfer
): { entries: WebkitFileSystemEntry[]; hasDirectory: boolean } {
  const entries: WebkitFileSystemEntry[] = [];
  let hasDirectory = false;
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const entry = getWebkitEntryFromItem(dataTransfer.items[i]);
      if (entry) {
        entries.push(entry);
        if (entry.isDirectory) hasDirectory = true;
      }
    }
  }
  return { entries, hasDirectory };
}

export async function scanDroppedEntriesToFolderSession(
  rootEntries: WebkitFileSystemEntry[],
  onProgress?: (discoveredCount: number) => void
): Promise<OpenedFolderSession> {
  const collected: Array<{ file: File; rawRelativePath: string }> = [];

  async function walkEntry(entry: WebkitFileSystemEntry, parentPath: string): Promise<void> {
    if (!entry.name || entry.name.startsWith('.')) return;
    const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

    if (entry.isFile) {
      if (!isSupportedPhotoName(entry.name)) return;
      try {
        const file = await readWebkitFile(entry as WebkitFileEntry);
        if (file.size > 0) {
          collected.push({ file, rawRelativePath: currentPath });
          if (collected.length % 80 === 0) {
            onProgress?.(collected.length);
            await yieldToMain();
          }
        }
      } catch {
        // Skip individual unreadable dropped file
      }
      return;
    }

    if (entry.isDirectory) {
      try {
        const reader = (entry as WebkitDirectoryEntry).createReader();
        const children = await readAllDirectoryEntries(reader);
        for (const child of children) {
          await walkEntry(child, currentPath);
        }
      } catch {
        // Skip unreadable subdirectory
      }
    }
  }

  for (const entry of rootEntries) {
    await walkEntry(entry, '');
  }

  const singleRootName =
    rootEntries.length === 1 && rootEntries[0].isDirectory
      ? rootEntries[0].name
      : '拖放的照片文件夹';

  return buildTreeFromRelFilesAsync(collected, 'drop', singleRootName, onProgress);
}

export function collectAllEntriesInNode(node: FolderTreeNode): FolderPhotoEntry[] {
  const out: FolderPhotoEntry[] = [...node.files];
  for (const child of node.children) {
    out.push(...collectAllEntriesInNode(child));
  }
  return out;
}

/**
 * Resolves a FolderPhotoEntry into a browser File (with writable tailogRelativePath preserved)
 * on-demand without preloading the whole disk.
 */
export async function resolveFolderEntryFile(entry: FolderPhotoEntry): Promise<File> {
  const rawFile = entry.file
    ? entry.file
    : entry.fileHandle
      ? await entry.fileHandle.getFile()
      : null;
  if (!rawFile) {
    throw new Error(`无法读取文件 ${entry.name}`);
  }
  return attachRelativePathToFile(rawFile, entry.relativePath);
}

// ---------------------------------------------------------------------------
// Background Throttled 360px Lightweight Thumbnail Pipeline + LRU Cache
// ---------------------------------------------------------------------------

export interface QuickThumbResult {
  previewUrl: string;
  isObjectUrl: boolean;
  sizeBytes: number;
}

const THUMB_MAX_WIDTH = 360;
const MAX_THUMB_CACHE_SIZE = 180;
const MAX_THUMB_CONCURRENCY = 3;
const MAX_RAW_THUMB_CONCURRENCY = 2;

const thumbLruCache = new Map<string, QuickThumbResult>();

function getCachedThumb(id: string): QuickThumbResult | null {
  const hit = thumbLruCache.get(id);
  if (!hit) return null;
  // Refresh LRU recency
  thumbLruCache.delete(id);
  thumbLruCache.set(id, hit);
  return hit;
}

function setCachedThumb(id: string, value: QuickThumbResult): void {
  const existing = thumbLruCache.get(id);
  if (existing && existing.previewUrl !== value.previewUrl && existing.isObjectUrl) {
    URL.revokeObjectURL(existing.previewUrl);
  }
  thumbLruCache.delete(id);
  thumbLruCache.set(id, value);

  while (thumbLruCache.size > MAX_THUMB_CACHE_SIZE) {
    const oldestKey = thumbLruCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = thumbLruCache.get(oldestKey);
    thumbLruCache.delete(oldestKey);
    if (evicted?.isObjectUrl) {
      URL.revokeObjectURL(evicted.previewUrl);
    }
  }
}

export function clearFolderThumbnailCache(): void {
  for (const item of thumbLruCache.values()) {
    if (item.isObjectUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
  thumbLruCache.clear();
  // Also abort queued (not yet running) tasks
  while (thumbQueue.length > 0) {
    const task = thumbQueue.shift();
    task?.reject(new DOMException('Cancelled', 'AbortError'));
  }
}

interface QueuedThumbTask {
  entry: FolderPhotoEntry;
  isRaw: boolean;
  signal?: AbortSignal;
  resolve: (res: QuickThumbResult) => void;
  reject: (err: unknown) => void;
}

const thumbQueue: QueuedThumbTask[] = [];
let activeThumbWorkers = 0;
let activeRawWorkers = 0;

function pumpThumbQueue(): void {
  while (activeThumbWorkers < MAX_THUMB_CONCURRENCY && thumbQueue.length > 0) {
    const idx = thumbQueue.findIndex(
      (task) => !task.isRaw || activeRawWorkers < MAX_RAW_THUMB_CONCURRENCY
    );
    if (idx === -1) break;

    const [task] = thumbQueue.splice(idx, 1);
    if (task.signal?.aborted) {
      task.reject(new DOMException('Aborted', 'AbortError'));
      continue;
    }

    activeThumbWorkers += 1;
    if (task.isRaw) activeRawWorkers += 1;

    void generateLightweightThumbnail(task.entry, task.signal)
      .then((res) => {
        setCachedThumb(task.entry.id, res);
        task.resolve(res);
      })
      .catch((err) => {
        task.reject(err);
      })
      .finally(() => {
        activeThumbWorkers = Math.max(0, activeThumbWorkers - 1);
        if (task.isRaw) activeRawWorkers = Math.max(0, activeRawWorkers - 1);
        setTimeout(pumpThumbQueue, 0);
      });
  }
}

async function downsampleStandardImageToThumbUrl(file: File): Promise<string> {
  // Fast path: hardware-accelerated createImageBitmap resize (avoids decoding full 45MP GPU texture)
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      try {
        bitmap = await createImageBitmap(file, {
          resizeWidth: THUMB_MAX_WIDTH,
          resizeQuality: 'low',
        });
      } catch {
        bitmap = await createImageBitmap(file);
      }

      const scale = bitmap.width > THUMB_MAX_WIDTH ? THUMB_MAX_WIDTH / bitmap.width : 1;
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));

      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(targetW, targetH);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, targetW, targetH);
          const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
          return URL.createObjectURL(blob);
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, targetW, targetH);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', 0.72)
        );
        if (blob) return URL.createObjectURL(blob);
      }
    } finally {
      bitmap?.close();
    }
  }

  // Fallback for environments without createImageBitmap
  return URL.createObjectURL(file);
}

async function generateLightweightThumbnail(
  entry: FolderPhotoEntry,
  signal?: AbortSignal
): Promise<QuickThumbResult> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const file = await resolveFolderEntryFile(entry);
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (!isRawFormat(entry.format) && entry.format !== 'HEIC') {
    const thumbUrl = await downsampleStandardImageToThumbUrl(file);
    return {
      previewUrl: thumbUrl,
      isObjectUrl: true,
      sizeBytes: file.size,
    };
  }

  await yieldToMain();
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const parsed = await parseAviationPhotoFile(file, undefined, {
    skipHdPreview: true,
    skipRecognitionFrame: true,
    keepSourceImage: false,
  });

  return {
    previewUrl: parsed.thumbnailDataUrl,
    isObjectUrl: false,
    sizeBytes: file.size,
  };
}

/**
 * Throttled, cancellable, LRU-cached lightweight thumbnail loader for FolderBrowserPanel cards.
 * Limits simultaneous decoding to <= 3 tasks (<= 2 RAW) and downsamples standard images to 360px
 * so multi-thousand-photo folders stay smooth across all devices and accounts.
 */
export function requestFolderThumbnail(
  entry: FolderPhotoEntry,
  signal?: AbortSignal
): Promise<QuickThumbResult> {
  const cached = getCachedThumb(entry.id);
  if (cached) {
    return Promise.resolve(cached);
  }
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }

  const isRaw = isRawFormat(entry.format) || entry.format === 'HEIC';

  return new Promise<QuickThumbResult>((resolve, reject) => {
    const task: QueuedThumbTask = { entry, isRaw, signal, resolve, reject };
    if (signal) {
      const onAbort = () => {
        const idx = thumbQueue.indexOf(task);
        if (idx !== -1) {
          thumbQueue.splice(idx, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    thumbQueue.push(task);
    pumpThumbQueue();
  });
}

/**
 * Loads a full-resolution (or embedded HD preview for RAW) URL strictly on-demand
 * when the user clicks to inspect a photo in the lightbox. Caller MUST revoke if isObjectUrl is true.
 */
export async function extractFullFolderPreviewUrl(
  entry: FolderPhotoEntry
): Promise<{ url: string; isObjectUrl: boolean }> {
  const file = await resolveFolderEntryFile(entry);
  if (!isRawFormat(entry.format) && entry.format !== 'HEIC') {
    return {
      url: URL.createObjectURL(file),
      isObjectUrl: true,
    };
  }
  const parsed = await parseAviationPhotoFile(file, undefined, {
    skipHdPreview: false,
    skipRecognitionFrame: true,
    keepSourceImage: false,
  });
  return {
    url: parsed.hdPreviewDataUrl || parsed.thumbnailDataUrl,
    isObjectUrl: false,
  };
}
