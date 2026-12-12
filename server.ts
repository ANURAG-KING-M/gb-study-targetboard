import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import net from 'net';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'url';
import {
  saveCloudAccountTokens,
  getCloudAccountByUserId,
  getCloudPinAccount,
  saveCloudPinAccount,
  saveCloudSession,
  getCloudSession,
  deleteCloudSession,
  saveCloudBatch,
  loadAllCloudBatches,
  loadSingleCloudBatch,
  normalizePinUsername,
  isValidPinInput,
  verifyPinConstantTime,
  hashSessionToken
} from './server/firebaseStore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
const PORT = 3000;

const PARMAR_API_BASE = 'https://parmaracademyapi.classx.co.in';
const PARMAR_FALLBACK_THUMB =
  'https://appx-content-v2.classx.co.in/website-pages/parmaracademy_db/2026-11-13-0_18730709082363617.png';
const APPX_DEFAULT_KEY = Buffer.from('638udh3829162018', 'utf8');
const APPX_DEFAULT_IV = Buffer.from('fedcba9876543210', 'utf8');
const SESSION_COOKIE_NAME = 'l2r_sid';
const SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const DATA_DIR = path.resolve(__dirname, 'data');
const SYNCED_DB_PATH = path.resolve(DATA_DIR, 'synced_batches.json');

const APPX_BASE_HEADERS: Record<string, string> = {
  'Client-Service': 'Appx',
  'Auth-Key': 'appxapi',
  source: 'website',
  Origin: 'https://parmaracademy.in',
  Referer: 'https://parmaracademy.in/'
};

app.use(express.json({ limit: '4mb' }));

interface NormalizedCourse {
  id: string;
  name: string;
  title?: string;
  group?: string;
  enrollments?: number;
  total_folders?: number;
  total_videos?: number;
  total_pdfs?: number;
  total_tests?: number;
  total_content?: number;
  api_url?: string;
  thumbnail?: string;
  examLogo?: string;
  teacherName?: string;
  isPaid?: boolean;
  price?: number;
  mrp?: number;
  enrolled?: boolean;
  synced?: boolean;
  unlockedForAll?: boolean;
  description?: string;
  features?: string[];
  validity?: string;
}

interface ResolvedStreamCandidate {
  stream_type: 'hls' | 'mp4' | 'youtube' | 'direct';
  url: string;
  quality?: string;
}

interface StoredVideoStream {
  title: string;
  ytFlag: number;
  candidates: ResolvedStreamCandidate[];
  updatedAt: number;
  resolvedFromDetails?: boolean;
  cookieHeader?: string;
  freeFlag?: string;
  thumbnail?: string;
  duration?: string;
  dateAndTime?: string;
  pdfLink?: string;
  isDemo?: boolean;
}

interface StoredBatchRecord {
  course: NormalizedCourse;
  tree: any[];
  videoStreams: Record<string, StoredVideoStream>;
  syncedAt: number;
}

interface SyncedDatabase {
  updatedAt: number;
  batches: Record<string, StoredBatchRecord>;
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

interface StreamProxyAuthContext {
  cookieHeader?: string;
  expiresAt: number;
}

interface SessionUserProfile {
  userid: string;
  phone: string;
  email: string;
  name: string;
  accountType: 'parmar' | 'account';
  username?: string;
}

interface ServerAuthSession {
  sessionId: string;
  sessionToken: string;
  userId: string;
  upstreamToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  deviceId?: string;
  username?: string;
  upstreamUserId?: string;
  user: SessionUserProfile;
  createdAt: number;
  expiresAt: number;
}

interface EncryptedPdfMeta {
  version: '1' | '2';
  key: string;
}

const publicCoursesCache = {
  value: null as CacheEntry<NormalizedCourse[]> | null
};
const courseDetailCache = new Map<string, CacheEntry<any>>();
const videoStreamCache = new Map<string, StoredVideoStream & { expiresAt: number }>();
const streamProxyAuthMap = new Map<string, StreamProxyAuthContext>();
const encryptedPdfMetaMap = new Map<string, EncryptedPdfMeta>();
const decryptedPdfCache = new Map<string, { buf: Buffer; expiresAt: number }>();
const liveClassesCache = {
  value: null as CacheEntry<any> | null
};
const dailyUpdatesCache = {
  value: null as CacheEntry<any> | null
};
const sessionStore = new Map<string, ServerAuthSession>();

function reconcileTreeWithStoredStreams(
  nodes: any[],
  videoStreams: Record<string, StoredVideoStream> | undefined,
  courseId: string
): any[] {
  if (!Array.isArray(nodes) || nodes.length === 0) return Array.isArray(nodes) ? nodes : [];
  const streamEntries = Object.entries(videoStreams || {});
  if (streamEntries.length === 0) return nodes;

  const byTopicKey = new Map<string, Array<any>>();
  const bySubjectKey = new Map<string, Array<any>>();
  const streamByAsset = new Map<string, StoredVideoStream>();

  for (const [assetKey, entry] of streamEntries) {
    if (!assetKey.startsWith(`parmar:${courseId}:`)) continue;
    streamByAsset.set(assetKey, entry);
    const parts = assetKey.split(':');
    const videoId = parts[2] || '';
    const subjectId = parts[3] || '';
    const topicId = parts[4] || '';
    if (!videoId || videoId === 'demo') continue;
    const videoObj = {
      title: entry.title || 'Lecture',
      asset: assetKey,
      ...(/\blive\b|लाइव/i.test(entry.title || '') ? { isLive: true } : {}),
      ...(entry.isDemo ? { isDemo: true } : {}),
      ...(entry.thumbnail ? { thumbnail: entry.thumbnail } : {}),
      ...(entry.duration ? { duration: entry.duration } : {}),
      ...(entry.dateAndTime ? { dateAndTime: entry.dateAndTime } : {}),
      ...(entry.pdfLink ? { pdfLink: entry.pdfLink } : {})
    };
    if (subjectId && subjectId !== '0' && topicId && topicId !== '0' && topicId !== '-1') {
      const tKey = `top_${subjectId}_${topicId}`;
      const list = byTopicKey.get(tKey) || [];
      list.push(videoObj);
      byTopicKey.set(tKey, list);
    } else if (subjectId && subjectId !== '0') {
      const sKey = `sub_${subjectId}`;
      const list = bySubjectKey.get(sKey) || [];
      list.push(videoObj);
      bySubjectKey.set(sKey, list);
    }
  }

  const attachVideos = (existing: any[], additions: any[]) => {
    const out = Array.isArray(existing) ? [...existing] : [];
    const seen = new Set(out.map((v) => String(v?.asset || '').trim()).filter(Boolean));
    for (const add of additions) {
      if (!seen.has(add.asset)) {
        seen.add(add.asset);
        out.push(add);
      }
    }
    return out;
  };

  const enrichVideo = (v: any) => {
    if (!v || !v.asset) return v;
    const entry = streamByAsset.get(String(v.asset).trim());
    if (!entry) return v;
    return {
      ...v,
      ...(!v.thumbnail && entry.thumbnail ? { thumbnail: entry.thumbnail } : {}),
      ...(!v.duration && entry.duration ? { duration: entry.duration } : {}),
      ...(!v.dateAndTime && entry.dateAndTime ? { dateAndTime: entry.dateAndTime } : {}),
      ...(!v.pdfLink && entry.pdfLink ? { pdfLink: entry.pdfLink } : {}),
      ...(!v.isDemo && entry.isDemo ? { isDemo: true } : {})
    };
  };

  const attachedAssets = new Set<string>();
  const walk = (list: any[]): any[] =>
    list.map((node) => {
      if (!node || typeof node !== 'object') return node;
      const children = Array.isArray(node.children) ? walk(node.children) : [];
      let videos = Array.isArray(node.videos) ? node.videos : [];
      const nodeId = String(node.id || '');
      if (byTopicKey.has(nodeId)) {
        videos = attachVideos(videos, byTopicKey.get(nodeId)!);
      } else if (bySubjectKey.has(nodeId) && children.length === 0) {
        videos = attachVideos(videos, bySubjectKey.get(nodeId)!);
      }
      videos = videos.map(enrichVideo);
      for (const v of videos) {
        if (v?.asset) attachedAssets.add(String(v.asset).trim());
      }
      const pdfs = Array.isArray(node.pdfs) ? node.pdfs : [];
      const derivedThumb =
        node.thumbnail ||
        videos.find((v: any) => v?.thumbnail)?.thumbnail ||
        children.find((c: any) => c?.thumbnail)?.thumbnail;
      return {
        ...node,
        ...(derivedThumb ? { thumbnail: derivedThumb } : {}),
        children,
        videos,
        pdfs,
        total_items: children.length + videos.length + pdfs.length
      };
    });

  const reconciled = walk(nodes);

  // Attach any remaining course streams whose folder was not yet present in the tree
  const orphanVideos: Array<{ title: string; asset: string; isLive?: boolean }> = [];
  for (const [assetKey, entry] of streamEntries) {
    if (!assetKey.startsWith(`parmar:${courseId}:`)) continue;
    const parts = assetKey.split(':');
    const videoId = parts[2] || '';
    if (!videoId || videoId === 'demo' || attachedAssets.has(assetKey)) continue;
    attachedAssets.add(assetKey);
    orphanVideos.push({
      title: entry.title || 'Lecture',
      asset: assetKey,
      ...(/\blive\b|लाइव/i.test(entry.title || '') ? { isLive: true } : {})
    });
  }

  if (orphanVideos.length > 0) {
    const bucketId = `parmar_lectures_${courseId}`;
    const existingIdx = reconciled.findIndex((n) => String(n?.id || '') === bucketId);
    if (existingIdx >= 0) {
      const existingNode = reconciled[existingIdx];
      const mergedVideos = attachVideos(existingNode.videos || [], orphanVideos);
      reconciled[existingIdx] = {
        ...existingNode,
        videos: mergedVideos,
        total_items: (existingNode.children?.length || 0) + mergedVideos.length + (existingNode.pdfs?.length || 0)
      };
    } else {
      reconciled.push({
        id: bucketId,
        name: 'Batch Lectures',
        children: [],
        videos: orphanVideos,
        pdfs: [],
        tests: [],
        total_items: orphanVideos.length
      });
    }
  }

  return reconciled;
}

function isPublicOnlyTree(nodes: any[]): boolean {
  if (!Array.isArray(nodes) || nodes.length === 0) return true;
  return nodes.every((node) => {
    const id = String(node?.id || '');
    return (
      id.startsWith('parmar_free_videos_') ||
      id.startsWith('parmar_free_pdfs_') ||
      id.startsWith('parmar_overview_') ||
      id.startsWith('parmar_public_folder_')
    );
  });
}

// Persistent in-memory + disk-backed datastore for all synced Parmar batches
let syncedDb: SyncedDatabase = loadSyncedDb();

function loadSyncedDb(): SyncedDatabase {
  try {
    if (fs.existsSync(SYNCED_DB_PATH)) {
      const raw = JSON.parse(fs.readFileSync(SYNCED_DB_PATH, 'utf-8'));
      if (raw && typeof raw === 'object' && raw.batches && typeof raw.batches === 'object') {
        for (const [cid, record] of Object.entries<any>(raw.batches)) {
          if (record && Array.isArray(record.tree) && record.videoStreams) {
            record.tree = reconcileTreeWithStoredStreams(record.tree, record.videoStreams, cid);
          }
          if (record?.course) {
            // Heal legacy entries that marked demo-only or partially-loaded trees as synced
            if (isPublicOnlyTree(record.tree || []) || treeHasUnloadedFolders(record.tree || [])) {
              record.course.synced = false;
            }
          }
        }
        return {
          updatedAt: Number(raw.updatedAt) || Date.now(),
          batches: raw.batches
        };
      }
    }
  } catch {
    // fallback to clean store
  }
  return { updatedAt: Date.now(), batches: {} };
}

function saveSyncedDb(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${SYNCED_DB_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(syncedDb), 'utf-8');
    fs.renameSync(tmpPath, SYNCED_DB_PATH);
  } catch {
    // Keep in-memory syncedDb if filesystem is read-only
  }
}

let cloudHydrationPromise: Promise<void> | null = null;
let cloudHydratedOnce = false;

async function hydrateSyncedDbFromCloud(force = false): Promise<void> {
  if (cloudHydratedOnce && !force) return;
  if (cloudHydrationPromise) return cloudHydrationPromise;

  cloudHydrationPromise = (async () => {
    try {
      const cloudBatches = await loadAllCloudBatches();
      let changed = false;

      for (const [cid, cloudRecord] of Object.entries(cloudBatches)) {
        const local = syncedDb.batches[cid];
        const reconciledCloudTree = reconcileTreeWithStoredStreams(
          cloudRecord.tree || [],
          cloudRecord.videoStreams || {},
          cid
        );
        const cloudIsFullySynced =
          Boolean(cloudRecord.course?.synced) &&
          !isPublicOnlyTree(reconciledCloudTree) &&
          !treeHasUnloadedFolders(reconciledCloudTree);

        if (!local) {
          syncedDb.batches[cid] = {
            course: { ...cloudRecord.course, synced: cloudIsFullySynced },
            tree: reconciledCloudTree,
            videoStreams: cloudRecord.videoStreams || {},
            syncedAt: cloudRecord.syncedAt || Date.now()
          };
          changed = true;
        } else if (
          (cloudRecord.syncedAt > (local.syncedAt || 0) &&
            (reconciledCloudTree.length > 0 || Object.keys(cloudRecord.videoStreams || {}).length > 0)) ||
          (reconciledCloudTree.length > local.tree.length && !treeHasUnloadedFolders(reconciledCloudTree))
        ) {
          const mergedStreams = { ...(local.videoStreams || {}), ...(cloudRecord.videoStreams || {}) };
          const mergedTree = reconcileTreeWithStoredStreams(
            mergeCourseTrees(reconciledCloudTree, local.tree || []),
            mergedStreams,
            cid
          );
          const mergedCourse = mergeCourseRecords(local.course, cloudRecord.course);
          mergedCourse.synced =
            (Boolean(local.course?.synced) || cloudIsFullySynced) &&
            !isPublicOnlyTree(mergedTree) &&
            !treeHasUnloadedFolders(mergedTree);
          syncedDb.batches[cid] = {
            course: mergedCourse,
            tree: mergedTree,
            videoStreams: mergedStreams,
            syncedAt: Math.max(local.syncedAt || 0, cloudRecord.syncedAt || 0)
          };
          changed = true;
        }
      }

      if (changed) {
        syncedDb.updatedAt = Date.now();
        saveSyncedDb();
      }

      // Seed any already-synced local batches not yet present in Firebase so first deploy has them in cloud too
      const missingInCloud = Object.entries(syncedDb.batches).filter(
        ([cid, rec]) => !cloudBatches[cid] && (rec.tree?.length > 0 || Object.keys(rec.videoStreams || {}).length > 0)
      );
      for (const [cid, rec] of missingInCloud) {
        await saveCloudBatch(cid, rec).catch(() => false);
      }

      cloudHydratedOnce = true;
    } catch {
      // Non-fatal if offline
    } finally {
      cloudHydrationPromise = null;
    }
  })();

  return cloudHydrationPromise;
}

function isValidCourseId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(String(id || '').trim());
}

function isValidFolderId(id: string): boolean {
  return /^[a-zA-Z0-9_.:-]{1,128}$/.test(String(id || '').trim());
}

function sanitizeHttpUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  } else if (ipType === 6) {
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function validateSafeProxyUrl(rawUrl: unknown): URL | null {
  const safeStr = sanitizeHttpUrl(rawUrl);
  if (!safeStr) return null;
  try {
    const parsed = new URL(safeStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrBlockedHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function extractRequestBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token && token !== 'null' && token !== 'undefined') {
      return token;
    }
  }
  return null;
}

function parseRequestCookies(req: express.Request): Record<string, string> {
  const raw = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const https = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    https ? 'SameSite=None' : 'SameSite=Lax'
  ];
  if (https) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    https ? 'SameSite=None' : 'SameSite=Lax'
  ];
  if (https) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function deriveUserIdFromAccount(accountIdentifier: string): string {
  const trimmed = accountIdentifier.trim();
  if (/^\d{3,12}$/.test(trimmed)) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) {
    return digits;
  }
  const digest = crypto.createHash('sha256').update(trimmed.toLowerCase()).digest('hex');
  return `usr_${digest.slice(0, 12)}`;
}

function signSessionToken(sessionId: string, userId: string, expiresAt: number): string {
  const payload = Buffer.from(
    JSON.stringify({ sid: sessionId, uid: userId, iat: Date.now(), exp: expiresAt }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `l2r.${payload}.${sig}`;
}

function verifyServerSessionToken(token: string | null | undefined): ServerAuthSession | null {
  if (!token || typeof token !== 'string' || !token.startsWith('l2r.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed?.sid || typeof parsed.exp !== 'number' || Date.now() >= parsed.exp) {
      if (parsed?.sid) sessionStore.delete(String(parsed.sid));
      return null;
    }
    const stored = sessionStore.get(String(parsed.sid));
    if (!stored || stored.expiresAt <= Date.now()) {
      if (stored) sessionStore.delete(stored.sessionId);
      return null;
    }
    return stored;
  } catch {
    return null;
  }
}

function pruneExpiredSessions(): void {
  if (sessionStore.size < 200) return;
  const now = Date.now();
  for (const [sid, sess] of sessionStore.entries()) {
    if (sess.expiresAt <= now) {
      sessionStore.delete(sid);
    }
  }
}

function issueServerSession(params: {
  userId: string;
  user: SessionUserProfile;
  upstreamToken?: string | null;
  refreshToken?: string | null;
  tokenExpiresAt?: number;
  deviceId?: string | null;
  username?: string | null;
  upstreamUserId?: string | null;
}): ServerAuthSession {
  pruneExpiredSessions();
  const sessionId = crypto.randomBytes(24).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const sessionToken = signSessionToken(sessionId, params.userId, expiresAt);
  const session: ServerAuthSession = {
    sessionId,
    sessionToken,
    userId: params.userId,
    ...(params.upstreamToken ? { upstreamToken: params.upstreamToken } : {}),
    ...(params.refreshToken ? { refreshToken: params.refreshToken } : {}),
    ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
    ...(params.deviceId ? { deviceId: params.deviceId } : {}),
    ...(params.username ? { username: params.username } : {}),
    ...(params.upstreamUserId ? { upstreamUserId: params.upstreamUserId } : {}),
    user: {
      ...params.user,
      ...(params.username ? { username: params.username } : {})
    },
    createdAt: Date.now(),
    expiresAt
  };
  sessionStore.set(sessionId, session);
  return session;
}

async function persistSessionToCloud(session: ServerAuthSession): Promise<void> {
  await saveCloudSession({
    sessionId: session.sessionId,
    sessionTokenHash: hashSessionToken(session.sessionToken),
    userId: session.userId,
    ...(session.upstreamUserId ? { upstreamUserId: session.upstreamUserId } : {}),
    ...(session.upstreamToken ? { upstreamToken: session.upstreamToken } : {}),
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
    ...(session.tokenExpiresAt ? { tokenExpiresAt: session.tokenExpiresAt } : {}),
    ...(session.deviceId ? { deviceId: session.deviceId } : {}),
    ...(session.username ? { username: session.username } : {}),
    user: session.user,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    updatedAt: Date.now()
  }).catch(() => false);
}

function verifyMutationOrigin(req: express.Request): boolean {
  // Requests authenticated via explicit Bearer header or custom X-Requested-With header are protected from cross-site form CSRF
  if (extractRequestBearerToken(req) || req.headers['x-requested-with']) {
    return true;
  }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer : '';
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!rawHost) return false;
  const checkUrl = origin || referer;
  if (!checkUrl) return false;
  try {
    return new URL(checkUrl).host === rawHost;
  } catch {
    return false;
  }
}

function decodeJwtPayload(token: string): Record<string, any> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf-8'));
  } catch {
    return null;
  }
}

function extractJwtExpiryMs(token: string | null | undefined): number | undefined {
  if (!token || typeof token !== 'string') return undefined;
  const payload = decodeJwtPayload(token);
  if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
    return payload.exp * 1000;
  }
  return undefined;
}

function isJwtExpired(token: string): boolean {
  const payload = decodeJwtPayload(token);
  if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
    return Date.now() >= payload.exp * 1000 - 10_000;
  }
  return false;
}

function extractUserIdFromJwt(token: string | null): string | null {
  if (!token) return null;
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload !== 'object') return null;
  const candidate = payload.userid ?? payload.user_id ?? payload.userId ?? payload.id ?? payload.sub;
  if (candidate !== undefined && candidate !== null && String(candidate).trim()) {
    return String(candidate).trim();
  }
  return null;
}

function extractUpstreamTokensFromPayload(json: any): {
  upstreamToken: string;
  refreshToken: string;
  tokenExpiresAt: number;
} {
  const data = Array.isArray(json?.data) ? json.data[0] || {} : json?.data || {};
  const upstreamToken = String(
    data?.token || data?.jwt || data?.access_token || data?.accessToken || json?.token || json?.access_token || ''
  ).trim();
  const refreshToken = String(
    data?.refresh_token ||
      data?.refreshToken ||
      data?.jwt_refresh_token ||
      json?.refresh_token ||
      json?.refreshToken ||
      ''
  ).trim();
  const tokenExpiresAt =
    extractJwtExpiryMs(upstreamToken) ?? Date.now() + 90 * 24 * 60 * 60 * 1000;
  return { upstreamToken, refreshToken, tokenExpiresAt };
}

const TOKEN_REFRESH_LEAD_MS = 7 * 24 * 60 * 60 * 1000;
const lastUpstreamRefreshAttempt = new Map<string, number>();

async function ensureFreshUpstreamToken(
  session: ServerAuthSession,
  forceAttempt = false
): Promise<boolean> {
  if (!session.upstreamToken || !session.upstreamUserId) return false;
  const expMs = extractJwtExpiryMs(session.upstreamToken) ?? session.tokenExpiresAt;
  const nearingExpiry = typeof expMs === 'number' && Date.now() >= expMs - TOKEN_REFRESH_LEAD_MS;
  if (!forceAttempt && !nearingExpiry) return false;

  const userKey = session.upstreamUserId;
  const lastTry = lastUpstreamRefreshAttempt.get(userKey) || 0;
  if (!forceAttempt && Date.now() - lastTry < 60 * 1000) {
    return false;
  }
  lastUpstreamRefreshAttempt.set(userKey, Date.now());

  // 1. Check Firebase in case another session/domain already stored a fresher upstream token
  const cloudAcc = await getCloudAccountByUserId(userKey).catch(() => null);
  if (cloudAcc?.upstreamToken && cloudAcc.upstreamToken !== session.upstreamToken) {
    const cloudExp = extractJwtExpiryMs(cloudAcc.upstreamToken) ?? cloudAcc.tokenExpiresAt ?? 0;
    const currentExp = expMs ?? 0;
    if (cloudExp > Math.max(currentExp, Date.now() + 10_000)) {
      session.upstreamToken = cloudAcc.upstreamToken;
      session.refreshToken = cloudAcc.refreshToken || session.refreshToken;
      session.tokenExpiresAt = cloudExp;
      sessionStore.set(session.sessionId, session);
      await persistSessionToCloud(session);
      return true;
    }
  }

  const candidateRefreshToken = session.refreshToken || cloudAcc?.refreshToken || '';
  if (!candidateRefreshToken) return false;

  const authHeaders = buildAppxAuthHeaders(session.upstreamToken, session.upstreamUserId);
  const endpoints = [
    { url: `${PARMAR_API_BASE}/post/refreshToken`, method: 'POST' },
    { url: `${PARMAR_API_BASE}/post/refresh_token`, method: 'POST' },
    { url: `${PARMAR_API_BASE}/post/renewToken`, method: 'POST' },
    {
      url: `${PARMAR_API_BASE}/get/refreshToken?refresh_token=${encodeURIComponent(candidateRefreshToken)}&userid=${encodeURIComponent(session.upstreamUserId)}`,
      method: 'GET'
    }
  ];

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {
        method: ep.method,
        headers:
          ep.method === 'POST'
            ? { ...authHeaders, 'Content-Type': 'application/x-www-form-urlencoded' }
            : authHeaders,
        ...(ep.method === 'POST'
          ? {
              body: new URLSearchParams({
                refresh_token: candidateRefreshToken,
                userid: session.upstreamUserId,
                device_id: session.deviceId || getStableDeviceId(session.upstreamUserId)
              }).toString()
            }
          : {}),
        signal: AbortSignal.timeout(6000)
      });
      if (!res.ok) continue;
      const json: any = await res.json().catch(() => null);
      const { upstreamToken: newToken, refreshToken: newRefresh, tokenExpiresAt } =
        extractUpstreamTokensFromPayload(json);
      if (newToken && newToken !== session.upstreamToken) {
        session.upstreamToken = newToken;
        session.refreshToken = newRefresh || candidateRefreshToken;
        session.tokenExpiresAt = tokenExpiresAt;
        sessionStore.set(session.sessionId, session);
        await Promise.all([
          persistSessionToCloud(session),
          saveCloudAccountTokens({
            upstreamUserId: session.upstreamUserId,
            upstreamToken: newToken,
            refreshToken: session.refreshToken,
            tokenExpiresAt,
            deviceId: session.deviceId,
            username: session.username,
            user: session.user,
            updatedAt: Date.now()
          })
        ]).catch(() => {});
        return true;
      }
    } catch {
      // Try next refresh endpoint
    }
  }

  return false;
}

