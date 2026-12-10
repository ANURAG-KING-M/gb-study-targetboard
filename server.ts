import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import net from 'net';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

const PARMAR_API_BASE = 'https://parmaracademyapi.classx.co.in';
const PARMAR_FALLBACK_THUMB =
  'https://appx-content-v2.classx.co.in/website-pages/parmaracademy_db/2026-11-13-0_18730709082363617.png';
const APPX_DEFAULT_KEY = Buffer.from('638udh3829162018', 'utf8');
const APPX_DEFAULT_IV = Buffer.from('fedcba9876543210', 'utf8');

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

const publicCoursesCache = {
  value: null as CacheEntry<NormalizedCourse[]> | null
};
const courseDetailCache = new Map<string, CacheEntry<any>>();
const videoStreamCache = new Map<string, StoredVideoStream & { expiresAt: number }>();

// Persistent in-memory + disk-backed datastore for all synced Parmar batches
let syncedDb: SyncedDatabase = loadSyncedDb();

function loadSyncedDb(): SyncedDatabase {
  try {
    if (fs.existsSync(SYNCED_DB_PATH)) {
      const raw = JSON.parse(fs.readFileSync(SYNCED_DB_PATH, 'utf-8'));
      if (raw && typeof raw === 'object' && raw.batches && typeof raw.batches === 'object') {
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

function isValidCourseId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(String(id || '').trim());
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

function extractAuthContext(req: express.Request): { token: string | null; userId: string | null } {
  const reqToken = extractRequestBearerToken(req);
  const envToken = process.env.PARMAR_TOKEN?.trim() || null;
  const token = reqToken || envToken;

  const headerUserId = req.headers['x-user-id'];
  const cleanHeaderUserId =
    typeof headerUserId === 'string' && headerUserId.trim() && headerUserId !== 'null'
      ? headerUserId.trim()
      : null;
  const envUserId = process.env.PARMAR_USER_ID?.trim() || null;
  const userId = cleanHeaderUserId || extractUserIdFromJwt(token) || envUserId;

  return { token, userId };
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

  const cipherPart = trimmed.includes(':') ? trimmed.split(':')[0].trim() : trimmed;
  if (!cipherPart || !/^[A-Za-z0-9+/=]+$/.test(cipherPart)) {
    return trimmed;
  }

  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', APPX_DEFAULT_KEY, APPX_DEFAULT_IV);
    let decrypted = decipher.update(cipherPart, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted.replace(/\0+$/g, '').trim();
  } catch {
    return '';
  }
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

function extractCandidatesFromAppxItem(item: any): ResolvedStreamCandidate[] {
  const candidates: ResolvedStreamCandidate[] = [];
  const seenUrls = new Set<string>();
  const ytFlag = Number(item?.ytFlag || item?.ytFlagWeb || 0);

  const pushRaw = (val: unknown, quality?: string, forceYt = false) => {
    if (typeof val !== 'string' || !val.trim()) return;
    const dec = decryptAppxField(val) || val.trim();
    const classified = classifyPlayableUrl(dec, forceYt ? 1 : ytFlag);
    if (!classified) return;
    if (seenUrls.has(classified.url)) return;
    seenUrls.add(classified.url);
    candidates.push(quality ? { ...classified, quality } : classified);
  };

  if (Array.isArray(item?.download_links)) {
    const preferredOrder = ['720p', '480p', '1080p', '360p', '240p'];
    const sorted = [...item.download_links].sort((a, b) => {
      const qa = preferredOrder.indexOf(String(a?.quality || a?.bitrate || '').toLowerCase());
      const qb = preferredOrder.indexOf(String(b?.quality || b?.bitrate || '').toLowerCase());
      return (qa === -1 ? 99 : qa) - (qb === -1 ? 99 : qb);
    });
    for (const dl of sorted) {
      pushRaw(dl?.path, String(dl?.quality || dl?.bitrate || ''));
    }
  }

  pushRaw(item?.download_link, 'Download');
  pushRaw(item?.file_link, 'Primary');

  if (Array.isArray(item?.encrypted_links)) {
    for (const enc of item.encrypted_links) {
      pushRaw(enc?.path, String(enc?.quality || 'Stream'));
    }
  }

  if (Array.isArray(item?.livestream_links)) {
    for (const ls of item.livestream_links) {
      pushRaw(ls?.path, String(ls?.quality || 'Live'));
    }
  }

  pushRaw(item?.embed_url, 'Embed');
  pushRaw(item?.video_player_url, 'Player');
  pushRaw(item?.recording_hls, 'Recording');
  pushRaw(item?.download_link2, 'Alt');

  if (item?.video_id && ytFlag === 1) {
    pushRaw(String(item.video_id), 'YouTube', true);
  }

  return candidates;
}

function buildClientPlaybackUrls(candidates: ResolvedStreamCandidate[]): {
  primaryType: ResolvedStreamCandidate['stream_type'];
  primaryUrl: string;
  fallbackUrls: string[];
} {
  const orderedUrls: string[] = [];
  const seen = new Set<string>();
  const pushUrl = (u: string) => {
    if (!u || seen.has(u)) return;
    seen.add(u);
    orderedUrls.push(u);
  };

  for (const c of candidates) {
    if (c.stream_type === 'youtube') {
      pushUrl(c.url);
    } else if (c.stream_type === 'hls') {
      // Proxy HLS manifests/segments through same-origin endpoint so CORS & Referer headers always succeed
      pushUrl(`/api/stream-proxy?url=${encodeURIComponent(c.url)}`);
      pushUrl(c.url);
    } else if (c.stream_type === 'mp4') {
      pushUrl(`/api/stream-proxy?url=${encodeURIComponent(c.url)}`);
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
  const price = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : extras.price;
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
    isPaid,
    price,
    mrp,
    enrolled: Boolean(extras.enrolled || Number(raw?.is_purchased) === 1),
    synced: Boolean(raw?.synced ?? extras.synced),
    unlockedForAll: Boolean(raw?.unlockedForAll ?? extras.unlockedForAll),
    ...(raw?.course_description ? { description: stripHtml(raw.course_description).slice(0, 400) } : {}),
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
    isPaid: incoming.isPaid ?? existing.isPaid,
    price: incoming.price ?? existing.price,
    mrp: incoming.mrp ?? existing.mrp,
    enrolled: Boolean(existing.enrolled || incoming.enrolled),
    synced: Boolean(existing.synced || incoming.synced),
    unlockedForAll: Boolean(existing.unlockedForAll || incoming.unlockedForAll),
    features: incoming.features?.length ? incoming.features : existing.features,
    description: incoming.description || existing.description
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
    const seen = new Set<string>();
    for (const v of arr) {
      if (!v || !v.asset) continue;
      const key = String(v.asset).trim();
      if (seen.has(key)) continue;
      seen.add(key);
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

function upsertSyncedBatch(
  course: NormalizedCourse,
  tree: any[],
  streamMap: Record<string, StoredVideoStream>
): void {
  const existing = syncedDb.batches[course.id];
  const mergedTree = existing ? mergeCourseTrees(tree, existing.tree) : tree;
  const stats = computeTreeStats(mergedTree);

  const hasContent = mergedTree.length > 0 || Object.keys(streamMap).length > 0;
  const mergedCourse: NormalizedCourse = {
    ...(existing ? mergeCourseRecords(existing.course, course) : course),
    total_folders: Math.max(course.total_folders || 0, existing?.course.total_folders || 0, stats.folders),
    total_videos: Math.max(course.total_videos || 0, existing?.course.total_videos || 0, stats.videos),
    total_pdfs: Math.max(course.total_pdfs || 0, existing?.course.total_pdfs || 0, stats.pdfs),
    total_tests: Math.max(course.total_tests || 0, existing?.course.total_tests || 0, stats.tests),
    synced: Boolean(existing?.course.synced || hasContent),
    unlockedForAll: Boolean(existing?.course.unlockedForAll || hasContent)
  };

  const mergedStreams: Record<string, StoredVideoStream> = {
    ...(existing?.videoStreams || {})
  };
  for (const [assetKey, streamEntry] of Object.entries(streamMap)) {
    const prev = mergedStreams[assetKey];
    if (!prev) {
      mergedStreams[assetKey] = streamEntry;
    } else {
      const candidateUrls = new Set(prev.candidates.map((c) => c.url));
      const combined = [...prev.candidates];
      for (const c of streamEntry.candidates) {
        if (!candidateUrls.has(c.url)) {
          candidateUrls.add(c.url);
          combined.push(c);
        }
      }
      mergedStreams[assetKey] = {
        title: streamEntry.title || prev.title,
        ytFlag: streamEntry.ytFlag ?? prev.ytFlag,
        candidates: combined,
        updatedAt: Date.now()
      };
    }
  }

  syncedDb.batches[course.id] = {
    course: mergedCourse,
    tree: mergedTree,
    videoStreams: mergedStreams,
    syncedAt: Date.now()
  };
  syncedDb.updatedAt = Date.now();
  saveSyncedDb();

  // Invalidate stale public/user caches for this batch so all users see updated tree immediately
  for (const key of courseDetailCache.keys()) {
    if (key.startsWith(`${course.id}:`)) {
      courseDetailCache.delete(key);
    }
  }
}

async function fetchJsonWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 10000): Promise<any | null> {
  try {
    const res = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getPublicParmarCourses(): Promise<NormalizedCourse[]> {
  if (publicCoursesCache.value && Date.now() < publicCoursesCache.value.expiresAt) {
    return publicCoursesCache.value.data;
  }

  const [courseListRes, featuredRes, freeRes] = await Promise.all([
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/courselist`, { headers: APPX_BASE_HEADERS }, 10000),
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/webfeaturedcourselist`, { headers: APPX_BASE_HEADERS }, 8000),
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/freecourselist?start=-1`, { headers: APPX_BASE_HEADERS }, 8000)
  ]);

  const map = new Map<string, NormalizedCourse>();
  const ingest = (arr: any, extras: Partial<NormalizedCourse> = {}) => {
    if (!Array.isArray(arr)) return;
    for (const raw of arr) {
      const norm = normalizeParmarCourse(raw, extras);
      if (!norm) continue;
      const existing = map.get(norm.id);
      map.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
    }
  };

  ingest(courseListRes?.data);
  ingest(featuredRes?.data);
  ingest(freeRes?.data, { isPaid: false, price: 0 });

  const list = Array.from(map.values());
  if (list.length > 0) {
    publicCoursesCache.value = {
      data: list,
      expiresAt: Date.now() + 5 * 60 * 1000
    };
  }
  return list;
}

async function getAllMergedCourses(token: string | null, userId: string | null): Promise<NormalizedCourse[]> {
  const baseCourses = await getPublicParmarCourses();
  const map = new Map<string, NormalizedCourse>();
  for (const c of baseCourses) {
    map.set(c.id, { ...c });
  }

  // Merge permanently stored batches so ALL portal users see synced batches even after original purchaser logs out
  for (const stored of Object.values(syncedDb.batches)) {
    const existing = map.get(stored.course.id);
    const storedCourse: NormalizedCourse = {
      ...stored.course,
      synced: true,
      unlockedForAll: stored.tree.length > 0 || stored.course.unlockedForAll
    };
    map.set(
      stored.course.id,
      existing ? mergeCourseRecords(existing, storedCourse) : storedCourse
    );
  }

  if (token && userId) {
    const authHeaders = buildAppxAuthHeaders(token, userId);
    const [myCourseV2, myCourseWeb] = await Promise.all([
      fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(userId)}`,
        { headers: authHeaders },
        9000
      ),
      fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/mycourseweb?userid=${encodeURIComponent(userId)}`,
        { headers: authHeaders },
        9000
      )
    ]);

    const ingestUserCourses = (payload: any) => {
      const items = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : [];
      for (const raw of items) {
        const courseObj = raw?.course || raw;
        const norm = normalizeParmarCourse(courseObj, { enrolled: true });
        if (!norm) continue;
        const existing = map.get(norm.id);
        map.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
      }
    };

    ingestUserCourses(myCourseV2);
    ingestUserCourses(myCourseWeb);
  }

  const all = Array.from(map.values());
  all.sort((a, b) => {
    const scoreA = (a.unlockedForAll ? 2 : 0) + (a.enrolled ? 1 : 0);
    const scoreB = (b.unlockedForAll ? 2 : 0) + (b.enrolled ? 1 : 0);
    return scoreB - scoreA;
  });
  return all;
}

function registerAppxItemsToMedia(
  items: any[],
  courseId: string,
  subjectId = '',
  topicId = '',
  streamCollector?: Record<string, StoredVideoStream>
): {
  videos: Array<{ title: string; asset: string }>;
  pdfs: Array<{ title: string; link?: string }>;
} {
  const videos: Array<{ title: string; asset: string }> = [];
  const pdfs: Array<{ title: string; link?: string }> = [];
  const seenVideoAssets = new Set<string>();
  const seenPdfKeys = new Set<string>();

  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    const itemId = String(item.id || item.video_id || '').trim();
    const title = String(item.Title || item.title || item.name || 'Lecture').trim();
    const materialType = String(item.material_type || '').toUpperCase();
    const ytFlag = Number(item.ytFlag || item.ytFlagWeb || 0);

    const streamCandidates = extractCandidatesFromAppxItem(item);
    const pdf1 = sanitizeHttpUrl(decryptAppxField(item.pdf_link) || item.pdf_link);
    const pdf2 = sanitizeHttpUrl(decryptAppxField(item.pdf_link2) || item.pdf_link2);

    const hasVideoLink =
      streamCandidates.length > 0 &&
      (materialType !== 'PDF' ||
        streamCandidates.some((c) => c.stream_type === 'hls' || c.stream_type === 'mp4' || c.stream_type === 'youtube'));

    if (hasVideoLink && materialType !== 'PDF') {
      const assetKey = itemId
        ? `parmar:${courseId}:${itemId}:${subjectId || item.subject || '0'}:${topicId || item.topic || '0'}:${ytFlag}`
        : streamCandidates[0].url;

      const streamEntry: StoredVideoStream = {
        title,
        ytFlag,
        candidates: streamCandidates,
        updatedAt: Date.now()
      };

      if (itemId) {
        videoStreamCache.set(assetKey, {
          ...streamEntry,
          expiresAt: Date.now() + 30 * 60 * 1000
        });
        if (streamCollector) {
          streamCollector[assetKey] = streamEntry;
        }
      }

      if (!seenVideoAssets.has(assetKey)) {
        seenVideoAssets.add(assetKey);
        videos.push({ title, asset: assetKey });
      }
    }

    const pushPdf = (rawLink: string | undefined, suffix = '') => {
      if (!rawLink) return;
      const pdfTitle = suffix ? `${title} (${suffix})` : title;
      const dedupeKey = `${rawLink}|${pdfTitle.toLowerCase()}`;
      if (seenPdfKeys.has(dedupeKey)) return;
      seenPdfKeys.add(dedupeKey);
      pdfs.push({ title: pdfTitle, link: rawLink });
    };

    if (materialType === 'PDF') {
      pushPdf(pdf1 || sanitizeHttpUrl(decryptAppxField(item.file_link)));
      if (pdf2 && pdf2 !== pdf1) pushPdf(pdf2, 'Part 2');
    } else {
      if (pdf1) pushPdf(pdf1, 'Class Notes');
      if (pdf2 && pdf2 !== pdf1) pushPdf(pdf2, 'Practice Sheet');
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

  if (Array.isArray(items) && items.length > 0) {
    const videoItems = items.filter((it) => String(it?.material_type || '').toUpperCase() !== 'PDF');
    const pdfOnlyItems = items.filter((it) => String(it?.material_type || '').toUpperCase() === 'PDF');

    if (videoItems.length > 0) {
      const media = registerAppxItemsToMedia(videoItems, courseId, '', '', streamCollector);
      if (media.videos.length > 0 || media.pdfs.length > 0) {
        tree.push({
          id: `parmar_free_videos_${courseId}`,
          name: 'Demo Video Lectures & Class Notes',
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
        candidates: [demoVideoCandidate],
        updatedAt: Date.now()
      };
    }
    const demoVideos = demoVideoCandidate
      ? [{ title: `${courseRaw?.course_name || 'Batch'} Demo Lecture`, asset: demoAsset }]
      : [];
    const demoPdfs = demoPdfUrl
      ? [{ title: `${courseRaw?.course_name || 'Batch'} Syllabus / Brochure PDF`, link: demoPdfUrl }]
      : [];
    tree.push({
      id: `parmar_overview_${courseId}`,
      name: 'Course Overview & Demo',
      children: [],
      videos: demoVideos,
      pdfs: demoPdfs,
      tests: [],
      total_items: demoVideos.length + demoPdfs.length
    });
  }

  return tree;
}

async function buildAuthenticatedTree(
  courseId: string,
  token: string,
  userId: string,
  streamCollector: Record<string, StoredVideoStream>
): Promise<{ tree: any[]; tests: any[] }> {
  const authHeaders = buildAppxAuthHeaders(token, userId);

  const [subjectsRes, testsRes] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/allsubjectfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: authHeaders },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/test_seriesbycourseid?courseid=${encodeURIComponent(courseId)}&userid=${encodeURIComponent(userId)}&folder_wise_course=0&start=-1`,
      { headers: authHeaders },
      7000
    )
  ]);

  const subjects = Array.isArray(subjectsRes?.data) ? subjectsRes.data : [];
  const tests = Array.isArray(testsRes?.data) ? testsRes.data : [];

  if (subjects.length === 0) {
    const folderRes = await fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/folder_contentsv3?course_id=${encodeURIComponent(courseId)}&parent_id=-1&start=-1`,
      { headers: authHeaders },
      9000
    );
    const folderItems = Array.isArray(folderRes?.data) ? folderRes.data : [];
    if (folderItems.length > 0) {
      const media = registerAppxItemsToMedia(folderItems, courseId, '', '', streamCollector);
      if (media.videos.length > 0 || media.pdfs.length > 0) {
        return {
          tree: [
            {
              id: `parmar_folder_${courseId}`,
              name: 'Batch Lectures & Notes',
              children: [],
              videos: media.videos,
              pdfs: media.pdfs,
              tests,
              total_items: media.videos.length + media.pdfs.length
            }
          ],
          tests
        };
      }
    }
    return { tree: [], tests };
  }

  const subjectNodes: any[] = [];
  const SUB_CONCURRENCY = 6;

  for (let i = 0; i < subjects.length; i += SUB_CONCURRENCY) {
    const subChunk = subjects.slice(i, i + SUB_CONCURRENCY);
    const resolvedChunk = await Promise.all(
      subChunk.map(async (sub: any) => {
        const subjectId = String(sub?.subjectid ?? sub?.id ?? '').trim();
        const subjectName = String(sub?.subject_name || sub?.title || 'Subject').trim();
        if (!subjectId) return null;

        const topicsRes = await fetchJsonWithTimeout(
          `${PARMAR_API_BASE}/get/alltopicfrmlivecourseclass?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&start=-1`,
          { headers: authHeaders },
          9000
        );
        const topics = Array.isArray(topicsRes?.data) ? topicsRes.data : [];

        if (topics.length === 0) {
          const directClassRes = await fetchJsonWithTimeout(
            `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv3?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=-1&conceptid=-1&start=-1`,
            { headers: authHeaders },
            9000
          );
          const directItems = Array.isArray(directClassRes?.data) ? directClassRes.data : [];
          const media = registerAppxItemsToMedia(directItems, courseId, subjectId, '-1', streamCollector);
          return {
            id: `sub_${subjectId}`,
            name: subjectName,
            children: [],
            videos: media.videos,
            pdfs: media.pdfs,
            tests: [],
            total_items: media.videos.length + media.pdfs.length
          };
        }

        const topicNodes: any[] = [];
        const TOP_CONCURRENCY = 6;
        for (let j = 0; j < topics.length; j += TOP_CONCURRENCY) {
          const topicBatch = topics.slice(j, j + TOP_CONCURRENCY);
          const resolvedTopics = await Promise.all(
            topicBatch.map(async (top: any) => {
              const topicId = String(top?.topicid ?? top?.id ?? '').trim();
              const topicName = String(top?.topic_name || top?.title || 'Chapter').trim();
              if (!topicId) return null;

              const classRes = await fetchJsonWithTimeout(
                `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv3?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId)}&conceptid=-1&start=-1`,
                { headers: authHeaders },
                9000
              );
              const classItems = Array.isArray(classRes?.data) ? classRes.data : [];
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
          for (const node of resolvedTopics) {
            if (node) topicNodes.push(node);
          }
        }

        return {
          id: `sub_${subjectId}`,
          name: subjectName,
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

  return { tree: subjectNodes, tests };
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

async function syncSingleCourseFull(
  courseSeed: NormalizedCourse,
  token: string,
  userId: string
): Promise<NormalizedCourse> {
  const courseId = courseSeed.id;
  const authHeaders = buildAppxAuthHeaders(token, userId);
  const streamCollector: Record<string, StoredVideoStream> = {};

  const [courseByIdRes, freeContentRes, authCurriculum] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
      { headers: authHeaders },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: APPX_BASE_HEADERS },
      9000
    ),
    buildAuthenticatedTree(courseId, token, userId, streamCollector)
  ]);

  const rawCourseDetail = Array.isArray(courseByIdRes?.data)
    ? courseByIdRes.data[0]
    : courseByIdRes?.data || null;
  const freeItems = Array.isArray(freeContentRes?.data) ? freeContentRes.data : [];

  const publicTree = buildPublicTreeFromItems(freeItems, rawCourseDetail, courseId, streamCollector);
  const fullTree = mergeCourseTrees(authCurriculum.tree, publicTree);

  const normalizedDetail = rawCourseDetail
    ? normalizeParmarCourse(rawCourseDetail, { enrolled: true, synced: true, unlockedForAll: true })
    : null;
  const finalCourse = normalizedDetail
    ? mergeCourseRecords(courseSeed, normalizedDetail)
    : { ...courseSeed, enrolled: true, synced: true, unlockedForAll: true };

  upsertSyncedBatch(finalCourse, fullTree, streamCollector);
  return syncedDb.batches[courseId]?.course || finalCourse;
}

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

  const authHeaders = buildAppxAuthHeaders(token, userId);
  const [myCourseV2, myCourseWeb, catalog] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(userId)}`,
      { headers: authHeaders },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/mycourseweb?userid=${encodeURIComponent(userId)}`,
      { headers: authHeaders },
      9000
    ),
    getPublicParmarCourses()
  ]);

  const enrolledMap = new Map<string, NormalizedCourse>();
  const ingestEnrolled = (payload: any) => {
    const list = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : [];
    for (const raw of list) {
      const courseObj = raw?.course || raw;
      const norm = normalizeParmarCourse(courseObj, { enrolled: true });
      if (!norm) continue;
      const existing = enrolledMap.get(norm.id);
      enrolledMap.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
    }
  };

  ingestEnrolled(myCourseV2);
  ingestEnrolled(myCourseWeb);
  for (const c of catalog) {
    if (c.enrolled) {
      const existing = enrolledMap.get(c.id);
      enrolledMap.set(c.id, existing ? mergeCourseRecords(existing, c) : c);
    }
  }

  const targets = Array.from(enrolledMap.values());
  const syncedIds: string[] = [];
  const CONCURRENCY = 3;

  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const batch = targets.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map((c) => syncSingleCourseFull(c, token, userId).catch(() => null))
    );
    for (const r of results) {
      if (r?.id) syncedIds.push(r.id);
    }
  }

  return {
    syncedCount: syncedIds.length,
    syncedBatchIds: syncedIds,
    totalStoredBatches: Object.keys(syncedDb.batches).length
  };
}

async function handleCourseDetail(courseId: string, token: string | null, userId: string | null) {
  if (!isValidCourseId(courseId)) {
    return { statusCode: 400, data: { error: 'Invalid course ID format' } };
  }

  const cacheKey = `${courseId}:${token && userId ? `user_${userId}` : 'public'}`;
  const cached = courseDetailCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return { statusCode: 200, data: cached.data };
  }

  const storedBatch = syncedDb.batches[courseId] || null;
  const streamCollector: Record<string, StoredVideoStream> = {};

  const [courseByIdRes, freeContentRes, allCatalogCourses] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
      { headers: buildAppxAuthHeaders(token, userId) },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: APPX_BASE_HEADERS },
      9000
    ),
    getAllMergedCourses(token, userId)
  ]);

  const rawCourseDetail = Array.isArray(courseByIdRes?.data)
    ? courseByIdRes.data[0]
    : courseByIdRes?.data || null;
  const catalogMatch = allCatalogCourses.find((c) => c.id === courseId) || null;
  const freeItems = Array.isArray(freeContentRes?.data) ? freeContentRes.data : [];

  let liveTree: any[] = [];
  let extraTests: any[] = [];

  if (token && userId) {
    const authCurriculum = await buildAuthenticatedTree(courseId, token, userId, streamCollector);
    liveTree = authCurriculum.tree;
    extraTests = authCurriculum.tests;
  }

  const publicTree = buildPublicTreeFromItems(freeItems, rawCourseDetail, courseId, streamCollector);
  const storedTree = Array.isArray(storedBatch?.tree) ? storedBatch.tree : [];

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
  let mergedTree = mergeCourseTrees(liveTree, storedTree);
  mergedTree = mergeCourseTrees(mergedTree, publicTree);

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

  const stats = computeTreeStats(mergedTree);
  const courseObj: NormalizedCourse = {
    ...(normalizedCourse || { id: courseId, name: 'Parmar Academy Batch' }),
    id: courseId,
    total_folders: Math.max(normalizedCourse?.total_folders || 0, stats.folders),
    total_videos: Math.max(normalizedCourse?.total_videos || 0, stats.videos),
    total_pdfs: Math.max(normalizedCourse?.total_pdfs || 0, stats.pdfs),
    total_tests: Math.max(normalizedCourse?.total_tests || 0, stats.tests + extraTests.length),
    synced: Boolean(normalizedCourse?.synced || storedBatch || (token && liveTree.length > 0)),
    unlockedForAll: Boolean(normalizedCourse?.unlockedForAll || storedBatch?.tree.length || (token && liveTree.length > 0))
  };

  // Persist newly extracted authenticated or public content permanently into syncedDb
  if ((token && userId && liveTree.length > 0) || Object.keys(streamCollector).length > 0) {
    upsertSyncedBatch(courseObj, mergedTree, streamCollector);
  }

  const payload = {
    status: 'success',
    code: 200,
    action: 'load_course_folder_content',
    course_id: courseId,
    course: courseObj,
    tree: mergedTree
  };

  courseDetailCache.set(cacheKey, {
    data: payload,
    expiresAt: Date.now() + 3 * 60 * 1000
  });

  return { statusCode: 200, data: payload };
}

async function resolveVideoStream(
  assetId: string,
  title: string,
  token: string | null,
  userId: string | null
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

  // 2. Check server in-memory stream cache
  const cached = videoStreamCache.get(cleanAsset);
  if (cached && Date.now() < cached.expiresAt && cached.candidates.length > 0) {
    const playback = buildClientPlaybackUrls(cached.candidates);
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
        title: cleanTitle || cached.title
      }
    };
  }

  // 3. Check permanent synced_batches.json store FIRST (universal access even after original user logs out!)
  if (cleanAsset.startsWith('parmar:')) {
    const parts = cleanAsset.split(':');
    const courseId = parts[1] || '';
    const videoId = parts[2] || '';
    const subjectId = parts[3] || '';
    const topicId = parts[4] || '';
    const ytFlag = Number(parts[5] || '0');

    const storedStream = syncedDb.batches[courseId]?.videoStreams?.[cleanAsset];
    if (storedStream && storedStream.candidates.length > 0) {
      videoStreamCache.set(cleanAsset, {
        ...storedStream,
        expiresAt: Date.now() + 30 * 60 * 1000
      });
      const playback = buildClientPlaybackUrls(storedStream.candidates);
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
          title: cleanTitle || storedStream.title
        }
      };
    }

    // 4. Fallback to live Parmar API resolution (authenticated or public demo)
    let candidates: ResolvedStreamCandidate[] = [];
    let resolvedTitle = cleanTitle;

    if (token && userId && courseId && videoId && videoId !== 'demo') {
      const authHeaders = buildAppxAuthHeaders(token, userId);
      const detailRes = await fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/fetchVideoDetailsById?course_id=${encodeURIComponent(courseId)}&video_id=${encodeURIComponent(videoId)}&ytflag=${encodeURIComponent(String(ytFlag))}&folder_wise_course=0`,
        { headers: authHeaders },
        9000
      );
      if (detailRes?.data) {
        const vidObj = Array.isArray(detailRes.data) ? detailRes.data[0] : detailRes.data;
        if (vidObj) {
          resolvedTitle = String(vidObj.Title || vidObj.title || resolvedTitle).trim();
          candidates = extractCandidatesFromAppxItem(vidObj);
        }
      }

      if (candidates.length === 0 && subjectId) {
        const topicItemsRes = await fetchJsonWithTimeout(
          `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv3?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId || '-1')}&conceptid=-1&start=-1`,
          { headers: authHeaders },
          9000
        );
        const match = (topicItemsRes?.data || []).find((it: any) => String(it?.id) === videoId);
        if (match) {
          resolvedTitle = String(match.Title || match.title || resolvedTitle).trim();
          candidates = extractCandidatesFromAppxItem(match);
        }
      }
    }

    if (candidates.length === 0 && courseId) {
      const freeRes = await fetchJsonWithTimeout(
        `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
        { headers: APPX_BASE_HEADERS },
        9000
      );
      const match = (freeRes?.data || []).find((it: any) => String(it?.id) === videoId);
      if (match) {
        resolvedTitle = String(match.Title || match.title || resolvedTitle).trim();
        candidates = extractCandidatesFromAppxItem(match);
      }
    }

    if (candidates.length > 0) {
      const streamEntry: StoredVideoStream = {
        title: resolvedTitle,
        ytFlag,
        candidates,
        updatedAt: Date.now()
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

      const playback = buildClientPlaybackUrls(candidates);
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
          : 'Please sign in with an enrolled Parmar Academy account to sync & unlock this lecture.',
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

// 2. Auth: Verify Parmar Academy OTP & trigger background batch sync
app.post('/api/auth/verify-otp', async (req, res) => {
  const rawDigits = String(req.body?.mobile || req.body?.phone || '').replace(/\D/g, '');
  const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
  const code = String(req.body?.code || req.body?.otp || '').trim();
  if (mobile.length !== 10 || code.length < 4) {
    return res.status(400).json({ success: false, error: 'Valid 10-digit mobile number and OTP code are required.' });
  }

  try {
    const upstream = await fetch(
      `${PARMAR_API_BASE}/get/otpverify?useremail=${encodeURIComponent(mobile)}&otp=${encodeURIComponent(code)}`,
      {
        method: 'GET',
        headers: APPX_BASE_HEADERS,
        signal: AbortSignal.timeout(10000)
      }
    );
    const json: any = await upstream.json().catch(() => ({}));
    const data = json?.data || {};
    const token = String(data?.token || json?.token || '').trim();
    const userId = String(data?.userid ?? data?.id ?? extractUserIdFromJwt(token) ?? '').trim();

    if (upstream.ok && Number(json?.status) === 200 && token) {
      // Trigger async batch sync immediately on backend too
      syncUserBatchesToStore(token, userId).catch(() => {});
      return res.json({
        success: true,
        token,
        userId,
        user: {
          userid: userId,
          phone: String(data?.phone || mobile),
          email: String(data?.email || ''),
          name: String(data?.name || data?.username || `Student (${mobile.slice(-4)})`)
        }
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

// 3. Auth: Parmar Academy Email/Mobile + Password Login & trigger background batch sync
app.post('/api/auth/login', async (req, res) => {
  const identifier = String(req.body?.identifier || req.body?.email || req.body?.mobile || '').trim();
  const password = String(req.body?.password || '').trim();
  if (!identifier || !password) {
    return res.status(400).json({
      success: false,
      error: 'Please enter your Parmar Academy phone/email and password.'
    });
  }

  try {
    const body = new URLSearchParams({
      email: identifier,
      password,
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
    const data = json?.data || {};
    const token = String(data?.token || json?.token || '').trim();
    const userId = String(data?.userid ?? data?.id ?? extractUserIdFromJwt(token) ?? '').trim();

    if (upstream.ok && Number(json?.status) === 200 && token) {
      syncUserBatchesToStore(token, userId).catch(() => {});
      const phone = String(data?.phone || (/^\d{10}$/.test(identifier) ? identifier : '')).trim();
      return res.json({
        success: true,
        token,
        userId,
        user: {
          userid: userId,
          phone: phone || identifier,
          email: String(data?.email || ''),
          name: String(data?.name || data?.username || identifier)
        }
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

// 4. Auth: Validate persisted session token
app.get('/api/auth/session', async (req, res) => {
  const { token, userId } = extractAuthContext(req);
  if (!token) {
    return res.status(401).json({
      authenticated: false,
      valid: false,
      expired: false,
      error: 'No session token provided.'
    });
  }

  if (isJwtExpired(token)) {
    return res.status(401).json({
      authenticated: false,
      valid: false,
      expired: true,
      error: 'Session token has expired.'
    });
  }

  if (!userId) {
    return res.json({ authenticated: true, valid: true, expired: false });
  }

  try {
    const upstream = await fetch(
      `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(userId)}`,
      {
        method: 'GET',
        headers: buildAppxAuthHeaders(token, userId),
        signal: AbortSignal.timeout(8000)
      }
    );

    if (upstream.status === 401) {
      return res.status(401).json({
        authenticated: false,
        valid: false,
        expired: true,
        error: 'Session expired or invalid.'
      });
    }

    const payload: any = await upstream.json().catch(() => null);
    if (Number(payload?.status) === 401) {
      return res.status(401).json({
        authenticated: false,
        valid: false,
        expired: true,
        error: 'Session expired or invalid.'
      });
    }

    return res.json({
      authenticated: true,
      valid: true,
      expired: false,
      userId
    });
  } catch {
    return res.json({
      authenticated: true,
      valid: true,
      expired: false,
      offlineFallback: true
    });
  }
});

// 5. Sync logged-in user's enrolled Parmar Academy batches (folders, videos, PDFs) permanently into backend store
app.post('/api/sync-batches', async (req, res) => {
  const { token, userId } = extractAuthContext(req);
  if (!token || !userId) {
    return res.status(401).json({
      success: false,
      error: 'Authentication is required to sync enrolled batches.'
    });
  }

  try {
    const summary = await syncUserBatchesToStore(token, userId);
    const courses = await getAllMergedCourses(token, userId);
    return res.json({
      success: true,
      ...summary,
      courses
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to sync batches.'
    });
  }
});

// 6. Get all Parmar Academy batches (merged public catalog + permanently stored batches + user enrolled sync)
app.get('/api/courses', async (req, res) => {
  try {
    const { token, userId } = extractAuthContext(req);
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
    const { token, userId } = extractAuthContext(req);
    const result = await handleCourseDetail(req.params.id, token, userId);
    return res.status(result.statusCode).json(result.data);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load course details' });
  }
});

// 8. Resolve playable stream URL for a lecture asset
app.get('/api/video', async (req, res) => {
  const assetId = String(req.query.asset || '').trim();
  const title = String(req.query.title || '').trim();
  if (!assetId) {
    return res.status(400).json({ status: 'error', error: 'asset query param is required' });
  }

  const { token, userId } = extractAuthContext(req);
  const resolved = await resolveVideoStream(assetId, title, token, userId);
  return res.status(resolved.statusCode).json(resolved.payload);
});

// 9. Same-origin HLS / MP4 / PDF proxy (fixes CORS & Referer restrictions for smooth in-app playback)
app.get('/api/stream-proxy', async (req, res) => {
  const target = validateSafeProxyUrl(req.query.url);
  if (!target) {
    return res.status(400).json({ error: 'Invalid stream URL' });
  }

  try {
    const upstreamHeaders: Record<string, string> = {
      Referer: 'https://parmaracademy.in/',
      Origin: 'https://parmaracademy.in',
      'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0'
    };
    if (typeof req.headers.range === 'string') {
      upstreamHeaders.Range = req.headers.range;
    }

    const upstream = await fetch(target.href, {
      method: 'GET',
      headers: upstreamHeaders,
      signal: AbortSignal.timeout(15000)
    });

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).send('Upstream media unavailable');
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isPlaylist =
      contentType.toLowerCase().includes('mpegurl') ||
      target.pathname.toLowerCase().endsWith('.m3u8');

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');

    if (isPlaylist) {
      const text = await upstream.text();
      const baseHref = upstream.url || target.href;
      const rewriteUri = (rawUri: string) => {
        try {
          const abs = new URL(rawUri, baseHref).href;
          return `/api/stream-proxy?url=${encodeURIComponent(abs)}`;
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
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.send(buf);
  } catch (err: any) {
    return res.status(502).json({ error: err?.message || 'Media proxy failed' });
  }
});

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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`L2R STUDY Parmar Academy Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
