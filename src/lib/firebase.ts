import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
interface FirebaseClientConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  firestoreDatabaseId?: string;
}

// Safely load optional local firebase-applet-config.json without failing Vite builds when absent
const optionalConfigModules = import.meta.glob('../../firebase-applet-config.json', {
  eager: true,
}) as Record<string, { default?: FirebaseClientConfig } | FirebaseClientConfig>;

const rawJsonModule = Object.values(optionalConfigModules)[0];
const fileFirebaseConfig: FirebaseClientConfig =
  rawJsonModule && typeof rawJsonModule === 'object'
    ? ('default' in rawJsonModule && rawJsonModule.default
        ? rawJsonModule.default
        : (rawJsonModule as FirebaseClientConfig))
    : {};

const env = import.meta.env as Record<string, string | undefined>;
const firebaseConfig: FirebaseClientConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY?.trim() || fileFirebaseConfig.apiKey || '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || fileFirebaseConfig.authDomain || '',
  projectId: env.VITE_FIREBASE_PROJECT_ID?.trim() || fileFirebaseConfig.projectId || '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || fileFirebaseConfig.storageBucket || '',
  messagingSenderId:
    env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || fileFirebaseConfig.messagingSenderId || '',
  appId: env.VITE_FIREBASE_APP_ID?.trim() || fileFirebaseConfig.appId || '',
  firestoreDatabaseId:
    env.VITE_FIREBASE_DATABASE_ID?.trim() || fileFirebaseConfig.firestoreDatabaseId || undefined,
};
import {
  clampString,
  FIELD_LIMITS,
  ID_PATTERN,
  sanitizeDateKey,
  type AircraftPhoto,
  type ConfidenceLevel,
  type RecognitionResult,
  type RecordStatus,
} from '../types/aviation';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

const PLACEHOLDER_FIREBASE_VALUES = new Set([
  '',
  'remixed-project-id',
  'your-project-id',
  'YOUR_FIREBASE_PROJECT_ID',
  'YOUR_FIREBASE_API_KEY',
]);

export const isFirebaseConfigured = Boolean(
  firebaseConfig &&
    firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    !PLACEHOLDER_FIREBASE_VALUES.has(firebaseConfig.apiKey) &&
    !PLACEHOLDER_FIREBASE_VALUES.has(firebaseConfig.projectId)
);

let app: FirebaseApp | null = null;
let dbInstance: Firestore | null = null;
let authInstance: Auth | null = null;

if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  dbInstance = firebaseConfig.firestoreDatabaseId
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app);
  authInstance = getAuth(app);
}

export const db = dbInstance;
export const auth = authInstance;

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid ?? null,
      email: auth?.currentUser?.email ?? null,
      emailVerified: auth?.currentUser?.emailVerified ?? null,
      isAnonymous: auth?.currentUser?.isAnonymous ?? null,
      tenantId: auth?.currentUser?.tenantId ?? null,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

export type GoogleSignInOutcome = { redirected: boolean };

function formatAuthError(err: unknown): Error {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  if (code === 'auth/unauthorized-domain') {
    const port = typeof window !== 'undefined' && window.location.port ? `:${window.location.port}` : '';
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    if (host === '127.0.0.1') {
      return new Error(`当前地址 (127.0.0.1) 未在 Firebase 授权域名中，请改用 http://localhost${port} 打开后再登录。`);
    }
    return new Error(`当前域名 (${host || 'unknown'}) 未在 Firebase Auth 授权域名列表中。`);
  }
  if (code === 'auth/popup-blocked') {
    return new Error('浏览器拦截了登录弹窗，请允许弹窗或重试跳转登录。');
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function signInWithGoogle(): Promise<GoogleSignInOutcome> {
  if (!auth) {
    throw new Error('Firebase 未配置，当前处于纯本地模式。');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
    return { redirected: false };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/cancelled-popup-request'
    ) {
      try {
        await signInWithRedirect(auth, provider);
        return { redirected: true };
      } catch (redirectErr) {
        throw formatAuthError(redirectErr);
      }
    }
    throw formatAuthError(err);
  }
}

export async function resolveGoogleRedirectResult() {
  if (!auth) return null;
  try {
    return await getRedirectResult(auth);
  } catch (err) {
    throw formatAuthError(err);
  }
}

export async function signOutAccount() {
  if (!auth) return;
  await signOut(auth);
}

function sanitizeConfidence(val: unknown): ConfidenceLevel {
  return val === 'high' || val === 'medium' || val === 'low' ? val : 'low';
}

function sanitizeBurstFileNames(raw?: string[]): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, FIELD_LIMITS.burstFileNamesMaxItems)
    .map((item) => item.trim().slice(0, FIELD_LIMITS.burstFileNameItemMaxLen));
}