async function resolveServerSessionToken(
  token: string | null | undefined
): Promise<ServerAuthSession | null> {
  const mem = verifyServerSessionToken(token);
  if (mem) return mem;

  if (!token || typeof token !== 'string' || !token.startsWith('l2r.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;

  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const sid = typeof parsed?.sid === 'string' ? parsed.sid.trim() : '';
    if (!/^[a-f0-9]{16,96}$/.test(sid)) return null;

    const cloud = await getCloudSession(sid);
    if (!cloud || !cloud.expiresAt || cloud.expiresAt <= Date.now()) {
      return null;
    }
    const candidateHash = hashSessionToken(token);
    if (!verifyPinConstantTime(cloud.sessionTokenHash, candidateHash)) {
      return null;
    }

    const restored: ServerAuthSession = {
      sessionId: cloud.sessionId,
      sessionToken: token,
      userId: cloud.userId,
      ...(cloud.upstreamUserId ? { upstreamUserId: cloud.upstreamUserId } : {}),
      ...(cloud.upstreamToken ? { upstreamToken: cloud.upstreamToken } : {}),
      ...(cloud.refreshToken ? { refreshToken: cloud.refreshToken } : {}),
      ...(cloud.tokenExpiresAt ? { tokenExpiresAt: cloud.tokenExpiresAt } : {}),
      ...(cloud.deviceId ? { deviceId: cloud.deviceId } : {}),
      ...(cloud.username ? { username: cloud.username } : {}),
      user: {
        ...cloud.user,
        ...(cloud.username ? { username: cloud.username } : {})
      },
      createdAt: cloud.createdAt,
      expiresAt: cloud.expiresAt
    };
    sessionStore.set(sid, restored);
    return restored;
  } catch {
    return null;
  }
}

async function resolveAuthContext(req: express.Request): Promise<{
  token: string | null;
  userId: string | null;
  appSession: ServerAuthSession | null;
}> {
  const bearerToken = extractRequestBearerToken(req);
  const cookies = parseRequestCookies(req);
  const cookieToken = cookies[SESSION_COOKIE_NAME] || null;

  const appSession =
    (await resolveServerSessionToken(bearerToken)) ||
    (await resolveServerSessionToken(cookieToken));

  const envToken = process.env.PARMAR_TOKEN?.trim() || null;
  const envUserId = process.env.PARMAR_USER_ID?.trim() || null;

  const headerUserId = req.headers['x-user-id'];
  const cleanHeaderUserId =
    typeof headerUserId === 'string' && headerUserId.trim() && headerUserId !== 'null'
      ? headerUserId.trim()
      : null;

  if (appSession) {
    if (appSession.upstreamToken && appSession.upstreamUserId) {
      await ensureFreshUpstreamToken(appSession).catch(() => false);
    }
    const upstreamToken = appSession.upstreamToken || envToken;
    const resolvedUserId =
      appSession.upstreamUserId ||
      appSession.userId ||
      cleanHeaderUserId ||
      extractUserIdFromJwt(upstreamToken) ||
      envUserId;
    return {
      token: upstreamToken,
      userId: resolvedUserId,
      appSession
    };
  }

  const directAppxToken = bearerToken && !bearerToken.startsWith('l2r.') ? bearerToken : null;
  const token = directAppxToken || envToken;
  const userId = cleanHeaderUserId || extractUserIdFromJwt(token) || envUserId;

  return { token, userId, appSession: null };
}

function extractAuthContext(req: express.Request): {
  token: string | null;
  userId: string | null;
  appSession: ServerAuthSession | null;
} {
  const bearerToken = extractRequestBearerToken(req);
  const cookies = parseRequestCookies(req);
  const cookieToken = cookies[SESSION_COOKIE_NAME] || null;

  const appSession =
    verifyServerSessionToken(bearerToken) || verifyServerSessionToken(cookieToken);

  const envToken = process.env.PARMAR_TOKEN?.trim() || null;
  const envUserId = process.env.PARMAR_USER_ID?.trim() || null;

  const headerUserId = req.headers['x-user-id'];
  const cleanHeaderUserId =
    typeof headerUserId === 'string' && headerUserId.trim() && headerUserId !== 'null'
      ? headerUserId.trim()
      : null;

  if (appSession) {
    const upstreamToken = appSession.upstreamToken || envToken;
    const resolvedUserId =
      appSession.upstreamUserId ||
      appSession.userId ||
      cleanHeaderUserId ||
      extractUserIdFromJwt(upstreamToken) ||
      envUserId;
    return {
      token: upstreamToken,
      userId: resolvedUserId,
      appSession
    };
  }

  // Backward-compatible direct Appx JWT header fallback
  const directAppxToken = bearerToken && !bearerToken.startsWith('l2r.') ? bearerToken : null;
  const token = directAppxToken || envToken;
  const userId = cleanHeaderUserId || extractUserIdFromJwt(token) || envUserId;

  return { token, userId, appSession: null };
}

function buildAppxAuthHeaders(token: string | null, userId: string | null): Record<string, string> {
  const headers: Record<string, string> = { ...APPX_BASE_HEADERS };
  if (token) {
    headers.Authorization = token;
  }
  if (userId) {
    headers['User-ID'] = userId;
  }
  return headers;
}

function decryptAppxField(rawVal: unknown): string {
  if (typeof rawVal !== 'string') return '';
  const trimmed = rawVal.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const colonIdx = trimmed.indexOf(':');
  const cipherPart = colonIdx >= 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
  const ivPart = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '';
  if (!cipherPart || !/^[A-Za-z0-9+/=]+$/.test(cipherPart)) {
    return trimmed;
  }

  let ivBuf = APPX_DEFAULT_IV;
  if (ivPart && /^[A-Za-z0-9+/=]+$/.test(ivPart)) {
    try {
      const decodedIv = Buffer.from(ivPart, 'base64');
      if (decodedIv.length === 16) {
        ivBuf = decodedIv;
      }
    } catch {
      // Fallback to default IV
    }
  }

  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', APPX_DEFAULT_KEY, ivBuf);
    let decrypted = decipher.update(cipherPart, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted.replace(/\0+$/g, '').trim();
  } catch {
    return '';
  }
}

function sanitizeValidMediaUrl(rawVal: unknown): string | undefined {
  const safe = sanitizeHttpUrl(rawVal);
  if (!safe) return undefined;
  try {
    const host = new URL(safe).hostname.toLowerCase();
    if (host === 'pdflink.com' || host.endsWith('.pdflink.com') || host === 'pdflink.in') {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return safe;
}

function registerEncryptedPdfMeta(url: string | undefined, versionRaw: unknown, keyRaw: unknown): void {
  if (!url) return;
  const ver = String(versionRaw || '').trim();
  const rawKey = String(keyRaw || '').trim();
  const decKey = rawKey ? decryptAppxField(rawKey) || rawKey : '';
  if ((ver === '1' || ver === '2') && decKey) {
    encryptedPdfMetaMap.set(url, { version: ver, key: decKey });
    try {
      const u = new URL(url);
      encryptedPdfMetaMap.set(`${u.hostname}${u.pathname}`, { version: ver, key: decKey });
      encryptedPdfMetaMap.set(u.pathname, { version: ver, key: decKey });
    } catch {
      // ignore
    }
  }
}

function getEncryptedPdfMeta(targetUrl: URL): EncryptedPdfMeta | undefined {
  return (
    encryptedPdfMetaMap.get(targetUrl.href) ||
    encryptedPdfMetaMap.get(`${targetUrl.hostname}${targetUrl.pathname}`) ||
    encryptedPdfMetaMap.get(targetUrl.pathname)
  );
}

function normalizeYouTubeEmbed(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return `https://www.youtube.com/embed/${trimmed}?autoplay=1&rel=0`;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    let ytId: string | null = null;
    if (host === 'youtu.be') {
      ytId = parsed.pathname.split('/').filter(Boolean)[0] || null;
    } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (parsed.pathname === '/watch') {
        ytId = parsed.searchParams.get('v');
      } else if (
        parsed.pathname.startsWith('/embed/') ||
        parsed.pathname.startsWith('/live/') ||
        parsed.pathname.startsWith('/shorts/')
      ) {
        ytId = parsed.pathname.split('/')[2] || null;
      }
    }
    if (ytId && /^[a-zA-Z0-9_-]{11}$/.test(ytId)) {
      return `https://www.youtube.com/embed/${ytId}?autoplay=1&rel=0`;
    }
  } catch {
    // ignore
  }
  return null;
}

function classifyPlayableUrl(rawUrl: string, ytFlag = 0): ResolvedStreamCandidate | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (Number(ytFlag) === 1 || /^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    const ytEmbed = normalizeYouTubeEmbed(trimmed);
    if (ytEmbed) {
      return { stream_type: 'youtube', url: ytEmbed };
    }
  }

  const safeUrl = sanitizeHttpUrl(trimmed);
  if (!safeUrl) return null;

  const ytEmbed = normalizeYouTubeEmbed(safeUrl);
  if (ytEmbed) {
    return { stream_type: 'youtube', url: ytEmbed };
  }

  const lowerPath = (() => {
    try {
      return new URL(safeUrl).pathname.toLowerCase();
    } catch {
      return safeUrl.toLowerCase();
    }
  })();

  if (lowerPath.includes('.m3u8') || safeUrl.toLowerCase().includes('.m3u8')) {
    return { stream_type: 'hls', url: safeUrl };
  }
  if (lowerPath.includes('.mp4') || lowerPath.includes('.webm') || lowerPath.includes('.mov')) {
    return { stream_type: 'mp4', url: safeUrl };
  }
  return { stream_type: 'direct', url: safeUrl };
}

function extractAppxCookieHeader(item: any): string | undefined {
  const key = typeof item?.cookie_key === 'string' ? item.cookie_key.trim() : '';
  const val = typeof item?.cookie_value === 'string' ? item.cookie_value.trim() : '';
  if (!val) return undefined;
  if (key && !val.startsWith(`${key}=`)) {
    return `${key}=${val}`;
  }
  return val.includes('=') ? val : `Edge-Cache-Cookie=${val}`;
}

function registerProxyStreamAuth(cookieHeader?: string): string | undefined {
  if (!cookieHeader) return undefined;
  if (streamProxyAuthMap.size > 500) {
    const now = Date.now();
    for (const [k, v] of streamProxyAuthMap.entries()) {
      if (v.expiresAt <= now) streamProxyAuthMap.delete(k);
    }
    if (streamProxyAuthMap.size > 500) {
      const oldest = streamProxyAuthMap.keys().next().value;
      if (oldest) streamProxyAuthMap.delete(oldest);
    }
  }
  const sk = crypto.createHash('sha256').update(cookieHeader).digest('hex').slice(0, 24);
  streamProxyAuthMap.set(sk, {
    cookieHeader,
    expiresAt: Date.now() + 2 * 60 * 60 * 1000
  });
  return sk;
}

function buildPlayerIframeUrl(item: any): string | null {
  const token = typeof item?.video_player_token === 'string' ? item.video_player_token.trim() : '';
  const rawPlayerUrl = typeof item?.video_player_url === 'string' ? item.video_player_url.trim() : '';

  // Placeholder '1234' with empty token= in course_class_freecontentv2 is not playable directly
  if (!token || (token === '1234' && (!rawPlayerUrl || /[?&]token=$/i.test(rawPlayerUrl)))) {
    if (rawPlayerUrl && !/[?&]token=$/i.test(rawPlayerUrl)) {
      return sanitizeHttpUrl(rawPlayerUrl) || null;
    }
    return null;
  }

  try {
    const fallbackBase = `https://player.akamai.net.in/${Number(item?.uhs_version) >= 3 ? 'secure-player-v3' : 'secure-player'}`;
    const targetUrl = new URL(sanitizeHttpUrl(rawPlayerUrl) || fallbackBase);
    targetUrl.searchParams.set('token', token);
    targetUrl.searchParams.delete('isMobile');
    return targetUrl.toString();
  } catch {
    return null;
  }
}

