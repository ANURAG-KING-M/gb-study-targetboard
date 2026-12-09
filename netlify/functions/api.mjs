import fs from 'fs';
import path from 'path';

const TARGETBOARD_API_BASE = 'https://seashell-app-3z5jp.ondigitalocean.app/api/v1';
const TPSTREAMS_ORG_ID = 'kuepke';
const TB_JSON_URL = 'https://raw.githubusercontent.com/studyapkmod1/jaimatadi/refs/heads/main/tb.json';

function isValidObjectId(id) {
  return /^[a-f0-9]{24}$/i.test(String(id || '').trim());
}

function sanitizeHttpUrl(rawUrl) {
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

function jsonResponse(statusCode, data, extraHeaders = {}) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    },
    body: JSON.stringify(data)
  };
}

function getHeader(headers, name) {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function extractRequestBearerToken(headers) {
  const auth = getHeader(headers, 'authorization');
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token && token !== 'null' && token !== 'undefined') return token;
  }
  return null;
}

function isJwtExpired(token) {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf-8'));
    if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
      return Date.now() >= payload.exp * 1000 - 10_000;
    }
  } catch {
    // Non-JWT token
  }
  return false;
}

function extractBearerToken(headers) {
  const headerToken = extractRequestBearerToken(headers);
  if (headerToken) return headerToken;
  const envToken = process.env.TARGETBOARD_TOKEN?.trim();
  return envToken || null;
}

function getSiteOrigin(event) {
  const proto = getHeader(event.headers, 'x-forwarded-proto') || 'https';
  const host = getHeader(event.headers, 'host');
  if (host) return `${proto}://${host}`;
  try {
    if (event.rawUrl) return new URL(event.rawUrl).origin;
  } catch {
    // ignore
  }
  return '';
}

