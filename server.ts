import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

const TARGETBOARD_API_BASE = 'https://seashell-app-3z5jp.ondigitalocean.app/api/v1';
const TPSTREAMS_ORG_ID = 'kuepke';
const TB_JSON_URL = 'https://raw.githubusercontent.com/studyapkmod1/jaimatadi/refs/heads/main/tb.json';

const PUBLIC_COURSES_DIR = path.resolve(__dirname, 'public', 'data', 'courses');
const FALLBACK_COURSES_DIR = path.resolve(__dirname, 'data', 'courses');
const COURSES_LIST_PATH = path.resolve(__dirname, 'public', 'data', 'courses_list.json');
const VIDEO_CACHE_PATH = path.resolve(__dirname, 'public', 'data', 'video_cache.json');

app.use(express.json());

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
  enrolled?: boolean;
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

let publicMetadataCache: CacheEntry<{
  tbThumbnails: Map<string, string>;
  bannerThumbnails: Map<string, string>;
  bannerCourses: NormalizedCourse[];
  classesList: Array<{ _id: string; name: string }>;
}> | null = null;

function isValidObjectId(id: string): boolean {
  return /^[a-f0-9]{24}$/i.test(id);
}

function getSafeCourseFilePath(baseDir: string, courseId: string): string | null {
  if (!isValidObjectId(courseId)) return null;
  const resolved = path.resolve(baseDir, `${courseId}.json`);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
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

function isJwtExpired(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf-8')) as { exp?: unknown };
    if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
      return Date.now() >= payload.exp * 1000 - 10_000;
    }
  } catch {
    // Non-JWT token
  }
  return false;
}

function extractBearerToken(req: express.Request): string | null {
  const headerToken = extractRequestBearerToken(req);
  if (headerToken) return headerToken;
  const envToken = process.env.TARGETBOARD_TOKEN?.trim();
  return envToken || null;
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

function inferCourseGroup(raw: any): string {
  if (typeof raw.group === 'string' && raw.group.trim() && raw.group.trim() !== 'Batch') {
    return raw.group.trim();
  }
  const className =
    raw.class?.name ||
    raw.classId?.name ||
    raw.courseMappings?.[0]?.class?.name ||
    '';
  const text = `${raw.name || ''} ${raw.title || ''} ${className} ${raw.thumbnail || ''}`.toLowerCase();
  if (text.includes('12th') || text.includes('class - 12') || text.includes('class 12')) return '12th';
  if (text.includes('11th') || text.includes('class - 11') || text.includes('class 11')) return '11th';
  if (text.includes('10th') || text.includes('class - 10') || text.includes('class 10') || text.includes('मैट्रिक') || text.includes('topper')) return '10th';
  if (text.includes('9th') || text.includes('class - 9') || text.includes('class 9') || text.includes('udaan') || text.includes('uddan') || text.includes('उड़ान')) return '9th';
  if (text.includes('polytechnic') || text.includes('cuet') || text.includes('spoken')) return 'exam';
  return 'Batch';
}

function pickCourseThumbnail(raw: any): string | undefined {
  const candidates = [
    raw.courseImage,
    raw.thumbnail,
    raw.image,
    raw.coverImage,
    raw.bannerImage,
    raw.courseThumbnail,
    raw.photo,
    raw.poster
  ];
  for (const val of candidates) {
    const safeUrl = sanitizeHttpUrl(val);
    if (safeUrl) return safeUrl;
  }
  return undefined;
}

function normalizeCourse(raw: any, extras: Partial<NormalizedCourse> = {}): NormalizedCourse | null {
  const id = String(raw.id || raw._id || raw.courseId || '').trim();
  if (!id) return null;
  const name = String(raw.name || raw.title || extras.name || 'Target Board Batch').trim();
  const defaultPkg = Array.isArray(raw.packages)
    ? raw.packages.find((p: any) => p?.isDefault) || raw.packages[0]
    : null;
  const price = typeof raw.price === 'number' ? raw.price : typeof defaultPkg?.price === 'number' ? defaultPkg.price : undefined;
  const isPaid = typeof raw.isPaid === 'boolean' ? raw.isPaid : typeof price === 'number' ? price > 0 : undefined;

  return {
    id,
    name,
    title: String(raw.title || name).trim(),
    group: inferCourseGroup(raw),
    enrollments: Number(raw.enrollments ?? raw.studentsCount ?? raw.students ?? extras.enrollments ?? 0) || 0,
    total_folders: Number(raw.total_folders ?? raw.foldersCount ?? extras.total_folders ?? 0) || 0,
    total_videos: Number(raw.total_videos ?? raw.videosCount ?? extras.total_videos ?? 0) || 0,
    total_pdfs: Number(raw.total_pdfs ?? raw.pdfsCount ?? extras.total_pdfs ?? 0) || 0,
    total_tests: Number(raw.total_tests ?? raw.testsCount ?? extras.total_tests ?? 0) || 0,
    total_content: Number(raw.total_content ?? extras.total_content ?? 0) || 0,
    api_url: `api.php?courseid=${id}`,
    thumbnail: pickCourseThumbnail(raw) || extras.thumbnail,
    isPaid: isPaid ?? extras.isPaid,
    price: price ?? extras.price,
    enrolled: Boolean(raw.enrolled ?? extras.enrolled)
  };
}

function mergeCourseRecords(existing: NormalizedCourse, incoming: NormalizedCourse, preferExistingName = false): NormalizedCourse {
  const chosenName = preferExistingName
    ? (existing.name && existing.name !== 'Target Board Batch' ? existing.name : incoming.name)
    : (incoming.name && incoming.name !== 'Target Board Batch' ? incoming.name : existing.name);
  return {
    ...existing,
    ...incoming,
    id: existing.id,
    name: chosenName,
    title: preferExistingName ? (existing.title || incoming.title || chosenName) : (incoming.title || existing.title || chosenName),
    group: existing.group && existing.group !== 'Batch' ? existing.group : incoming.group,
    enrollments: Math.max(existing.enrollments || 0, incoming.enrollments || 0),
    total_folders: Math.max(existing.total_folders || 0, incoming.total_folders || 0),
    total_videos: Math.max(existing.total_videos || 0, incoming.total_videos || 0),
    total_pdfs: Math.max(existing.total_pdfs || 0, incoming.total_pdfs || 0),
    total_tests: Math.max(existing.total_tests || 0, incoming.total_tests || 0),
    total_content: Math.max(existing.total_content || 0, incoming.total_content || 0),
    thumbnail: incoming.thumbnail || existing.thumbnail,
    isPaid: incoming.isPaid ?? existing.isPaid,
    price: incoming.price ?? existing.price,
    enrolled: Boolean(existing.enrolled || incoming.enrolled)
  };
}

async function fetchJsonWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 8000): Promise<any | null> {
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

async function getPublicTargetBoardMetadata() {
  if (publicMetadataCache && Date.now() < publicMetadataCache.expiresAt) {
    return publicMetadataCache.data;
  }

  const tbThumbnails = new Map<string, string>();
  const bannerThumbnails = new Map<string, string>();
  const bannerCourses: NormalizedCourse[] = [];
  let classesList: Array<{ _id: string; name: string }> = [];

  const [tbData, bannersData, classesData] = await Promise.all([
    fetchJsonWithTimeout(TB_JSON_URL, {}, 5000),
    fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/banners`, {}, 6000),
    fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/classes`, {}, 6000)
  ]);

  if (tbData && Array.isArray(tbData.new)) {
    for (const item of tbData.new) {
      const id = String(item?.id || '').trim();
      if (!id) continue;
      const thumb = sanitizeHttpUrl(item.thumbnail);
      if (thumb) tbThumbnails.set(id, thumb);
    }
  }

  if (Array.isArray(bannersData)) {
    for (const b of bannersData) {
      const courseId = typeof b?.course === 'string' ? b.course.trim() : String(b?.course?._id || '').trim();
      const thumb = sanitizeHttpUrl(b?.mediaUrl);
      if (courseId) {
        if (thumb && !bannerThumbnails.has(courseId)) {
          bannerThumbnails.set(courseId, thumb);
        }
        const norm = normalizeCourse({
          id: courseId,
          name: b.title || 'Target Board Batch',
          title: b.title || 'Target Board Batch',
          thumbnail: thumb
        });
        if (norm) bannerCourses.push(norm);
      }
    }
  }

  if (Array.isArray(classesData)) {
    classesList = classesData
      .filter((c: any) => c && c._id && c.name)
      .map((c: any) => ({ _id: String(c._id), name: String(c.name) }));
  }

  const result = { tbThumbnails, bannerThumbnails, bannerCourses, classesList };
  publicMetadataCache = {
    data: result,
    expiresAt: Date.now() + 5 * 60 * 1000
  };
  return result;
}