function parseHlsQualitiesFromPlaylist(playlistText: string): Array<{ quality: string; path: string }> {
  if (typeof playlistText !== 'string' || !playlistText.includes('#EXT-X-STREAM-INF:')) {
    return [];
  }
  const cleaned = playlistText.replace(/(\r\n|\n|\r)/gm, '').replace('#EXTM3U', '');
  const parts = cleaned.split('#EXT-X-STREAM-INF:');
  const entries: Array<{ quality: string; path: string }> = [];
  for (const part of parts) {
    if (!part) continue;
    const fields = part.split(',');
    const urlLine = (fields[fields.length - 1] || '').replace('CLOSED-CAPTIONS=NONE', '').trim();
    if (!/^https?:\/\//i.test(urlLine)) continue;
    const resField = fields.find((f) => f.includes('RESOLUTION=')) || '';
    const height = resField.replace('RESOLUTION=', '').split('x')[1] || 'HLS';
    entries.push({ quality: height, path: urlLine });
  }
  return entries;
}

function extractCandidatesFromAppxItem(item: any): ResolvedStreamCandidate[] {
  const candidates: ResolvedStreamCandidate[] = [];
  const seenUrls = new Set<string>();
  const ytFlag = Number(item?.ytFlag || item?.ytFlagWeb || 0);

  const pushUrl = (classified: ResolvedStreamCandidate | null, quality?: string) => {
    if (!classified) return;
    if (seenUrls.has(classified.url)) return;
    seenUrls.add(classified.url);
    candidates.push(quality ? { ...classified, quality } : classified);
  };

  const pushRaw = (val: unknown, quality?: string, forceYt = false) => {
    if (typeof val !== 'string' || !val.trim()) return;
    const dec = decryptAppxField(val) || val.trim();
    const classified = classifyPlayableUrl(dec, forceYt ? 1 : ytFlag);
    pushUrl(classified, quality);

    // Some AppX DRM/HLS URLs contain duplicate ".m3u8.m3u8"; keep trimmed ".m3u8" fallback too
    if (classified && /\.m3u8\.m3u8(\?|$)/i.test(classified.url)) {
      const fixed = classified.url.replace(/\.m3u8\.m3u8(\?|$)/i, '.m3u8$1');
      pushUrl({ ...classified, url: fixed }, quality ? `${quality}-alt` : undefined);
    }
  };

  if (Array.isArray(item?.download_links)) {
    const preferredOrder = ['720p', '480p', '1080p', '360p', '240p', '144p'];
    const sorted = [...item.download_links].sort((a, b) => {
      const qa = preferredOrder.indexOf(String(a?.quality || a?.bitrate || '').toLowerCase());
      const qb = preferredOrder.indexOf(String(b?.quality || b?.bitrate || '').toLowerCase());
      return (qa === -1 ? 99 : qa) - (qb === -1 ? 99 : qb);
    });
    for (const dl of sorted) {
      const q = String(dl?.quality || dl?.bitrate || '');
      pushRaw(dl?.path, q);
      pushRaw(dl?.backup_url, q ? `${q}-b1` : 'Backup 1');
      pushRaw(dl?.backup_url2, q ? `${q}-b2` : 'Backup 2');
    }
  }

  if (Array.isArray(item?.livestream_links)) {
    for (const ls of item.livestream_links) {
      const q = String(ls?.quality || 'Live');
      pushRaw(ls?.path, q);
      if (typeof ls?.path === 'string' && ls.path.includes('?')) {
        const dec = decryptAppxField(ls.path) || ls.path.trim();
        if (dec.includes('?')) pushRaw(dec.split('?')[0], `${q}-clean`);
      }
      pushRaw(ls?.backup_url, `${q}-b1`);
      pushRaw(ls?.backup_url2, `${q}-b2`);
    }
  }

  if (Array.isArray(item?.encrypted_links)) {
    for (const enc of item.encrypted_links) {
      const q = String(enc?.quality || 'Stream');
      pushRaw(enc?.path, q);
      pushRaw(enc?.backup_url, `${q}-b1`);
      pushRaw(enc?.backup_url2, `${q}-b2`);
    }
  }

  if (Array.isArray(item?.webdrm_links)) {
    for (const wd of item.webdrm_links) {
      pushRaw(wd?.path, String(wd?.quality || 'DRM'));
    }
  }

  pushRaw(item?.hls_stream_url, 'HLS');
  pushRaw(item?.recording_hls, 'Recording');
  pushRaw(item?.download_link, 'Download');
  pushRaw(item?.file_link, 'Primary');
  pushRaw(item?.download_link2, 'Alt');

  if (item?.video_id) {
    const rawVid = decryptAppxField(item.video_id) || String(item.video_id).trim();
    if (rawVid && (ytFlag === 1 || /^[a-zA-Z0-9_-]{11}$/.test(rawVid))) {
      pushRaw(rawVid, 'YouTube', true);
    }
  }

  pushRaw(item?.embed_url, 'Embed');
  const playerUrl = buildPlayerIframeUrl(item);
  if (playerUrl) {
    pushUrl(classifyPlayableUrl(playerUrl, 0), 'Player');
  }

  return candidates;
}

function buildClientPlaybackUrls(
  candidates: ResolvedStreamCandidate[],
  cookieHeader?: string
): {
  primaryType: ResolvedStreamCandidate['stream_type'];
  primaryUrl: string;
  fallbackUrls: string[];
} {
  const orderedUrls: string[] = [];
  const seen = new Set<string>();
  const sk = registerProxyStreamAuth(cookieHeader);
  const makeProxyUrl = (rawUrl: string) =>
    `/api/stream-proxy?url=${encodeURIComponent(rawUrl)}${sk ? `&sk=${encodeURIComponent(sk)}` : ''}`;

  const pushUrl = (u: string) => {
    if (!u || seen.has(u)) return;
    seen.add(u);
    orderedUrls.push(u);
  };

  for (const c of candidates) {
    if (c.stream_type === 'youtube') {
      pushUrl(c.url);
    } else if (c.stream_type === 'hls') {
      // Proxy HLS manifests/segments through same-origin endpoint so CORS, Cookie & Referer headers always succeed
      pushUrl(makeProxyUrl(c.url));
      pushUrl(c.url);
    } else if (c.stream_type === 'mp4') {
      pushUrl(makeProxyUrl(c.url));
      pushUrl(c.url);
    } else {
      pushUrl(c.url);
    }
  }

  return {
    primaryType: candidates[0]?.stream_type || 'direct',
    primaryUrl: orderedUrls[0] || '',
    fallbackUrls: orderedUrls
  };
}

function formatParmarCategory(raw: any): string {
  const combined = `${raw?.exam_category || ''} ${raw?.sub_exam_category || ''} ${raw?.exam_name || ''} ${raw?.course_name || ''}`.toUpperCase();
  const tags: string[] = [];
  if (combined.includes('SSC')) tags.push('SSC');
  if (combined.includes('RAILWAY') || combined.includes('NTPC') || combined.includes('RRB')) tags.push('Railway');
  if (combined.includes('STATE')) tags.push('State Exams');
  if (combined.includes('COMBO')) tags.push('Combo');
  if (tags.length === 0) return 'Parmar Academy';
  return tags.slice(0, 2).join(' · ');
}

function stripHtml(html: unknown): string {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeParmarCourse(raw: any, extras: Partial<NormalizedCourse> = {}): NormalizedCourse | null {
  const id = String(raw?.id ?? raw?.course_id ?? extras.id ?? '').trim();
  if (!id) return null;

  const name = String(raw?.course_name || raw?.title || raw?.name || extras.name || 'Parmar Academy Batch').trim();
  const priceNum = Number(raw?.price);
  const mrpNum = Number(raw?.mrp);
  const price = Number.isFinite(priceNum)
    ? priceNum < 0
      ? 0
      : priceNum
    : extras.price;
  const mrp = Number.isFinite(mrpNum) && mrpNum > 0 ? mrpNum : extras.mrp;
  const isPaid = typeof price === 'number' ? price > 0 : extras.isPaid;

  const features = [
    raw?.course_feature_1,
    raw?.course_feature_2,
    raw?.course_feature_3,
    raw?.course_feature_4,
    raw?.course_feature_5
  ]
    .filter((f) => typeof f === 'string' && f.trim())
    .map((f) => f.trim());

  const thumb =
    sanitizeHttpUrl(raw?.course_thumbnail || raw?.thumbnail || raw?.small_course_logo) ||
    extras.thumbnail ||
    PARMAR_FALLBACK_THUMB;
  const examLogo = sanitizeHttpUrl(raw?.exam_logo || extras.examLogo);
  const rawTeacher = String(raw?.teacher_name || extras.teacherName || '').trim();
  const teacherName = rawTeacher && !rawTeacher.includes('@') ? rawTeacher : extras.teacherName;

  const totalVideos = Number(raw?.video_count ?? raw?.total_videos ?? extras.total_videos ?? 0) || 0;
  const totalPdfs = Number(raw?.pdf_count ?? raw?.total_pdfs ?? extras.total_pdfs ?? 0) || 0;
  const totalTests = Number(raw?.test_count ?? raw?.total_tests ?? extras.total_tests ?? 0) || 0;

  return {
    id,
    name,
    title: name,
    group: formatParmarCategory(raw),
    enrollments: Number(raw?.likes_count ?? raw?.enrollments ?? extras.enrollments ?? 0) || 0,
    total_folders: Number(raw?.total_folders ?? extras.total_folders ?? 0) || 0,
    total_videos: totalVideos,
    total_pdfs: totalPdfs,
    total_tests: totalTests,
    total_content: totalVideos + totalPdfs + totalTests,
    api_url: `/api/course/${encodeURIComponent(id)}`,
    thumbnail: thumb,
    ...(examLogo ? { examLogo } : {}),
    ...(teacherName ? { teacherName } : {}),
    isPaid,
    price,
    mrp,
    enrolled: Boolean(extras.enrolled || Number(raw?.is_purchased) === 1),
    synced: Boolean(raw?.synced ?? extras.synced),
    unlockedForAll: Boolean(raw?.unlockedForAll ?? extras.unlockedForAll),
    ...(raw?.course_description ? { description: stripHtml(raw.course_description).slice(0, 600) } : {}),
    ...(features.length > 0 ? { features } : {}),
    ...(raw?.validity ? { validity: `${raw.validity} ${raw.validity_type || 'MONTHS'}`.trim() } : {})
  };
}

function mergeCourseRecords(existing: NormalizedCourse, incoming: NormalizedCourse): NormalizedCourse {
  return {
    ...existing,
    ...incoming,
    id: existing.id,
    name: incoming.name && incoming.name !== 'Parmar Academy Batch' ? incoming.name : existing.name,
    title: incoming.title || existing.title || existing.name,
    group:
      incoming.group && incoming.group !== 'Parmar Academy'
        ? incoming.group
        : existing.group || 'Parmar Academy',
    total_folders: Math.max(existing.total_folders || 0, incoming.total_folders || 0),
    total_videos: Math.max(existing.total_videos || 0, incoming.total_videos || 0),
    total_pdfs: Math.max(existing.total_pdfs || 0, incoming.total_pdfs || 0),
    total_tests: Math.max(existing.total_tests || 0, incoming.total_tests || 0),
    total_content: Math.max(existing.total_content || 0, incoming.total_content || 0),
    thumbnail: incoming.thumbnail || existing.thumbnail || PARMAR_FALLBACK_THUMB,
    examLogo: incoming.examLogo || existing.examLogo,
    teacherName: incoming.teacherName || existing.teacherName,
    isPaid: incoming.isPaid ?? existing.isPaid,
    price: incoming.price ?? existing.price,
    mrp: incoming.mrp ?? existing.mrp,
    enrolled: Boolean(existing.enrolled || incoming.enrolled),
    synced: Boolean(existing.synced || incoming.synced),
    unlockedForAll: Boolean(existing.unlockedForAll || incoming.unlockedForAll),
    features: incoming.features?.length ? incoming.features : existing.features,
    description: incoming.description || existing.description,
    validity: incoming.validity || existing.validity
  };
}

function mergeCourseTrees(primary: any[], secondary: any[]): any[] {
  if (!Array.isArray(primary) || primary.length === 0) return Array.isArray(secondary) ? secondary : [];
  if (!Array.isArray(secondary) || secondary.length === 0) return primary;

  const secondaryById = new Map<string, any>();
  const secondaryByName = new Map<string, any>();
  for (const node of secondary) {
    if (node?.id) secondaryById.set(String(node.id), node);
    if (node?.name) secondaryByName.set(String(node.name).trim().toLowerCase(), node);
  }

  const usedSecondary = new Set<any>();
  const dedupeVideos = (arr: any[]) => {
    const out: any[] = [];
    const indexByAsset = new Map<string, number>();
    for (const v of arr) {
      if (!v || !v.asset) continue;
      const key = String(v.asset).trim();
      const existingIdx = indexByAsset.get(key);
      if (existingIdx !== undefined) {
        const prev = out[existingIdx];
        out[existingIdx] = {
          ...v,
          ...prev,
          thumbnail: prev.thumbnail || v.thumbnail,
          duration: prev.duration || v.duration,
          dateAndTime: prev.dateAndTime || v.dateAndTime,
          pdfLink: prev.pdfLink || v.pdfLink,
          isDemo: Boolean(prev.isDemo || v.isDemo),
          isLive: Boolean(prev.isLive || v.isLive),
          streamUrl: prev.streamUrl || v.streamUrl,
          streamType: prev.streamType || v.streamType,
          fallbackUrls: prev.fallbackUrls?.length ? prev.fallbackUrls : v.fallbackUrls
        };
        continue;
      }
      indexByAsset.set(key, out.length);
      out.push(v);
    }
    return out;
  };
  const dedupePdfs = (arr: any[]) => {
    const out: any[] = [];
    const seen = new Set<string>();
    for (const p of arr) {
      if (!p || !p.title) continue;
      const key = `${String(p.link || '').trim()}|${String(p.title).trim().toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  };

  const merged = primary.map((pNode) => {
    const sNode =
      (pNode.id && secondaryById.get(String(pNode.id))) ||
      (pNode.name && secondaryByName.get(String(pNode.name).trim().toLowerCase())) ||
      null;
    if (!sNode) return pNode;
    usedSecondary.add(sNode);

    const children = mergeCourseTrees(pNode.children || [], sNode.children || []);
    const videos = dedupeVideos([...(pNode.videos || []), ...(sNode.videos || [])]);
    const pdfs = dedupePdfs([...(pNode.pdfs || []), ...(sNode.pdfs || [])]);
    const tests = pNode.tests?.length ? pNode.tests : sNode.tests || [];

    return {
      ...pNode,
      id: pNode.id || sNode.id,
      name: pNode.name || sNode.name,
      ...(pNode.thumbnail || sNode.thumbnail ? { thumbnail: pNode.thumbnail || sNode.thumbnail } : {}),
      ...(pNode.dateAndTime || sNode.dateAndTime ? { dateAndTime: pNode.dateAndTime || sNode.dateAndTime } : {}),
      children,
      videos,
      pdfs,
      tests,
      total_items: children.length + videos.length + pdfs.length
    };
  });

  for (const sNode of secondary) {
    if (!usedSecondary.has(sNode)) merged.push(sNode);
  }
  return merged;
}

function sanitizeStreamCandidates(candidates: ResolvedStreamCandidate[]): ResolvedStreamCandidate[] {
  const out: ResolvedStreamCandidate[] = [];
  const seen = new Set<string>();
  for (const c of candidates || []) {
    if (!c || typeof c.url !== 'string') continue;
    const cleanUrl = c.url.trim();
    if (!cleanUrl || /[?&]token=$/i.test(cleanUrl) || seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    out.push({ ...c, url: cleanUrl });
  }
  return out;
}

function upsertSyncedBatch(
  course: NormalizedCourse,
  tree: any[],
  streamMap: Record<string, StoredVideoStream>,
  markFullySynced = false
): void {
  const existing = syncedDb.batches[course.id];
  const mergedStreams: Record<string, StoredVideoStream> = {
    ...(existing?.videoStreams || {})
  };
  for (const [assetKey, streamEntry] of Object.entries(streamMap)) {
    const cleanIncoming = sanitizeStreamCandidates(streamEntry.candidates);
    const prev = mergedStreams[assetKey];
    if (!prev) {
      mergedStreams[assetKey] = { ...streamEntry, candidates: cleanIncoming };
    } else {
      const cleanPrev = sanitizeStreamCandidates(prev.candidates);
      const combined = streamEntry.resolvedFromDetails && !prev.resolvedFromDetails
        ? sanitizeStreamCandidates([...cleanIncoming, ...cleanPrev])
        : sanitizeStreamCandidates([...cleanPrev, ...cleanIncoming]);
      mergedStreams[assetKey] = {
        title: streamEntry.title || prev.title,
        ytFlag: streamEntry.ytFlag ?? prev.ytFlag,
        candidates: combined,
        updatedAt: Date.now(),
        resolvedFromDetails: Boolean(streamEntry.resolvedFromDetails || prev.resolvedFromDetails),
        cookieHeader: streamEntry.cookieHeader || prev.cookieHeader,
        freeFlag: streamEntry.freeFlag ?? prev.freeFlag,
        ...(streamEntry.thumbnail || prev.thumbnail ? { thumbnail: streamEntry.thumbnail || prev.thumbnail } : {}),
        ...(streamEntry.duration || prev.duration ? { duration: streamEntry.duration || prev.duration } : {}),
        ...(streamEntry.dateAndTime || prev.dateAndTime ? { dateAndTime: streamEntry.dateAndTime || prev.dateAndTime } : {}),
        ...(streamEntry.pdfLink || prev.pdfLink ? { pdfLink: streamEntry.pdfLink || prev.pdfLink } : {}),
        ...(streamEntry.isDemo || prev.isDemo ? { isDemo: true } : {})
      };
    }
  }

  const rawMergedTree = existing ? mergeCourseTrees(tree, existing.tree) : tree;
  const mergedTree = reconcileTreeWithStoredStreams(rawMergedTree, mergedStreams, course.id);
  const stats = computeTreeStats(mergedTree);

  const hasContent = mergedTree.length > 0 || Object.keys(mergedStreams).length > 0;
  const treeComplete = !isPublicOnlyTree(mergedTree) && !treeHasUnloadedFolders(mergedTree);
  const isFullySynced = Boolean((markFullySynced || existing?.course.synced) && treeComplete && hasContent);

  const mergedCourse: NormalizedCourse = {
    ...(existing ? mergeCourseRecords(existing.course, course) : course),
    total_folders: Math.max(course.total_folders || 0, existing?.course.total_folders || 0, stats.folders),
    total_videos: Math.max(course.total_videos || 0, existing?.course.total_videos || 0, stats.videos),
    total_pdfs: Math.max(course.total_pdfs || 0, existing?.course.total_pdfs || 0, stats.pdfs),
    total_tests: Math.max(course.total_tests || 0, existing?.course.total_tests || 0, stats.tests),
    synced: isFullySynced,
    unlockedForAll: Boolean(existing?.course.unlockedForAll || hasContent)
  };

  syncedDb.batches[course.id] = {
    course: mergedCourse,
    tree: mergedTree,
    videoStreams: mergedStreams,
    syncedAt: Date.now()
  };
  syncedDb.updatedAt = Date.now();
  saveSyncedDb();

  // Persist synced batch curriculum & stream map in Firebase for instant cross-domain loading
  if (mergedTree.length > 0 || Object.keys(mergedStreams).length > 0) {
    saveCloudBatch(course.id, syncedDb.batches[course.id]).catch(() => false);
  }

  // Invalidate stale public/user caches for this batch so all users see updated tree immediately
  for (const key of courseDetailCache.keys()) {
    if (key.startsWith(`${course.id}:`)) {
      courseDetailCache.delete(key);
    }
  }
}

const MAX_CONCURRENT_APPX = 4;
const APPX_MIN_INTERVAL_MS = 45;
let appxInFlight = 0;
let appxLastStartMs = 0;
let appxCooldownUntil = 0;
const appxWaitQueue: Array<() => void> = [];

async function acquireAppxSlot(): Promise<void> {
  while (appxInFlight >= MAX_CONCURRENT_APPX) {
    await new Promise<void>((resolve) => appxWaitQueue.push(resolve));
  }
  appxInFlight++;
  const now = Date.now();
  const targetStart = Math.max(appxLastStartMs + APPX_MIN_INTERVAL_MS, appxCooldownUntil);
  const waitMs = Math.max(0, targetStart - now);
  appxLastStartMs = now + waitMs;
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

function releaseAppxSlot(): void {
  appxInFlight = Math.max(0, appxInFlight - 1);
  const next = appxWaitQueue.shift();
  if (next) next();
}

async function fetchJsonWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000,
  retries = 2
): Promise<any | null> {
  const isAppx = url.startsWith(PARMAR_API_BASE);
  for (let attempt = 0; attempt <= retries; attempt++) {
    let slotHeld = false;
    if (isAppx) {
      await acquireAppxSlot();
      slotHeld = true;
    }
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if ((res.status === 429 || res.status === 502 || res.status === 503) && attempt < retries) {
        const retryAfter = Number(res.headers.get('retry-after') || '0');
        const backoffMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : 900 * (attempt + 1);
        if (isAppx) {
          appxCooldownUntil = Math.max(appxCooldownUntil, Date.now() + backoffMs);
          if (slotHeld) {
            releaseAppxSlot();
            slotHeld = false;
          }
        }
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      if (!res.ok) return null;
      const text = await res.text();
      if (!text) return null;
      return JSON.parse(text);
    } catch {
      if (attempt < retries) {
        if (isAppx && slotHeld) {
          releaseAppxSlot();
          slotHeld = false;
        }
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return null;
    } finally {
      if (isAppx && slotHeld) {
        releaseAppxSlot();
      }
    }
  }
  return null;
}

async function fetchAllAppxRecords(
  buildUrl: (start: number) => string,
  headers: Record<string, string>,
  timeoutMs = 9000
): Promise<any[]> {
  const getRecordKey = (item: any, idx: number): string => {
    if (!item || typeof item !== 'object') return `raw_${idx}`;
    const idPart = item.id ?? item.topicid ?? item.subjectid ?? item.conceptid ?? '';
    const titlePart = item.Title || item.title || item.name || item.topic_name || item.subject_name || '';
    const typePart = item.material_type || item.type || '';
    return idPart !== '' ? `${idPart}:${typePart}:${titlePart}` : `t:${typePart}:${titlePart}:${idx}`;
  };

  const firstRes = await fetchJsonWithTimeout(buildUrl(-1), { headers }, timeoutMs);
  const firstItems = Array.isArray(firstRes?.data) ? firstRes.data : [];
  const PAGE_CAP_HINTS = new Set([10, 20, 25, 30, 50, 100]);

  if (firstItems.length > 0 && !PAGE_CAP_HINTS.has(firstItems.length)) {
    return firstItems;
  }

  const collected: any[] = [];
  const seenKeys = new Set<string>();
  const ingest = (arr: any[]): number => {
    let added = 0;
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      const key = getRecordKey(item, collected.length + i);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      collected.push(item);
      added++;
    }
    return added;
  };

  if (firstItems.length > 0) {
    ingest(firstItems);
    // Probe whether start=-1 was actually capped at a page boundary
    const nextRes = await fetchJsonWithTimeout(buildUrl(firstItems.length), { headers }, timeoutMs);
    const nextItems = Array.isArray(nextRes?.data) ? nextRes.data : [];
    const nextAdded = ingest(nextItems);
    if (nextItems.length === 0 || nextAdded === 0) {
      return collected;
    }
    const step = nextItems.length;
    let cursor = firstItems.length + nextItems.length;
    for (let page = 0; page < 150; page++) {
      const res = await fetchJsonWithTimeout(buildUrl(cursor), { headers }, timeoutMs);
      const items = Array.isArray(res?.data) ? res.data : [];
      if (items.length === 0) break;
      const added = ingest(items);
      if (added === 0 || items.length < step) break;
      cursor += items.length;
    }
    return collected;
  }

  // Fallback paginated walk when start=-1 returned empty or non-array data
  const PAGE_SIZE = 20;
  for (let page = 0; page < 150; page++) {
    const start = page * PAGE_SIZE;
    const res = await fetchJsonWithTimeout(buildUrl(start), { headers }, timeoutMs);
    const items = Array.isArray(res?.data) ? res.data : [];
    if (items.length === 0) break;
    const added = ingest(items);
    if (items.length < PAGE_SIZE || added === 0) break;
  }
  return collected;
}

const PUBLIC_CATALOG_CACHE_PATH = path.resolve(DATA_DIR, 'public_catalog_cache.json');
let lastKnownPublicCourses: NormalizedCourse[] = (() => {
  try {
    if (fs.existsSync(PUBLIC_CATALOG_CACHE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PUBLIC_CATALOG_CACHE_PATH, 'utf-8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
})();

async function fetchFolderCoursesRecursive(
  parentId = '-1',
  depth = 0,
  visited = new Set<string>()
): Promise<any[]> {
  if (depth > 2 || visited.has(parentId)) return [];
  visited.add(parentId);
  const items = await fetchAllAppxRecords(
    (start) => `${PARMAR_API_BASE}/get/folder_courses?parent_id=${encodeURIComponent(parentId)}&start=${start}`,
    APPX_BASE_HEADERS,
    8000
  );
  const out: any[] = [];
  const subfolders: any[] = [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const typeStr = String(it.type || '').toUpperCase();
    if (typeStr === 'FOLDER') {
      subfolders.push(it);
    } else {
      out.push(it);
    }
  }
  if (subfolders.length > 0) {
    const nested = await Promise.all(
      subfolders.slice(0, 10).map((f) =>
        fetchFolderCoursesRecursive(String(f.id || '').trim(), depth + 1, visited).catch(() => [])
      )
    );
    for (const arr of nested) out.push(...arr);
  }
  return out;
}

async function getPublicParmarCourses(): Promise<NormalizedCourse[]> {
  if (publicCoursesCache.value && Date.now() < publicCoursesCache.value.expiresAt) {
    return publicCoursesCache.value.data;
  }

  const [courseListRes, featuredRes, freeItems, folderNewCourses, folderTreeCourses] = await Promise.all([
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/courselist`, { headers: APPX_BASE_HEADERS }, 10000),
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/webfeaturedcourselist`, { headers: APPX_BASE_HEADERS }, 8000),
    fetchAllAppxRecords(
      (start) => `${PARMAR_API_BASE}/get/freecourselist?start=${start}`,
      APPX_BASE_HEADERS,
      8000
    ),
    fetchAllAppxRecords(
      (start) => `${PARMAR_API_BASE}/get/courselistnewv2?start=${start}`,
      APPX_BASE_HEADERS,
      9000
    ),
    fetchFolderCoursesRecursive('-1').catch(() => [])
  ]);

  const map = new Map<string, NormalizedCourse>();
  const ingest = (arr: any, extras: Partial<NormalizedCourse> = {}) => {
    if (!Array.isArray(arr)) return;
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue;
      if (String(raw.type || '').toUpperCase() === 'FOLDER') continue;
      const norm = normalizeParmarCourse(raw, extras);
      if (!norm) continue;
      const existing = map.get(norm.id);
      map.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
    }
  };

  ingest(courseListRes?.data);
  ingest(featuredRes?.data);
  ingest(freeItems, { isPaid: false, price: 0 });
  ingest(folderNewCourses);
  ingest(folderTreeCourses);

  const list = Array.from(map.values());
  if (list.length > 0) {
    lastKnownPublicCourses = list;
    publicCoursesCache.value = {
      data: list,
      expiresAt: Date.now() + 5 * 60 * 1000
    };
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(PUBLIC_CATALOG_CACHE_PATH, JSON.stringify(list), 'utf-8');
    } catch {}
    return list;
  }

  if (publicCoursesCache.value?.data?.length) {
    return publicCoursesCache.value.data;
  }
  return lastKnownPublicCourses;
}

async function fetchAllUserEnrolledCourses(
  token: string,
  userId: string
): Promise<NormalizedCourse[]> {
  if (!token || !userId) return [];
  const authHeaders = buildAppxAuthHeaders(token, userId);

  const [myCourseV2, myCourseV2All, myCourseWeb, myCourseLegacy, authCourseList, authCourseListV2] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(userId)}`,
      { headers: authHeaders },
      10000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(userId)}&start=-1`,
      { headers: authHeaders },
      10000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/mycourseweb?userid=${encodeURIComponent(userId)}&start=-1`,
      { headers: authHeaders },
      10000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/mycourse?userid=${encodeURIComponent(userId)}`,
      { headers: authHeaders },
      10000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/courselist`,
      { headers: authHeaders },
      10000
    ),
    fetchAllAppxRecords(
      (start) => `${PARMAR_API_BASE}/get/courselistnewv2?start=${start}`,
      authHeaders,
      10000
    ).catch(() => [])
  ]);

  const enrolledMap = new Map<string, NormalizedCourse>();
  const childCourseIds = new Set<string>();

  const extractComboChildren = (courseObj: any) => {
    const rawRefs = [
      courseObj?.vod_courses,
      courseObj?.combo_course_ids,
      courseObj?.child_courses,
      courseObj?.included_courses
    ];
    for (const ref of rawRefs) {
      if (typeof ref === 'string' && ref.trim()) {
        for (const part of ref.split(/[,\s]+/)) {
          const cid = part.trim();
          if (cid && isValidCourseId(cid)) childCourseIds.add(cid);
        }
      } else if (Array.isArray(ref)) {
        for (const item of ref) {
          if (item && typeof item === 'object') {
            const normChild = normalizeParmarCourse(item, { enrolled: true });
            if (normChild) {
              const existing = enrolledMap.get(normChild.id);
              enrolledMap.set(normChild.id, existing ? mergeCourseRecords(existing, normChild) : normChild);
            }
          } else {
            const cid = String(item ?? '').trim();
            if (cid && isValidCourseId(cid)) childCourseIds.add(cid);
          }
        }
      }
    }
  };

  const ingestList = (payload: any, onlyPurchasedFlag = false) => {
    const items = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : [];
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const courseObj = raw?.course || raw;
      if (onlyPurchasedFlag) {
        const purchased =
          Number(courseObj?.is_purchased) === 1 ||
          courseObj?.is_purchased === true ||
          Number(courseObj?.purchased) === 1 ||
          Number(raw?.is_purchased) === 1;
        if (!purchased) continue;
      }
      const norm = normalizeParmarCourse(courseObj, { enrolled: true });
      if (!norm) continue;
      const existing = enrolledMap.get(norm.id);
      enrolledMap.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
      extractComboChildren(courseObj);
    }
  };

  ingestList(myCourseV2);
  ingestList(myCourseV2All);
  ingestList(myCourseWeb);
  ingestList(myCourseLegacy);
  ingestList(authCourseList, true);
  ingestList(authCourseListV2, true);

  // Resolve any combo child course IDs not already in enrolledMap
  const missingChildren = Array.from(childCourseIds).filter((cid) => !enrolledMap.has(cid));
  if (missingChildren.length > 0) {
    await Promise.all(
      missingChildren.slice(0, 20).map(async (cid) => {
        const res = await fetchJsonWithTimeout(
          `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(cid)}`,
          { headers: authHeaders },
          8000
        );
        const raw = Array.isArray(res?.data) ? res.data[0] : res?.data;
        const norm = raw
          ? normalizeParmarCourse(raw, { enrolled: true })
          : { id: cid, name: `Parmar Course #${cid}`, enrolled: true };
        if (norm) {
          enrolledMap.set(norm.id, norm);
        }
      })
    );
  }

  return Array.from(enrolledMap.values());
}

async function getAllMergedCourses(token: string | null, userId: string | null): Promise<NormalizedCourse[]> {
  const baseCourses = await getPublicParmarCourses();
  const map = new Map<string, NormalizedCourse>();
  for (const c of baseCourses) {
    map.set(c.id, { ...c });
  }

  let userEnrolledIds: Set<string> | null = null;
  const userCourses = token && userId
    ? await fetchAllUserEnrolledCourses(token, userId).catch(() => [])
    : [];
  if (token && userId && userCourses.length > 0) {
    userEnrolledIds = new Set(userCourses.map((c) => c.id));
  }

  // Merge permanently stored batches so ALL portal users see synced batches even after original purchaser logs out
  for (const stored of Object.values(syncedDb.batches)) {
    const existing = map.get(stored.course.id);
    const hasCompleteTree =
      Boolean(stored.course.synced) &&
      !isPublicOnlyTree(stored.tree) &&
      !treeHasUnloadedFolders(stored.tree);
    const storedCourse: NormalizedCourse = {
      ...stored.course,
      enrolled: userEnrolledIds ? userEnrolledIds.has(stored.course.id) : stored.course.enrolled,
      synced: hasCompleteTree,
      unlockedForAll: stored.tree.length > 0 || stored.course.unlockedForAll
    };
    map.set(
      stored.course.id,
      existing ? mergeCourseRecords(existing, storedCourse) : storedCourse
    );
  }

  if (userCourses.length > 0) {
    for (const norm of userCourses) {
      const existing = map.get(norm.id);
      map.set(norm.id, existing ? mergeCourseRecords(existing, { ...norm, enrolled: true }) : { ...norm, enrolled: true });
    }
  }

  const all = Array.from(map.values());
  all.sort((a, b) => {
    const scoreA = (a.enrolled ? 4 : 0) + (a.synced ? 2 : 0) + (a.unlockedForAll ? 1 : 0);
    const scoreB = (b.enrolled ? 4 : 0) + (b.synced ? 2 : 0) + (b.unlockedForAll ? 1 : 0);
    return scoreB - scoreA;
  });
  return all;
}

function formatAppxDuration(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const str = String(raw).trim();
  if (!str || str === '0') return undefined;
  if (/^\d+$/.test(str)) {
    const totalSec = Number(str);
    if (!Number.isFinite(totalSec) || totalSec <= 0) return undefined;
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }
  return str;
}