function buildOptionalRichFields(src: {
  builtDate?: string;
  firstFlightDate?: string;
  aircraftAgeText?: string;
  msn?: string;
  lineNumber?: string;
  icaoHex?: string;
  engines?: string;
  operatorIcao?: string;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (src.builtDate !== undefined) {
    out.builtDate = clampString(src.builtDate, FIELD_LIMITS.builtDate, '');
  }
  if (src.firstFlightDate !== undefined) {
    out.firstFlightDate = clampString(src.firstFlightDate, FIELD_LIMITS.firstFlightDate, '');
  }
  if (src.aircraftAgeText !== undefined) {
    out.aircraftAgeText = clampString(src.aircraftAgeText, FIELD_LIMITS.aircraftAgeText, '');
  }
  if (src.msn !== undefined) {
    out.msn = clampString(src.msn, FIELD_LIMITS.msn, '');
  }
  if (src.lineNumber !== undefined) {
    out.lineNumber = clampString(src.lineNumber, FIELD_LIMITS.lineNumber, '');
  }
  if (src.icaoHex !== undefined) {
    out.icaoHex = clampString(src.icaoHex, FIELD_LIMITS.icaoHex, '').toUpperCase();
  }
  if (src.engines !== undefined) {
    out.engines = clampString(src.engines, FIELD_LIMITS.engines, '');
  }
  if (src.operatorIcao !== undefined) {
    out.operatorIcao = clampString(src.operatorIcao, FIELD_LIMITS.operatorIcao, '').toUpperCase();
  }
  return out;
}

function sanitizePhotoPayloadForCreate(photo: AircraftPhoto, uid: string) {
  const safeId = ID_PATTERN.test(photo.id)
    ? photo.id.slice(0, FIELD_LIMITS.id)
    : `av_${Date.now()}`;
  const safeOwnerUid = uid.slice(0, FIELD_LIMITS.ownerUid);

  const payload: Record<string, unknown> = {
    id: safeId,
    ownerUid: safeOwnerUid,
    registration: clampString(photo.registration, FIELD_LIMITS.registration, '未识别'),
    aircraftModel: clampString(photo.aircraftModel, FIELD_LIMITS.aircraftModel, '未知机型'),
    aircraftFamily: clampString(photo.aircraftFamily, FIELD_LIMITS.aircraftFamily, '未分类'),
    icaoTypeCode: clampString(photo.icaoTypeCode, FIELD_LIMITS.icaoTypeCode, ''),
    manufacturer: clampString(photo.manufacturer, FIELD_LIMITS.manufacturer, '未知'),
    airline: clampString(photo.airline, FIELD_LIMITS.airline, '未知航司'),
    livery: clampString(photo.livery, FIELD_LIMITS.livery, '标准涂装'),
    confidence: sanitizeConfidence(photo.confidence),
    recognitionNotes: clampString(photo.recognitionNotes, FIELD_LIMITS.recognitionNotes, ''),
    airportTag: clampString(photo.airportTag, FIELD_LIMITS.airportTag, ''),
    verified: Boolean(photo.verified),
    recordStatus: photo.recordStatus === 'archived' ? 'archived' : 'test',
    capturedAt: clampString(photo.capturedAt, FIELD_LIMITS.capturedAt, new Date().toISOString().slice(0, 19)),
    capturedDate: sanitizeDateKey(photo.capturedDate),
    fileName: clampString(photo.fileName, FIELD_LIMITS.fileName, 'untitled.jpg'),
    fileFormat: clampString(photo.fileFormat, FIELD_LIMITS.fileFormat, 'JPG').toUpperCase(),
    fileSizeBytes: Math.min(
      Math.max(0, Math.round(Number(photo.fileSizeBytes) || 0)),
      FIELD_LIMITS.fileSizeBytesMax
    ),
    cameraMake: clampString(photo.cameraMake, FIELD_LIMITS.cameraMake, ''),
    cameraModel: clampString(photo.cameraModel, FIELD_LIMITS.cameraModel, ''),
    lensModel: clampString(photo.lensModel, FIELD_LIMITS.lensModel, ''),
    focalLength: clampString(photo.focalLength, FIELD_LIMITS.focalLength, ''),
    aperture: clampString(photo.aperture, FIELD_LIMITS.aperture, ''),
    shutterSpeed: clampString(photo.shutterSpeed, FIELD_LIMITS.shutterSpeed, ''),
    iso: clampString(photo.iso, FIELD_LIMITS.iso, ''),
    thumbnailDataUrl:
      photo.thumbnailDataUrl.length <= FIELD_LIMITS.thumbnailDataUrl
        ? photo.thumbnailDataUrl
        : photo.thumbnailDataUrl.slice(0, FIELD_LIMITS.thumbnailDataUrl),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  Object.assign(payload, buildOptionalRichFields(photo));

  if (photo.sourceRelativePath) {
    payload.sourceRelativePath = clampString(
      photo.sourceRelativePath,
      FIELD_LIMITS.sourceRelativePath,
      ''
    );
  }
  if (typeof photo.burstCount === 'number' && Number.isFinite(photo.burstCount) && photo.burstCount >= 1) {
    payload.burstCount = Math.min(FIELD_LIMITS.burstCountMax, Math.max(1, Math.round(photo.burstCount)));
  }
  const cleanBurstFiles = sanitizeBurstFileNames(photo.burstFileNames);
  if (cleanBurstFiles) {
    payload.burstFileNames = cleanBurstFiles;
  }
  if (typeof photo.sharpnessScore === 'number' && Number.isFinite(photo.sharpnessScore)) {
    payload.sharpnessScore = Math.min(
      FIELD_LIMITS.sharpnessScoreMax,
      Math.max(0, Math.round(photo.sharpnessScore * 10) / 10)
    );
  }

  return payload;
}

function timestampToMs(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return Date.now();
}

export function subscribeUserPhotos(
  uid: string,
  onData: (photos: AircraftPhoto[]) => void,
  onError: (error: Error) => void
): Unsubscribe {
  if (!db) {
    onData([]);
    return () => {};
  }
  const path = 'photos';
  const q = query(collection(db, path), where('ownerUid', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const records: AircraftPhoto[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          ownerUid: String(data.ownerUid || uid),
          registration: String(data.registration || '未识别'),
          aircraftModel: String(data.aircraftModel || '未知机型'),
          aircraftFamily: String(data.aircraftFamily || '未分类'),
          icaoTypeCode: String(data.icaoTypeCode || ''),
          manufacturer: String(data.manufacturer || '未知'),
          airline: String(data.airline || '未知航司'),
          livery: String(data.livery || '标准涂装'),
          confidence: sanitizeConfidence(data.confidence),
          recognitionNotes: String(data.recognitionNotes || ''),
          airportTag: String(data.airportTag || ''),
          verified: Boolean(data.verified),
          recordStatus: data.recordStatus === 'archived' ? 'archived' : 'test',
          hasPersistedRecordStatus: data.recordStatus === 'test' || data.recordStatus === 'archived',
          builtDate: typeof data.builtDate === 'string' && data.builtDate ? data.builtDate : undefined,
          firstFlightDate:
            typeof data.firstFlightDate === 'string' && data.firstFlightDate
              ? data.firstFlightDate
              : undefined,
          aircraftAgeText:
            typeof data.aircraftAgeText === 'string' && data.aircraftAgeText
              ? data.aircraftAgeText
              : undefined,
          msn: typeof data.msn === 'string' && data.msn ? data.msn : undefined,
          lineNumber:
            typeof data.lineNumber === 'string' && data.lineNumber ? data.lineNumber : undefined,
          icaoHex: typeof data.icaoHex === 'string' && data.icaoHex ? data.icaoHex : undefined,
          engines: typeof data.engines === 'string' && data.engines ? data.engines : undefined,
          operatorIcao:
            typeof data.operatorIcao === 'string' && data.operatorIcao
              ? data.operatorIcao
              : undefined,
          sourceRelativePath:
            typeof data.sourceRelativePath === 'string' && data.sourceRelativePath
              ? data.sourceRelativePath
              : undefined,
          burstCount: typeof data.burstCount === 'number' ? data.burstCount : undefined,
          burstFileNames: Array.isArray(data.burstFileNames)
            ? data.burstFileNames.filter((x): x is string => typeof x === 'string')
            : undefined,
          sharpnessScore: typeof data.sharpnessScore === 'number' ? data.sharpnessScore : undefined,
          capturedAt: String(data.capturedAt || ''),
          capturedDate: String(data.capturedDate || ''),
          fileName: String(data.fileName || ''),
          fileFormat: String(data.fileFormat || 'JPG'),
          fileSizeBytes: Number(data.fileSizeBytes || 0),
          cameraMake: String(data.cameraMake || ''),
          cameraModel: String(data.cameraModel || ''),
          lensModel: String(data.lensModel || ''),
          focalLength: String(data.focalLength || ''),
          aperture: String(data.aperture || ''),
          shutterSpeed: String(data.shutterSpeed || ''),
          iso: String(data.iso || ''),
          thumbnailDataUrl: String(data.thumbnailDataUrl || ''),
          createdAtMs: timestampToMs(data.createdAt),
          updatedAtMs: timestampToMs(data.updatedAt),
          storageOrigin: 'cloud',
        };
      });
      onData(records);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function savePhotoToFirestore(photo: AircraftPhoto, uid: string): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const payload = sanitizePhotoPayloadForCreate(photo, uid);
  const path = `photos/${String(payload.id)}`;
  try {
    await setDoc(doc(db, 'photos', String(payload.id)), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface EditablePhotoMetadata {
  registration: string;
  aircraftModel: string;
  aircraftFamily: string;
  icaoTypeCode: string;
  manufacturer: string;
  airline: string;
  livery: string;
  airportTag: string;
  verified: boolean;
  capturedAt: string;
  capturedDate: string;
  builtDate?: string;
  firstFlightDate?: string;
  aircraftAgeText?: string;
  msn?: string;
  lineNumber?: string;
  icaoHex?: string;
  engines?: string;
  operatorIcao?: string;
}

export async function updatePhotoMetadataInFirestore(
  photoId: string,
  updates: EditablePhotoMetadata
): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      registration: clampString(updates.registration, FIELD_LIMITS.registration, '未识别'),
      aircraftModel: clampString(updates.aircraftModel, FIELD_LIMITS.aircraftModel, '未知机型'),
      aircraftFamily: clampString(updates.aircraftFamily, FIELD_LIMITS.aircraftFamily, '未分类'),
      icaoTypeCode: clampString(updates.icaoTypeCode, FIELD_LIMITS.icaoTypeCode, ''),
      manufacturer: clampString(updates.manufacturer, FIELD_LIMITS.manufacturer, '未知'),
      airline: clampString(updates.airline, FIELD_LIMITS.airline, '未知航司'),
      livery: clampString(updates.livery, FIELD_LIMITS.livery, '标准涂装'),
      airportTag: clampString(updates.airportTag, FIELD_LIMITS.airportTag, ''),
      verified: Boolean(updates.verified),
      capturedAt: clampString(updates.capturedAt, FIELD_LIMITS.capturedAt, new Date().toISOString().slice(0, 19)),
      capturedDate: sanitizeDateKey(updates.capturedDate),
      ...buildOptionalRichFields(updates),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePhotoRecognitionInFirestore(
  photoId: string,
  recognition: RecognitionResult
): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      registration: clampString(recognition.registration, FIELD_LIMITS.registration, '未识别'),
      aircraftModel: clampString(recognition.aircraftModel, FIELD_LIMITS.aircraftModel, '未知机型'),
      aircraftFamily: clampString(recognition.aircraftFamily, FIELD_LIMITS.aircraftFamily, '未分类'),
      icaoTypeCode: clampString(recognition.icaoTypeCode, FIELD_LIMITS.icaoTypeCode, ''),
      manufacturer: clampString(recognition.manufacturer, FIELD_LIMITS.manufacturer, '未知'),
      airline: clampString(recognition.airline, FIELD_LIMITS.airline, '未知航司'),
      livery: clampString(recognition.livery, FIELD_LIMITS.livery, '标准涂装'),
      confidence: sanitizeConfidence(recognition.confidence),
      recognitionNotes: clampString(recognition.recognitionNotes, FIELD_LIMITS.recognitionNotes, ''),
      ...buildOptionalRichFields(recognition),
      verified: false,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePhotoBurstMergeInFirestore(
  photoId: string,
  burstCount: number,
  burstFileNames: string[]
): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const path = `photos/${photoId}`;
  const cleanFiles = sanitizeBurstFileNames(burstFileNames) || [];
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      burstCount: Math.min(FIELD_LIMITS.burstCountMax, Math.max(1, Math.round(burstCount))),
      burstFileNames: cleanFiles,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePhotoRecordStatusInFirestore(
  photoId: string,
  recordStatus: RecordStatus
): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      recordStatus: recordStatus === 'archived' ? 'archived' : 'test',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePhotoNeedsReviewInFirestore(photoId: string): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      verified: false,
      confidence: 'low',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deletePhotoFromFirestore(photoId: string): Promise<void> {
  if (!db) throw new Error('Firestore 未初始化');
  const path = `photos/${photoId}`;
  try {
    await deleteDoc(doc(db, 'photos', photoId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
