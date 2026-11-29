import type { AircraftPhoto } from '../types/aviation';

const DB_NAME = 'TailLogLocalArchiveDB';
const DB_VERSION = 2;
const STORE_PHOTOS = 'localPhotos';
const STORE_HD_PREVIEWS = 'hdPreviews';
const STORE_FOLDER_HANDLES = 'folderHandles';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB 不可用'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
        db.createObjectStore(STORE_PHOTOS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_HD_PREVIEWS)) {
        db.createObjectStore(STORE_HD_PREVIEWS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_FOLDER_HANDLES)) {
        db.createObjectStore(STORE_FOLDER_HANDLES, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('打开本地数据库失败'));
  });
}

export async function cacheHdPreview(photoId: string, dataUrl: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_HD_PREVIEWS, 'readwrite');
      tx.objectStore(STORE_HD_PREVIEWS).put({ id: photoId, dataUrl, savedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal: fallback to cloud thumbnail when IndexedDB cache is unavailable.
  }
}

export async function getCachedHdPreview(photoId: string): Promise<string | null> {
  try {
    const db = await openDatabase();
    return await new Promise<string | null>((resolve) => {
      const tx = db.transaction(STORE_HD_PREVIEWS, 'readonly');
      const req = tx.objectStore(STORE_HD_PREVIEWS).get(photoId);
      req.onsuccess = () => {
        const res = req.result as { dataUrl?: string } | undefined;
        resolve(res?.dataUrl ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function deleteCachedHdPreview(photoId: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_HD_PREVIEWS, 'readwrite');
      tx.objectStore(STORE_HD_PREVIEWS).delete(photoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function loadLocalPhotos(): Promise<AircraftPhoto[]> {
  try {
    const db = await openDatabase();
    return await new Promise<AircraftPhoto[]>((resolve) => {
      const tx = db.transaction(STORE_PHOTOS, 'readonly');
      const req = tx.objectStore(STORE_PHOTOS).getAll();
      req.onsuccess = () => {
        const list = (req.result as AircraftPhoto[] | undefined) || [];
        resolve(
          list.map((p) => ({
            ...p,
            recordStatus: p.recordStatus === 'archived' ? 'archived' : 'test',
            hasPersistedRecordStatus:
              p.recordStatus === 'test' || p.recordStatus === 'archived',
            storageOrigin: 'local',
          }))
        );
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveLocalPhoto(photo: AircraftPhoto): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PHOTOS).put({ ...photo, storageOrigin: 'local' });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteLocalPhoto(photoId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PHOTOS).delete(photoId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await deleteCachedHdPreview(photoId);
}

export async function clearLocalPhotos(): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PHOTOS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface SavedFolderHandleRecord {
  id: 'recent_root';
  name: string;
  handle: FileSystemDirectoryHandle;
  savedAt: number;
}

export async function saveRecentFolderHandle(
  handle: FileSystemDirectoryHandle,
  name: string
): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDER_HANDLES, 'readwrite');
      tx.objectStore(STORE_FOLDER_HANDLES).put({
        id: 'recent_root',
        name,
        handle,
        savedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if browser blocks structured clone of FileSystemDirectoryHandle
  }
}

export async function loadRecentFolderHandle(): Promise<SavedFolderHandleRecord | null> {
  try {
    const db = await openDatabase();
    return await new Promise<SavedFolderHandleRecord | null>((resolve) => {
      const tx = db.transaction(STORE_FOLDER_HANDLES, 'readonly');
      const req = tx.objectStore(STORE_FOLDER_HANDLES).get('recent_root');
      req.onsuccess = () => {
        const res = req.result as SavedFolderHandleRecord | undefined;
        resolve(res && res.handle ? res : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearRecentFolderHandle(): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_FOLDER_HANDLES, 'readwrite');
      tx.objectStore(STORE_FOLDER_HANDLES).delete('recent_root');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}