function registerAppxItemsToMedia(
  items: any[],
  courseId: string,
  subjectId = '',
  topicId = '',
  streamCollector?: Record<string, StoredVideoStream>
): {
  videos: Array<{
    title: string;
    asset: string;
    isLive?: boolean;
    isDemo?: boolean;
    thumbnail?: string;
    duration?: string;
    dateAndTime?: string;
    pdfLink?: string;
  }>;
  pdfs: Array<{ title: string; link?: string; thumbnail?: string; dateAndTime?: string }>;
} {
  const videos: Array<{
    title: string;
    asset: string;
    isLive?: boolean;
    isDemo?: boolean;
    thumbnail?: string;
    duration?: string;
    dateAndTime?: string;
    pdfLink?: string;
  }> = [];
  const pdfs: Array<{ title: string; link?: string; thumbnail?: string; dateAndTime?: string }> = [];
  const seenVideoAssets = new Set<string>();
  const seenPdfKeys = new Set<string>();

  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    const itemId = String(item.id || item.video_id || '').trim();
    const title = String(item.Title || item.title || item.name || 'Lecture').trim();
    const materialType = String(item.material_type || item.type || '').toUpperCase();
    const ytFlag = Number(item.ytFlag || item.ytFlagWeb || 0);
    const isLive =
      materialType === 'LIVE_STREAM' ||
      materialType === 'LIVE' ||
      Number(item.is_live) === 1 ||
      Number(item.live_status) === 1 ||
      (Array.isArray(item.livestream_links) && item.livestream_links.length > 0) ||
      /\blive\b|लाइव/i.test(title);
    const isDemo = Number(item.free_flag) === 1 || /\bdemo\b/i.test(title);
    const itemThumb = sanitizeHttpUrl(
      item.thumbnail || item.image || item.poster || item.video_thumbnail || ''
    );
    const itemDuration = formatAppxDuration(item.duration || item.video_duration);
    const itemDate = String(item.date_and_time || item.event_date || '').trim() || undefined;

    const streamCandidates = extractCandidatesFromAppxItem(item);
    const cookieHeader = extractAppxCookieHeader(item);
    const freeFlag = item.free_flag !== undefined ? String(item.free_flag) : undefined;
    const pdf1 = sanitizeValidMediaUrl(decryptAppxField(item.pdf_link || item.pdf_link_1) || item.pdf_link || item.pdf_link_1);
    const pdf2 = sanitizeValidMediaUrl(decryptAppxField(item.pdf_link2) || item.pdf_link2);
    const pdfSummary = sanitizeValidMediaUrl(
      decryptAppxField(item.pdf_summary_link || item.lecture_summary_url) ||
        item.pdf_summary_link ||
        item.lecture_summary_url
    );
    const studyMaterial = sanitizeValidMediaUrl(
      decryptAppxField(item.study_material_link || item.attach_link || item.notes_link || item.handout_link) ||
        item.study_material_link ||
        item.attach_link ||
        item.notes_link ||
        item.handout_link
    );

    const encVer = item.pdf_encryption_version || item.pdf_enc_version;
    const encKey = item.pdf_encryption_key || item.pdf_enc_key;
    const encVer2 = item.pdf2_encryption_version || encVer;
    const encKey2 = item.pdf2_encryption_key || encKey;

    const nonVideoType =
      materialType === 'PDF' ||
      materialType === 'TEST' ||
      materialType === 'IMAGE' ||
      materialType === 'ZIP' ||
      materialType === 'FOLDER' ||
      materialType === 'QUIZ';

    const hasVideoIdRef = Boolean(itemId) && !nonVideoType;
    const hasVideoLink =
      (streamCandidates.length > 0 &&
        (materialType !== 'PDF' ||
          streamCandidates.some((c) => c.stream_type === 'hls' || c.stream_type === 'mp4' || c.stream_type === 'youtube'))) ||
      (hasVideoIdRef &&
        (materialType === 'VIDEO' ||
          materialType === 'LIVE_STREAM' ||
          materialType === 'LIVE' ||
          materialType === 'RECORDED' ||
          materialType === 'CLASS' ||
          Boolean(
            item.media_id ||
              item.video_key ||
              item.video_player_token ||
              item.file_link ||
              item.download_link ||
              item.hls_stream_url ||
              item.recording_hls ||
              item.embed_url ||
              ytFlag === 1 ||
              (Array.isArray(item.download_links) && item.download_links.length > 0) ||
              (Array.isArray(item.encrypted_links) && item.encrypted_links.length > 0) ||
              (Array.isArray(item.livestream_links) && item.livestream_links.length > 0) ||
              (Array.isArray(item.webdrm_links) && item.webdrm_links.length > 0) ||
              (!pdf1 && !pdf2)
          )));

    if (hasVideoLink && materialType !== 'PDF' && materialType !== 'TEST') {
      const assetKey = itemId
        ? `parmar:${courseId}:${itemId}:${subjectId || item.subject || '0'}:${topicId || item.topic || '0'}:${ytFlag}`
        : streamCandidates[0]?.url || '';

      if (assetKey) {
        const streamEntry: StoredVideoStream = {
          title,
          ytFlag,
          candidates: streamCandidates,
          updatedAt: Date.now(),
          resolvedFromDetails: false,
          ...(cookieHeader ? { cookieHeader } : {}),
          ...(freeFlag !== undefined ? { freeFlag } : {}),
          ...(itemThumb ? { thumbnail: itemThumb } : {}),
          ...(itemDuration ? { duration: itemDuration } : {}),
          ...(itemDate ? { dateAndTime: itemDate } : {}),
          ...(pdf1 ? { pdfLink: pdf1 } : {}),
          ...(isDemo ? { isDemo: true } : {})
        };

        if (itemId && (streamCandidates.length > 0 || itemThumb || itemDuration || itemDate)) {
          if (streamCandidates.length > 0) {
            videoStreamCache.set(assetKey, {
              ...streamEntry,
              expiresAt: Date.now() + 30 * 60 * 1000
            });
          }
          if (streamCollector) {
            streamCollector[assetKey] = streamEntry;
          }
        }

        if (!seenVideoAssets.has(assetKey)) {
          seenVideoAssets.add(assetKey);
          videos.push({
            title,
            asset: assetKey,
            ...(isLive ? { isLive: true } : {}),
            ...(isDemo ? { isDemo: true } : {}),
            ...(itemThumb ? { thumbnail: itemThumb } : {}),
            ...(itemDuration ? { duration: itemDuration } : {}),
            ...(itemDate ? { dateAndTime: itemDate } : {}),
            ...(pdf1 ? { pdfLink: pdf1 } : {})
          });
        }
      }
    }

    const pushPdf = (rawLink: string | undefined, suffix = '', pVer: unknown = encVer, pKey: unknown = encKey) => {
      if (!rawLink) return;
      registerEncryptedPdfMeta(rawLink, pVer, pKey);
      const pdfTitle = suffix ? `${title} (${suffix})` : title;
      const dedupeKey = `${rawLink}|${pdfTitle.toLowerCase()}`;
      if (seenPdfKeys.has(dedupeKey)) return;
      seenPdfKeys.add(dedupeKey);
      pdfs.push({
        title: pdfTitle,
        link: rawLink,
        ...(itemThumb ? { thumbnail: itemThumb } : {}),
        ...(itemDate ? { dateAndTime: itemDate } : {})
      });
    };

    if (materialType === 'PDF') {
      const filePdf = sanitizeValidMediaUrl(decryptAppxField(item.file_link) || item.file_link);
      pushPdf(pdf1 || filePdf, '', encVer, encKey);
      if (pdf2 && pdf2 !== pdf1) pushPdf(pdf2, 'Part 2', encVer2, encKey2);
      if (pdfSummary && pdfSummary !== pdf1 && pdfSummary !== pdf2) pushPdf(pdfSummary, 'Summary');
      if (studyMaterial && studyMaterial !== pdf1 && studyMaterial !== pdf2) pushPdf(studyMaterial, 'Material');
    } else {
      if (pdf1) pushPdf(pdf1, 'Class Notes', encVer, encKey);
      if (pdf2 && pdf2 !== pdf1) pushPdf(pdf2, 'Practice Sheet', encVer2, encKey2);
      if (pdfSummary && pdfSummary !== pdf1 && pdfSummary !== pdf2) pushPdf(pdfSummary, 'Summary Notes');
      if (studyMaterial && studyMaterial !== pdf1 && studyMaterial !== pdf2) pushPdf(studyMaterial, 'Study Material');
    }
  }

  return { videos, pdfs };
}

function buildPublicTreeFromItems(
  items: any[],
  courseRaw: any,
  courseId: string,
  streamCollector?: Record<string, StoredVideoStream>
): any[] {
  const tree: any[] = [];
  const courseThumb = sanitizeHttpUrl(courseRaw?.course_thumbnail || courseRaw?.thumbnail || courseRaw?.image || '');

  if (Array.isArray(items) && items.length > 0) {
    const videoItems = items.filter((it) => String(it?.material_type || '').toUpperCase() !== 'PDF');
    const pdfOnlyItems = items.filter((it) => String(it?.material_type || '').toUpperCase() === 'PDF');

    if (videoItems.length > 0) {
      const media = registerAppxItemsToMedia(videoItems, courseId, '', '', streamCollector);
      if (media.videos.length > 0 || media.pdfs.length > 0) {
        const folderThumb = media.videos.find((v: any) => v?.thumbnail)?.thumbnail || courseThumb;
        tree.push({
          id: `parmar_free_videos_${courseId}`,
          name: 'Demo Video Lectures & Class Notes',
          ...(folderThumb ? { thumbnail: folderThumb } : {}),
          children: [],
          videos: media.videos,
          pdfs: media.pdfs,
          tests: [],
          total_items: media.videos.length + media.pdfs.length
        });
      }
    }

    if (pdfOnlyItems.length > 0) {
      const media = registerAppxItemsToMedia(pdfOnlyItems, courseId, '', '', streamCollector);
      if (media.pdfs.length > 0 || media.videos.length > 0) {
        tree.push({
          id: `parmar_free_pdfs_${courseId}`,
          name: 'Batch Schedule & Study PDFs',
          ...(courseThumb ? { thumbnail: courseThumb } : {}),
          children: [],
          videos: media.videos,
          pdfs: media.pdfs,
          tests: [],
          total_items: media.videos.length + media.pdfs.length
        });
      }
    }
  }

  const demoVideoRaw = decryptAppxField(courseRaw?.course_demo_video) || courseRaw?.course_demo_video;
  const demoPdfRaw = decryptAppxField(courseRaw?.course_demo_pdf) || courseRaw?.course_demo_pdf;
  const demoVideoCandidate =
    typeof demoVideoRaw === 'string' && demoVideoRaw.trim()
      ? classifyPlayableUrl(demoVideoRaw.trim())
      : null;
  const demoPdfUrl = sanitizeHttpUrl(demoPdfRaw);

  if (demoVideoCandidate || demoPdfUrl) {
    const demoAsset = `parmar:${courseId}:demo:0:0:${demoVideoCandidate?.stream_type === 'youtube' ? 1 : 0}`;
    if (demoVideoCandidate && streamCollector) {
      streamCollector[demoAsset] = {
        title: `${courseRaw?.course_name || 'Batch'} Demo Lecture`,
        ytFlag: demoVideoCandidate.stream_type === 'youtube' ? 1 : 0,
        ...(courseThumb ? { thumbnail: courseThumb } : {}),
        isDemo: true,
        candidates: [demoVideoCandidate],
        updatedAt: Date.now()
      };
    }
    const demoVideos = demoVideoCandidate
      ? [{
          title: `${courseRaw?.course_name || 'Batch'} Demo Lecture`,
          asset: demoAsset,
          isDemo: true,
          ...(courseThumb ? { thumbnail: courseThumb } : {})
        }]
      : [];
    const demoPdfs = demoPdfUrl
      ? [{ title: `${courseRaw?.course_name || 'Batch'} Syllabus / Brochure PDF`, link: demoPdfUrl }]
      : [];
    tree.push({
      id: `parmar_overview_${courseId}`,
      name: 'Course Overview & Demo',
      ...(courseThumb ? { thumbnail: courseThumb } : {}),
      children: [],
      videos: demoVideos,
      pdfs: demoPdfs,
      tests: [],
      total_items: demoVideos.length + demoPdfs.length
    });
  }

  return tree;
}

function isAppxFolderItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const materialType = String(item.material_type || item.type || '').toUpperCase();
  if (
    materialType === 'VIDEO' ||
    materialType === 'LIVE_STREAM' ||
    materialType === 'PDF' ||
    materialType === 'TEST' ||
    materialType === 'IMAGE' ||
    materialType === 'AUDIO' ||
    materialType === 'ZIP' ||
    materialType === 'QUIZ' ||
    materialType === 'NOTES'
  ) {
    return false;
  }
  if (materialType === 'FOLDER' || Number(item.is_folder) === 1 || item.folder_wise === 1) {
    return true;
  }
  const hasMediaFields = Boolean(
    item.file_link ||
      item.download_link ||
      item.pdf_link ||
      item.pdf_link2 ||
      item.video_id ||
      item.media_id ||
      item.video_player_token ||
      (Array.isArray(item.download_links) && item.download_links.length > 0) ||
      (Array.isArray(item.encrypted_links) && item.encrypted_links.length > 0) ||
      (Array.isArray(item.livestream_links) && item.livestream_links.length > 0)
  );
  return !hasMediaFields && Boolean(item.id && (item.Title || item.title || item.name));
}

async function buildFolderContentsTree(
  courseId: string,
  headers: Record<string, string>,
  streamCollector?: Record<string, StoredVideoStream>,
  parentId = '-1',
  depth = 0,
  visited = new Set<string>(),
  maxDepth = 8
): Promise<{ children: any[]; videos: any[]; pdfs: any[] }> {
  if (depth > maxDepth || visited.has(parentId)) {
    return { children: [], videos: [], pdfs: [] };
  }
  visited.add(parentId);

  const items = await fetchAllAppxRecords(
    (start) =>
      `${PARMAR_API_BASE}/get/folder_contentsv3?course_id=${encodeURIComponent(courseId)}&parent_id=${encodeURIComponent(parentId)}&start=${start}`,
    headers,
    9000
  );
  if (items.length === 0) {
    return { children: [], videos: [], pdfs: [] };
  }

  const folderItems = items.filter(isAppxFolderItem);
  const mediaItems = items.filter((it: any) => !isAppxFolderItem(it));
  const media = registerAppxItemsToMedia(mediaItems, courseId, '', parentId === '-1' ? '' : parentId, streamCollector);

  const children: any[] = [];
  if (depth >= maxDepth) {
    for (const fItem of folderItems) {
      const fid = String(fItem?.id ?? '').trim();
      const fname = String(fItem?.Title || fItem?.title || fItem?.name || 'Folder').trim();
      if (!fid) continue;
      const fThumb = sanitizeHttpUrl(fItem?.thumbnail || fItem?.image || fItem?.logo || '');
      const fDate = String(fItem?.date_and_time || fItem?.event_date || '').trim() || undefined;
      children.push({
        id: `fld_${fid}`,
        name: fname,
        ...(fThumb ? { thumbnail: fThumb } : {}),
        ...(fDate ? { dateAndTime: fDate } : {}),
        children: [],
        videos: [],
        pdfs: [],
        tests: [],
        total_items: Number(fItem?.total_items || fItem?.item_count || 0)
      });
    }
  } else {
    const CONCURRENCY = 4;
    for (let i = 0; i < folderItems.length; i += CONCURRENCY) {
      const chunk = folderItems.slice(i, i + CONCURRENCY);
      const resolved = await Promise.all(
        chunk.map(async (fItem: any) => {
          const fid = String(fItem.id).trim();
          const fname = String(fItem.Title || fItem.title || fItem.name || 'Folder').trim();
          if (!fid) return null;
          const fThumb = sanitizeHttpUrl(fItem?.thumbnail || fItem?.image || fItem?.logo || '');
          const fDate = String(fItem?.date_and_time || fItem?.event_date || '').trim() || undefined;
          const sub = await buildFolderContentsTree(
            courseId,
            headers,
            streamCollector,
            fid,
            depth + 1,
            visited,
            maxDepth
          );
          const derivedThumb =
            fThumb ||
            sub.videos.find((v: any) => v?.thumbnail)?.thumbnail ||
            sub.children.find((c: any) => c?.thumbnail)?.thumbnail;
          return {
            id: `fld_${fid}`,
            name: fname,
            ...(derivedThumb ? { thumbnail: derivedThumb } : {}),
            ...(fDate ? { dateAndTime: fDate } : {}),
            children: sub.children,
            videos: sub.videos,
            pdfs: sub.pdfs,
            tests: [],
            total_items: sub.children.length + sub.videos.length + sub.pdfs.length
          };
        })
      );
      for (const node of resolved) {
        if (node) children.push(node);
      }
    }
  }

  if (
    parentId === '-1' &&
    children.length === 1 &&
    media.videos.length === 0 &&
    media.pdfs.length === 0 &&
    /^(home|root|all folders?)$/i.test(String(children[0]?.name || '').trim())
  ) {
    return {
      children: children[0].children || [],
      videos: children[0].videos || [],
      pdfs: children[0].pdfs || []
    };
  }

  return { children, videos: media.videos, pdfs: media.pdfs };
}

async function fetchTopicItemsAll(
  courseId: string,
  subjectId: string,
  topicId: string,
  headers: Record<string, string>
): Promise<any[]> {
  // Fetch BOTH conceptid=0 wildcard AND all concepts list in parallel so NO concept items are missed
  const [primaryItems, concepts] = await Promise.all([
    fetchAllAppxRecords(
      (start) =>
        `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv3?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId)}&conceptid=0&start=${start}`,
      headers,
      10000
    ).catch(() => []),
    fetchAllAppxRecords(
      (start) =>
        `${PARMAR_API_BASE}/get/allconceptfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId)}&start=${start}`,
      headers,
      8000
    ).catch(() => [])
  ]);

  const allItems: any[] = [];
  const seenItemKeys = new Set<string>();
  const ingest = (arr: any[]) => {
    for (const it of arr || []) {
      if (!it || typeof it !== 'object') continue;
      const idPart = it?.id !== undefined ? String(it.id) : '';
      const typePart = String(it?.material_type || it?.type || '');
      const titlePart = String(it?.Title || it?.title || it?.name || '');
      const key = idPart ? `${idPart}:${typePart}` : `${typePart}:${titlePart}`;
      if (seenItemKeys.has(key)) continue;
      seenItemKeys.add(key);
      allItems.push(it);
    }
  };

  ingest(primaryItems);

  const conceptIds = new Set<string>();
  for (const c of concepts) {
    const cid = String(c?.conceptid ?? c?.id ?? '').trim();
    if (cid && cid !== '0') conceptIds.add(cid);
  }
  if (conceptIds.size > 0 || primaryItems.length === 0) {
    conceptIds.add('-1');
  }

  const cidList = Array.from(conceptIds);
  const CONCURRENCY = 4;

  for (let i = 0; i < cidList.length; i += CONCURRENCY) {
    const chunk = cidList.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map((cid) =>
        fetchAllAppxRecords(
          (start) =>
            `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv3?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId)}&conceptid=${encodeURIComponent(cid)}&start=${start}`,
          headers,
          10000
        ).catch(() => [])
      )
    );
    for (const arr of results) {
      ingest(arr);
    }
  }

  // Legacy v2 fallback if v3 returned nothing
  if (allItems.length === 0) {
    const [v2Zero, v2Neg] = await Promise.all([
      fetchAllAppxRecords(
        (start) =>
          `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv2?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId)}&conceptid=0&start=${start}`,
        headers,
        9000
      ).catch(() => []),
      fetchAllAppxRecords(
        (start) =>
          `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv2?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId)}&conceptid=-1&start=${start}`,
        headers,
        9000
      ).catch(() => [])
    ]);
    ingest(v2Zero);
    ingest(v2Neg);
  }

  return allItems;
}

function collectVideoIdsFromTree(nodes: any[], out = new Set<string>()): Set<string> {
  for (const node of nodes || []) {
    for (const v of node?.videos || []) {
      const parts = String(v?.asset || '').split(':');
      if (parts[0] === 'parmar' && parts[2]) {
        out.add(parts[2]);
      }
    }
    if (Array.isArray(node?.children) && node.children.length > 0) {
      collectVideoIdsFromTree(node.children, out);
    }
  }
  return out;
}

async function fetchCourseLiveAndPreviousVideos(
  courseId: string,
  headers: Record<string, string>
): Promise<{ liveItems: any[]; prevLiveItems: any[] }> {
  const [liveStatusRes, prevLiveItems] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_contents_by_live_status?course_id=${encodeURIComponent(courseId)}&live_status=1&start=-1`,
      { headers },
      7000
    ),
    fetchAllAppxRecords(
      (start) =>
        `${PARMAR_API_BASE}/get/get_previous_live_videos?course_id=${encodeURIComponent(courseId)}&start=${start}`,
      headers,
      9000
    ).catch(() => [])
  ]);

  const rawLive = [
    ...(Array.isArray(liveStatusRes?.data?.live) ? liveStatusRes.data.live : []),
    ...(Array.isArray(liveStatusRes?.data?.upcoming) ? liveStatusRes.data.upcoming : []),
    ...(Array.isArray(liveStatusRes?.data) ? liveStatusRes.data : [])
  ].map((it: any) => ({ ...it, is_live: 1, live_status: 1 }));

  return { liveItems: rawLive, prevLiveItems };
}

async function buildAuthenticatedTree(
  courseId: string,
  token: string,
  userId: string,
  streamCollector: Record<string, StoredVideoStream>
): Promise<{ tree: any[]; tests: any[]; complete: boolean }> {
  const authHeaders = buildAppxAuthHeaders(token, userId);

  const [subjects, folderRoot, testsRes, liveSupplement] = await Promise.all([
    fetchAllAppxRecords(
      (start) =>
        `${PARMAR_API_BASE}/get/allsubjectfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&start=${start}`,
      authHeaders,
      10000
    ),
    buildFolderContentsTree(courseId, authHeaders, streamCollector, '-1', 0, new Set(), 8).catch(() => ({
      children: [],
      videos: [],
      pdfs: []
    })),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/test_seriesbycourseid?courseid=${encodeURIComponent(courseId)}&userid=${encodeURIComponent(userId)}&folder_wise_course=0&start=-1`,
      { headers: authHeaders },
      7000
    ),
    fetchCourseLiveAndPreviousVideos(courseId, authHeaders).catch(() => ({
      liveItems: [],
      prevLiveItems: []
    }))
  ]);

  const tests = Array.isArray(testsRes?.data) ? testsRes.data : [];
  let builtTree: any[] = [];
  let complete = true;

  if (subjects.length > 0) {
    const subjectNodes: any[] = [];
    const SUB_CONCURRENCY = 4;

    for (let i = 0; i < subjects.length; i += SUB_CONCURRENCY) {
      const subChunk = subjects.slice(i, i + SUB_CONCURRENCY);
      const resolvedChunk = await Promise.all(
        subChunk.map(async (sub: any) => {
          const subjectId = String(sub?.subjectid ?? sub?.id ?? '').trim();
          const subjectName = String(sub?.subject_name || sub?.title || 'Subject').trim();
          if (!subjectId) return null;
          const subjectThumb = sanitizeHttpUrl(sub?.subject_logo || sub?.thumbnail || sub?.image || sub?.logo || '');

          const topics = await fetchAllAppxRecords(
            (start) =>
              `${PARMAR_API_BASE}/get/alltopicfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&start=${start}`,
            authHeaders,
            10000
          );

          if (topics.length === 0) {
            const directItems = await fetchTopicItemsAll(courseId, subjectId, '-1', authHeaders);
            const media = registerAppxItemsToMedia(directItems, courseId, subjectId, '-1', streamCollector);
            const derivedSubThumb = subjectThumb || media.videos.find((v: any) => v?.thumbnail)?.thumbnail;
            return {
              id: `sub_${subjectId}`,
              name: subjectName,
              ...(derivedSubThumb ? { thumbnail: derivedSubThumb } : {}),
              children: [],
              videos: media.videos,
              pdfs: media.pdfs,
              tests: [],
              total_items: media.videos.length + media.pdfs.length
            };
          }

          const topicNodes: any[] = [];
          const TOP_CONCURRENCY = 5;
          for (let j = 0; j < topics.length; j += TOP_CONCURRENCY) {
            const topicBatch = topics.slice(j, j + TOP_CONCURRENCY);
            const resolvedTopics = await Promise.all(
              topicBatch.map(async (top: any) => {
                const topicId = String(top?.topicid ?? top?.id ?? '').trim();
                const topicName = String(top?.topic_name || top?.title || 'Chapter').trim();
                if (!topicId) return null;
                const topicThumb = sanitizeHttpUrl(top?.topic_logo || top?.thumbnail || top?.image || top?.logo || '');

                const classItems = await fetchTopicItemsAll(courseId, subjectId, topicId, authHeaders);
                const media = registerAppxItemsToMedia(classItems, courseId, subjectId, topicId, streamCollector);
                const derivedTopThumb = topicThumb || media.videos.find((v: any) => v?.thumbnail)?.thumbnail;

                return {
                  id: `top_${subjectId}_${topicId}`,
                  name: topicName,
                  ...(derivedTopThumb ? { thumbnail: derivedTopThumb } : {}),
                  children: [],
                  videos: media.videos,
                  pdfs: media.pdfs,
                  tests: [],
                  total_items: media.videos.length + media.pdfs.length
                };
              })
            );
            for (const node of resolvedTopics) {
              if (node) topicNodes.push(node);
            }
          }

          const derivedSubThumb = subjectThumb || topicNodes.find((t: any) => t?.thumbnail)?.thumbnail;
          return {
            id: `sub_${subjectId}`,
            name: subjectName,
            ...(derivedSubThumb ? { thumbnail: derivedSubThumb } : {}),
            children: topicNodes,
            videos: [],
            pdfs: [],
            tests: [],
            total_items: topicNodes.length
          };
        })
      );

      for (const node of resolvedChunk) {
        if (node) subjectNodes.push(node);
      }
    }

    builtTree = subjectNodes;
  }

  // Always merge folder-wise content (handles both folder_wise_course=1 and hybrid courses)
  const folderNodes: any[] = [...folderRoot.children];
  if (folderRoot.videos.length > 0 || folderRoot.pdfs.length > 0 || (folderNodes.length === 0 && tests.length > 0)) {
    folderNodes.unshift({
      id: `parmar_folder_${courseId}`,
      name: 'Batch Lectures & Notes',
      children: [],
      videos: folderRoot.videos,
      pdfs: folderRoot.pdfs,
      tests,
      total_items: folderRoot.videos.length + folderRoot.pdfs.length + tests.length
    });
  }
  if (folderNodes.length > 0) {
    builtTree = mergeCourseTrees(builtTree, folderNodes);
  }

  // Register any live / previous live sessions and attach any unplaced ones into a Live Sessions folder
  const existingVideoIds = collectVideoIdsFromTree(builtTree);
  const supplementRaw = [...liveSupplement.liveItems, ...liveSupplement.prevLiveItems];
  if (supplementRaw.length > 0) {
    registerAppxItemsToMedia(supplementRaw, courseId, '', '', streamCollector);
    const unplaced = supplementRaw.filter((it: any) => {
      const vid = String(it?.id || '').trim();
      return vid && !existingVideoIds.has(vid);
    });
    if (unplaced.length > 0) {
      const extraMedia = registerAppxItemsToMedia(unplaced, courseId, '', '', streamCollector);
      if (extraMedia.videos.length > 0 || extraMedia.pdfs.length > 0) {
        builtTree.push({
          id: `parmar_live_${courseId}`,
          name: 'Live & Recorded Sessions',
          children: [],
          videos: extraMedia.videos,
          pdfs: extraMedia.pdfs,
          tests: [],
          total_items: extraMedia.videos.length + extraMedia.pdfs.length
        });
      }
    }
  }

  return { tree: builtTree, tests, complete };
}

function computeTreeStats(nodes: any[]): { folders: number; videos: number; pdfs: number; tests: number } {
  let folders = 0;
  let videos = 0;
  let pdfs = 0;
  let tests = 0;
  for (const node of nodes || []) {
    folders++;
    videos += Array.isArray(node.videos) ? node.videos.length : 0;
    pdfs += Array.isArray(node.pdfs) ? node.pdfs.length : 0;
    tests += Array.isArray(node.tests) ? node.tests.length : 0;
    if (Array.isArray(node.children) && node.children.length > 0) {
      const sub = computeTreeStats(node.children);
      folders += sub.folders;
      videos += sub.videos;
      pdfs += sub.pdfs;
      tests += sub.tests;
    }
  }
  return { folders, videos, pdfs, tests };
}