async function readStaticJson(relPath, siteOrigin) {
  const cleanRel = relPath.replace(/^\/+/, '');
  const candidates = [
    path.resolve(process.cwd(), 'public', cleanRel),
    path.resolve(process.cwd(), cleanRel),
    path.resolve(process.cwd(), 'dist', cleanRel)
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return JSON.parse(fs.readFileSync(candidate, 'utf-8'));
      }
    } catch {
      // ignore
    }
  }
  if (siteOrigin) {
    try {
      const res = await fetch(`${siteOrigin}/${cleanRel}`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
  }
  return null;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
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

function inferCourseGroup(raw) {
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

function pickCourseThumbnail(raw) {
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

function normalizeCourse(raw, extras = {}) {
  const id = String(raw?.id || raw?._id || raw?.courseId || '').trim();
  if (!id) return null;
  const name = String(raw.name || raw.title || extras.name || 'Target Board Batch').trim();
  const defaultPkg = Array.isArray(raw.packages)
    ? raw.packages.find((p) => p?.isDefault) || raw.packages[0]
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

function mergeCourseRecords(existing, incoming, preferExistingName = false) {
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

async function getPublicTargetBoardMetadata() {
  const tbThumbnails = new Map();
  const bannerThumbnails = new Map();
  const bannerCourses = [];
  let classesList = [];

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
        if (thumb && !bannerThumbnails.has(courseId)) bannerThumbnails.set(courseId, thumb);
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
      .filter((c) => c && c._id && c.name)
      .map((c) => ({ _id: String(c._id), name: String(c.name) }));
  }

  return { tbThumbnails, bannerThumbnails, bannerCourses, classesList };
}

async function fetchPaginatedCourses(urlBase, headers) {
  const results = [];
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
    if (!hasNext && (totalPages ? page >= totalPages : items.length < limit)) break;
  }
  return results;
}

async function getAllMergedCourses(token, siteOrigin) {
  const courseMap = new Map();
  const list = await readStaticJson('data/courses_list.json', siteOrigin);
  if (Array.isArray(list)) {
    for (const item of list) {
      const norm = normalizeCourse(item);
      if (norm) courseMap.set(norm.id, norm);
    }
  }

  const meta = await getPublicTargetBoardMetadata();
  for (const [id, course] of courseMap.entries()) {
    const fallbackThumb = meta.tbThumbnails.get(id) || meta.bannerThumbnails.get(id);
    if (!course.thumbnail && fallbackThumb) {
      courseMap.set(id, { ...course, thumbnail: fallbackThumb });
    }
  }
  for (const bc of meta.bannerCourses) {
    const existing = courseMap.get(bc.id);
    courseMap.set(bc.id, existing ? mergeCourseRecords(existing, bc, true) : bc);
  }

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

    const addCourse = (raw, extras = {}) => {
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

function normalizeYouTubeEmbed(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    let ytId = null;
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

function extractVideoAssetFromItem(item) {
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

function extractMediaFromNode(node) {
  const videos = [];
  const pdfs = [];
  const seenVideoAssets = new Set();
  const seenPdfKeys = new Set();

  const pushVideo = (v) => {
    if (!v || !v.asset) return;
    const key = v.asset.trim();
    if (!key || seenVideoAssets.has(key)) return;
    seenVideoAssets.add(key);
    videos.push({ title: v.title || 'Video Lecture', asset: key });
  };

  const pushPdf = (titleRaw, linkRaw) => {
    const title = String(titleRaw || 'PDF Notes').trim();
    const link = sanitizeHttpUrl(linkRaw);
    const key = link || title.toLowerCase();
    if (!key || seenPdfKeys.has(key)) return;
    seenPdfKeys.add(key);
    pdfs.push(link ? { title, link } : { title });
  };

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

  const streams = Array.isArray(node.streams) ? node.streams : [];
  for (const stream of streams) {
    pushVideo(extractVideoAssetFromItem(stream));
  }

  const tests = Array.isArray(node.tests) ? node.tests : Array.isArray(node.test) ? node.test : [];
  return { videos, pdfs, tests };
}

function convertTargetBoardTree(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((node) => {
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

function mergeCourseTrees(primary, secondary) {
  if (!Array.isArray(primary) || primary.length === 0) return Array.isArray(secondary) ? secondary : [];
  if (!Array.isArray(secondary) || secondary.length === 0) return primary;

  const secondaryById = new Map();
  const secondaryByName = new Map();
  for (const node of secondary) {
    if (node?.id) secondaryById.set(String(node.id), node);
    if (node?.name) secondaryByName.set(String(node.name).trim().toLowerCase(), node);
  }

  const usedSecondary = new Set();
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
    if (!usedSecondary.has(sNode)) merged.push(sNode);
  }
  return merged;
}

async function hydrateTreeWithPublicCategories(tree) {
  if (!Array.isArray(tree) || tree.length === 0) return tree;
  const nodesToHydrate = [];
  function collectTargets(nodes) {
    for (const node of nodes) {
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const videoCount = Array.isArray(node.videos) ? node.videos.length : 0;
      if (isValidObjectId(String(node.id || '')) && !hasChildren && videoCount === 0) {
        nodesToHydrate.push(node);
      }
      if (hasChildren) collectTargets(node.children);
    }
  }
  collectTargets(tree);
  if (nodesToHydrate.length === 0) return tree;

  const CONCURRENCY = 15;
  for (let i = 0; i < nodesToHydrate.length; i += CONCURRENCY) {
    const batch = nodesToHydrate.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (node) => {
        const liveCat = await fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/category/${String(node.id)}`, {}, 5000);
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

function computeTreeStats(nodes) {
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

async function handleCourseDetail(courseId, token, siteOrigin) {
  if (!isValidObjectId(courseId)) {
    return { statusCode: 400, data: { error: 'Invalid course ID format' } };
  }

  let liveCourseInfo = null;
  let liveTree = [];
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
    liveTree = mergeCourseTrees(convertTargetBoardTree(treeAdminArr), convertTargetBoardTree(treeUserArr));
  }

  const localData = await readStaticJson(`data/courses/${courseId}.json`, siteOrigin);
  const localTree = Array.isArray(localData?.tree) ? localData.tree : [];
  let mergedTree = mergeCourseTrees(liveTree, localTree);

  if (mergedTree.length === 0) {
    const directCat = await fetchJsonWithTimeout(`${TARGETBOARD_API_BASE}/category/${courseId}`, {}, 5000);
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

  if (mergedTree.length > 0) {
    mergedTree = await hydrateTreeWithPublicCategories(mergedTree);
  }

  const meta = await getPublicTargetBoardMetadata();
  let baseCourse = localData?.course ? normalizeCourse(localData.course) : null;
  if (liveCourseInfo) {
    const liveNorm = normalizeCourse(liveCourseInfo);
    if (liveNorm) baseCourse = baseCourse ? mergeCourseRecords(baseCourse, liveNorm) : liveNorm;
  }
  if (!baseCourse) {
    const all = await getAllMergedCourses(token, siteOrigin);
    baseCourse = all.find((c) => c.id === courseId) || null;
  }

  if (baseCourse || mergedTree.length > 0) {
    const stats = computeTreeStats(mergedTree);
    const thumb =
      baseCourse?.thumbnail ||
      meta.tbThumbnails.get(courseId) ||
      meta.bannerThumbnails.get(courseId);

    const courseObj = {
      ...(baseCourse || { id: courseId, name: 'Target Board Batch' }),
      id: courseId,
      thumbnail: thumb,
      total_folders: Math.max(baseCourse?.total_folders || 0, stats.folders),
      total_videos: Math.max(baseCourse?.total_videos || 0, stats.videos),
      total_pdfs: Math.max(baseCourse?.total_pdfs || 0, stats.pdfs),
      total_tests: Math.max(baseCourse?.total_tests || 0, stats.tests)
    };

    return {
      statusCode: 200,
      data: {
        ...(localData || {}),
        status: 'success',
        code: 200,
        action: 'load_course_folder_content',
        course_id: courseId,
        course: courseObj,
        tree: mergedTree
      }
    };
  }

  return { statusCode: 404, data: { error: 'Course detail not found' } };
}

async function resolveVideoStream(assetId, title, token, siteOrigin) {
  const cleanAsset = String(assetId || '').trim();
  const cleanTitle = String(title || '').trim() || 'L2R STUDY Lecture';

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

  const videoCache = (await readStaticJson('data/video_cache.json', siteOrigin)) || {};

  if (token) {
    try {
      const tpRes = await fetch(`${TARGETBOARD_API_BASE}/tpstreams/token/${encodeURIComponent(cleanAsset)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Origin: 'https://targetboard.co.in',
          Referer: 'https://targetboard.co.in/'
        },
        signal: AbortSignal.timeout(8000)
      });
      const tpJson = await tpRes.json().catch(() => ({}));
      if (tpRes.ok && tpJson?.code) {
        const embedUrl = `/api/player/tpstreams?org=${encodeURIComponent(TPSTREAMS_ORG_ID)}&asset=${encodeURIComponent(cleanAsset)}&access_token=${encodeURIComponent(tpJson.code)}&autoplay=1`;
        return {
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

      const cachedYtId = videoCache[cleanAsset];
      if (cachedYtId && /^[a-zA-Z0-9_-]{11}$/.test(cachedYtId)) {
        const ytEmbed = `https://www.youtube.com/embed/${cachedYtId}?autoplay=1&rel=0`;
        return {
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
      return {
        statusCode: tpRes.status || 502,
        payload: {
          status: 'error',
          code: tpRes.status || 502,
          error:
            tpJson?.message ||
            (requiresAuth
              ? 'Your Target Board session expired. Please sign in again with OTP to stream this lecture.'
              : 'Unable to authorize this lecture stream from Target Board.'),
          requiresAuth,
          tokenExpired: requiresAuth,
          asset_id: cleanAsset,
          title: cleanTitle
        }
      };
    } catch (err) {
      return {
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

  const cachedYtId = videoCache[cleanAsset];
  if (cachedYtId && /^[a-zA-Z0-9_-]{11}$/.test(cachedYtId)) {
    const ytEmbed = `https://www.youtube.com/embed/${cachedYtId}?autoplay=1&rel=0`;
    return {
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

  return {
    statusCode: 401,
    payload: {
      status: 'error',
      code: 401,
      requiresAuth: true,
      error: 'Target Board stream authorization is required for this lecture. Sign in with your Target Board mobile OTP.',
      asset_id: cleanAsset,
      title: cleanTitle
    }
  };
}

export async function handler(event) {
  const method = (event.httpMethod || 'GET').toUpperCase();
  const siteOrigin = getSiteOrigin(event);
  let apiPath = event.path || '/';
  let queryParams = new URLSearchParams(event.rawQuery || '');
  try {
    if (event.rawUrl) {
      const parsed = new URL(event.rawUrl);
      apiPath = parsed.pathname;
      queryParams = parsed.searchParams;
    }
  } catch {
    // ignore
  }
  apiPath = apiPath.replace(/^\/\.netlify\/functions\/api/, '/api');
  if (!apiPath.startsWith('/api')) {
    apiPath = `/api${apiPath.startsWith('/') ? '' : '/'}${apiPath}`;
  }

  const token = extractBearerToken(event.headers);

  // Parse JSON body helper
  const parseJsonBody = () => {
    if (!event.body) return {};
    try {
      const text = event.isBase64Encoded
        ? Buffer.from(event.body, 'base64').toString('utf-8')
        : event.body;
      return JSON.parse(text);
    } catch {
      return {};
    }
  };

  // 1. Auth: Send OTP
  if (apiPath === '/api/auth/send-otp' && method === 'POST') {
    const body = parseJsonBody();
    const rawDigits = String(body?.mobile || '').replace(/\D/g, '');
    const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    if (mobile.length !== 10) {
      return jsonResponse(400, { error: 'Please enter a valid 10-digit mobile number.' });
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
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { error: text || 'Unexpected response from Target Board OTP service.' };
      }
      if (!upstream.ok || data?.success === false) {
        return jsonResponse(upstream.status >= 400 ? upstream.status : 400, data);
      }
      return jsonResponse(upstream.status, data);
    } catch (err) {
      return jsonResponse(502, { error: err?.message || 'Failed to reach Target Board OTP service.' });
    }
  }

  // 2. Auth: Verify OTP
  if (apiPath === '/api/auth/verify-otp' && method === 'POST') {
    const body = parseJsonBody();
    const rawDigits = String(body?.mobile || '').replace(/\D/g, '');
    const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    const code = String(body?.code || '').trim();
    if (mobile.length !== 10 || code.length < 4) {
      return jsonResponse(400, { error: 'Valid 10-digit mobile number and OTP code are required.' });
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
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { error: text || 'Unexpected response from Target Board verification service.' };
      }
      if (!upstream.ok || data?.success === false) {
        return jsonResponse(upstream.status >= 400 ? upstream.status : 400, data);
      }
      return jsonResponse(upstream.status, data);
    } catch (err) {
      return jsonResponse(502, { error: err?.message || 'Failed to verify OTP with Target Board.' });
    }
  }

  // 2b. Auth: Validate persisted session token
  if (apiPath === '/api/auth/session' && method === 'GET') {
    const reqToken = extractRequestBearerToken(event.headers);
    if (!reqToken) {
      return jsonResponse(401, {
        authenticated: false,
        valid: false,
        expired: false,
        error: 'No session token provided.'
      });
    }
    if (isJwtExpired(reqToken)) {
      return jsonResponse(401, {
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
          Authorization: `Bearer ${reqToken}`,
          Origin: 'https://targetboard.co.in',
          Referer: 'https://targetboard.co.in/'
        },
        signal: AbortSignal.timeout(8000)
      });
      if (upstream.status === 401) {
        return jsonResponse(401, {
          authenticated: false,
          valid: false,
          expired: true,
          error: 'Session expired or invalid.'
        });
      }
      return jsonResponse(200, {
        authenticated: true,
        valid: true,
        expired: false
      });
    } catch {
      return jsonResponse(200, {
        authenticated: true,
        valid: true,
        expired: false,
        offlineFallback: true
      });
    }
  }

  // 3. Courses list
  if (apiPath === '/api/courses' && method === 'GET') {
    try {
      const courses = await getAllMergedCourses(token, siteOrigin);
      return jsonResponse(200, { status: 'success', total: courses.length, courses });
    } catch (err) {
      return jsonResponse(500, { error: err?.message || 'Failed to load courses' });
    }
  }

  // 4. Course detail
  if (apiPath.startsWith('/api/course/') && method === 'GET') {
    const courseId = decodeURIComponent(apiPath.slice('/api/course/'.length)).split('/')[0];
    try {
      const result = await handleCourseDetail(courseId, token, siteOrigin);
      return jsonResponse(result.statusCode, result.data);
    } catch (err) {
      return jsonResponse(500, { error: err?.message || 'Failed to load course details' });
    }
  }

  // 5. Video resolver
  if (apiPath === '/api/video' && method === 'GET') {
    const assetId = String(queryParams.get('asset') || '').trim();
    const title = String(queryParams.get('title') || '').trim();
    if (!assetId) {
      return jsonResponse(400, { status: 'error', error: 'asset query param is required' });
    }
    const resolved = await resolveVideoStream(assetId, title, token, siteOrigin);
    return jsonResponse(resolved.statusCode, resolved.payload);
  }

  // 6. TPStreams player HTML proxy
  if (apiPath === '/api/player/tpstreams' && method === 'GET') {
    const org = String(queryParams.get('org') || TPSTREAMS_ORG_ID).trim();
    const asset = String(queryParams.get('asset') || '').trim();
    const accessToken = String(queryParams.get('access_token') || '').trim();
    const autoplay = String(queryParams.get('autoplay') || '1').trim() === '0' ? '0' : '1';

    if (!/^[a-zA-Z0-9_-]{3,32}$/.test(org) || !/^[a-zA-Z0-9_-]{4,64}$/.test(asset)) {
      return { statusCode: 400, body: 'Invalid video asset identifier' };
    }

    const targetUrl = new URL(`https://app.tpstreams.com/embed/${encodeURIComponent(org)}/${encodeURIComponent(asset)}/`);
    if (accessToken) targetUrl.searchParams.set('access_token', accessToken);
    targetUrl.searchParams.set('autoplay', autoplay);

    try {
      const upstream = await fetch(targetUrl.href, {
        headers: {
          Referer: 'https://targetboard.co.in/',
          Origin: 'https://targetboard.co.in',
          'User-Agent': getHeader(event.headers, 'user-agent') || 'Mozilla/5.0'
        },
        signal: AbortSignal.timeout(10000)
      });
      let html = await upstream.text();
      html = html
        .replace(/(["'`])\/api\/v1\//g, '$1/api/tpstreams-proxy/api/v1/')
        .replace(/https:\/\/app\.tpstreams\.com\/api\/v1\//g, '/api/tpstreams-proxy/api/v1/');
      return {
        statusCode: upstream.status,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: html
      };
    } catch {
      return {
        statusCode: 502,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: '<html><body style="background:#000;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;"><p>Unable to connect to video player stream. Please retry.</p></body></html>'
      };
    }
  }

  // 7. TPStreams internal proxy (Widevine DRM license binary passthrough)
  if (apiPath.startsWith('/api/tpstreams-proxy/api/v1/')) {
    const subPath = apiPath.slice('/api/tpstreams-proxy/api/v1/'.length).trim();
    if (!subPath || subPath.includes('..') || subPath.includes('@') || /\s/.test(subPath)) {
      return jsonResponse(400, { error: 'Invalid proxy path' });
    }
    const qs = queryParams.toString() ? `?${queryParams.toString()}` : '';
    const upstreamUrl = `https://app.tpstreams.com/api/v1/${subPath}${qs}`;

    try {
      const headers = {
        Referer: 'https://targetboard.co.in/',
        Origin: 'https://app.tpstreams.com',
        'User-Agent': getHeader(event.headers, 'user-agent') || 'Mozilla/5.0'
      };
      const reqContentType = getHeader(event.headers, 'content-type');
      if (reqContentType) headers['Content-Type'] = reqContentType;

      let body = undefined;
      if (method !== 'GET' && method !== 'HEAD' && event.body) {
        body = event.isBase64Encoded
          ? Buffer.from(event.body, 'base64')
          : Buffer.from(event.body, 'utf-8');
      }

      const upstream = await fetch(upstreamUrl, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(10000)
      });

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const buf = Buffer.from(await upstream.arrayBuffer());
      return {
        statusCode: upstream.status,
        headers: { 'Content-Type': contentType },
        body: buf.toString('base64'),
        isBase64Encoded: true
      };
    } catch (err) {
      return jsonResponse(502, { error: err?.message || 'TPStreams proxy request failed' });
    }
  }

  // 8. Legacy api.php compatibility
  if (apiPath === '/api.php' || apiPath === '/api/api.php') {
    if (queryParams.has('courses')) {
      const courses = await getAllMergedCourses(token, siteOrigin);
      return jsonResponse(200, { status: 'success', total: courses.length, courses });
    }
    if (queryParams.get('courseid')) {
      const result = await handleCourseDetail(queryParams.get('courseid'), token, siteOrigin);
      return jsonResponse(result.statusCode, result.data);
    }
    if (queryParams.get('video')) {
      const resolved = await resolveVideoStream(
        queryParams.get('video'),
        queryParams.get('title') || '',
        token,
        siteOrigin
      );
      return jsonResponse(resolved.statusCode, resolved.payload);
    }
  }

  return jsonResponse(404, { error: `Unknown API route: ${apiPath}` });
}