function loadLocalCourses(): Map<string, NormalizedCourse> {
  const map = new Map<string, NormalizedCourse>();

  // 1. Base catalog list
  if (fs.existsSync(COURSES_LIST_PATH)) {
    try {
      const list = JSON.parse(fs.readFileSync(COURSES_LIST_PATH, 'utf-8'));
      if (Array.isArray(list)) {
        for (const item of list) {
          const norm = normalizeCourse(item);
          if (norm) map.set(norm.id, norm);
        }
      }
    } catch (err) {
      console.warn('Error reading courses_list.json:', err);
    }
  }

  // 2. Scan all per-course detail JSON files so no batch is ever missed
  for (const dir of [PUBLIC_COURSES_DIR, FALLBACK_COURSES_DIR]) {
    if (!fs.existsSync(dir)) continue;
    try {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const filePath = path.resolve(dir, file);
        if (!filePath.startsWith(dir + path.sep)) continue;
        try {
          const detail = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
          const rawCourse = detail?.course || { id: detail?.course_id || file.replace(/\.json$/i, '') };
          const norm = normalizeCourse(rawCourse);
          if (norm) {
            const existing = map.get(norm.id);
            map.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
          }
        } catch {
          // ignore malformed individual course file
        }
      }
    } catch {
      // ignore directory read failure
    }
  }

  return map;
}

