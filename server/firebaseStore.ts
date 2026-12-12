import crypto from 'crypto';
import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getFirestore,
  Firestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  getDocs,
  collection
} from 'firebase/firestore';

export const FIREBASE_CONFIG = {
  apiKey: process.env.FIREBASE_API_KEY?.trim() || '',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN?.trim() || '',
  projectId: process.env.FIREBASE_PROJECT_ID?.trim() || '',
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET?.trim() || '',
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
  appId: process.env.FIREBASE_APP_ID?.trim() || '',
  measurementId: process.env.FIREBASE_MEASUREMENT_ID?.trim() || '',
  databaseURL: process.env.FIREBASE_DATABASE_URL?.trim() || ''
};

const isFirebaseConfigured = Boolean(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);
const FIRESTORE_PROBE_URL = isFirebaseConfigured
  ? `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents/parmar_sessions/__probe__?key=${FIREBASE_CONFIG.apiKey}`
  : '';
const RTDB_BASE_URL = FIREBASE_CONFIG.databaseURL;

let firebaseAppInstance: FirebaseApp | null = null;
let firestoreInstance: Firestore | null = null;

function getFirebaseServices(): { app: FirebaseApp; firestore: Firestore } {
  if (!isFirebaseConfigured) {
    throw new Error('Firebase is not configured');
  }
  if (!firebaseAppInstance) {
    firebaseAppInstance = getApps().length > 0 ? getApp() : initializeApp(FIREBASE_CONFIG);
  }
  if (!firestoreInstance) {
    firestoreInstance = getFirestore(firebaseAppInstance);
  }
  return { app: firebaseAppInstance, firestore: firestoreInstance };
}

// Cache Firestore service availability so PERMISSION_DENIED on disabled API never blocks requests
let firestoreAvailableCache: { available: boolean; checkedAt: number } | null = null;
let firestoreProbePromise: Promise<boolean> | null = null;

async function isFirestoreServiceAvailable(): Promise<boolean> {
  if (!isFirebaseConfigured || !FIRESTORE_PROBE_URL) return false;
  const now = Date.now();
  if (firestoreAvailableCache && now - firestoreAvailableCache.checkedAt < 2 * 60 * 1000) {
    return firestoreAvailableCache.available;
  }
  if (firestoreProbePromise) return firestoreProbePromise;

  firestoreProbePromise = (async () => {
    try {
      const res = await fetch(FIRESTORE_PROBE_URL, {
        method: 'GET',
        signal: AbortSignal.timeout(3500)
      });
      // 200 (found) or 404 (not found) means Firestore API & database are enabled & reachable;
      // 403 Permission denied on the service means Firestore API is not enabled/accessible yet.
      const available = res.status === 200 || res.status === 404;
      firestoreAvailableCache = { available, checkedAt: Date.now() };
      return available;
    } catch {
      firestoreAvailableCache = { available: false, checkedAt: Date.now() };
      return false;
    } finally {
      firestoreProbePromise = null;
    }
  })();

  return firestoreProbePromise;
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : stripUndefined(item))) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function encodeRtdbKey(rawKey: string): string {
  return encodeURIComponent(String(rawKey || '').trim()).replace(/\./g, '%2E');
}