async function buildAuthenticatedShallowTree(
  courseId: string,
  token: string,
  userId: string,
  streamCollector: Record<string, StoredVideoStream>
): Promise<{ tree: any[]; tests: any[]; hasLazyFolders: boolean }> {
  const authHeaders = buildAppxAuthHeaders(token, userId);

  const [subjects, folderRoot, testsRes, liveSupplement] = await Promise.all([
    fetchAllAppxRecords(
      (start) =>
        `${PARMAR_API_BASE}/get/allsubjectfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&start=${start}`,
      authHeaders,
      9000
    ),
    buildFolderContentsTree(courseId, authHeaders, streamCollector, '-1', 0, new Set(), 0).catch(() => ({
      children: [],
      videos: [],
      pdfs: []
    })),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/test_seriesbycourseid?courseid=${encodeURIComponent(courseId)}&userid=${encodeURIComponent(userId)}&folder_wise_course=0&start=-1`,
      { headers: authHeaders },
      7000
    ),
    fetchCourseLiveAndPreviousVideos(courseId, authHeaders).catch(() => ({
      liveItems: [],
      prevLiveItems: []
    }))
  ]);

  const tests = Array.isArray(testsRes?.data) ? testsRes.data : [];
  let builtTree: any[] = [];
  let hasLazyFolders = false;

  if (subjects.length > 0) {
    const subjectNodes: any[] = [];
    const SUB_CONCURRENCY = 4;

    for (let i = 0; i < subjects.length; i += SUB_CONCURRENCY) {
      const subChunk = subjects.slice(i, i + SUB_CONCURRENCY);
      const resolvedChunk = await Promise.all(
        subChunk.map(async (sub: any) => {
          const subjectId = String(sub?.subjectid ?? sub?.id ?? '').trim();
          const subjectName = String(sub?.subject_name || sub?.title || 'Subject').trim();
          if (!subjectId) return null;
          const subjectThumb = sanitizeHttpUrl(sub?.subject_logo || sub?.thumbnail || sub?.image || sub?.logo || '');

          const topics = await fetchAllAppxRecords(
            (start) =>
              `${PARMAR_API_BASE}/get/alltopicfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&start=${start}`,
            authHeaders,
            9000
          );

          if (topics.length === 0) {
            const directItems = await fetchTopicItemsAll(courseId, subjectId, '-1', authHeaders);
            const media = registerAppxItemsToMedia(directItems, courseId, subjectId, '-1', streamCollector);
            const derivedSubThumb = subjectThumb || media.videos.find((v: any) => v?.thumbnail)?.thumbnail;
            return {
              id: `sub_${subjectId}`,
              name: subjectName,
              ...(derivedSubThumb ? { thumbnail: derivedSubThumb } : {}),
              children: [],
              videos: media.videos,
              pdfs: media.pdfs,
              tests: [],
              total_items: media.videos.length + media.pdfs.length
            };
          }

          hasLazyFolders = true;
          const topicNodes = topics
            .map((top: any) => {
              const topicId = String(top?.topicid ?? top?.id ?? '').trim();
              const topicName = String(top?.topic_name || top?.title || 'Chapter').trim();
              if (!topicId) return null;
              const topicThumb = sanitizeHttpUrl(top?.topic_logo || top?.thumbnail || top?.image || top?.logo || '');
              return {
                id: `top_${subjectId}_${topicId}`,
                name: topicName,
                ...(topicThumb || subjectThumb ? { thumbnail: topicThumb || subjectThumb } : {}),
                children: [],
                videos: [],
                pdfs: [],
                tests: [],
                total_items: Number(top?.total_items || top?.class_count || 0)
              };
            })
            .filter(Boolean);

          const derivedSubThumb = subjectThumb || topicNodes.find((t: any) => t?.thumbnail)?.thumbnail;
          return {
            id: `sub_${subjectId}`,
            name: subjectName,
            ...(derivedSubThumb ? { thumbnail: derivedSubThumb } : {}),
            children: topicNodes,
            videos: [],
            pdfs: [],
            tests: [],
            total_items: topicNodes.length
          };
        })
      );

      for (const node of resolvedChunk) {
        if (node) subjectNodes.push(node);
      }
    }

    builtTree = subjectNodes;
  }

  const folderNodes: any[] = [...folderRoot.children];
  if (folderRoot.children.length > 0) hasLazyFolders = true;
  if (folderRoot.videos.length > 0 || folderRoot.pdfs.length > 0) {
    folderNodes.unshift({
      id: `parmar_folder_${courseId}`,
      name: 'Batch Lectures & Notes',
      children: [],
      videos: folderRoot.videos,
      pdfs: folderRoot.pdfs,
      tests,
      total_items: folderRoot.videos.length + folderRoot.pdfs.length
    });
  }
  if (folderNodes.length > 0) {
    builtTree = mergeCourseTrees(builtTree, folderNodes);
  }

  const existingVideoIds = collectVideoIdsFromTree(builtTree);
  const supplementRaw = [...liveSupplement.liveItems, ...liveSupplement.prevLiveItems];
  if (supplementRaw.length > 0) {
    registerAppxItemsToMedia(supplementRaw, courseId, '', '', streamCollector);
    const unplaced = supplementRaw.filter((it: any) => {
      const vid = String(it?.id || '').trim();
      return vid && !existingVideoIds.has(vid);
    });
    if (unplaced.length > 0) {
      const extraMedia = registerAppxItemsToMedia(unplaced, courseId, '', '', streamCollector);
      if (extraMedia.videos.length > 0 || extraMedia.pdfs.length > 0) {
        builtTree.push({
          id: `parmar_live_${courseId}`,
          name: 'Live & Recorded Sessions',
          children: [],
          videos: extraMedia.videos,
          pdfs: extraMedia.pdfs,
          tests: [],
          total_items: extraMedia.videos.length + extraMedia.pdfs.length
        });
      }
    }
  }

  return { tree: builtTree, tests, hasLazyFolders };
}

function treeHasUnloadedFolders(nodes: any[]): boolean {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    const isTopicOrFolder = String(node.id || '').startsWith('top_') || String(node.id || '').startsWith('fld_');
    const emptySelf =
      (node.children?.length || 0) === 0 &&
      (node.videos?.length || 0) === 0 &&
      (node.pdfs?.length || 0) === 0;
    if (isTopicOrFolder && emptySelf) return true;
    if (Array.isArray(node.children) && node.children.length > 0 && treeHasUnloadedFolders(node.children)) {
      return true;
    }
  }
  return false;
}

const activeCourseSyncs = new Map<string, Promise<NormalizedCourse>>();

function scheduleBackgroundCourseSync(courseSeed: NormalizedCourse, token: string, userId: string): void {
  void syncSingleCourseFull(courseSeed, token, userId).catch(() => null);
}

async function fetchAndRegisterEnrolledCourses(
  token: string,
  userId: string
): Promise<{ enrolledCourses: NormalizedCourse[]; enrolledIds: string[] }> {
  if (!token || !userId) return { enrolledCourses: [], enrolledIds: [] };
  const enrolledCourses = await fetchAllUserEnrolledCourses(token, userId);

  let touched = false;
  for (const c of enrolledCourses) {
    const existing = syncedDb.batches[c.id];
    const mergedCourse = existing
      ? mergeCourseRecords(existing.course, { ...c, enrolled: true, unlockedForAll: true })
      : { ...c, enrolled: true, unlockedForAll: true };
    if (existing?.tree && (isPublicOnlyTree(existing.tree) || treeHasUnloadedFolders(existing.tree))) {
      mergedCourse.synced = false;
    }
    syncedDb.batches[c.id] = {
      course: mergedCourse,
      tree: existing?.tree || [],
      videoStreams: existing?.videoStreams || {},
      syncedAt: existing?.syncedAt || Date.now()
    };
    touched = true;
  }
  if (touched) {
    saveSyncedDb();
  }

  return {
    enrolledCourses,
    enrolledIds: enrolledCourses.map((c) => c.id)
  };
}

function getStableDeviceId(identifier: string, clientDeviceId?: unknown): string {
  const raw = typeof clientDeviceId === 'string' ? clientDeviceId.trim() : '';
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(raw)) {
    return raw;
  }
  const cleanId = identifier.trim().toLowerCase();
  return `l2r_${crypto.createHash('sha256').update(`parmar:${cleanId}`).digest('hex').slice(0, 16)}`;
}

async function syncSingleCourseFull(
  courseSeed: NormalizedCourse,
  token: string,
  userId: string
): Promise<NormalizedCourse> {
  const courseId = courseSeed.id;
  const inflightKey = `${userId}:${courseId}`;
  const existingTask = activeCourseSyncs.get(inflightKey);
  if (existingTask) {
    return existingTask;
  }

  const task = (async () => {
    const authHeaders = buildAppxAuthHeaders(token, userId);
    const streamCollector: Record<string, StoredVideoStream> = {};

    const [courseByIdRes, courseNewByIdRes, freeContentRes, authCurriculum] = await Promise.all([
      fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
        { headers: authHeaders },
        9000
      ),
      fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/coursenew_by_idv2?id=${encodeURIComponent(courseId)}`,
        { headers: authHeaders },
        9000
      ),
      fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
        { headers: authHeaders },
        9000
      ),
      buildAuthenticatedTree(courseId, token, userId, streamCollector)
    ]);

    const rawCourseDetail =
      (Array.isArray(courseByIdRes?.data) ? courseByIdRes.data[0] : courseByIdRes?.data) ||
      (Array.isArray(courseNewByIdRes?.data) ? courseNewByIdRes.data[0] : courseNewByIdRes?.data) ||
      null;
    const freeItems = Array.isArray(freeContentRes?.data) ? freeContentRes.data : [];

    const publicTree = buildPublicTreeFromItems(freeItems, rawCourseDetail, courseId, streamCollector);
    const fullTree = mergeCourseTrees(authCurriculum.tree, publicTree);

    const isAuthComplete =
      authCurriculum.complete &&
      authCurriculum.tree.length > 0 &&
      !isPublicOnlyTree(fullTree) &&
      !treeHasUnloadedFolders(fullTree);

    const normalizedDetail = rawCourseDetail
      ? normalizeParmarCourse(rawCourseDetail, { enrolled: true, synced: isAuthComplete, unlockedForAll: true })
      : null;
    const finalCourse = normalizedDetail
      ? mergeCourseRecords(courseSeed, normalizedDetail)
      : { ...courseSeed, enrolled: true, synced: isAuthComplete, unlockedForAll: true };

    upsertSyncedBatch(finalCourse, fullTree, streamCollector, isAuthComplete);
    if (syncedDb.batches[courseId]) {
      await saveCloudBatch(courseId, syncedDb.batches[courseId]).catch(() => false);
    }
    courseDetailCache.delete(`${courseId}:user_${userId}`);
    courseDetailCache.delete(`${courseId}:public`);
    return syncedDb.batches[courseId]?.course || finalCourse;
  })().finally(() => {
    activeCourseSyncs.delete(inflightKey);
  });

  activeCourseSyncs.set(inflightKey, task);
  return task;
}

export interface UserSyncProgress {
  syncing: boolean;
  totalBatches: number;
  completedBatches: number;
  currentBatchName: string;
  syncedBatchIds: string[];
  totalVideos: number;
  totalPdfs: number;
  updatedAt: number;
  finishedAt?: number;
}

const syncProgressMap = new Map<string, UserSyncProgress>();
const activeUserSyncs = new Map<
  string,
  Promise<{ syncedCount: number; syncedBatchIds: string[]; totalStoredBatches: number }>
>();

async function syncUserBatchesToStore(token: string, userId: string): Promise<{
  syncedCount: number;
  syncedBatchIds: string[];
  totalStoredBatches: number;
}> {
  if (!token || !userId) {
    return {
      syncedCount: 0,
      syncedBatchIds: [],
      totalStoredBatches: Object.keys(syncedDb.batches).length
    };
  }

  const existingPromise = activeUserSyncs.get(userId);
  if (existingPromise) {
    return existingPromise;
  }

  const syncTask = (async () => {
    const [userEnrolled, catalog] = await Promise.all([
      fetchAllUserEnrolledCourses(token, userId).catch(() => []),
      getPublicParmarCourses().catch(() => [])
    ]);

    const enrolledMap = new Map<string, NormalizedCourse>();
    for (const c of userEnrolled) {
      const existing = enrolledMap.get(c.id);
      enrolledMap.set(c.id, existing ? mergeCourseRecords(existing, c) : c);
    }
    for (const c of catalog) {
      if (c.enrolled) {
        const existing = enrolledMap.get(c.id);
        enrolledMap.set(c.id, existing ? mergeCourseRecords(existing, c) : c);
      }
    }

    const targets = Array.from(enrolledMap.values());
    const syncedIds: string[] = [];
    let totalVideos = 0;
    let totalPdfs = 0;

    const progress: UserSyncProgress = {
      syncing: true,
      totalBatches: targets.length,
      completedBatches: 0,
      currentBatchName: targets[0]?.name || '',
      syncedBatchIds: [],
      totalVideos: 0,
      totalPdfs: 0,
      updatedAt: Date.now()
    };
    syncProgressMap.set(userId, progress);

    const COURSE_CONCURRENCY = 2;
    for (let i = 0; i < targets.length; i += COURSE_CONCURRENCY) {
      const chunk = targets.slice(i, i + COURSE_CONCURRENCY);
      progress.currentBatchName = chunk.map((c) => c.name).join(', ');
      progress.updatedAt = Date.now();

      await Promise.all(
        chunk.map(async (c) => {
          const r = await syncSingleCourseFull(c, token, userId).catch(() => null);
          if (r?.id) {
            syncedIds.push(r.id);
            totalVideos += r.total_videos || 0;
            totalPdfs += r.total_pdfs || 0;
          }
          progress.completedBatches++;
          progress.syncedBatchIds = [...syncedIds];
          progress.totalVideos = totalVideos;
          progress.totalPdfs = totalPdfs;
          progress.updatedAt = Date.now();
        })
      );
    }

    progress.syncing = false;
    progress.currentBatchName = '';
    progress.finishedAt = Date.now();
    progress.updatedAt = Date.now();

    return {
      syncedCount: syncedIds.length,
      syncedBatchIds: syncedIds,
      totalStoredBatches: Object.keys(syncedDb.batches).length
    };
  })().finally(() => {
    const p = syncProgressMap.get(userId);
    if (p && p.syncing) {
      p.syncing = false;
      p.finishedAt = Date.now();
      p.updatedAt = Date.now();
    }
    activeUserSyncs.delete(userId);
  });

  activeUserSyncs.set(userId, syncTask);
  return syncTask;
}

function treeHasAnyVideoThumbnail(nodes: any[]): boolean {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.videos) && node.videos.some((v: any) => Boolean(v?.thumbnail))) {
      return true;
    }
    if (Array.isArray(node.children) && node.children.length > 0 && treeHasAnyVideoThumbnail(node.children)) {
      return true;
    }
  }
  return false;
}

function buildBatchLiveClassesPayload(
  liveItems: any[],
  prevLiveItems: any[],
  courseId: string,
  courseName: string,
  fallbackThumb?: string
) {
  return [
    ...(liveItems || []).map((it: any) => ({ ...it, _liveKind: 'live' as const })),
    ...(prevLiveItems || []).slice(0, 20).map((it: any) => ({ ...it, _liveKind: 'recorded' as const }))
  ]
    .map((it: any) => {
      const vid = String(it?.id || '').trim();
      if (!vid) return null;
      const ytFlag = Number(it?.ytFlag || it?.ytFlagWeb || 0);
      const assetKey = `parmar:${courseId}:${vid}:${it?.subject || '0'}:${it?.topic || '0'}:${ytFlag}`;
      const pdfUrl = sanitizeValidMediaUrl(decryptAppxField(it?.pdf_link) || it?.pdf_link);
      registerEncryptedPdfMeta(pdfUrl, it?.pdf_encryption_version, it?.pdf_encryption_key);
      return {
        id: assetKey,
        title: String(it?.Title || it?.title || 'Live Session').trim(),
        courseId,
        courseName,
        thumbnail: sanitizeHttpUrl(it?.thumbnail || it?.image) || fallbackThumb || PARMAR_FALLBACK_THUMB,
        asset: assetKey,
        ...(pdfUrl ? { pdfLink: pdfUrl } : {}),
        dateAndTime: String(it?.date_and_time || '').trim() || undefined,
        duration: formatAppxDuration(it?.duration),
        status: it._liveKind,
        liveStatus: it._liveKind,
        isLive: it._liveKind === 'live'
      };
    })
    .filter(Boolean);
}