async function fetchPaginatedCourses(urlBase: string, headers: Record<string, string>): Promise<any[]> {
  const results: any[] = [];
  const limit = 200;
  for (let page = 1; page <= 10; page++) {
    const sep = urlBase.includes('?') ? '&' : '?';
    const data = await fetchJsonWithTimeout(`${urlBase}${sep}page=${page}&limit=${limit}`, { headers }, 8000);
    if (!data) break;
    const items = Array.isArray(data) ? data : data.data || data.courses || data.purchasedCourses || [];
    if (!Array.isArray(items) || items.length === 0) break;
    results.push(...items);
    const totalPages = Number(data.totalPages || data.pagination?.totalPages || 0);
    const hasNext = Boolean(data.hasNextPage ?? data.pagination?.hasNextPage);
    if (!hasNext && (totalPages ? page >= totalPages : items.length < limit)) {
      break;
    }
  }
  return results;
}

async function getAllMergedCourses(token: string | null): Promise<NormalizedCourse[]> {
  const courseMap = loadLocalCourses();
  const meta = await getPublicTargetBoardMetadata();

  // Enrich local courses with thumbnails from tb.json and live Target Board /banners
  for (const [id, course] of courseMap.entries()) {
    const fallbackThumb = meta.tbThumbnails.get(id) || meta.bannerThumbnails.get(id);
    if (!course.thumbnail && fallbackThumb) {
      courseMap.set(id, { ...course, thumbnail: fallbackThumb });
    }
  }

  // Merge any additional courses advertised by live Target Board banners (keep catalog name if already known)
  for (const bc of meta.bannerCourses) {
    const existing = courseMap.get(bc.id);
    courseMap.set(bc.id, existing ? mergeCourseRecords(existing, bc, true) : bc);
  }

  // When a Target Board token is available, fetch ALL paid, free, enrolled, and non-enrolled/public courses without filters or pagination limits
  if (token) {
    const headers = { Authorization: `Bearer ${token}` };

    const [allCoursesRaw, allStudentCoursesRaw, purchasedRaw, ...perClassResults] = await Promise.all([
      fetchPaginatedCourses(`${TARGETBOARD_API_BASE}/courses`, headers),
      fetchPaginatedCourses(`${TARGETBOARD_API_BASE}/student-courses`, headers),
      fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/purchase/user/courses`, { headers }, 8000),
      ...meta.classesList.map((cls) =>
        fetchPaginatedCourses(`${TARGETBOARD_API_BASE}/student-courses?class=${encodeURIComponent(cls._id)}`, headers)
      )
    ]);

    const addCourse = (raw: any, extras: Partial<NormalizedCourse> = {}) => {
      const norm = normalizeCourse(raw, extras);
      if (!norm) return;
      const existing = courseMap.get(norm.id);
      courseMap.set(norm.id, existing ? mergeCourseRecords(existing, norm) : norm);
    };

    for (const raw of allCoursesRaw) addCourse(raw);
    for (const raw of allStudentCoursesRaw) addCourse(raw);
    for (const classBatch of perClassResults) {
      for (const raw of classBatch) addCourse(raw);
    }

    if (purchasedRaw) {
      const purchasedList = Array.isArray(purchasedRaw)
        ? purchasedRaw
        : purchasedRaw.purchasedCourses || purchasedRaw.data || purchasedRaw.courses || [];
      for (const entry of purchasedList) {
        const courseObj = entry?.course || entry;
        addCourse(courseObj, { enrolled: true });
        if (Array.isArray(courseObj?.additionalCourses)) {
          for (const addItem of courseObj.additionalCourses) {
            addCourse(addItem, { enrolled: true });
          }
        }
      }
    }
  }

  return Array.from(courseMap.values());
}

const categoryContentCache = new Map<string, CacheEntry<any>>();
const courseDetailCache = new Map<string, CacheEntry<any>>();

function normalizeYouTubeEmbed(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    let ytId: string | null = null;
    if (host === 'youtu.be') {
      ytId = parsed.pathname.split('/').filter(Boolean)[0] || null;
    } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (parsed.pathname === '/watch') {
        ytId = parsed.searchParams.get('v');
      } else if (parsed.pathname.startsWith('/embed/') || parsed.pathname.startsWith('/live/') || parsed.pathname.startsWith('/shorts/')) {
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

function extractVideoAssetFromItem(item: any): { title: string; asset: string } | null {
  if (!item || typeof item !== 'object') return null;
  const asset =
    item.video?.assetId ||
    item.video?.tpAssetId ||
    item.video?.asset ||
    item.tpAssetId ||
    item.assetId ||
    item.asset ||
    item.youtubeUrl ||
    item.youtubeId ||
    item.videoUrl ||
    item.video?.url ||
    item.playbackUrl ||
    item.streamUrl ||
    (item.type === 'video' ? item.url : undefined);

  if (!asset) return null;
  const assetStr = String(asset).trim();
  if (!assetStr) return null;
  const title = String(
    item.title ||
      item.hindiTitle ||
      item.name ||
      item.video?.fileName?.replace(/\.[^.]+$/, '') ||
      'Video Lecture'
  ).trim();
  return { title, asset: assetStr };
}

function extractMediaFromNode(node: any): {
  videos: Array<{ title: string; asset: string }>;
  pdfs: Array<{ title: string; link?: string }>;
  tests: any[];
} {
  const videos: Array<{ title: string; asset: string }> = [];
  const pdfs: Array<{ title: string; link?: string }> = [];
  const seenVideoAssets = new Set<string>();
  const seenPdfKeys = new Set<string>();

  const pushVideo = (v: { title: string; asset: string } | null) => {
    if (!v || !v.asset) return;
    const key = v.asset.trim();
    if (!key || seenVideoAssets.has(key)) return;
    seenVideoAssets.add(key);
    videos.push({ title: v.title || 'Video Lecture', asset: key });
  };

  const pushPdf = (titleRaw: any, linkRaw?: any) => {
    const title = String(titleRaw || 'PDF Notes').trim();
    const link = sanitizeHttpUrl(linkRaw);
    const key = link || title.toLowerCase();
    if (!key || seenPdfKeys.has(key)) return;
    seenPdfKeys.add(key);
    pdfs.push(link ? { title, link } : { title });
  };

  // 1. Pre-existing normalized arrays
  if (Array.isArray(node.videos)) {
    for (const v of node.videos) {
      if (v && (v.asset || v.assetId || v.url)) {
        pushVideo({ title: v.title || 'Video Lecture', asset: String(v.asset || v.assetId || v.url) });
      }
    }
  }
  if (Array.isArray(node.pdfs)) {
    for (const p of node.pdfs) {
      if (p && p.title) pushPdf(p.title, p.link || p.url);
    }
  }

  // 2. Lessons array (Target Board tree-user & /category/:id)
  const lessons = Array.isArray(node.lessons)
    ? [...node.lessons].sort((a, b) => (a?.sequence || 0) - (b?.sequence || 0))
    : [];
  for (const lesson of lessons) {
    const src = lesson?.source || lesson?.refId || lesson;
    if (!src) continue;
    if (src.type === 'pdf' || src.pdf) {
      pushPdf(src.title || src.hindiTitle || lesson.title, src.pdf?.url || src.url);
      continue;
    }
    const extracted = extractVideoAssetFromItem({
      ...src,
      title: src.title || src.hindiTitle || lesson.title
    });
    if (extracted) pushVideo(extracted);
  }

  // 3. Contents array (both videos and pdfs from /category/:id & tree-user)
  const contents = Array.isArray(node.contents)
    ? [...node.contents].sort((a, b) => (a?.sequence || 0) - (b?.sequence || 0))
    : [];
  for (const item of contents) {
    if (!item) continue;
    if (item.type === 'pdf' || item.pdf) {
      pushPdf(item.title || item.hindiTitle || item.pdf?.fileName, item.pdf?.url || item.url);
    } else if (item.type === 'video' || item.video || item.tpAssetId || item.assetId || item.asset) {
      pushVideo(extractVideoAssetFromItem(item));
    }
  }

  // 4. Streams array (live & completed VOD recordings in /category/:id)
  const streams = Array.isArray(node.streams) ? node.streams : [];
  for (const stream of streams) {
    pushVideo(extractVideoAssetFromItem(stream));
  }

  const tests = Array.isArray(node.tests)
    ? node.tests
    : Array.isArray(node.test)
      ? node.test
      : [];

  return { videos, pdfs, tests };
}

function convertTargetBoardTree(nodes: any[]): any[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((node: any) => {
    const rawChildren = Array.isArray(node.children)
      ? node.children
      : Array.isArray(node.subCategories)
        ? node.subCategories
        : [];
    const children = convertTargetBoardTree(rawChildren);
    const { videos, pdfs, tests } = extractMediaFromNode(node);

    return {
      id: String(node._id || node.id || ''),
      name: String(node.name || node.hindiName || node.title || 'Chapter'),
      children,
      videos,
      pdfs,
      tests,
      total_items: children.length + videos.length + pdfs.length
    };
  });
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
  const merged = primary.map((pNode) => {
    const sNode =
      (pNode.id && secondaryById.get(String(pNode.id))) ||
      (pNode.name && secondaryByName.get(String(pNode.name).trim().toLowerCase())) ||
      null;
    if (!sNode) return pNode;
    usedSecondary.add(sNode);

    const children = mergeCourseTrees(pNode.children || [], sNode.children || []);
    const { videos, pdfs, tests } = extractMediaFromNode({
      videos: [...(pNode.videos || []), ...(sNode.videos || [])],
      pdfs: [...(pNode.pdfs || []), ...(sNode.pdfs || [])],
      tests: (pNode.tests?.length ? pNode.tests : sNode.tests) || []
    });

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
    if (!usedSecondary.has(sNode)) {
      merged.push(sNode);
    }
  }
  return merged;
}

async function fetchPublicCategoryContent(categoryId: string): Promise<any | null> {
  if (!isValidObjectId(categoryId)) return null;
  const cached = categoryContentCache.get(categoryId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  const data = await fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/category/${categoryId}`, {}, 5000);
  categoryContentCache.set(categoryId, {
    data,
    expiresAt: Date.now() + 5 * 60 * 1000
  });
  return data;
}

async function hydrateTreeWithPublicCategories(tree: any[]): Promise<any[]> {
  if (!Array.isArray(tree) || tree.length === 0) return tree;

  // Collect leaf nodes with missing videos (plus root/parent nodes with no children & no videos)
  const nodesToHydrate: any[] = [];
  function collectTargets(nodes: any[]) {
    for (const node of nodes) {
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const videoCount = Array.isArray(node.videos) ? node.videos.length : 0;
      if (isValidObjectId(String(node.id || '')) && !hasChildren && videoCount === 0) {
        nodesToHydrate.push(node);
      }
      if (hasChildren) {
        collectTargets(node.children);
      }
    }
  }
  collectTargets(tree);

  if (nodesToHydrate.length === 0) return tree;

  const CONCURRENCY = 15;
  for (let i = 0; i < nodesToHydrate.length; i += CONCURRENCY) {
    const batch = nodesToHydrate.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (node) => {
        const liveCat = await fetchPublicCategoryContent(String(node.id));
        if (!liveCat) return;
        const extracted = extractMediaFromNode({
          videos: node.videos || [],
          pdfs: node.pdfs || [],
          tests: node.tests || [],
          contents: liveCat.contents,
          streams: liveCat.streams,
          lessons: liveCat.lessons,
          test: liveCat.test
        });
        node.videos = extracted.videos;
        node.pdfs = extracted.pdfs;
        if (extracted.tests.length > 0) node.tests = extracted.tests;
        node.total_items = (node.children?.length || 0) + node.videos.length + node.pdfs.length;
      })
    );
  }

  return tree;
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

function loadVideoCache(): Record<string, string> {
  try {
    if (fs.existsSync(VIDEO_CACHE_PATH)) {
      return JSON.parse(fs.readFileSync(VIDEO_CACHE_PATH, 'utf-8'));
    }
  } catch {
    // ignore
  }
  return {};
}

async function resolveVideoStream(assetId: string, title: string, token: string | null) {
  const cleanAsset = assetId.trim();
  const cleanTitle = title.trim() || 'L2R STUDY Lecture';

  // 1. Direct URL asset (normalize YouTube watch/short URLs and proxy app.tpstreams.com embeds)
  if (/^https?:\/\//i.test(cleanAsset)) {
    const safeDirectUrl = sanitizeHttpUrl(cleanAsset);
    if (safeDirectUrl) {
      const tpMatch = safeDirectUrl.match(/^https:\/\/app\.tpstreams\.com\/embed\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/?(.*)$/i);
      if (tpMatch) {
        const parsedTp = new URL(safeDirectUrl);
        const accessToken = parsedTp.searchParams.get('access_token') || '';
        const proxiedEmbed = accessToken
          ? `/api/player/tpstreams?org=${encodeURIComponent(tpMatch[1])}&asset=${encodeURIComponent(tpMatch[2])}&access_token=${encodeURIComponent(accessToken)}&autoplay=1`
          : `/api/player/tpstreams?org=${encodeURIComponent(tpMatch[1])}&asset=${encodeURIComponent(tpMatch[2])}&autoplay=1`;
        return {
          ok: true,
          statusCode: 200,
          payload: {
            status: 'success',
            code: 200,
            action: 'get_video_url',
            asset_id: cleanAsset,
            stream_type: 'tpstreams',
            video_url: proxiedEmbed,
            embed_url: proxiedEmbed,
            title: cleanTitle
          }
        };
      }
      const ytEmbed = normalizeYouTubeEmbed(safeDirectUrl);
      const finalUrl = ytEmbed || safeDirectUrl;
      return {
        ok: true,
        statusCode: 200,
        payload: {
          status: 'success',
          code: 200,
          action: 'get_video_url',
          asset_id: cleanAsset,
          stream_type: ytEmbed ? 'youtube' : 'direct',
          video_url: finalUrl,
          embed_url: finalUrl,
          title: cleanTitle
        }
      };
    }
  }

  // 2. Live Target Board TPStreams token resolution (proxied in-app embed player)
  if (token) {
    try {
      const tpRes = await fetch(
        `${TARGETBOARD_API_BASE}/tpstreams/token/${encodeURIComponent(cleanAsset)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          signal: AbortSignal.timeout(8000)
        }
      );

      const tpJson = await tpRes.json().catch(() => ({}));
      if (tpRes.ok && tpJson?.code) {
        const embedUrl = `/api/player/tpstreams?org=${encodeURIComponent(TPSTREAMS_ORG_ID)}&asset=${encodeURIComponent(cleanAsset)}&access_token=${encodeURIComponent(tpJson.code)}&autoplay=1`;
        return {
          ok: true,
          statusCode: 200,
          payload: {
            status: 'success',
            code: 200,
            action: 'get_video_url',
            asset_id: cleanAsset,
            stream_type: 'tpstreams',
            video_url: embedUrl,
            embed_url: embedUrl,
            title: cleanTitle
          }
        };
      }

      // Check exact asset match in local video cache before returning auth/access error
      const cache = loadVideoCache();
      const cachedYtId = cache[cleanAsset];
      if (cachedYtId && /^[a-zA-Z0-9_-]{11}$/.test(cachedYtId)) {
        const ytEmbed = `https://www.youtube.com/embed/${cachedYtId}?autoplay=1&rel=0`;
        return {
          ok: true,
          statusCode: 200,
          payload: {
            status: 'success',
            code: 200,
            action: 'get_video_url',
            asset_id: cleanAsset,
            stream_type: 'youtube',
            video_url: ytEmbed,
            embed_url: ytEmbed,
            title: cleanTitle
          }
        };
      }

      const requiresAuth = tpRes.status === 401;
      const msg = tpJson?.message || (requiresAuth
        ? 'Your Target Board session expired. Please sign in again with OTP to stream this lecture.'
        : 'Unable to authorize this lecture stream from Target Board.');
      return {
        ok: false,
        statusCode: tpRes.status || 502,
        payload: {
          status: 'error',
          code: tpRes.status || 502,
          error: msg,
          requiresAuth,
          tokenExpired: requiresAuth,
          asset_id: cleanAsset,
          title: cleanTitle
        }
      };
    } catch (err: any) {
      return {
        ok: false,
        statusCode: 502,
        payload: {
          status: 'error',
          code: 502,
          error: err?.message || 'Failed to connect to Target Board stream server. Please retry.',
          requiresAuth: false,
          asset_id: cleanAsset,
          title: cleanTitle
        }
      };
    }
  }

  // 3. Exact asset match in local video_cache.json (playable public YouTube lectures)
  const cache = loadVideoCache();
  const cachedYtId = cache[cleanAsset];
  if (cachedYtId && /^[a-zA-Z0-9_-]{11}$/.test(cachedYtId)) {
    const ytEmbed = `https://www.youtube.com/embed/${cachedYtId}?autoplay=1&rel=0`;
    return {
      ok: true,
      statusCode: 200,
      payload: {
        status: 'success',
        code: 200,
        action: 'get_video_url',
        asset_id: cleanAsset,
        stream_type: 'youtube',
        video_url: ytEmbed,
        embed_url: ytEmbed,
        title: cleanTitle
      }
    };
  }

  // 4. No token & not in exact video cache -> return clear fallback error instead of blank external iframe
  return {
    ok: false,
    statusCode: 401,
    payload: {
      status: 'error',
      code: 401,
      requiresAuth: true,
      error: 'Target Board stream authorization is required for this lecture. Sign in with your Target Board mobile OTP or configure TARGETBOARD_TOKEN on the server.',
      asset_id: cleanAsset,
      title: cleanTitle
    }
  };
}

// Auth proxy routes for Target Board OTP login
app.post('/api/auth/send-otp', async (req, res) => {
  const rawDigits = String(req.body?.mobile || '').replace(/\D/g, '');
  const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
  if (mobile.length !== 10) {
    return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
  }
  try {
    const upstream = await fetch(`${TARGETBOARD_API_BASE}/auth/send-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://targetboard.co.in',
        Referer: 'https://targetboard.co.in/'
      },
      body: JSON.stringify({ mobile }),
      signal: AbortSignal.timeout(10000)
    });
    const text = await upstream.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || 'Unexpected response from Target Board OTP service.' };
    }
    if (!upstream.ok || data?.success === false) {
      return res.status(upstream.status >= 400 ? upstream.status : 400).json(data);
    }
    return res.status(upstream.status).json(data);
  } catch (err: any) {
    return res.status(502).json({ error: err?.message || 'Failed to reach Target Board OTP service.' });
  }
});

app.post('/api/auth/verify-otp', async (req, res) => {
  const rawDigits = String(req.body?.mobile || '').replace(/\D/g, '');
  const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
  const code = String(req.body?.code || '').trim();
  if (mobile.length !== 10 || code.length < 4) {
    return res.status(400).json({ error: 'Valid 10-digit mobile number and OTP code are required.' });
  }
  try {
    const upstream = await fetch(`${TARGETBOARD_API_BASE}/auth/verify-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://targetboard.co.in',
        Referer: 'https://targetboard.co.in/'
      },
      body: JSON.stringify({ mobile, code }),
      signal: AbortSignal.timeout(10000)
    });
    const text = await upstream.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || 'Unexpected response from Target Board verification service.' };
    }
    if (!upstream.ok || data?.success === false) {
      return res.status(upstream.status >= 400 ? upstream.status : 400).json(data);
    }
    return res.status(upstream.status).json(data);
  } catch (err: any) {
    return res.status(502).json({ error: err?.message || 'Failed to verify OTP with Target Board.' });
  }
});