async function rtdbGet<T = any>(pathKey: string): Promise<T | null> {
  if (!RTDB_BASE_URL) return null;
  try {
    const res = await fetch(`${RTDB_BASE_URL}/${pathKey}.json`, {
      method: 'GET',
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data ?? null;
  } catch {
    return null;
  }
}

async function rtdbPut(pathKey: string, value: any): Promise<boolean> {
  if (!RTDB_BASE_URL) return false;
  try {
    const clean = stripUndefined(value);
    const res = await fetch(`${RTDB_BASE_URL}/${pathKey}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(clean),
      signal: AbortSignal.timeout(8000)
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function rtdbDelete(pathKey: string): Promise<boolean> {
  if (!RTDB_BASE_URL) return false;
  try {
    const res = await fetch(`${RTDB_BASE_URL}/${pathKey}.json`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(5000)
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function cloudGetDoc<T = any>(collectionName: string, docId: string): Promise<T | null> {
  const safeDocId = String(docId || '').trim();
  if (!safeDocId) return null;

  if (await isFirestoreServiceAvailable()) {
    try {
      const { firestore } = getFirebaseServices();
      const snap = await Promise.race([
        getDoc(doc(firestore, collectionName, safeDocId)),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000))
      ]);
      if (snap && snap.exists()) {
        return snap.data() as T;
      }
    } catch {
      // Fallback to RTDB below
    }
  }

  return rtdbGet<T>(`${collectionName}/${encodeRtdbKey(safeDocId)}`);
}

async function cloudSetDoc(collectionName: string, docId: string, data: Record<string, any>): Promise<boolean> {
  const safeDocId = String(docId || '').trim();
  if (!safeDocId) return false;
  const cleanData = stripUndefined(data);

  let firestoreOk = false;
  if (await isFirestoreServiceAvailable()) {
    try {
      const { firestore } = getFirebaseServices();
      await Promise.race([
        setDoc(doc(firestore, collectionName, safeDocId), cleanData, { merge: true }),
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000))
      ]);
      firestoreOk = true;
    } catch {
      // Fallback to RTDB below
    }
  }

  const rtdbOk = await rtdbPut(`${collectionName}/${encodeRtdbKey(safeDocId)}`, cleanData);
  return firestoreOk || rtdbOk;
}

async function cloudDeleteDoc(collectionName: string, docId: string): Promise<boolean> {
  const safeDocId = String(docId || '').trim();
  if (!safeDocId) return false;

  let firestoreOk = false;
  if (await isFirestoreServiceAvailable()) {
    try {
      const { firestore } = getFirebaseServices();
      await Promise.race([
        deleteDoc(doc(firestore, collectionName, safeDocId)),
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
      ]);
      firestoreOk = true;
    } catch {
      // Fallback below
    }
  }

  const rtdbOk = await rtdbDelete(`${collectionName}/${encodeRtdbKey(safeDocId)}`);
  return firestoreOk || rtdbOk;
}

async function cloudGetCollectionMap<T = any>(collectionName: string): Promise<Record<string, T>> {
  if (await isFirestoreServiceAvailable()) {
    try {
      const { firestore } = getFirebaseServices();
      const snap = await Promise.race([
        getDocs(collection(firestore, collectionName)),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000))
      ]);
      if (snap) {
        const out: Record<string, T> = {};
        snap.forEach((d) => {
          out[d.id] = d.data() as T;
        });
        if (Object.keys(out).length > 0) return out;
      }
    } catch {
      // Fallback to RTDB below
    }
  }

  const rtdbMap = await rtdbGet<Record<string, T>>(collectionName);
  if (rtdbMap && typeof rtdbMap === 'object' && !Array.isArray(rtdbMap)) {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(rtdbMap)) {
      if (v && typeof v === 'object') {
        try {
          out[decodeURIComponent(k)] = v;
        } catch {
          out[k] = v;
        }
      }
    }
    return out;
  }
  return {};
}

export interface PersistedUserProfile {
  userid: string;
  phone: string;
  email: string;
  name: string;
  accountType: 'parmar' | 'account';
  username?: string;
}

export interface PersistedAccountRecord {
  upstreamUserId: string;
  upstreamToken: string;
  refreshToken: string;
  tokenExpiresAt?: number;
  deviceId?: string;
  identifier?: string;
  username?: string;
  usernameKey?: string;
  enrolledBatchIds?: string[];
  user: PersistedUserProfile;
  updatedAt: number;
}

export interface PersistedPinAccountRecord {
  username: string;
  usernameKey: string;
  pin: string;
  upstreamUserId: string;
  upstreamToken: string;
  refreshToken: string;
  tokenExpiresAt?: number;
  deviceId?: string;
  user: PersistedUserProfile;
  createdAt: number;
  updatedAt: number;
}

export interface PersistedSessionRecord {
  sessionId: string;
  sessionTokenHash: string;
  userId: string;
  upstreamUserId?: string;
  upstreamToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  deviceId?: string;
  username?: string;
  user: PersistedUserProfile;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
}

export function normalizePinUsername(raw: unknown): { username: string; usernameKey: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_.-]{2,40}$/.test(trimmed)) return null;
  return {
    username: trimmed,
    usernameKey: trimmed.toLowerCase()
  };
}

export function isValidPinInput(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length >= 4 && trimmed.length <= 16 && !/\s/.test(trimmed);
}

export function verifyPinConstantTime(storedPin: string, candidatePin: string): boolean {
  const hashA = crypto.createHash('sha256').update(String(storedPin || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(candidatePin || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function isValidDocIdSegment(raw: unknown): boolean {
  return typeof raw === 'string' && /^[a-zA-Z0-9_.:@-]{1,128}$/.test(raw.trim());
}

export async function saveCloudAccountTokens(record: PersistedAccountRecord): Promise<boolean> {
  if (!isValidDocIdSegment(record.upstreamUserId)) return false;
  const existing = await cloudGetDoc<PersistedAccountRecord>('parmar_accounts', record.upstreamUserId);
  const merged: PersistedAccountRecord = {
    ...(existing || {}),
    ...record,
    refreshToken: record.refreshToken || existing?.refreshToken || '',
    username: record.username || existing?.username,
    usernameKey: record.usernameKey || existing?.usernameKey,
    enrolledBatchIds:
      record.enrolledBatchIds && record.enrolledBatchIds.length > 0
        ? Array.from(new Set([...(existing?.enrolledBatchIds || []), ...record.enrolledBatchIds]))
        : existing?.enrolledBatchIds || [],
    updatedAt: Date.now()
  };
  const saved = await cloudSetDoc('parmar_accounts', record.upstreamUserId, merged);

  if (merged.usernameKey) {
    const existingPin = await cloudGetDoc<PersistedPinAccountRecord>('parmar_pin_accounts', merged.usernameKey);
    if (existingPin && existingPin.upstreamUserId === record.upstreamUserId) {
      await cloudSetDoc('parmar_pin_accounts', merged.usernameKey, {
        ...existingPin,
        upstreamToken: merged.upstreamToken,
        refreshToken: merged.refreshToken || existingPin.refreshToken || '',
        ...(merged.tokenExpiresAt ? { tokenExpiresAt: merged.tokenExpiresAt } : {}),
        ...(merged.deviceId ? { deviceId: merged.deviceId } : {}),
        user: { ...existingPin.user, ...merged.user, username: existingPin.username },
        updatedAt: Date.now()
      });
    }
  }

  return saved;
}

export async function getCloudAccountByUserId(
  upstreamUserId: string
): Promise<PersistedAccountRecord | null> {
  if (!isValidDocIdSegment(upstreamUserId)) return null;
  return cloudGetDoc<PersistedAccountRecord>('parmar_accounts', upstreamUserId.trim());
}

export async function getCloudPinAccount(
  usernameInput: string
): Promise<PersistedPinAccountRecord | null> {
  const norm = normalizePinUsername(usernameInput);
  if (!norm) return null;
  return cloudGetDoc<PersistedPinAccountRecord>('parmar_pin_accounts', norm.usernameKey);
}

export async function saveCloudPinAccount(
  record: PersistedPinAccountRecord
): Promise<boolean> {
  const norm = normalizePinUsername(record.username);
  if (!norm) return false;
  const savedPin = await cloudSetDoc('parmar_pin_accounts', norm.usernameKey, {
    ...record,
    username: norm.username,
    usernameKey: norm.usernameKey,
    updatedAt: Date.now()
  });

  if (isValidDocIdSegment(record.upstreamUserId)) {
    const existingAcc = await cloudGetDoc<PersistedAccountRecord>('parmar_accounts', record.upstreamUserId);
    await cloudSetDoc('parmar_accounts', record.upstreamUserId, {
      ...(existingAcc || {
        upstreamUserId: record.upstreamUserId,
        upstreamToken: record.upstreamToken,
        refreshToken: record.refreshToken || '',
        user: record.user
      }),
      upstreamToken: record.upstreamToken || existingAcc?.upstreamToken || '',
      refreshToken: record.refreshToken || existingAcc?.refreshToken || '',
      ...(record.tokenExpiresAt ? { tokenExpiresAt: record.tokenExpiresAt } : {}),
      ...(record.deviceId ? { deviceId: record.deviceId } : {}),
      username: norm.username,
      usernameKey: norm.usernameKey,
      user: { ...(existingAcc?.user || record.user), username: norm.username },
      updatedAt: Date.now()
    });
  }

  return savedPin;
}

export async function saveCloudSession(session: PersistedSessionRecord): Promise<boolean> {
  if (!/^[a-f0-9]{16,96}$/.test(session.sessionId)) return false;
  return cloudSetDoc('parmar_sessions', session.sessionId, {
    ...session,
    updatedAt: Date.now()
  });
}

export async function getCloudSession(sessionId: string): Promise<PersistedSessionRecord | null> {
  if (!/^[a-f0-9]{16,96}$/.test(sessionId)) return null;
  return cloudGetDoc<PersistedSessionRecord>('parmar_sessions', sessionId);
}

export async function deleteCloudSession(sessionId: string): Promise<boolean> {
  if (!/^[a-f0-9]{16,96}$/.test(sessionId)) return false;
  return cloudDeleteDoc('parmar_sessions', sessionId);
}

export async function saveCloudBatch(
  courseId: string,
  batchRecord: {
    course: any;
    tree: any[];
    videoStreams: Record<string, any>;
    syncedAt: number;
  }
): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(courseId)) return false;
  const streamEntries = Object.entries(batchRecord.videoStreams || {});

  const [batchOk, streamsOk] = await Promise.all([
    cloudSetDoc('parmar_batches', courseId, {
      courseId,
      course: batchRecord.course,
      tree: batchRecord.tree || [],
      syncedAt: batchRecord.syncedAt || Date.now()
    }),
    cloudSetDoc('parmar_batch_streams', courseId, {
      courseId,
      streams: streamEntries,
      updatedAt: Date.now()
    })
  ]);

  return batchOk || streamsOk;
}

export async function loadAllCloudBatches(): Promise<
  Record<
    string,
    {
      course: any;
      tree: any[];
      videoStreams: Record<string, any>;
      syncedAt: number;
    }
  >
> {
  const [batchesMap, streamsMap] = await Promise.all([
    cloudGetCollectionMap<any>('parmar_batches'),
    cloudGetCollectionMap<any>('parmar_batch_streams')
  ]);

  const result: Record<
    string,
    {
      course: any;
      tree: any[];
      videoStreams: Record<string, any>;
      syncedAt: number;
    }
  > = {};

  for (const [cid, bDoc] of Object.entries(batchesMap)) {
    if (!bDoc || !bDoc.course || !/^[a-zA-Z0-9_-]{1,64}$/.test(cid)) continue;
    const sDoc = streamsMap[cid];
    const videoStreams: Record<string, any> = {};
    if (Array.isArray(sDoc?.streams)) {
      for (const pair of sDoc.streams) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && pair[1]) {
          videoStreams[pair[0]] = pair[1];
        }
      }
    } else if (sDoc?.videoStreams && typeof sDoc.videoStreams === 'object') {
      Object.assign(videoStreams, sDoc.videoStreams);
    }

    result[cid] = {
      course: bDoc.course,
      tree: Array.isArray(bDoc.tree) ? bDoc.tree : [],
      videoStreams,
      syncedAt: Number(bDoc.syncedAt) || Date.now()
    };
  }

  return result;
}

export async function loadSingleCloudBatch(courseId: string): Promise<{
  course: any;
  tree: any[];
  videoStreams: Record<string, any>;
  syncedAt: number;
} | null> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(courseId)) return null;
  const [bDoc, sDoc] = await Promise.all([
    cloudGetDoc<any>('parmar_batches', courseId),
    cloudGetDoc<any>('parmar_batch_streams', courseId)
  ]);
  if (!bDoc || !bDoc.course) return null;

  const videoStreams: Record<string, any> = {};
  if (Array.isArray(sDoc?.streams)) {
    for (const pair of sDoc.streams) {
      if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && pair[1]) {
        videoStreams[pair[0]] = pair[1];
      }
    }
  } else if (sDoc?.videoStreams && typeof sDoc.videoStreams === 'object') {
    Object.assign(videoStreams, sDoc.videoStreams);
  }

  return {
    course: bDoc.course,
    tree: Array.isArray(bDoc.tree) ? bDoc.tree : [],
    videoStreams,
    syncedAt: Number(bDoc.syncedAt) || Date.now()
  };
}