async function handleCourseDetail(
  courseId: string,
  token: string | null,
  userId: string | null,
  forceRefresh = false
) {
  if (!isValidCourseId(courseId)) {
    return { statusCode: 400, data: { error: 'Invalid course ID format' } };
  }

  const cacheKey = `${courseId}:${token && userId ? `user_${userId}` : 'public'}`;
  const cached = !forceRefresh ? courseDetailCache.get(cacheKey) : undefined;
  if (cached && Date.now() < cached.expiresAt) {
    return { statusCode: 200, data: cached.data };
  }

  let storedBatch = syncedDb.batches[courseId] || null;
  if (!storedBatch) {
    const cloudBatch = await loadSingleCloudBatch(courseId).catch(() => null);
    if (cloudBatch) {
      const reconciledCloudTree = reconcileTreeWithStoredStreams(
        cloudBatch.tree,
        cloudBatch.videoStreams,
        courseId
      );
      const isCloudComplete =
        Boolean(cloudBatch.course?.synced) &&
        !isPublicOnlyTree(reconciledCloudTree) &&
        !treeHasUnloadedFolders(reconciledCloudTree);
      syncedDb.batches[courseId] = {
        ...cloudBatch,
        course: { ...cloudBatch.course, synced: isCloudComplete },
        tree: reconciledCloudTree
      };
      storedBatch = syncedDb.batches[courseId];
      saveSyncedDb();
    }
  }

  const storedIsComplete =
    Boolean(storedBatch) &&
    Array.isArray(storedBatch.tree) &&
    storedBatch.tree.length > 0 &&
    Boolean(storedBatch.course?.synced) &&
    !isPublicOnlyTree(storedBatch.tree) &&
    !treeHasUnloadedFolders(storedBatch.tree);

  if (!forceRefresh && storedBatch && storedIsComplete) {
    if (storedBatch.videoStreams) {
      for (const [assetKey, sEntry] of Object.entries(storedBatch.videoStreams)) {
        if (!videoStreamCache.has(assetKey)) {
          videoStreamCache.set(assetKey, {
            ...sEntry,
            expiresAt: Date.now() + 30 * 60 * 1000
          });
        }
      }
    }

    const reqHeaders = buildAppxAuthHeaders(token, userId);
    const liveSup = await fetchCourseLiveAndPreviousVideos(courseId, reqHeaders).catch(() => ({
      liveItems: [],
      prevLiveItems: []
    }));
    const liveCollector: Record<string, StoredVideoStream> = {};
    const supRaw = [...(liveSup.liveItems || []), ...(liveSup.prevLiveItems || [])];
    if (supRaw.length > 0) {
      registerAppxItemsToMedia(supRaw, courseId, '', '', liveCollector);
    }

    const storedTree = reconcileTreeWithStoredStreams(
      storedBatch.tree,
      { ...(storedBatch.videoStreams || {}), ...liveCollector },
      courseId
    );
    const hydratedTree = attachStreamHintsToTree(storedTree, courseId, liveCollector);
    const stats = computeTreeStats(storedTree);
    const courseObj: NormalizedCourse = {
      ...storedBatch.course,
      id: courseId,
      total_folders: Math.max(storedBatch.course.total_folders || 0, stats.folders),
      total_videos: Math.max(storedBatch.course.total_videos || 0, stats.videos),
      total_pdfs: Math.max(storedBatch.course.total_pdfs || 0, stats.pdfs),
      total_tests: Math.max(storedBatch.course.total_tests || 0, stats.tests),
      synced: true,
      unlockedForAll: true
    };
    const batchLiveClasses = buildBatchLiveClassesPayload(
      liveSup.liveItems,
      liveSup.prevLiveItems,
      courseId,
      courseObj.name,
      courseObj.thumbnail
    );

    const payload = {
      status: 'success',
      code: 200,
      action: 'load_course_folder_content',
      course_id: courseId,
      course: courseObj,
      tree: hydratedTree,
      ...(batchLiveClasses.length > 0 ? { liveClasses: batchLiveClasses } : {})
    };
    courseDetailCache.set(cacheKey, {
      data: payload,
      expiresAt: Date.now() + 3 * 60 * 1000
    });
    // Quietly keep cached batch fresh if signed in and last sync was over 6 hours ago OR lacks lecture thumbnails
    const missingThumbnails = stats.videos > 0 && !treeHasAnyVideoThumbnail(storedTree);
    if (token && userId && (missingThumbnails || Date.now() - (storedBatch.syncedAt || 0) > 6 * 60 * 60 * 1000)) {
      scheduleBackgroundCourseSync(courseObj, token, userId);
    }
    return { statusCode: 200, data: payload };
  }

  const streamCollector: Record<string, StoredVideoStream> = {};
  const requestHeaders = buildAppxAuthHeaders(token, userId);

  const [courseByIdRes, courseNewByIdRes, freeContentRes, publicFolderRoot, publicLiveSupplement, allCatalogCourses] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
      { headers: requestHeaders },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/coursenew_by_idv2?id=${encodeURIComponent(courseId)}`,
      { headers: requestHeaders },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: requestHeaders },
      9000
    ),
    buildFolderContentsTree(courseId, requestHeaders, streamCollector, '-1', 0, new Set(), 0).catch(() => ({
      children: [],
      videos: [],
      pdfs: []
    })),
    fetchCourseLiveAndPreviousVideos(courseId, requestHeaders).catch(() => ({
      liveItems: [],
      prevLiveItems: []
    })),
    getAllMergedCourses(token, userId)
  ]);

  const rawCourseDetail =
    (Array.isArray(courseByIdRes?.data) ? courseByIdRes.data[0] : courseByIdRes?.data) ||
    (Array.isArray(courseNewByIdRes?.data) ? courseNewByIdRes.data[0] : courseNewByIdRes?.data) ||
    null;
  const catalogMatch = allCatalogCourses.find((c) => c.id === courseId) || null;
  const freeItems = Array.isArray(freeContentRes?.data) ? freeContentRes.data : [];

  // Register any live / previous live items into streamCollector so real thumbnails & dates attach to tree videos
  const supCombinedRaw = [...(publicLiveSupplement.liveItems || []), ...(publicLiveSupplement.prevLiveItems || [])];
  if (supCombinedRaw.length > 0) {
    registerAppxItemsToMedia(supCombinedRaw, courseId, '', '', streamCollector);
  }

  let liveTree: any[] = [];
  let extraTests: any[] = [];
  let liveIsComplete = false;

  if (token && userId) {
    if (forceRefresh) {
      const fullAuth = await buildAuthenticatedTree(courseId, token, userId, streamCollector);
      liveTree = fullAuth.tree;
      extraTests = fullAuth.tests;
      liveIsComplete = fullAuth.complete && liveTree.length > 0 && !treeHasUnloadedFolders(liveTree);
    } else {
      const authCurriculum = await buildAuthenticatedShallowTree(courseId, token, userId, streamCollector);
      liveTree = authCurriculum.tree;
      extraTests = authCurriculum.tests;
      liveIsComplete = !authCurriculum.hasLazyFolders && liveTree.length > 0;
    }
  }

  const publicFolderTree: any[] = [...publicFolderRoot.children];
  if (publicFolderRoot.videos.length > 0 || publicFolderRoot.pdfs.length > 0) {
    publicFolderTree.unshift({
      id: `parmar_public_folder_${courseId}`,
      name: 'Batch Lectures & Notes',
      children: [],
      videos: publicFolderRoot.videos,
      pdfs: publicFolderRoot.pdfs,
      tests: [],
      total_items: publicFolderRoot.videos.length + publicFolderRoot.pdfs.length
    });
  }

  const publicTree = mergeCourseTrees(
    buildPublicTreeFromItems(freeItems, rawCourseDetail, courseId, streamCollector),
    publicFolderTree
  );
  const storedTree = Array.isArray(storedBatch?.tree)
    ? reconcileTreeWithStoredStreams(storedBatch.tree, storedBatch.videoStreams, courseId)
    : [];

  // Rehydrate server in-memory stream cache from permanently saved streams so all portal users can stream immediately
  if (storedBatch?.videoStreams) {
    for (const [assetKey, sEntry] of Object.entries(storedBatch.videoStreams)) {
      if (!videoStreamCache.has(assetKey)) {
        videoStreamCache.set(assetKey, {
          ...sEntry,
          expiresAt: Date.now() + 30 * 60 * 1000
        });
      }
    }
  }

  // Merge permanently stored full batch tree + any live authenticated tree + public demo content
  const rawMergedTree = mergeCourseTrees(liveTree, storedTree);
  let mergedTree = mergeCourseTrees(rawMergedTree, publicTree);
  mergedTree = reconcileTreeWithStoredStreams(mergedTree, {
    ...(storedBatch?.videoStreams || {}),
    ...streamCollector
  }, courseId);

  let normalizedCourse = rawCourseDetail
    ? normalizeParmarCourse(rawCourseDetail, {
        enrolled: catalogMatch?.enrolled,
        synced: storedBatch?.course.synced,
        unlockedForAll: storedBatch?.course.unlockedForAll
      })
    : catalogMatch || storedBatch?.course || null;

  if (normalizedCourse && catalogMatch) {
    normalizedCourse = mergeCourseRecords(catalogMatch, normalizedCourse);
  }
  if (normalizedCourse && storedBatch?.course) {
    normalizedCourse = mergeCourseRecords(storedBatch.course, normalizedCourse);
  }

  if (!normalizedCourse && mergedTree.length === 0) {
    return { statusCode: 404, data: { error: 'Parmar Academy course not found' } };
  }

  const isShallowPending = treeHasUnloadedFolders(mergedTree) || isPublicOnlyTree(mergedTree);
  const stats = computeTreeStats(mergedTree);
  const isNowSynced = Boolean(
    !isShallowPending &&
      (liveIsComplete || (storedBatch?.course?.synced && !isPublicOnlyTree(storedTree)))
  );
  const courseObj: NormalizedCourse = {
    ...(normalizedCourse || { id: courseId, name: 'Parmar Academy Batch' }),
    id: courseId,
    total_folders: Math.max(normalizedCourse?.total_folders || 0, stats.folders),
    total_videos: Math.max(normalizedCourse?.total_videos || 0, stats.videos),
    total_pdfs: Math.max(normalizedCourse?.total_pdfs || 0, stats.pdfs),
    total_tests: Math.max(normalizedCourse?.total_tests || 0, stats.tests + extraTests.length),
    synced: isNowSynced,
    unlockedForAll: Boolean(normalizedCourse?.unlockedForAll || storedBatch?.tree.length || (token && liveTree.length > 0))
  };

  // Persist newly extracted authenticated or public content into syncedDb (only mark synced=true when truly complete)
  if ((token && userId && liveTree.length > 0) || Object.keys(streamCollector).length > 0) {
    upsertSyncedBatch(courseObj, mergedTree, streamCollector, isNowSynced);
  }

  // Gently populate unloaded nested folders in background without blocking batch open
  if (token && userId && (isShallowPending || (stats.videos > 0 && !treeHasAnyVideoThumbnail(mergedTree)))) {
    scheduleBackgroundCourseSync(courseObj, token, userId);
  }

  const hydratedTree = attachStreamHintsToTree(mergedTree, courseId, streamCollector);

  const batchLiveClasses = buildBatchLiveClassesPayload(
    publicLiveSupplement.liveItems,
    publicLiveSupplement.prevLiveItems,
    courseId,
    courseObj.name,
    courseObj.thumbnail
  );

  const payload = {
    status: 'success',
    code: 200,
    action: 'load_course_folder_content',
    course_id: courseId,
    course: courseObj,
    tree: hydratedTree,
    ...(batchLiveClasses.length > 0 ? { liveClasses: batchLiveClasses } : {})
  };

  // Avoid caching incomplete shallow trees for long when background sync is actively running
  courseDetailCache.set(cacheKey, {
    data: payload,
    expiresAt: Date.now() + (isNowSynced ? 3 * 60 * 1000 : 12 * 1000)
  });

  return { statusCode: 200, data: payload };
}

function attachStreamHintsToTree(
  nodes: any[],
  courseId: string,
  extraStreams?: Record<string, StoredVideoStream>
): any[] {
  const dbStreams = syncedDb.batches[courseId]?.videoStreams;
  const attachVideoHint = (v: any) => {
    if (!v || !v.asset) return v;
    const assetKey = String(v.asset).trim();
    const memEntry = videoStreamCache.get(assetKey);
    const entry =
      extraStreams?.[assetKey] ||
      (memEntry && Date.now() < memEntry.expiresAt ? memEntry : undefined) ||
      dbStreams?.[assetKey];

    if (!entry) return v;
    const cleanCandidates = sanitizeStreamCandidates(entry.candidates || []);
    const playback = cleanCandidates.length > 0 ? buildClientPlaybackUrls(cleanCandidates, entry.cookieHeader) : null;

    return {
      ...v,
      ...(!v.thumbnail && entry.thumbnail ? { thumbnail: entry.thumbnail } : {}),
      ...(!v.duration && entry.duration ? { duration: entry.duration } : {}),
      ...(!v.dateAndTime && entry.dateAndTime ? { dateAndTime: entry.dateAndTime } : {}),
      ...(!v.pdfLink && entry.pdfLink ? { pdfLink: entry.pdfLink } : {}),
      ...(!v.isDemo && entry.isDemo ? { isDemo: true } : {}),
      ...(playback?.primaryUrl
        ? {
            streamType: playback.primaryType,
            streamUrl: playback.primaryUrl,
            fallbackUrls: playback.fallbackUrls
          }
        : {})
    };
  };

  return (nodes || []).map((node) => {
    if (!node || typeof node !== 'object') return node;
    const children = Array.isArray(node.children)
      ? attachStreamHintsToTree(node.children, courseId, extraStreams)
      : [];
    const videos = Array.isArray(node.videos) ? node.videos.map(attachVideoHint) : [];
    const pdfs = Array.isArray(node.pdfs) ? node.pdfs : [];
    return {
      ...node,
      children,
      videos,
      pdfs,
      total_items: children.length + videos.length + pdfs.length
    };
  });
}

function findTreeNodeById(nodes: any[], targetId: string): any | null {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (String(node.id || '') === targetId) return node;
    if (Array.isArray(node.children) && node.children.length > 0) {
      const match = findTreeNodeById(node.children, targetId);
      if (match) return match;
    }
  }
  return null;
}

function replaceTreeNodeById(nodes: any[], targetId: string, replacement: any): { nodes: any[]; replaced: boolean } {
  let replaced = false;
  const next = (nodes || []).map((node) => {
    if (!node || typeof node !== 'object') return node;
    if (String(node.id || '') === targetId) {
      replaced = true;
      return replacement;
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      const childRes = replaceTreeNodeById(node.children, targetId, replacement);
      if (childRes.replaced) {
        replaced = true;
        return {
          ...node,
          children: childRes.nodes
        };
      }
    }
    return node;
  });
  return { nodes: next, replaced };
}

async function handleFolderContents(
  courseId: string,
  folderId: string,
  token: string | null,
  userId: string | null,
  forceRefresh = false
) {
  if (!isValidCourseId(courseId) || !isValidFolderId(folderId)) {
    return { statusCode: 400, data: { error: 'Invalid course or folder ID format' } };
  }

  let storedBatch = syncedDb.batches[courseId] || null;
  if (!storedBatch) {
    const cloudBatch = await loadSingleCloudBatch(courseId).catch(() => null);
    if (cloudBatch) {
      syncedDb.batches[courseId] = {
        ...cloudBatch,
        tree: reconcileTreeWithStoredStreams(cloudBatch.tree, cloudBatch.videoStreams, courseId)
      };
      storedBatch = syncedDb.batches[courseId];
      saveSyncedDb();
    }
  }

  const storedNode = storedBatch?.tree ? findTreeNodeById(storedBatch.tree, folderId) : null;
  const requestHeaders = buildAppxAuthHeaders(token, userId);
  const streamCollector: Record<string, StoredVideoStream> = {};

  if (
    !forceRefresh &&
    storedNode &&
    ((storedNode.videos?.length || 0) + (storedNode.pdfs?.length || 0) + (storedNode.children?.length || 0) > 0) &&
    !treeHasUnloadedFolders([storedNode])
  ) {
    const mergedStreamMap = storedBatch?.videoStreams || {};
    const reconciled = reconcileTreeWithStoredStreams([storedNode], mergedStreamMap, courseId)[0];
    const hydratedNode = attachStreamHintsToTree([reconciled], courseId, mergedStreamMap)[0];
    return {
      statusCode: 200,
      data: {
        status: 'success',
        code: 200,
        action: 'load_folder_content',
        course_id: courseId,
        folder_id: folderId,
        folder: hydratedNode,
        children: hydratedNode.children || [],
        videos: hydratedNode.videos || [],
        pdfs: hydratedNode.pdfs || [],
        tests: hydratedNode.tests || []
      }
    };
  }

  let liveNode: any = null;

  // Always check free content items for matching subject/topic/folder fallback when upstream allows
  const fetchMatchingFreeContent = async (subjectFilter?: string, topicFilter?: string) => {
    const freeRes = await fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: requestHeaders },
      8000
    );
    const allItems = Array.isArray(freeRes?.data) ? freeRes.data : [];
    return allItems.filter((it: any) => {
      if (subjectFilter && String(it?.subject ?? '') !== subjectFilter) return false;
      if (topicFilter && String(it?.topic ?? '') !== topicFilter) return false;
      return true;
    });
  };

  if (folderId.startsWith('sub_')) {
    const subjectId = folderId.slice(4).trim();
    if (subjectId) {
      const [topics, freeMatching] = await Promise.all([
        token && userId
          ? fetchAllAppxRecords(
              (start) =>
                `${PARMAR_API_BASE}/get/alltopicfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&start=${start}`,
              requestHeaders,
              9000
            )
          : Promise.resolve([]),
        fetchMatchingFreeContent(subjectId)
      ]);

      if (topics.length > 0 && token && userId) {
        let topicNodes: any[] = [];
        if (topics.length <= 4) {
          const resolved = await Promise.all(
            topics.map(async (top: any) => {
              const topicId = String(top?.topicid ?? top?.id ?? '').trim();
              const topicName = String(top?.topic_name || top?.title || 'Chapter').trim();
              if (!topicId) return null;
              const classItems = await fetchTopicItemsAll(courseId, subjectId, topicId, requestHeaders);
              const media = registerAppxItemsToMedia(classItems, courseId, subjectId, topicId, streamCollector);
              return {
                id: `top_${subjectId}_${topicId}`,
                name: topicName,
                children: [],
                videos: media.videos,
                pdfs: media.pdfs,
                tests: [],
                total_items: media.videos.length + media.pdfs.length
              };
            })
          );
          topicNodes = resolved.filter(Boolean);
        } else {
          topicNodes = topics
            .map((top: any) => {
              const topicId = String(top?.topicid ?? top?.id ?? '').trim();
              const topicName = String(top?.topic_name || top?.title || 'Chapter').trim();
              if (!topicId) return null;
              return {
                id: `top_${subjectId}_${topicId}`,
                name: topicName,
                children: [],
                videos: [],
                pdfs: [],
                tests: [],
                total_items: Number(top?.total_items || top?.class_count || 0)
              };
            })
            .filter(Boolean);
        }
        liveNode = {
          id: folderId,
          name: storedNode?.name || 'Subject',
          children: topicNodes,
          videos: [],
          pdfs: [],
          tests: [],
          total_items: topicNodes.length
        };
      } else {
        const directItems =
          token && userId
            ? await fetchTopicItemsAll(courseId, subjectId, '-1', requestHeaders)
            : [];
        const combinedItems = [...directItems, ...freeMatching];
        const media = registerAppxItemsToMedia(combinedItems, courseId, subjectId, '-1', streamCollector);
        if (media.videos.length > 0 || media.pdfs.length > 0) {
          liveNode = {
            id: folderId,
            name: storedNode?.name || 'Subject',
            children: [],
            videos: media.videos,
            pdfs: media.pdfs,
            tests: [],
            total_items: media.videos.length + media.pdfs.length
          };
        }
      }
    }
  } else if (folderId.startsWith('top_')) {
    const rest = folderId.slice(4);
    const sepIdx = rest.indexOf('_');
    const subjectId = sepIdx > 0 ? rest.slice(0, sepIdx).trim() : '';
    const topicId = sepIdx > 0 ? rest.slice(sepIdx + 1).trim() : '';
    if (subjectId && topicId) {
      const [classItems, freeMatching] = await Promise.all([
        token && userId
          ? fetchTopicItemsAll(courseId, subjectId, topicId, requestHeaders)
          : Promise.resolve([]),
        fetchMatchingFreeContent(subjectId, topicId)
      ]);
      const combined = [...classItems, ...freeMatching];
      const media = registerAppxItemsToMedia(combined, courseId, subjectId, topicId, streamCollector);
      liveNode = {
        id: folderId,
        name: storedNode?.name || 'Chapter',
        children: [],
        videos: media.videos,
        pdfs: media.pdfs,
        tests: [],
        total_items: media.videos.length + media.pdfs.length
      };
    }
  } else if (folderId.startsWith('fld_')) {
    const rawParentId = folderId.slice(4).trim();
    if (rawParentId) {
      const folderTree = await buildFolderContentsTree(
        courseId,
        requestHeaders,
        streamCollector,
        rawParentId,
        0,
        new Set(),
        1
      ).catch(() => ({ children: [], videos: [], pdfs: [] }));
      liveNode = {
        id: folderId,
        name: storedNode?.name || 'Folder',
        children: folderTree.children,
        videos: folderTree.videos,
        pdfs: folderTree.pdfs,
        tests: [],
        total_items: folderTree.children.length + folderTree.videos.length + folderTree.pdfs.length
      };
    }
  } else if (folderId === `parmar_free_videos_${courseId}` || folderId === `parmar_free_pdfs_${courseId}`) {
    const freeRes = await fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: requestHeaders },
      9000
    );
    const freeItems = Array.isArray(freeRes?.data) ? freeRes.data : [];
    const builtFree = buildPublicTreeFromItems(freeItems, null, courseId, streamCollector);
    liveNode = builtFree.find((n) => n.id === folderId) || null;
  } else if (folderId === `parmar_folder_${courseId}` || folderId === `parmar_public_folder_${courseId}`) {
    const folderTree = await buildFolderContentsTree(
      courseId,
      requestHeaders,
      streamCollector,
      '-1',
      0,
      new Set(),
      1
    ).catch(() => ({
      children: [],
      videos: [],
      pdfs: []
    }));
    liveNode = {
      id: folderId,
      name: storedNode?.name || 'Batch Lectures & Notes',
      children: folderTree.children,
      videos: folderTree.videos,
      pdfs: folderTree.pdfs,
      tests: [],
      total_items: folderTree.children.length + folderTree.videos.length + folderTree.pdfs.length
    };
  }

  let mergedNode: any = null;
  if (liveNode && storedNode) {
    mergedNode = mergeCourseTrees([liveNode], [storedNode])[0];
  } else {
    mergedNode = liveNode || storedNode;
  }

  if (!mergedNode) {
    // Fallback: rebuild course detail and look up the folder inside it
    const fullDetail = await handleCourseDetail(courseId, token, userId);
    if (fullDetail.statusCode === 200 && Array.isArray(fullDetail.data?.tree)) {
      mergedNode = findTreeNodeById(fullDetail.data.tree, folderId);
    }
  }

  if (!mergedNode) {
    return { statusCode: 404, data: { error: 'Folder not found in this batch' } };
  }

  // Reconcile stored streams matching this folder & eagerly resolve missing stream URLs when signed in with Appx token
  const mergedStreamMap: Record<string, StoredVideoStream> = {
    ...(storedBatch?.videoStreams || {}),
    ...streamCollector
  };
  mergedNode = reconcileTreeWithStoredStreams([mergedNode], mergedStreamMap, courseId)[0];

  if (token && userId && Array.isArray(mergedNode.videos) && mergedNode.videos.length > 0) {
    const unresolved = mergedNode.videos
      .filter((v: any) => {
        const assetKey = String(v?.asset || '').trim();
        if (!assetKey.startsWith('parmar:')) return false;
        const entry = mergedStreamMap[assetKey];
        const clean = entry ? sanitizeStreamCandidates(entry.candidates || []) : [];
        return clean.length === 0;
      })
      .slice(0, 6);

    if (unresolved.length > 0) {
      await Promise.all(
        unresolved.map(async (v: any) => {
          const parts = String(v.asset).split(':');
          const videoId = parts[2] || '';
          const ytFlag = Number(parts[5] || '0');
          if (!videoId || videoId === 'demo') return;
          const liveDetails = await fetchLiveVideoCandidatesFromParmar(courseId, videoId, ytFlag, token, userId).catch(
            () => null
          );
          if (liveDetails && liveDetails.candidates.length > 0) {
            const streamEntry: StoredVideoStream = {
              title: liveDetails.title || v.title,
              ytFlag,
              candidates: liveDetails.candidates,
              updatedAt: Date.now(),
              resolvedFromDetails: true,
              ...(liveDetails.cookieHeader ? { cookieHeader: liveDetails.cookieHeader } : {}),
              ...(liveDetails.freeFlag !== undefined ? { freeFlag: liveDetails.freeFlag } : {})
            };
            streamCollector[v.asset] = streamEntry;
            mergedStreamMap[v.asset] = streamEntry;
            videoStreamCache.set(v.asset, {
              ...streamEntry,
              expiresAt: Date.now() + 30 * 60 * 1000
            });
          }
        })
      );
    }
  }

  // Persist discovered folder contents back into syncedDb if batch is stored or live items were fetched
  if (Object.keys(streamCollector).length > 0 || (liveNode && (liveNode.children?.length || liveNode.videos?.length || liveNode.pdfs?.length))) {
    const existingTree = storedBatch?.tree || [];
    const replaced = replaceTreeNodeById(existingTree, folderId, mergedNode);
    const updatedTree = replaced.replaced ? replaced.nodes : mergeCourseTrees(existingTree, [mergedNode]);
    const baseCourse = storedBatch?.course || { id: courseId, name: 'Parmar Academy Batch' };
    upsertSyncedBatch(baseCourse, updatedTree, streamCollector);
  }

  const hydratedNode = attachStreamHintsToTree([mergedNode], courseId, mergedStreamMap)[0];

  return {
    statusCode: 200,
    data: {
      status: 'success',
      code: 200,
      action: 'load_folder_content',
      course_id: courseId,
      folder_id: folderId,
      folder: hydratedNode,
      children: hydratedNode.children || [],
      videos: hydratedNode.videos || [],
      pdfs: hydratedNode.pdfs || [],
      tests: hydratedNode.tests || []
    }
  };
}

function getUpstreamReferersForTarget(target: URL, explicitPdfHint = false): string[] {
  const lower = target.href.toLowerCase();
  const isPdf =
    explicitPdfHint ||
    target.pathname.toLowerCase().endsWith('.pdf') ||
    lower.includes('static-db-v2') ||
    lower.includes('pdfweb') ||
    lower.includes('appx-pdf-keyset');

  if (isPdf) {
    return [
      'https://pdfweb.classx.co.in/',
      'https://parmaracademy.in/'
    ];
  }

  return [
    'https://parmaracademy.in/',
    'https://appx-play.akamai.net.in/',
    'https://player.appx.co.in/',
    'https://pdfweb.classx.co.in/'
  ];
}

function buildMediaTargetFallbacks(target: URL): URL[] {
  const candidates: URL[] = [target];
  const host = target.hostname.toLowerCase();
  const pathStr = target.pathname;
  const cdnAlternates: string[] = [];

  if (host === 'static-db-v2.appx.co.in') {
    cdnAlternates.push(`https://appx-content-v2.classx.co.in${pathStr}`);
    cdnAlternates.push(`https://appx-wsb-gcp-mcdn.akamai.net.in${pathStr}`);
  } else if (host === 'appx-wsb-gcp-mcdn.akamai.net.in') {
    cdnAlternates.push(`https://appx-content-v2.classx.co.in${pathStr}`);
    cdnAlternates.push(`https://static-db-v2.appx.co.in${target.pathname}${target.search}`);
  } else if (host === 'appx-content-v2.classx.co.in' && target.search) {
    cdnAlternates.push(`https://appx-content-v2.classx.co.in${pathStr}`);
  }

  for (const rawAlt of cdnAlternates) {
    const parsedAlt = validateSafeProxyUrl(rawAlt);
    if (parsedAlt && !candidates.some((c) => c.href === parsedAlt.href)) {
      candidates.push(parsedAlt);
    }
  }
  return candidates;
}