// Validate persisted user session token against JWT expiry & Target Board API
app.get('/api/auth/session', async (req, res) => {
  const token = extractRequestBearerToken(req);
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

  try {
    const upstream = await fetch(`${TARGETBOARD_API_BASE}/purchase/user/courses`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://targetboard.co.in',
        Referer: 'https://targetboard.co.in/'
      },
      signal: AbortSignal.timeout(8000)
    });

    if (upstream.status === 401) {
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
      expired: false
    });
  } catch {
    // Keep valid non-expired local session if upstream is temporarily unreachable
    return res.json({
      authenticated: true,
      valid: true,
      expired: false,
      offlineFallback: true
    });
  }
});

// 1. Get all courses (all paid, free, enrolled, and non-enrolled/public courses without pagination limits)
app.get('/api/courses', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const courses = await getAllMergedCourses(token);
    return res.json({ status: 'success', total: courses.length, courses });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load courses' });
  }
});

// 2. Get specific course details & folder tree (works for ALL batches: purchased, unpurchased, non-enrolled, and newly added)
async function handleCourseDetail(courseId: string, token: string | null) {
  if (!isValidObjectId(courseId)) {
    return { statusCode: 400, data: { error: 'Invalid course ID format' } };
  }

  const cacheKey = `${courseId}:${token ? 'auth' : 'public'}`;
  const cachedDetail = courseDetailCache.get(cacheKey);
  if (cachedDetail && Date.now() < cachedDetail.expiresAt) {
    return { statusCode: 200, data: cachedDetail.data };
  }

  let liveCourseInfo: any = null;
  let liveTree: any[] = [];

  // Try batch-specific & user-agnostic tree endpoints when token is available
  if (token) {
    const headers = { Authorization: `Bearer ${token}` };
    const [courseInfo, treeUserRaw, treeAdminRaw] = await Promise.all([
      fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/courses/${courseId}`, { headers }, 8000),
      fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/category/tree-user/${courseId}/v2`, { headers }, 8000),
      fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/category/tree/${courseId}`, { headers }, 8000)
    ]);

    liveCourseInfo = courseInfo?.course || courseInfo?.data || courseInfo || null;
    const treeUserArr = Array.isArray(treeUserRaw) ? treeUserRaw : treeUserRaw?.data || [];
    const treeAdminArr = Array.isArray(treeAdminRaw) ? treeAdminRaw : treeAdminRaw?.data || [];

    const convertedUserTree = convertTargetBoardTree(treeUserArr);
    const convertedAdminTree = convertTargetBoardTree(treeAdminArr);
    liveTree = mergeCourseTrees(convertedAdminTree, convertedUserTree);

    // Also inspect categories/curriculum/demo/free videos directly on courseInfo if tree endpoints returned empty
    if (liveTree.length === 0 && liveCourseInfo) {
      const embeddedTree =
        liveCourseInfo.tree ||
        liveCourseInfo.categories ||
        liveCourseInfo.curriculum ||
        liveCourseInfo.folders ||
        [];
      if (Array.isArray(embeddedTree) && embeddedTree.length > 0) {
        liveTree = convertTargetBoardTree(embeddedTree);
      } else {
        const directMedia = extractMediaFromNode(liveCourseInfo);
        if (directMedia.videos.length > 0 || directMedia.pdfs.length > 0) {
          liveTree = [
            {
              id: courseId,
              name: String(liveCourseInfo.name || liveCourseInfo.title || 'Batch Lectures & Notes'),
              children: [],
              videos: directMedia.videos,
              pdfs: directMedia.pdfs,
              tests: directMedia.tests,
              total_items: directMedia.videos.length + directMedia.pdfs.length
            }
          ];
        }
      }
    }
  }

  // Load local batch curriculum JSON (if available)
  let localData: any = null;
  for (const dir of [PUBLIC_COURSES_DIR, FALLBACK_COURSES_DIR]) {
    const filePath = getSafeCourseFilePath(dir, courseId);
    if (filePath && fs.existsSync(filePath)) {
      try {
        localData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        break;
      } catch {
        // ignore malformed local file
      }
    }
  }

  // Merge live tree + local tree so neither unpurchased access nor snapshot gaps hide folders/videos
  const localTree = Array.isArray(localData?.tree) ? localData.tree : [];
  let mergedTree = mergeCourseTrees(liveTree, localTree);

  // If no folder tree exists yet (e.g. newly added batch), check public /category/:courseId as a fallback
  if (mergedTree.length === 0) {
    const directCat = await fetchPublicCategoryContent(courseId);
    if (directCat) {
      const extracted = extractMediaFromNode(directCat);
      if (extracted.videos.length > 0 || extracted.pdfs.length > 0) {
        mergedTree = [
          {
            id: courseId,
            name: 'Batch Lectures & Notes',
            children: [],
            videos: extracted.videos,
            pdfs: extracted.pdfs,
            tests: extracted.tests,
            total_items: extracted.videos.length + extracted.pdfs.length
          }
        ];
      }
    }
  }

  // Hydrate empty leaf folders publicly via GET /category/:categoryId (no purchase/enrollment required!)
  if (mergedTree.length > 0) {
    mergedTree = await hydrateTreeWithPublicCategories(mergedTree);
  }

  // Resolve normalized course metadata
  const meta = await getPublicTargetBoardMetadata();
  let baseCourse: NormalizedCourse | null = null;
  if (localData?.course) baseCourse = normalizeCourse(localData.course);
  if (liveCourseInfo) {
    const liveNorm = normalizeCourse(liveCourseInfo);
    if (liveNorm) baseCourse = baseCourse ? mergeCourseRecords(baseCourse, liveNorm) : liveNorm;
  }
  if (!baseCourse) {
    const all = await getAllMergedCourses(token);
    baseCourse = all.find((c) => c.id === courseId) || null;
  }

  if (baseCourse || mergedTree.length > 0) {
    const stats = computeTreeStats(mergedTree);
    const thumb =
      baseCourse?.thumbnail ||
      meta.tbThumbnails.get(courseId) ||
      meta.bannerThumbnails.get(courseId);

    const courseObj: NormalizedCourse = {
      ...(baseCourse || { id: courseId, name: 'Target Board Batch' }),
      id: courseId,
      thumbnail: thumb,
      total_folders: Math.max(baseCourse?.total_folders || 0, stats.folders),
      total_videos: Math.max(baseCourse?.total_videos || 0, stats.videos),
      total_pdfs: Math.max(baseCourse?.total_pdfs || 0, stats.pdfs),
      total_tests: Math.max(baseCourse?.total_tests || 0, stats.tests)
    };

    const responsePayload = {
      ...(localData || {}),
      status: 'success',
      code: 200,
      action: 'load_course_folder_content',
      course_id: courseId,
      course: courseObj,
      tree: mergedTree
    };

    courseDetailCache.set(cacheKey, {
      data: responsePayload,
      expiresAt: Date.now() + 3 * 60 * 1000
    });

    return { statusCode: 200, data: responsePayload };
  }

  return { statusCode: 404, data: { error: 'Course detail not found' } };
}

app.get('/api/course/:id', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const result = await handleCourseDetail(req.params.id, token);
    return res.status(result.statusCode).json(result.data);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load course details' });
  }
});

// 3. Resolve in-app video streaming URL for asset ID
app.get('/api/video', async (req, res) => {
  const assetId = String(req.query.asset || '').trim();
  const title = String(req.query.title || '').trim();

  if (!assetId) {
    return res.status(400).json({ status: 'error', error: 'asset query param is required' });
  }

  const token = extractBearerToken(req);
  const resolved = await resolveVideoStream(assetId, title, token);
  return res.status(resolved.statusCode).json(resolved.payload);
});

// 3b. Same-origin TPStreams player proxy (sends Target Board Referer server-side so TPStreams domain check passes)
app.get('/api/player/tpstreams', async (req, res) => {
  const org = String(req.query.org || TPSTREAMS_ORG_ID).trim();
  const asset = String(req.query.asset || '').trim();
  const accessToken = String(req.query.access_token || '').trim();
  const autoplay = String(req.query.autoplay || '1').trim() === '0' ? '0' : '1';

  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(org) || !/^[a-zA-Z0-9_-]{4,64}$/.test(asset)) {
    return res.status(400).send('Invalid video asset identifier');
  }

  const targetUrl = new URL(`https://app.tpstreams.com/embed/${encodeURIComponent(org)}/${encodeURIComponent(asset)}/`);
  if (accessToken) {
    targetUrl.searchParams.set('access_token', accessToken);
  }
  targetUrl.searchParams.set('autoplay', autoplay);

  try {
    const upstream = await fetch(targetUrl.href, {
      headers: {
        Referer: 'https://targetboard.co.in/',
        Origin: 'https://targetboard.co.in',
        'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0'
      },
      signal: AbortSignal.timeout(10000)
    });

    let html = await upstream.text();
    // Rewrite relative TPStreams /api/v1/ calls (e.g. Widevine DRM license endpoint) through our proxy
    html = html
      .replace(/(["'`])\/api\/v1\//g, '$1/api/tpstreams-proxy/api/v1/')
      .replace(/https:\/\/app\.tpstreams\.com\/api\/v1\//g, '/api/tpstreams-proxy/api/v1/');

    res.status(upstream.status);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.removeHeader('X-Frame-Options');
    return res.send(html);
  } catch (err: any) {
    return res
      .status(502)
      .send('<html><body style="background:#000;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;"><p>Unable to connect to video player stream. Please retry.</p></body></html>');
  }
});

// 3c. Proxy TPStreams internal /api/v1/* calls (Widevine DRM license requests) with valid Referer & binary body passthrough
app.all(
  '/api/tpstreams-proxy/api/v1/*',
  express.raw({ type: '*/*', limit: '2mb' }),
  async (req, res) => {
    const subPath = String((req.params as Record<string, string>)[0] || '').trim();
    if (!subPath || subPath.includes('..') || subPath.includes('@') || /\s/.test(subPath)) {
      return res.status(400).json({ error: 'Invalid proxy path' });
    }
    const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    const upstreamUrl = `https://app.tpstreams.com/api/v1/${subPath}${qs}`;

    try {
      const headers: Record<string, string> = {
        Referer: 'https://targetboard.co.in/',
        Origin: 'https://app.tpstreams.com',
        'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0'
      };
      if (typeof req.headers['content-type'] === 'string') {
        headers['Content-Type'] = req.headers['content-type'];
      }

      let body: any = undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (Buffer.isBuffer(req.body)) {
          body = req.body;
        } else if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
          body = JSON.stringify(req.body);
        }
      }

      const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body,
        signal: AbortSignal.timeout(10000)
      });

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      return res.send(buf);
    } catch (err: any) {
      return res.status(502).json({ error: err?.message || 'TPStreams proxy request failed' });
    }
  }
);

// 4. Legacy api.php compatibility route
app.get('/api.php', async (req, res) => {
  const token = extractBearerToken(req);

  if (req.query.courses !== undefined) {
    try {
      const courses = await getAllMergedCourses(token);
      return res.json({ status: 'success', total: courses.length, courses });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load courses' });
    }
  }

  if (typeof req.query.courseid === 'string' && req.query.courseid) {
    try {
      const result = await handleCourseDetail(req.query.courseid, token);
      return res.status(result.statusCode).json(result.data);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load course detail' });
    }
  }

  if (typeof req.query.video === 'string' && req.query.video) {
    const title = typeof req.query.title === 'string' ? req.query.title : '';
    const resolved = await resolveVideoStream(req.query.video, title, token);
    return res.status(resolved.statusCode).json(resolved.payload);
  }

  return res.json({
    status: 'ok',
    message: 'L2R STUDY Free Courses API Proxy',
    usage: {
      'Load all courses': 'api.php?courses',
      'Load course details': 'api.php?courseid=<ID>',
      'Load video stream': 'api.php?video=<ASSET_ID>'
    }
  });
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
    console.log(`L2R STUDY Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