async function fetchUpstreamMediaWithFallback(
  target: URL,
  options: {
    method?: 'GET' | 'HEAD';
    range?: string;
    userAgent?: string;
    cookieHeader?: string;
    timeoutMs?: number;
  } = {}
): Promise<Response | null> {
  const method = options.method || 'GET';
  const targetsToTry = buildMediaTargetFallbacks(target);
  const timeoutMs = options.timeoutMs || 15000;

  let lastResponse: Response | null = null;
  for (const candidateTarget of targetsToTry) {
    const referers = getUpstreamReferersForTarget(candidateTarget);
    for (let i = 0; i < referers.length; i++) {
      const ref = referers[i];
      const headers: Record<string, string> = {
        Referer: ref,
        'User-Agent':
          options.userAgent ||
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
      };
      if (options.range) {
        headers.Range = options.range;
      }
      if (options.cookieHeader) {
        headers.Cookie = options.cookieHeader;
      }

      try {
        const upstream = await fetch(candidateTarget.href, {
          method,
          headers,
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (upstream.ok || upstream.status === 206) {
          return upstream;
        }
        lastResponse = upstream;
        if (upstream.status !== 403 && upstream.status !== 404) {
          return upstream;
        }
      } catch {
        // Try next referer/fallback host
      }
    }
  }
  return lastResponse;
}

function decryptAppxPdfBuffer(rawBuf: Buffer, meta?: EncryptedPdfMeta): Buffer {
  if (rawBuf.length >= 5 && rawBuf.subarray(0, 5).toString('utf8') === '%PDF-') {
    return rawBuf;
  }

  // AppX v2: full file encoded as base64 string containing 16-byte IV + AES-CBC ciphertext
  if (meta?.version === '2' && meta.key) {
    try {
      const base64Text = rawBuf.toString('utf8').trim();
      const cipherBuf = Buffer.from(base64Text, 'base64');
      if (cipherBuf.length > 16) {
        const iv = cipherBuf.subarray(0, 16);
        const encrypted = cipherBuf.subarray(16);
        const keyBytes = Buffer.from(meta.key, 'utf8');
        const algo =
          keyBytes.length === 16
            ? 'aes-128-cbc'
            : keyBytes.length === 24
              ? 'aes-192-cbc'
              : 'aes-256-cbc';
        const finalKey =
          keyBytes.length === 16 || keyBytes.length === 24 || keyBytes.length === 32
            ? keyBytes
            : Buffer.concat([keyBytes, Buffer.alloc(32)], 32);
        const decipher = crypto.createDecipheriv(algo, finalKey, iv);
        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        if (decrypted.subarray(0, 5).toString('utf8') === '%PDF-') {
          return decrypted;
        }
      }
    } catch {
      // Fall through to v1 XOR check
    }
  }

  // AppX v1: first 28 bytes XORed with key characters or byte index
  if (meta?.key && rawBuf.length >= 28) {
    const out = Buffer.from(rawBuf);
    const key = meta.key;
    for (let pos = 0; pos < 28 && pos < out.length; pos++) {
      out[pos] = pos <= key.length - 1 ? out[pos] ^ key.charCodeAt(pos) : out[pos] ^ pos;
    }
    if (out.subarray(0, 5).toString('utf8') === '%PDF-') {
      return out;
    }
  }

  return rawBuf;
}

async function probeCandidatePlayability(
  candidate: ResolvedStreamCandidate,
  cookieHeader?: string
): Promise<boolean> {
  if (candidate.stream_type === 'youtube') return true;
  const parsed = validateSafeProxyUrl(candidate.url);
  if (!parsed) return false;
  try {
    const res = await fetchUpstreamMediaWithFallback(parsed, {
      method: candidate.stream_type === 'hls' || candidate.stream_type === 'direct' ? 'GET' : 'HEAD',
      range: candidate.stream_type === 'mp4' ? 'bytes=0-0' : undefined,
      cookieHeader,
      timeoutMs: 3200
    });
    if (!res) return false;
    return res.ok || res.status === 206;
  } catch {
    return false;
  }
}

async function orderCandidatesByReachability(
  candidates: ResolvedStreamCandidate[],
  cookieHeader?: string
): Promise<{ ordered: ResolvedStreamCandidate[]; anyVerified: boolean }> {
  if (candidates.length === 0) return { ordered: [], anyVerified: false };
  const head = candidates.slice(0, 8);
  const tail = candidates.slice(8);
  const checks = await Promise.all(
    head.map((c) => probeCandidatePlayability(c, cookieHeader).catch(() => false))
  );
  const verified: ResolvedStreamCandidate[] = [];
  const unverified: ResolvedStreamCandidate[] = [];
  head.forEach((c, idx) => {
    if (checks[idx]) verified.push(c);
    else unverified.push(c);
  });
  return {
    ordered: [...verified, ...unverified, ...tail],
    anyVerified: verified.length > 0
  };
}

async function fetchLiveVideoCandidatesFromParmar(
  courseId: string,
  videoId: string,
  ytFlag: number,
  token: string,
  userId: string
): Promise<{
  candidates: ResolvedStreamCandidate[];
  title?: string;
  cookieHeader?: string;
  freeFlag?: string;
} | null> {
  const authHeaders = buildAppxAuthHeaders(token, userId);
  let vidObj: any = null;

  for (const folderWise of ['0', '1']) {
    const detailRes = await fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/fetchVideoDetailsById?course_id=${encodeURIComponent(courseId)}&video_id=${encodeURIComponent(videoId)}&ytflag=${encodeURIComponent(String(ytFlag))}&folder_wise_course=${folderWise}`,
      { headers: authHeaders },
      9000
    );
    if (detailRes?.data) {
      const parsed = Array.isArray(detailRes.data) ? detailRes.data[0] : detailRes.data;
      if (parsed && typeof parsed === 'object') {
        vidObj = parsed;
        break;
      }
    }
  }

  if (!vidObj) return null;

  const extraCandidates: ResolvedStreamCandidate[] = [];
  const mediaId = String(decryptAppxField(vidObj.media_id) || vidObj.media_id || '').trim();
  const videoKey = String(decryptAppxField(vidObj.video_key) || vidObj.video_key || '').trim();

  if (mediaId && !videoKey) {
    const hlsMediaRes = await fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/getHlsQualtiesFromMediaId?media_id=${encodeURIComponent(mediaId)}`,
      { headers: authHeaders },
      7000
    );
    const rawMediaData = hlsMediaRes?.data;
    if (typeof rawMediaData === 'string') {
      const qualities = parseHlsQualitiesFromPlaylist(rawMediaData);
      for (const q of qualities) {
        const cls = classifyPlayableUrl(q.path, 0);
        if (cls) extraCandidates.push({ ...cls, quality: q.quality });
      }
      if (qualities.length === 0) {
        const cls = classifyPlayableUrl(decryptAppxField(rawMediaData) || rawMediaData, 0);
        if (cls) extraCandidates.push(cls);
      }
    } else if (Array.isArray(rawMediaData)) {
      for (const q of rawMediaData) {
        const decPath = decryptAppxField(q?.path || q?.url) || String(q?.path || q?.url || '');
        const cls = classifyPlayableUrl(decPath, 0);
        if (cls) extraCandidates.push({ ...cls, quality: String(q?.quality || 'HLS') });
      }
    }
  }

  if (videoKey) {
    for (const folderWise of ['0', '1']) {
      const drmRes = await fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/get_mpd_drm_links?videoid=${encodeURIComponent(videoId)}&folder_wise_course=${folderWise}`,
        { headers: authHeaders },
        7000
      );
      if (Array.isArray(drmRes?.data) && drmRes.data.length > 0) {
        for (const dItem of drmRes.data) {
          const decPath = decryptAppxField(dItem?.path) || String(dItem?.path || '');
          const cls = classifyPlayableUrl(decPath, 0);
          if (cls) extraCandidates.push({ ...cls, quality: String(dItem?.quality || 'Stream') });
        }
        break;
      }
    }
  }

  const baseCandidates = extractCandidatesFromAppxItem(vidObj);
  const seen = new Set(baseCandidates.map((c) => c.url));
  const combined = [...baseCandidates];
  for (const ec of extraCandidates) {
    if (!seen.has(ec.url)) {
      seen.add(ec.url);
      combined.push(ec);
    }
  }

  return {
    candidates: combined,
    title: String(vidObj.Title || vidObj.title || '').trim() || undefined,
    cookieHeader: extractAppxCookieHeader(vidObj),
    freeFlag: vidObj.free_flag !== undefined ? String(vidObj.free_flag) : undefined
  };
}

async function resolveVideoStream(
  assetId: string,
  title: string,
  token: string | null,
  userId: string | null,
  forceRefresh = false,
  hasAppSession = false
) {
  const cleanAsset = assetId.trim();
  const cleanTitle = title.trim() || 'L2R STUDY Lecture';

  // 1. Direct URL or raw YouTube ID
  if (/^https?:\/\//i.test(cleanAsset) || /^[a-zA-Z0-9_-]{11}$/.test(cleanAsset)) {
    const classified = classifyPlayableUrl(cleanAsset);
    if (classified) {
      const playback = buildClientPlaybackUrls([classified]);
      return {
        statusCode: 200,
        payload: {
          status: 'success',
          code: 200,
          action: 'get_video_url',
          asset_id: cleanAsset,
          stream_type: playback.primaryType,
          video_url: playback.primaryUrl,
          embed_url: playback.primaryUrl,
          fallback_urls: playback.fallbackUrls,
          title: cleanTitle
        }
      };
    }
  }

  if (cleanAsset.startsWith('parmar:')) {
    const parts = cleanAsset.split(':');
    const courseId = parts[1] || '';
    const videoId = parts[2] || '';
    const subjectId = parts[3] || '';
    const topicId = parts[4] || '';
    const ytFlag = Number(parts[5] || '0');

    const memCached = videoStreamCache.get(cleanAsset);
    const dbStored = syncedDb.batches[courseId]?.videoStreams?.[cleanAsset];
    const existingEntry: StoredVideoStream | null =
      (memCached && Date.now() < memCached.expiresAt ? memCached : null) || dbStored || null;

    const existingCandidates = existingEntry ? sanitizeStreamCandidates(existingEntry.candidates) : [];

    // 2. Use cached/stored stream immediately ONLY if it is already verified or doesn't need fresh authenticated detail upgrade
    const shouldUpgradeWithDetails =
      Boolean(token && userId && courseId && videoId && videoId !== 'demo') &&
      (forceRefresh || !existingEntry || !existingEntry.resolvedFromDetails);

    if (existingEntry && existingCandidates.length > 0 && !shouldUpgradeWithDetails) {
      const probed = await orderCandidatesByReachability(
        existingCandidates,
        existingEntry.cookieHeader
      );
      // If cached authenticated stream expired/died and user has upstream token, fall through to live refresh
      const staleAuthStream =
        !probed.anyVerified && Boolean(token && userId && courseId && videoId && videoId !== 'demo');

      if (!staleAuthStream && (probed.anyVerified || hasAppSession || token)) {
        const playback = buildClientPlaybackUrls(probed.ordered, existingEntry.cookieHeader);
        return {
          statusCode: 200,
          payload: {
            status: 'success',
            code: 200,
            action: 'get_video_url',
            asset_id: cleanAsset,
            stream_type: playback.primaryType,
            video_url: playback.primaryUrl,
            embed_url: playback.primaryUrl,
            fallback_urls: playback.fallbackUrls,
            verified: probed.anyVerified,
            requiresUpstreamAuth: !probed.anyVerified && !token,
            title: cleanTitle || existingEntry.title
          }
        };
      }
    }

    // 3. Live Parmar API resolution (calls fetchVideoDetailsById for both demo & enrolled lectures when signed in)
    let candidates: ResolvedStreamCandidate[] = [];
    let resolvedTitle = existingEntry?.title || cleanTitle;
    let resolvedCookieHeader = existingEntry?.cookieHeader;
    let resolvedFromDetails = false;
    let resolvedFreeFlag = existingEntry?.freeFlag;

    if (token && userId && courseId && videoId && videoId !== 'demo') {
      const authHeaders = buildAppxAuthHeaders(token, userId);
      const liveDetails = await fetchLiveVideoCandidatesFromParmar(
        courseId,
        videoId,
        ytFlag,
        token,
        userId
      );
      if (liveDetails && liveDetails.candidates.length > 0) {
        candidates = liveDetails.candidates;
        resolvedTitle = liveDetails.title || resolvedTitle;
        resolvedCookieHeader = liveDetails.cookieHeader || resolvedCookieHeader;
        resolvedFreeFlag = liveDetails.freeFlag ?? resolvedFreeFlag;
        resolvedFromDetails = true;
      }

      if (candidates.length === 0 && subjectId && subjectId !== '0') {
        const topicItems = await fetchTopicItemsAll(
          courseId,
          subjectId,
          topicId || '-1',
          authHeaders
        );
        const match = topicItems.find((it: any) => String(it?.id) === videoId);
        if (match) {
          resolvedTitle = String(match.Title || match.title || resolvedTitle).trim();
          candidates = extractCandidatesFromAppxItem(match);
          resolvedCookieHeader = extractAppxCookieHeader(match) || resolvedCookieHeader;
          if (candidates.length > 0) resolvedFromDetails = true;
        }
      }

      if (candidates.length === 0 && (!subjectId || subjectId === '0')) {
        const folderRes = await fetchJsonWithTimeout(
          `${PARMAR_API_BASE}/get/folder_contentsv3?course_id=${encodeURIComponent(courseId)}&parent_id=${encodeURIComponent(topicId && topicId !== '0' ? topicId : '-1')}&start=-1`,
          { headers: authHeaders },
          9000
        );
        const match = (folderRes?.data || []).find((it: any) => String(it?.id) === videoId);
        if (match) {
          resolvedTitle = String(match.Title || match.title || resolvedTitle).trim();
          candidates = extractCandidatesFromAppxItem(match);
          resolvedCookieHeader = extractAppxCookieHeader(match) || resolvedCookieHeader;
          if (candidates.length > 0) resolvedFromDetails = true;
        }
      }
    }

    if (candidates.length === 0 && courseId) {
      const freeRes = await fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
        { headers: buildAppxAuthHeaders(token, userId) },
        9000
      );
      const match = (freeRes?.data || []).find((it: any) => String(it?.id) === videoId);
      if (match) {
        resolvedTitle = String(match.Title || match.title || resolvedTitle).trim();
        candidates = extractCandidatesFromAppxItem(match);
        resolvedCookieHeader = extractAppxCookieHeader(match) || resolvedCookieHeader;
        if (match.free_flag !== undefined) resolvedFreeFlag = String(match.free_flag);
      }
    }

    if (candidates.length === 0 && videoId === 'demo' && courseId) {
      const cbRes = await fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
        { headers: buildAppxAuthHeaders(token, userId) },
        9000
      );
      const rawCourse = Array.isArray(cbRes?.data) ? cbRes.data[0] : cbRes?.data;
      const demoRaw = decryptAppxField(rawCourse?.course_demo_video) || rawCourse?.course_demo_video;
      if (typeof demoRaw === 'string' && demoRaw.trim()) {
        const cls = classifyPlayableUrl(demoRaw.trim());
        if (cls) candidates = [cls];
      }
    }

    // Merge with any previously stored valid candidates (keep fresh authenticated candidates ahead of stale ones)
    if (existingCandidates.length > 0) {
      candidates = sanitizeStreamCandidates([...candidates, ...existingCandidates]);
    } else {
      candidates = sanitizeStreamCandidates(candidates);
    }

    if (candidates.length > 0) {
      const probed = await orderCandidatesByReachability(candidates, resolvedCookieHeader);
      if (!probed.anyVerified && !token && !hasAppSession) {
        return {
          statusCode: 401,
          payload: {
            status: 'error',
            code: 401,
            requiresAuth: true,
            error: 'Please sign in with your Parmar Academy account to load this lecture stream.',
            asset_id: cleanAsset,
            title: resolvedTitle
          }
        };
      }

      const streamEntry: StoredVideoStream = {
        title: resolvedTitle,
        ytFlag,
        candidates: probed.ordered,
        updatedAt: Date.now(),
        resolvedFromDetails: Boolean(resolvedFromDetails || existingEntry?.resolvedFromDetails),
        ...(resolvedCookieHeader ? { cookieHeader: resolvedCookieHeader } : {}),
        ...(resolvedFreeFlag !== undefined ? { freeFlag: resolvedFreeFlag } : {})
      };
      videoStreamCache.set(cleanAsset, {
        ...streamEntry,
        expiresAt: Date.now() + 30 * 60 * 1000
      });

      // Persist resolved stream into syncedDb if batch exists
      if (syncedDb.batches[courseId]) {
        syncedDb.batches[courseId].videoStreams[cleanAsset] = streamEntry;
        saveSyncedDb();
      }

      const playback = buildClientPlaybackUrls(probed.ordered, resolvedCookieHeader);
      return {
        statusCode: 200,
        payload: {
          status: 'success',
          code: 200,
          action: 'get_video_url',
          asset_id: cleanAsset,
          stream_type: playback.primaryType,
          video_url: playback.primaryUrl,
          embed_url: playback.primaryUrl,
          fallback_urls: playback.fallbackUrls,
          verified: probed.anyVerified,
          requiresUpstreamAuth: !probed.anyVerified && !token,
          title: resolvedTitle
        }
      };
    }

    return {
      statusCode: token ? 404 : 401,
      payload: {
        status: 'error',
        code: token ? 404 : 401,
        requiresAuth: !token,
        error: token
          ? 'No playable video stream URL was found for this Parmar Academy lecture.'
          : 'Please sign in with an enrolled Parmar Academy OTP or password account to unlock this lecture.',
        asset_id: cleanAsset,
        title: resolvedTitle
      }
    };
  }

  return {
    statusCode: 404,
    payload: {
      status: 'error',
      code: 404,
      requiresAuth: !token,
      error: 'Unable to locate video stream for this lecture.',
      asset_id: cleanAsset,
      title: cleanTitle
    }
  };
}

// 0. Auth: Automatic Session Token Generation from User Account / User ID
app.post('/api/auth/account', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }

  const rawAccount = String(
    req.body?.accountId || req.body?.userId || req.body?.identifier || req.body?.username || ''
  ).trim();
  const displayNameInput = String(req.body?.name || req.body?.displayName || '').trim();

  if (rawAccount.length < 2 || rawAccount.length > 100) {
    return res.status(400).json({
      success: false,
      error: 'Please enter a valid Account ID, User ID, mobile number, or email.'
    });
  }

  const digits = rawAccount.replace(/\D/g, '');
  const isPhoneLike = digits.length === 10 && /^[\d\s+\-()]+$/.test(rawAccount);
  const isEmailLike = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawAccount);
  const resolvedUserId = deriveUserIdFromAccount(rawAccount);

  const envToken = process.env.PARMAR_TOKEN?.trim() || null;
  const envUserId = process.env.PARMAR_USER_ID?.trim() || null;

  const userProfile: SessionUserProfile = {
    userid: resolvedUserId,
    phone: isPhoneLike ? digits : '',
    email: isEmailLike ? rawAccount : '',
    name: displayNameInput || (isPhoneLike ? `Student (${digits.slice(-4)})` : rawAccount),
    accountType: 'account'
  };

  const session = issueServerSession({
    userId: resolvedUserId,
    user: userProfile,
    upstreamToken: envToken,
    upstreamUserId: envUserId || resolvedUserId
  });
  await persistSessionToCloud(session);

  if (envToken && (envUserId || resolvedUserId)) {
    syncUserBatchesToStore(envToken, envUserId || resolvedUserId).catch(() => {});
  }

  setSessionCookie(req, res, session.sessionToken);
  return res.json({
    success: true,
    token: session.sessionToken,
    userId: session.userId,
    user: session.user
  });
});

// 1. Auth: Send Parmar Academy OTP
app.post('/api/auth/send-otp', async (req, res) => {
  const rawDigits = String(req.body?.mobile || req.body?.phone || '').replace(/\D/g, '');
  const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
  if (mobile.length !== 10) {
    return res.status(400).json({ success: false, error: 'Please enter a valid 10-digit mobile number.' });
  }

  try {
    const upstream = await fetch(
      `${PARMAR_API_BASE}/get/sendotp?phone=${encodeURIComponent(mobile)}`,
      {
        method: 'GET',
        headers: APPX_BASE_HEADERS,
        signal: AbortSignal.timeout(10000)
      }
    );
    const data: any = await upstream.json().catch(() => ({}));
    const ok = upstream.ok && (Number(data?.status) === 200 || data?.success === true);
    if (!ok) {
      return res.status(400).json({
        success: false,
        error: data?.message || data?.msg || 'Could not send OTP. Please check your mobile number.'
      });
    }
    return res.json({
      success: true,
      message: data?.message || 'OTP sent to your Parmar Academy mobile number.'
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      error: err?.message || 'Failed to reach Parmar Academy OTP service.'
    });
  }
});

// 2. Auth: Verify Parmar Academy OTP & immediately unlock ALL enrolled batches + trigger background pre-cache
app.post('/api/auth/verify-otp', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }

  const rawDigits = String(req.body?.mobile || req.body?.phone || '').replace(/\D/g, '');
  const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
  const code = String(req.body?.code || req.body?.otp || '').trim();
  if (mobile.length !== 10 || code.length < 4) {
    return res.status(400).json({ success: false, error: 'Valid 10-digit mobile number and OTP code are required.' });
  }

  const deviceId = getStableDeviceId(mobile, req.body?.deviceId);

  try {
    const upstream = await fetch(
      `${PARMAR_API_BASE}/get/otpverify?useremail=${encodeURIComponent(mobile)}&otp=${encodeURIComponent(code)}&device_id=${encodeURIComponent(deviceId)}&mydeviceid=&mydeviceid2=`,
      {
        method: 'GET',
        headers: APPX_BASE_HEADERS,
        signal: AbortSignal.timeout(10000)
      }
    );
    const json: any = await upstream.json().catch(() => ({}));
    const data = Array.isArray(json?.data) ? json.data[0] || {} : json?.data || {};
    const { upstreamToken, refreshToken, tokenExpiresAt } = extractUpstreamTokensFromPayload(json);
    const rawUserIdCandidate = [
      data?.userid,
      data?.user_id,
      data?.userId,
      data?.id,
      extractUserIdFromJwt(upstreamToken),
      deriveUserIdFromAccount(mobile)
    ].find((v) => v !== undefined && v !== null && String(v).trim() !== '');
    const resolvedUserId = String(rawUserIdCandidate || deriveUserIdFromAccount(mobile)).trim();

    if (upstream.ok && (Number(json?.status) === 200 || json?.success === true) && upstreamToken) {
      const existingCloudAcc = await getCloudAccountByUserId(resolvedUserId).catch(() => null);
      const linkedUsername = existingCloudAcc?.username;

      const userProfile: SessionUserProfile = {
        userid: resolvedUserId,
        phone: String(data?.phone || mobile),
        email: String(data?.email || ''),
        name: String(data?.name || data?.username || `Student (${mobile.slice(-4)})`),
        accountType: 'parmar',
        ...(linkedUsername ? { username: linkedUsername } : {})
      };

      await hydrateSyncedDbFromCloud().catch(() => {});

      const { enrolledIds } = await fetchAndRegisterEnrolledCourses(upstreamToken, resolvedUserId).catch(() => ({
        enrolledCourses: [],
        enrolledIds: []
      }));

      await saveCloudAccountTokens({
        upstreamUserId: resolvedUserId,
        upstreamToken,
        refreshToken,
        tokenExpiresAt,
        deviceId,
        identifier: mobile,
        ...(linkedUsername ? { username: linkedUsername, usernameKey: linkedUsername.toLowerCase() } : {}),
        enrolledBatchIds: enrolledIds,
        user: userProfile,
        updatedAt: Date.now()
      }).catch(() => false);

      const session = issueServerSession({
        userId: resolvedUserId,
        user: userProfile,
        upstreamToken,
        refreshToken,
        tokenExpiresAt,
        deviceId,
        username: linkedUsername,
        upstreamUserId: resolvedUserId
      });
      await persistSessionToCloud(session);

      const courses = await getAllMergedCourses(upstreamToken, resolvedUserId).catch(() => []);
      syncUserBatchesToStore(upstreamToken, resolvedUserId).catch(() => {});
      setSessionCookie(req, res, session.sessionToken);

      return res.json({
        success: true,
        token: session.sessionToken,
        userId: session.userId,
        user: session.user,
        pinConfigured: Boolean(linkedUsername),
        enrolledCount: enrolledIds.length,
        enrolledBatchIds: enrolledIds,
        courses
      });
    }

    return res.status(401).json({
      success: false,
      error: json?.message || json?.msg || 'Invalid OTP code. Please try again.'
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      error: err?.message || 'Failed to verify OTP with Parmar Academy.'
    });
  }
});

// 3. Auth: Parmar Academy Email/Mobile + Password Login & immediately unlock ALL enrolled batches + trigger background pre-cache
app.post('/api/auth/login', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }

  const identifier = String(req.body?.identifier || req.body?.email || req.body?.mobile || '').trim();
  const password = String(req.body?.password || '').trim();
  if (!identifier || !password) {
    return res.status(400).json({
      success: false,
      error: 'Please enter your Parmar Academy phone/email and password.'
    });
  }

  const deviceId = getStableDeviceId(identifier, req.body?.deviceId);

  try {
    const body = new URLSearchParams({
      email: identifier,
      password,
      device_id: deviceId,
      extra_details: '1'
    }).toString();

    const upstream = await fetch(`${PARMAR_API_BASE}/post/userLogin`, {
      method: 'POST',
      headers: {
        ...APPX_BASE_HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body,
      signal: AbortSignal.timeout(10000)
    });

    const json: any = await upstream.json().catch(() => ({}));
    const data = Array.isArray(json?.data) ? json.data[0] || {} : json?.data || {};
    const { upstreamToken, refreshToken, tokenExpiresAt } = extractUpstreamTokensFromPayload(json);
    const rawUserIdCandidate = [
      data?.userid,
      data?.user_id,
      data?.userId,
      data?.id,
      extractUserIdFromJwt(upstreamToken),
      deriveUserIdFromAccount(identifier)
    ].find((v) => v !== undefined && v !== null && String(v).trim() !== '');
    const resolvedUserId = String(rawUserIdCandidate || deriveUserIdFromAccount(identifier)).trim();

    if (upstream.ok && (Number(json?.status) === 200 || json?.success === true) && upstreamToken) {
      const existingCloudAcc = await getCloudAccountByUserId(resolvedUserId).catch(() => null);
      const linkedUsername = existingCloudAcc?.username;

      const phone = String(data?.phone || (/^\d{10}$/.test(identifier) ? identifier : '')).trim();
      const userProfile: SessionUserProfile = {
        userid: resolvedUserId,
        phone: phone || (/^\d{10}$/.test(identifier) ? identifier : ''),
        email: String(data?.email || (identifier.includes('@') ? identifier : '')),
        name: String(data?.name || data?.username || identifier),
        accountType: 'parmar',
        ...(linkedUsername ? { username: linkedUsername } : {})
      };

      await hydrateSyncedDbFromCloud().catch(() => {});

      const { enrolledIds } = await fetchAndRegisterEnrolledCourses(upstreamToken, resolvedUserId).catch(() => ({
        enrolledCourses: [],
        enrolledIds: []
      }));

      await saveCloudAccountTokens({
        upstreamUserId: resolvedUserId,
        upstreamToken,
        refreshToken,
        tokenExpiresAt,
        deviceId,
        identifier,
        ...(linkedUsername ? { username: linkedUsername, usernameKey: linkedUsername.toLowerCase() } : {}),
        enrolledBatchIds: enrolledIds,
        user: userProfile,
        updatedAt: Date.now()
      }).catch(() => false);

      const session = issueServerSession({
        userId: resolvedUserId,
        user: userProfile,
        upstreamToken,
        refreshToken,
        tokenExpiresAt,
        deviceId,
        username: linkedUsername,
        upstreamUserId: resolvedUserId
      });
      await persistSessionToCloud(session);

      const courses = await getAllMergedCourses(upstreamToken, resolvedUserId).catch(() => []);
      syncUserBatchesToStore(upstreamToken, resolvedUserId).catch(() => {});
      setSessionCookie(req, res, session.sessionToken);

      return res.json({
        success: true,
        token: session.sessionToken,
        userId: session.userId,
        user: session.user,
        pinConfigured: Boolean(linkedUsername),
        enrolledCount: enrolledIds.length,
        enrolledBatchIds: enrolledIds,
        courses
      });
    }

    return res.status(401).json({
      success: false,
      error: json?.message || json?.msg || 'Invalid Parmar Academy login credentials.'
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      error: err?.message || 'Failed to sign in with Parmar Academy.'
    });
  }
});

// 3b. Auth: Save or Update Username + PIN mapped to saved cloud tokens (no OTP needed on future deploys)
app.post('/api/auth/pin-setup', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }

  const { appSession, token, userId } = await resolveAuthContext(req);
  if (!appSession || !token || !userId || appSession.user.accountType !== 'parmar') {
    return res.status(401).json({
      success: false,
      error: 'Please sign in via OTP or Password first before setting up a Quick PIN login.'
    });
  }

  const norm = normalizePinUsername(req.body?.username);
  if (!norm) {
    return res.status(400).json({
      success: false,
      error: 'Username must be 2–40 characters using letters, numbers, "_", ".", or "-".'
    });
  }
  const pinRaw = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
  if (!isValidPinInput(pinRaw)) {
    return res.status(400).json({
      success: false,
      error: 'PIN must be 4–16 characters without spaces.'
    });
  }

  try {
    const existingPin = await getCloudPinAccount(norm.usernameKey);
    if (existingPin && existingPin.upstreamUserId !== userId) {
      return res.status(409).json({
        success: false,
        error: 'This username is already linked to another account. Please pick a different username.'
      });
    }

    const cloudAcc = await getCloudAccountByUserId(userId).catch(() => null);
    const updatedUser: SessionUserProfile = {
      ...appSession.user,
      username: norm.username
    };

    const ok = await saveCloudPinAccount({
      username: norm.username,
      usernameKey: norm.usernameKey,
      pin: pinRaw,
      upstreamUserId: userId,
      upstreamToken: token,
      refreshToken: appSession.refreshToken || cloudAcc?.refreshToken || '',
      tokenExpiresAt:
        appSession.tokenExpiresAt ||
        cloudAcc?.tokenExpiresAt ||
        extractJwtExpiryMs(token) ||
        Date.now() + 90 * 24 * 60 * 60 * 1000,
      deviceId: appSession.deviceId || cloudAcc?.deviceId,
      user: updatedUser,
      createdAt: existingPin?.createdAt || Date.now(),
      updatedAt: Date.now()
    });

    if (!ok) {
      return res.status(502).json({
        success: false,
        error: 'Could not save PIN login to cloud storage right now. Please retry.'
      });
    }

    appSession.username = norm.username;
    appSession.user = updatedUser;
    sessionStore.set(appSession.sessionId, appSession);
    await persistSessionToCloud(appSession);

    return res.json({
      success: true,
      username: norm.username,
      user: updatedUser
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to save Quick PIN login.'
    });
  }
});

// 3c. Auth: Simple App-Level Login (Username + PIN) mapped to cloud tokens & cached batches (no OTP required)
app.post('/api/auth/pin-login', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }

  const norm = normalizePinUsername(req.body?.username);
  const pinRaw = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
  if (!norm || !isValidPinInput(pinRaw)) {
    return res.status(400).json({
      success: false,
      error: 'Please enter a valid username and 4–16 character PIN.'
    });
  }

  try {
    const pinRecord = await getCloudPinAccount(norm.usernameKey);
    if (!pinRecord || !verifyPinConstantTime(pinRecord.pin, pinRaw)) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username or PIN.'
      });
    }

    const cloudAcc = await getCloudAccountByUserId(pinRecord.upstreamUserId).catch(() => null);
    const effectiveToken = cloudAcc?.upstreamToken || pinRecord.upstreamToken;
    const effectiveRefreshToken = cloudAcc?.refreshToken || pinRecord.refreshToken || '';
    const effectiveUserId = pinRecord.upstreamUserId;
    const effectiveExpiry =
      extractJwtExpiryMs(effectiveToken) ||
      cloudAcc?.tokenExpiresAt ||
      pinRecord.tokenExpiresAt ||
      Date.now() + 90 * 24 * 60 * 60 * 1000;

    // Immediately hydrate all cached batches & streams from cloud storage
    await hydrateSyncedDbFromCloud().catch(() => {});

    const userProfile: SessionUserProfile = {
      ...(cloudAcc?.user || pinRecord.user),
      userid: effectiveUserId,
      accountType: 'parmar',
      username: pinRecord.username
    };

    const session = issueServerSession({
      userId: effectiveUserId,
      user: userProfile,
      upstreamToken: effectiveToken,
      refreshToken: effectiveRefreshToken,
      tokenExpiresAt: effectiveExpiry,
      deviceId: cloudAcc?.deviceId || pinRecord.deviceId,
      username: pinRecord.username,
      upstreamUserId: effectiveUserId
    });

    // Proactively auto-refresh upstream token if nearing expiry
    await ensureFreshUpstreamToken(session).catch(() => false);
    await persistSessionToCloud(session);

    const activeToken = session.upstreamToken || effectiveToken;

    // Mark previously enrolled batches immediately from cloud record, plus verify live if fast
    const cachedEnrolledIds = Array.isArray(cloudAcc?.enrolledBatchIds)
      ? cloudAcc.enrolledBatchIds
      : [];
    for (const cid of cachedEnrolledIds) {
      if (syncedDb.batches[cid]) {
        syncedDb.batches[cid].course.enrolled = true;
        syncedDb.batches[cid].course.unlockedForAll = true;
      }
    }

    const { enrolledIds: liveEnrolledIds } = activeToken
      ? await Promise.race([
          fetchAndRegisterEnrolledCourses(activeToken, effectiveUserId).catch(() => ({
            enrolledCourses: [],
            enrolledIds: []
          })),
          new Promise<{ enrolledCourses: NormalizedCourse[]; enrolledIds: string[] }>((resolve) =>
            setTimeout(() => resolve({ enrolledCourses: [], enrolledIds: cachedEnrolledIds }), 2500)
          )
        ])
      : { enrolledIds: cachedEnrolledIds };

    const mergedEnrolledIds = Array.from(new Set([...cachedEnrolledIds, ...liveEnrolledIds]));
    const courses = await getAllMergedCourses(activeToken || null, effectiveUserId).catch(() => []);

    // Only crawl upstream batches that are NOT already deeply cached in Firestore/cloud
    const hasMissingSync = mergedEnrolledIds.some((cid) => {
      const b = syncedDb.batches[cid];
      return !b || !b.course?.synced || isPublicOnlyTree(b.tree || []) || treeHasUnloadedFolders(b.tree || []);
    });
    const syncStarted = Boolean(activeToken && (hasMissingSync || mergedEnrolledIds.length === 0));
    if (syncStarted && activeToken) {
      syncUserBatchesToStore(activeToken, effectiveUserId).catch(() => {});
    }

    setSessionCookie(req, res, session.sessionToken);
    return res.json({
      success: true,
      token: session.sessionToken,
      userId: session.userId,
      user: session.user,
      pinConfigured: true,
      hydratedFromCloud: true,
      syncStarted,
      enrolledCount: mergedEnrolledIds.length,
      enrolledBatchIds: mergedEnrolledIds,
      courses
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      error: err?.message || 'Unable to sign in with PIN right now.'
    });
  }
});

// 4. Auth: Validate & restore active 1-year cloud session (with auto-refresh) or auto-issue guest student session
app.get('/api/auth/session', async (req, res) => {
  await hydrateSyncedDbFromCloud().catch(() => {});
  const { token, userId, appSession } = await resolveAuthContext(req);
  if (!appSession && !token) {
    const envToken = process.env.PARMAR_TOKEN?.trim() || null;
    const envUserId = process.env.PARMAR_USER_ID?.trim() || null;
    const guestId = envUserId || `stu_${crypto.randomBytes(6).toString('hex')}`;
    const guestProfile: SessionUserProfile = {
      userid: guestId,
      phone: '',
      email: '',
      name: 'Student Session',
      accountType: 'account'
    };
    const guestSession = issueServerSession({
      userId: guestId,
      user: guestProfile,
      upstreamToken: envToken,
      upstreamUserId: envUserId || guestId
    });
    await persistSessionToCloud(guestSession);
    setSessionCookie(req, res, guestSession.sessionToken);
    return res.json({
      authenticated: true,
      valid: true,
      expired: false,
      isGuest: !envToken,
      token: guestSession.sessionToken,
      userId: guestSession.userId,
      user: guestSession.user
    });
  }

  if (appSession) {
    if (appSession.upstreamToken && isJwtExpired(appSession.upstreamToken)) {
      await ensureFreshUpstreamToken(appSession, true).catch(() => false);
    }

    if (appSession.upstreamToken && appSession.upstreamUserId && !isJwtExpired(appSession.upstreamToken)) {
      try {
        const upstream = await fetch(
          `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(appSession.upstreamUserId)}`,
          {
            method: 'GET',
            headers: buildAppxAuthHeaders(appSession.upstreamToken, appSession.upstreamUserId),
            signal: AbortSignal.timeout(8000)
          }
        );

        const payload: any = await upstream.json().catch(() => null);
        if (upstream.status === 401 || Number(payload?.status) === 401) {
          await ensureFreshUpstreamToken(appSession, true).catch(() => false);
        }
      } catch {
        // Keep active 1-year cloud session when upstream check is temporarily unreachable
      }
    }

    setSessionCookie(req, res, appSession.sessionToken);
    return res.json({
      authenticated: true,
      valid: true,
      expired: false,
      pinConfigured: Boolean(appSession.username || appSession.user.username),
      token: appSession.sessionToken,
      userId: appSession.userId,
      user: appSession.user
    });
  }

  if (token && isJwtExpired(token)) {
    return res.status(401).json({
      authenticated: false,
      valid: false,
      expired: true,
      error: 'Session token has expired.'
    });
  }

  return res.json({
    authenticated: true,
    valid: true,
    expired: false,
    ...(userId ? { userId } : {})
  });
});

// 4b. Auth: Logout and clear server session + cloud session + HttpOnly cookie
app.post('/api/auth/logout', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }
  const { appSession } = await resolveAuthContext(req);
  if (appSession) {
    sessionStore.delete(appSession.sessionId);
    await deleteCloudSession(appSession.sessionId).catch(() => false);
  }
  clearSessionCookie(req, res);
  return res.json({ success: true });
});

// 5. Sync logged-in user's batches (enrolled via Parmar API if upstream token is present, plus unlocked/stored batches)
app.post('/api/sync-batches', async (req, res) => {
  if (!verifyMutationOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site request rejected.' });
  }

  const { token, userId, appSession } = await resolveAuthContext(req);
  if (!appSession && (!token || !userId)) {
    return res.status(401).json({
      success: false,
      error: 'Authentication is required to sync batches.'
    });
  }

  try {
    await hydrateSyncedDbFromCloud().catch(() => {});
    if (token && userId) {
      const syncPromise = syncUserBatchesToStore(token, userId);
      const result = await Promise.race([
        syncPromise.then((summary) => ({ done: true as const, summary })),
        new Promise<{ done: false }>((resolve) => setTimeout(() => resolve({ done: false }), 15000))
      ]);
      const courses = await getAllMergedCourses(token, userId);
      const progress = syncProgressMap.get(userId) || null;
      if (result.done) {
        return res.json({
          success: true,
          inProgress: false,
          progress,
          ...result.summary,
          courses
        });
      }
      return res.json({
        success: true,
        inProgress: true,
        progress,
        syncedCount: progress?.syncedBatchIds.length || 0,
        syncedBatchIds: progress?.syncedBatchIds || [],
        totalStoredBatches: Object.keys(syncedDb.batches).length,
        courses
      });
    }

    const courses = await getAllMergedCourses(token, userId);
    return res.json({
      success: true,
      inProgress: false,
      syncedCount: Object.keys(syncedDb.batches).length,
      syncedBatchIds: Object.keys(syncedDb.batches),
      totalStoredBatches: Object.keys(syncedDb.batches).length,
      courses
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to sync batches.'
    });
  }
});

// 5b. Live sync status polling endpoint (allows long multi-batch syncs without HTTP timeouts)
app.get('/api/sync-status', async (req, res) => {
  const { token, userId } = await resolveAuthContext(req);
  if (!userId) {
    return res.json({ success: true, inProgress: false, progress: null });
  }
  const progress = syncProgressMap.get(userId) || null;
  const inProgress = Boolean(progress?.syncing || activeUserSyncs.has(userId));
  const includeCourses = req.query.includeCourses === '1' || !inProgress;
  const courses = includeCourses ? await getAllMergedCourses(token, userId).catch(() => []) : undefined;
  return res.json({
    success: true,
    inProgress,
    progress,
    ...(courses ? { courses } : {})
  });
});

// 6. Get all Parmar Academy batches (merged public catalog + permanently stored batches + user enrolled sync)
app.get('/api/courses', async (req, res) => {
  try {
    await hydrateSyncedDbFromCloud().catch(() => {});
    const { token, userId } = await resolveAuthContext(req);
    const courses = await getAllMergedCourses(token, userId);
    return res.json({
      status: 'success',
      total: courses.length,
      syncedCount: Object.keys(syncedDb.batches).length,
      courses
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load Parmar Academy courses' });
  }
});

// 7. Get specific Parmar Academy course details & curriculum (serves synced data universally to all users)
app.get('/api/course/:id', async (req, res) => {
  try {
    const { token, userId } = await resolveAuthContext(req);
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const result = await handleCourseDetail(req.params.id, token, userId, forceRefresh);
    return res.status(result.statusCode).json(result.data);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load course details' });
  }
});

// 7b. Dynamically fetch any folder's subfolders, lectures, PDFs & video stream URLs using active session
app.get('/api/course/:id/folder/:folderId', async (req, res) => {
  try {
    const { token, userId } = await resolveAuthContext(req);
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const result = await handleFolderContents(req.params.id, req.params.folderId, token, userId, forceRefresh);
    return res.status(result.statusCode).json(result.data);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load folder contents' });
  }
});

// 8. Resolve playable stream URL for a lecture asset
app.get('/api/video', async (req, res) => {
  const assetId = String(req.query.asset || '').trim();
  const title = String(req.query.title || '').trim();
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  if (!assetId) {
    return res.status(400).json({ status: 'error', error: 'asset query param is required' });
  }

  const { token, userId, appSession } = await resolveAuthContext(req);
  const resolved = await resolveVideoStream(assetId, title, token, userId, forceRefresh, Boolean(appSession));
  return res.status(resolved.statusCode).json(resolved.payload);
});

// 8b. Live & Upcoming Classes across Parmar Academy batches
app.get('/api/live-classes', async (req, res) => {
  try {
    await hydrateSyncedDbFromCloud().catch(() => {});
    const { token, userId } = await resolveAuthContext(req);
    if (!token && liveClassesCache.value && Date.now() < liveClassesCache.value.expiresAt) {
      return res.json(liveClassesCache.value.data);
    }

    const requestHeaders = buildAppxAuthHeaders(token, userId);
    const liveItems: any[] = [];
    const seenAssets = new Set<string>();

    // Collect pre-identified live lectures from stored synced batches
    for (const stored of Object.values(syncedDb.batches)) {
      const cId = stored.course.id;
      const cName = stored.course.name;
      const thumb = stored.course.thumbnail || PARMAR_FALLBACK_THUMB;

      const walkLive = (nodes: any[], pathNames: string[] = []) => {
        for (const node of nodes || []) {
          const nextPath = [...pathNames, node.name].filter(Boolean);
          for (const v of node.videos || []) {
            if (v?.isLive || /\blive\b|लाइव/i.test(v?.title || '')) {
              const assetKey = String(v.asset || '').trim();
              if (!assetKey || seenAssets.has(assetKey)) continue;
              seenAssets.add(assetKey);
              liveItems.push({
                id: assetKey,
                title: v.title,
                courseId: cId,
                courseName: cName,
                chapterName: nextPath.join(' › ') || cName,
                thumbnail: thumb,
                asset: assetKey,
                status: 'recorded'
              });
            }
          }
          if (Array.isArray(node.children) && node.children.length > 0) {
            walkLive(node.children, nextPath);
          }
        }
      };
      walkLive(stored.tree || []);
    }

    // Query live status & previous live classes across top synced batches when live endpoints respond
    const batchTargets = Object.values(syncedDb.batches)
      .slice(0, 6)
      .map((b) => b.course);

    await Promise.all(
      batchTargets.map(async (course) => {
        const sup = await fetchCourseLiveAndPreviousVideos(course.id, requestHeaders).catch(() => ({
          liveItems: [],
          prevLiveItems: []
        }));

        const processItems = (arr: any[], statusKind: 'live' | 'recorded') => {
          for (const it of arr) {
            const itemId = String(it?.id || '').trim();
            if (!itemId) continue;
            const ytFlag = Number(it?.ytFlag || it?.ytFlagWeb || 0);
            const assetKey = `parmar:${course.id}:${itemId}:${it?.subject || '0'}:${it?.topic || '0'}:${ytFlag}`;
            const candidates = extractCandidatesFromAppxItem(it);
            const cookieHeader = extractAppxCookieHeader(it);
            if (candidates.length > 0) {
              videoStreamCache.set(assetKey, {
                title: String(it.Title || it.title || 'Live Class').trim(),
                ytFlag,
                candidates,
                updatedAt: Date.now(),
                ...(cookieHeader ? { cookieHeader } : {}),
                expiresAt: Date.now() + 30 * 60 * 1000
              });
            }
            if (seenAssets.has(assetKey)) continue;
            seenAssets.add(assetKey);

            const pdfUrl = sanitizeValidMediaUrl(decryptAppxField(it?.pdf_link) || it?.pdf_link);
            registerEncryptedPdfMeta(pdfUrl, it?.pdf_encryption_version, it?.pdf_encryption_key);

            liveItems.unshift({
              id: assetKey,
              title: String(it?.Title || it?.title || 'Live Session').trim(),
              courseId: course.id,
              courseName: course.name,
              chapterName: statusKind === 'live' ? 'Live Now' : 'Recent Live Class',
              thumbnail: sanitizeHttpUrl(it?.thumbnail) || course.thumbnail || PARMAR_FALLBACK_THUMB,
              asset: assetKey,
              ...(pdfUrl ? { pdfLink: pdfUrl } : {}),
              startTime: it?.date_and_time || it?.strtotime || undefined,
              status: statusKind
            });
          }
        };

        processItems(sup.liveItems, 'live');
        processItems(sup.prevLiveItems.slice(0, 8), 'recorded');
      })
    );

    const payload = {
      status: 'success',
      total: liveItems.length,
      classes: liveItems.slice(0, 60)
    };
    if (!token) {
      liveClassesCache.value = { data: payload, expiresAt: Date.now() + 3 * 60 * 1000 };
    }
    return res.json(payload);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load live classes' });
  }
});

// 8c. Daily Updates (Current Affairs PDFs + Study Magazines & Bullet PDFs)
app.get('/api/daily-updates', async (_req, res) => {
  try {
    if (dailyUpdatesCache.value && Date.now() < dailyUpdatesCache.value.expiresAt) {
      return res.json(dailyUpdatesCache.value.data);
    }

    const [caItems, magazineItems] = await Promise.all([
      fetchAllAppxRecords(
        (start) => `${PARMAR_API_BASE}/get/currentaffairs?start=${start}`,
        APPX_BASE_HEADERS,
        9000
      ).catch(() => []),
      fetchAllAppxRecords(
        (start) => `${PARMAR_API_BASE}/get/notes2_list?start=${start}`,
        APPX_BASE_HEADERS,
        9000
      ).catch(() => [])
    ]);

    const currentAffairs = caItems
      .map((it: any) => {
        const pdfUrl =
          sanitizeValidMediaUrl(decryptAppxField(it?.pdf_link) || it?.pdf_link) ||
          sanitizeValidMediaUrl(decryptAppxField(it?.pdf_summary_link) || it?.pdf_summary_link);
        if (!pdfUrl) return null;
        registerEncryptedPdfMeta(pdfUrl, it?.pdf_encryption_version, it?.pdf_encryption_key);
        return {
          id: String(it?.id || ''),
          title: String(it?.title || it?.Title || 'Current Affairs').trim(),
          date: String(it?.date_and_time || '').trim(),
          thumbnail: sanitizeHttpUrl(it?.thumbnail) || PARMAR_FALLBACK_THUMB,
          pdfLink: pdfUrl
        };
      })
      .filter(Boolean);

    const magazines = magazineItems
      .map((it: any) => {
        const pdfUrl =
          sanitizeValidMediaUrl(decryptAppxField(it?.pdf_link) || it?.pdf_link) ||
          sanitizeValidMediaUrl(decryptAppxField(it?.demo_pdf) || it?.demo_pdf) ||
          sanitizeValidMediaUrl(decryptAppxField(it?.pdf_summary_link) || it?.pdf_summary_link);
        if (!pdfUrl) return null;
        registerEncryptedPdfMeta(pdfUrl, it?.pdf_encryption_version, it?.pdf_encryption_key);
        return {
          id: String(it?.id || ''),
          title: String(it?.title || it?.Title || 'Study Magazine').trim(),
          description: stripHtml(it?.description || '').slice(0, 200),
          thumbnail: sanitizeHttpUrl(it?.image || it?.thumbnail) || PARMAR_FALLBACK_THUMB,
          pdfLink: pdfUrl,
          isSample: !it?.pdf_link && Boolean(it?.demo_pdf)
        };
      })
      .filter(Boolean);

    const payload = {
      status: 'success',
      currentAffairs,
      magazines,
      notices: []
    };
    dailyUpdatesCache.value = { data: payload, expiresAt: Date.now() + 5 * 60 * 1000 };
    return res.json(payload);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load daily updates' });
  }
});

// 9. Same-origin HLS / MP4 / PDF proxy (fixes CORS, Edge-Cache-Cookie, Referer & encrypted PDFs)
async function handleStreamProxy(req: express.Request, res: express.Response) {
  const target = validateSafeProxyUrl(req.query.url);
  if (!target) {
    return res.status(400).json({ error: 'Invalid stream URL' });
  }

  const sk = typeof req.query.sk === 'string' ? req.query.sk.trim() : '';
  const authCtx = sk ? streamProxyAuthMap.get(sk) : undefined;
  const cookieHeader = authCtx && authCtx.expiresAt > Date.now() ? authCtx.cookieHeader : undefined;
  const isHead = req.method === 'HEAD';
  const pdfMeta = getEncryptedPdfMeta(target);
  const looksLikePdf =
    target.pathname.toLowerCase().endsWith('.pdf') || Boolean(pdfMeta);

  try {
    // Serve range or full response from short-lived decrypted PDF buffer when PDF decryption is required
    if (looksLikePdf && pdfMeta) {
      const cachedPdf = decryptedPdfCache.get(target.href);
      let pdfBuf: Buffer | null =
        cachedPdf && Date.now() < cachedPdf.expiresAt ? cachedPdf.buf : null;

      if (!pdfBuf) {
        const upstreamPdf = await fetchUpstreamMediaWithFallback(target, {
          method: 'GET',
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
          cookieHeader,
          timeoutMs: 25000
        });
        if (!upstreamPdf || (!upstreamPdf.ok && upstreamPdf.status !== 206)) {
          return res.status(upstreamPdf?.status || 502).send('Upstream PDF unavailable');
        }
        const rawBuf = Buffer.from(await upstreamPdf.arrayBuffer());
        pdfBuf = decryptAppxPdfBuffer(rawBuf, pdfMeta);
        if (decryptedPdfCache.size >= 10) {
          const oldestKey = decryptedPdfCache.keys().next().value;
          if (oldestKey) decryptedPdfCache.delete(oldestKey);
        }
        decryptedPdfCache.set(target.href, {
          buf: pdfBuf,
          expiresAt: Date.now() + 5 * 60 * 1000
        });
      }

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Accept-Ranges', 'bytes');

      if (isHead) {
        res.setHeader('Content-Length', String(pdfBuf.length));
        return res.status(200).end();
      }

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
      const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (rangeMatch && pdfBuf.length > 0) {
        const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
        const end = rangeMatch[2]
          ? Math.min(Number(rangeMatch[2]), pdfBuf.length - 1)
          : pdfBuf.length - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < pdfBuf.length) {
          const slice = pdfBuf.subarray(start, end + 1);
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${pdfBuf.length}`);
          res.setHeader('Content-Length', String(slice.length));
          return res.send(slice);
        }
      }

      res.setHeader('Content-Length', String(pdfBuf.length));
      return res.status(200).send(pdfBuf);
    }

    const upstream = await fetchUpstreamMediaWithFallback(target, {
      method: isHead ? 'HEAD' : 'GET',
      range: typeof req.headers.range === 'string' ? req.headers.range : undefined,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      cookieHeader,
      timeoutMs: 15000
    });

    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      return res.status(upstream?.status || 502).send('Upstream media unavailable');
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const lowerCt = contentType.toLowerCase();
    const isPlaylistHeader =
      lowerCt.includes('mpegurl') || target.pathname.toLowerCase().endsWith('.m3u8');

    res.setHeader('Cache-Control', 'no-store');

    if (isHead) {
      res.status(upstream.status);
      res.setHeader('Content-Type', isPlaylistHeader ? 'application/vnd.apple.mpegurl; charset=utf-8' : contentType);
      const cl = upstream.headers.get('content-length');
      const ar = upstream.headers.get('accept-ranges');
      if (cl) res.setHeader('Content-Length', cl);
      if (ar) res.setHeader('Accept-Ranges', ar);
      return res.end();
    }

    const contentLengthHeader = Number(upstream.headers.get('content-length') || '0');
    const shouldSniffPlaylist =
      isPlaylistHeader ||
      ((lowerCt.startsWith('text/') || lowerCt === 'application/octet-stream') &&
        !looksLikePdf &&
        !req.headers.range &&
        contentLengthHeader > 0 &&
        contentLengthHeader < 512 * 1024);

    if (shouldSniffPlaylist) {
      const text = await upstream.text();
      if (isPlaylistHeader || text.trimStart().startsWith('#EXTM3U')) {
        const baseHref = upstream.url || target.href;
        const skSuffix = sk ? `&sk=${encodeURIComponent(sk)}` : '';
        const rewriteUri = (rawUri: string) => {
          try {
            const abs = new URL(rawUri, baseHref).href;
            if (!validateSafeProxyUrl(abs)) return rawUri;
            return `/api/stream-proxy?url=${encodeURIComponent(abs)}${skSuffix}`;
          } catch {
            return rawUri;
          }
        };

        const rewritten = text
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewriteUri(uri)}"`);
            }
            return rewriteUri(trimmed);
          })
          .join('\n');

        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        return res.send(rewritten);
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      return res.send(text);
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', looksLikePdf && lowerCt === 'application/octet-stream' ? 'application/pdf' : contentType);
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body as any);
      res.on('close', () => {
        if (!nodeStream.destroyed) nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502);
        res.end();
      });
      return nodeStream.pipe(res);
    }

    const buf: Buffer = Buffer.from(await upstream.arrayBuffer());
    return res.send(buf);
  } catch (err: any) {
    if (!res.headersSent) {
      return res.status(502).json({ error: err?.message || 'Media proxy failed' });
    }
    res.end();
  }
}

app.get('/api/stream-proxy', handleStreamProxy);
app.head('/api/stream-proxy', handleStreamProxy);

// Serve frontend in dev or prod
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  hydrateSyncedDbFromCloud().catch(() => {});
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`L2R STUDY Parmar Academy Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
