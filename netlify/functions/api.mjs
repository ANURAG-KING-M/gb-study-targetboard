import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import net from 'net';

const PARMAR_API_BASE = 'https://parmaracademyapi.classx.co.in';
const PARMAR_FALLBACK_THUMB =
  'https://appx-content-v2.classx.co.in/website-pages/parmaracademy_db/2026-11-13-0_18730709082363617.png';
const APPX_DEFAULT_KEY = Buffer.from('638udh3829162018', 'utf8');
const APPX_DEFAULT_IV = Buffer.from('fedcba9876543210', 'utf8');

const BUNDLED_DB_PATH = path.resolve(process.cwd(), 'data', 'synced_batches.json');
const TMP_DB_PATH = '/tmp/l2r_synced_batches.json';

const APPX_BASE_HEADERS = {
  'Client-Service': 'Appx',
  'Auth-Key': 'appxapi',
  source: 'website',
  Origin: 'https://parmaracademy.in',
  Referer: 'https://parmaracademy.in/'
};

function loadSyncedDb() {
  const candidates = [TMP_DB_PATH, BUNDLED_DB_PATH];
  const merged = { updatedAt: Date.now(), batches: {} };
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (raw && typeof raw === 'object' && raw.batches && typeof raw.batches === 'object') {
          for (const [id, entry] of Object.entries(raw.batches)) {
            if (!merged.batches[id]) {
              merged.batches[id] = entry;
            }
          }
          merged.updatedAt = Math.max(merged.updatedAt, Number(raw.updatedAt) || 0);
        }
      }
    } catch {
      // ignore corrupted store
    }
  }
  return merged;
}

let syncedDb = loadSyncedDb();
const streamProxyAuthMap = new Map();

function saveSyncedDb() {
  for (const target of [TMP_DB_PATH, BUNDLED_DB_PATH]) {
    try {
      const dir = path.dirname(target);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, JSON.stringify(syncedDb), 'utf-8');
      break;
    } catch {
      // ignore read-only bundle dir and fall back cleanly
    }
  }
}

function isValidCourseId(id) {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(String(id || '').trim());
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

function isPrivateOrBlockedHost(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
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

function validateSafeProxyUrl(rawUrl) {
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

function decodeJwtPayload(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf-8'));
  } catch {
    return null;
  }
}

function isJwtExpired(token) {
  const payload = decodeJwtPayload(token);
  if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
    return Date.now() >= payload.exp * 1000 - 10_000;
  }
  return false;
}

function extractUserIdFromJwt(token) {
  if (!token) return null;
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload !== 'object') return null;
  const candidate = payload.userid ?? payload.user_id ?? payload.userId ?? payload.id ?? payload.sub;
  if (candidate !== undefined && candidate !== null && String(candidate).trim()) {
    return String(candidate).trim();
  }
  return null;
}

function extractAuthContext(headers) {
  const reqToken = extractRequestBearerToken(headers);
  const envToken = process.env.PARMAR_TOKEN?.trim() || null;
  const token = reqToken || envToken;

  const headerUserId = getHeader(headers, 'x-user-id');
  const cleanHeaderUserId =
    typeof headerUserId === 'string' && headerUserId.trim() && headerUserId !== 'null'
      ? headerUserId.trim()
      : null;
  const envUserId = process.env.PARMAR_USER_ID?.trim() || null;
  const userId = cleanHeaderUserId || extractUserIdFromJwt(token) || envUserId;

  return { token, userId };
}

function buildAppxAuthHeaders(token, userId) {
  const headers = { ...APPX_BASE_HEADERS };
  if (token) headers.Authorization = token;
  if (userId) headers['User-ID'] = userId;
  return headers;
}

function decryptAppxField(rawVal) {
  if (typeof rawVal !== 'string') return '';
  const trimmed = rawVal.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const cipherPart = trimmed.includes(':') ? trimmed.split(':')[0].trim() : trimmed;
  if (!cipherPart || !/^[A-Za-z0-9+/=]+$/.test(cipherPart)) return trimmed;

  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', APPX_DEFAULT_KEY, APPX_DEFAULT_IV);
    let decrypted = decipher.update(cipherPart, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted.replace(/\0+$/g, '').trim();
  } catch {
    return '';
  }
}

function normalizeYouTubeEmbed(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return `https://www.youtube.com/embed/${trimmed}?autoplay=1&rel=0`;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    let ytId = null;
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

function classifyPlayableUrl(rawUrl, ytFlag = 0) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;

  if (Number(ytFlag) === 1 || /^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    const ytEmbed = normalizeYouTubeEmbed(trimmed);
    if (ytEmbed) return { stream_type: 'youtube', url: ytEmbed };
  }

  const safeUrl = sanitizeHttpUrl(trimmed);
  if (!safeUrl) return null;

  const ytEmbed = normalizeYouTubeEmbed(safeUrl);
  if (ytEmbed) return { stream_type: 'youtube', url: ytEmbed };

  const lower = safeUrl.toLowerCase();
  if (lower.includes('.m3u8')) return { stream_type: 'hls', url: safeUrl };
  if (lower.includes('.mp4') || lower.includes('.webm') || lower.includes('.mov')) {
    return { stream_type: 'mp4', url: safeUrl };
  }
  return { stream_type: 'direct', url: safeUrl };
}

function extractAppxCookieHeader(item) {
  const key = typeof item?.cookie_key === 'string' ? item.cookie_key.trim() : '';
  const val = typeof item?.cookie_value === 'string' ? item.cookie_value.trim() : '';
  if (!val) return undefined;
  if (key && !val.startsWith(`${key}=`)) {
    return `${key}=${val}`;
  }
  return val.includes('=') ? val : `Edge-Cache-Cookie=${val}`;
}

function registerProxyStreamAuth(cookieHeader) {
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

function buildPlayerIframeUrl(item) {
  const token = typeof item?.video_player_token === 'string' ? item.video_player_token.trim() : '';
  const rawPlayerUrl = typeof item?.video_player_url === 'string' ? item.video_player_url.trim() : '';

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

function parseHlsQualitiesFromPlaylist(playlistText) {
  if (typeof playlistText !== 'string' || !playlistText.includes('#EXT-X-STREAM-INF:')) {
    return [];
  }
  const cleaned = playlistText.replace(/(\r\n|\n|\r)/gm, '').replace('#EXTM3U', '');
  const parts = cleaned.split('#EXT-X-STREAM-INF:');
  const entries = [];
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

function extractCandidatesFromAppxItem(item) {
  const candidates = [];
  const seenUrls = new Set();
  const ytFlag = Number(item?.ytFlag || item?.ytFlagWeb || 0);

  const pushUrl = (classified, quality) => {
    if (!classified || seenUrls.has(classified.url)) return;
    seenUrls.add(classified.url);
    candidates.push(quality ? { ...classified, quality } : classified);
  };

  const pushRaw = (val, quality, forceYt = false) => {
    if (typeof val !== 'string' || !val.trim()) return;
    const dec = decryptAppxField(val) || val.trim();
    const classified = classifyPlayableUrl(dec, forceYt ? 1 : ytFlag);
    pushUrl(classified, quality);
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

function buildClientPlaybackUrls(candidates, cookieHeader) {
  const orderedUrls = [];
  const seen = new Set();
  const sk = registerProxyStreamAuth(cookieHeader);
  const makeProxyUrl = (rawUrl) =>
    `/api/stream-proxy?url=${encodeURIComponent(rawUrl)}${sk ? `&sk=${encodeURIComponent(sk)}` : ''}`;

  const pushUrl = (u) => {
    if (!u || seen.has(u)) return;
    seen.add(u);
    orderedUrls.push(u);
  };

  for (const c of candidates) {
    if (c.stream_type === 'youtube') {
      pushUrl(c.url);
    } else if (c.stream_type === 'hls' || c.stream_type === 'mp4') {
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

function formatParmarCategory(raw) {
  const combined = `${raw?.exam_category || ''} ${raw?.sub_exam_category || ''} ${raw?.exam_name || ''} ${raw?.course_name || ''}`.toUpperCase();
  const tags = [];
  if (combined.includes('SSC')) tags.push('SSC');
  if (combined.includes('RAILWAY') || combined.includes('NTPC') || combined.includes('RRB')) tags.push('Railway');
  if (combined.includes('STATE')) tags.push('State Exams');
  if (combined.includes('COMBO')) tags.push('Combo');
  if (tags.length === 0) return 'Parmar Academy';
  return tags.slice(0, 2).join(' · ');
}

function stripHtml(html) {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeParmarCourse(raw, extras = {}) {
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

function mergeCourseRecords(existing, incoming) {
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
  const dedupeVideos = (arr) => {
    const out = [];
    const seen = new Set();
    for (const v of arr) {
      if (!v || !v.asset) continue;
      const key = String(v.asset).trim();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(v);
    }
    return out;
  };
  const dedupePdfs = (arr) => {
    const out = [];
    const seen = new Set();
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

function sanitizeStreamCandidates(candidates) {
  const out = [];
  const seen = new Set();
  for (const c of candidates || []) {
    if (!c || typeof c.url !== 'string') continue;
    const cleanUrl = c.url.trim();
    if (!cleanUrl || /[?&]token=$/i.test(cleanUrl) || seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    out.push({ ...c, url: cleanUrl });
  }
  return out;
}

function upsertSyncedBatch(course, tree, streamMap) {
  const existing = syncedDb.batches[course.id];
  const mergedTree = existing ? mergeCourseTrees(tree, existing.tree) : tree;
  const stats = computeTreeStats(mergedTree);

  const hasContent = mergedTree.length > 0 || Object.keys(streamMap).length > 0;
  const mergedCourse = {
    ...(existing ? mergeCourseRecords(existing.course, course) : course),
    total_folders: Math.max(course.total_folders || 0, existing?.course?.total_folders || 0, stats.folders),
    total_videos: Math.max(course.total_videos || 0, existing?.course?.total_videos || 0, stats.videos),
    total_pdfs: Math.max(course.total_pdfs || 0, existing?.course?.total_pdfs || 0, stats.pdfs),
    total_tests: Math.max(course.total_tests || 0, existing?.course?.total_tests || 0, stats.tests),
    synced: Boolean(existing?.course?.synced || hasContent),
    unlockedForAll: Boolean(existing?.course?.unlockedForAll || hasContent)
  };

  const mergedStreams = { ...(existing?.videoStreams || {}) };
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
        freeFlag: streamEntry.freeFlag ?? prev.freeFlag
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
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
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

async function getPublicParmarCourses() {
  const [courseListRes, featuredRes, freeRes] = await Promise.all([
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/courselist`, { headers: APPX_BASE_HEADERS }, 10000),
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/webfeaturedcourselist`, { headers: APPX_BASE_HEADERS }, 8000),
    fetchJsonWithTimeout(`${PARMAR_API_BASE}/get/freecourselist?start=-1`, { headers: APPX_BASE_HEADERS }, 8000)
  ]);

  const map = new Map();
  const ingest = (arr, extras = {}) => {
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
  return Array.from(map.values());
}

async function getAllMergedCourses(token, userId) {
  const baseCourses = await getPublicParmarCourses();
  const map = new Map();
  for (const c of baseCourses) {
    map.set(c.id, { ...c });
  }

  for (const stored of Object.values(syncedDb.batches)) {
    if (!stored?.course?.id) continue;
    const existing = map.get(stored.course.id);
    const storedCourse = {
      ...stored.course,
      synced: true,
      unlockedForAll: (stored.tree?.length || 0) > 0 || stored.course.unlockedForAll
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

    const ingestUserCourses = (payload) => {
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

function registerAppxItemsToMedia(items, courseId, subjectId = '', topicId = '', streamCollector = null) {
  const videos = [];
  const pdfs = [];
  const seenVideoAssets = new Set();
  const seenPdfKeys = new Set();

  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    const itemId = String(item.id || item.video_id || '').trim();
    const title = String(item.Title || item.title || item.name || 'Lecture').trim();
    const materialType = String(item.material_type || '').toUpperCase();
    const ytFlag = Number(item.ytFlag || item.ytFlagWeb || 0);

    const streamCandidates = extractCandidatesFromAppxItem(item);
    const cookieHeader = extractAppxCookieHeader(item);
    const freeFlag = item.free_flag !== undefined ? String(item.free_flag) : undefined;
    const pdf1 = sanitizeHttpUrl(decryptAppxField(item.pdf_link) || item.pdf_link);
    const pdf2 = sanitizeHttpUrl(decryptAppxField(item.pdf_link2) || item.pdf_link2);

    const hasVideoIdRef =
      Boolean(itemId) &&
      (materialType === 'VIDEO' || materialType === 'LIVE_STREAM' || materialType === '');
    const hasVideoLink =
      (streamCandidates.length > 0 &&
        (materialType !== 'PDF' ||
          streamCandidates.some((c) => c.stream_type === 'hls' || c.stream_type === 'mp4' || c.stream_type === 'youtube'))) ||
      (hasVideoIdRef &&
        materialType !== 'PDF' &&
        materialType !== 'TEST' &&
        Boolean(item.media_id || item.video_key || item.video_player_token || item.file_link || item.download_link));

    if (hasVideoLink && materialType !== 'PDF' && materialType !== 'TEST') {
      const assetKey = itemId
        ? `parmar:${courseId}:${itemId}:${subjectId || item.subject || '0'}:${topicId || item.topic || '0'}:${ytFlag}`
        : streamCandidates[0]?.url || '';

      if (assetKey) {
        if (itemId && streamCollector && streamCandidates.length > 0) {
          streamCollector[assetKey] = {
            title,
            ytFlag,
            candidates: streamCandidates,
            updatedAt: Date.now(),
            resolvedFromDetails: false,
            ...(cookieHeader ? { cookieHeader } : {}),
            ...(freeFlag !== undefined ? { freeFlag } : {})
          };
        }

        if (!seenVideoAssets.has(assetKey)) {
          seenVideoAssets.add(assetKey);
          videos.push({ title, asset: assetKey });
        }
      }
    }

    const pushPdf = (rawLink, suffix = '') => {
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

function buildPublicTreeFromItems(items, courseRaw, courseId, streamCollector = null) {
  const tree = [];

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

async function buildAuthenticatedTree(courseId, token, userId, streamCollector) {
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

  const subjectNodes = [];
  const SUB_CONCURRENCY = 6;

  for (let i = 0; i < subjects.length; i += SUB_CONCURRENCY) {
    const subChunk = subjects.slice(i, i + SUB_CONCURRENCY);
    const resolvedChunk = await Promise.all(
      subChunk.map(async (sub) => {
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

        const topicNodes = [];
        const TOP_CONCURRENCY = 6;
        for (let j = 0; j < topics.length; j += TOP_CONCURRENCY) {
          const topicBatch = topics.slice(j, j + TOP_CONCURRENCY);
          const resolvedTopics = await Promise.all(
            topicBatch.map(async (top) => {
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

async function syncSingleCourseFull(courseSeed, token, userId) {
  const courseId = courseSeed.id;
  const authHeaders = buildAppxAuthHeaders(token, userId);
  const streamCollector = {};

  const [courseByIdRes, freeContentRes, authCurriculum] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
      { headers: authHeaders },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: buildAppxAuthHeaders(token, userId) },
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

async function syncUserBatchesToStore(token, userId) {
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

  const enrolledMap = new Map();
  const ingestEnrolled = (payload) => {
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
  const syncedIds = [];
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

async function handleCourseDetail(courseId, token, userId) {
  if (!isValidCourseId(courseId)) {
    return { statusCode: 400, data: { error: 'Invalid course ID format' } };
  }

  const storedBatch = syncedDb.batches[courseId] || null;
  const streamCollector = {};

  const [courseByIdRes, freeContentRes, allCatalogCourses] = await Promise.all([
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_by_id?id=${encodeURIComponent(courseId)}`,
      { headers: buildAppxAuthHeaders(token, userId) },
      9000
    ),
    fetchJsonWithTimeout(
      `${PARMAR_API_BASE}/get/course_class_freecontentv2?courseid=${encodeURIComponent(courseId)}&start=-1`,
      { headers: buildAppxAuthHeaders(token, userId) },
      9000
    ),
    getAllMergedCourses(token, userId)
  ]);

  const rawCourseDetail = Array.isArray(courseByIdRes?.data)
    ? courseByIdRes.data[0]
    : courseByIdRes?.data || null;
  const catalogMatch = allCatalogCourses.find((c) => c.id === courseId) || null;
  const freeItems = Array.isArray(freeContentRes?.data) ? freeContentRes.data : [];

  let liveTree = [];
  let extraTests = [];

  if (token && userId) {
    const authCurriculum = await buildAuthenticatedTree(courseId, token, userId, streamCollector);
    liveTree = authCurriculum.tree;
    extraTests = authCurriculum.tests;
  }

  const publicTree = buildPublicTreeFromItems(freeItems, rawCourseDetail, courseId, streamCollector);
  const storedTree = Array.isArray(storedBatch?.tree) ? storedBatch.tree : [];

  let mergedTree = mergeCourseTrees(liveTree, storedTree);
  mergedTree = mergeCourseTrees(mergedTree, publicTree);

  let normalizedCourse = rawCourseDetail
    ? normalizeParmarCourse(rawCourseDetail, {
        enrolled: catalogMatch?.enrolled,
        synced: storedBatch?.course?.synced,
        unlockedForAll: storedBatch?.course?.unlockedForAll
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
  const courseObj = {
    ...(normalizedCourse || { id: courseId, name: 'Parmar Academy Batch' }),
    id: courseId,
    total_folders: Math.max(normalizedCourse?.total_folders || 0, stats.folders),
    total_videos: Math.max(normalizedCourse?.total_videos || 0, stats.videos),
    total_pdfs: Math.max(normalizedCourse?.total_pdfs || 0, stats.pdfs),
    total_tests: Math.max(normalizedCourse?.total_tests || 0, stats.tests + extraTests.length),
    synced: Boolean(normalizedCourse?.synced || storedBatch || (token && liveTree.length > 0)),
    unlockedForAll: Boolean(normalizedCourse?.unlockedForAll || storedBatch?.tree?.length || (token && liveTree.length > 0))
  };

  if ((token && userId && liveTree.length > 0) || Object.keys(streamCollector).length > 0) {
    upsertSyncedBatch(courseObj, mergedTree, streamCollector);
  }

  return {
    statusCode: 200,
    data: {
      status: 'success',
      code: 200,
      action: 'load_course_folder_content',
      course_id: courseId,
      course: courseObj,
      tree: mergedTree
    }
  };
}

function getUpstreamReferersForTarget(target, explicitPdfHint = false) {
  const lower = target.href.toLowerCase();
  const isPdf =
    explicitPdfHint ||
    target.pathname.toLowerCase().endsWith('.pdf') ||
    lower.includes('static-db-v2') ||
    lower.includes('pdfweb') ||
    lower.includes('appx-pdf-keyset');

  if (isPdf) {
    return ['https://pdfweb.classx.co.in/', 'https://parmaracademy.in/'];
  }

  return [
    'https://parmaracademy.in/',
    'https://appx-play.akamai.net.in/',
    'https://player.appx.co.in/',
    'https://pdfweb.classx.co.in/'
  ];
}

async function fetchUpstreamMediaWithFallback(target, options = {}) {
  const method = options.method || 'GET';
  const referers = getUpstreamReferersForTarget(target);
  const timeoutMs = options.timeoutMs || 15000;

  let lastResponse = null;
  for (const ref of referers) {
    const headers = {
      Referer: ref,
      'User-Agent':
        options.userAgent ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
    };
    if (options.range) headers.Range = options.range;
    if (options.cookieHeader) headers.Cookie = options.cookieHeader;

    try {
      const upstream = await fetch(target.href, {
        method,
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (upstream.ok || upstream.status === 206) return upstream;
      lastResponse = upstream;
      if (upstream.status !== 403 && upstream.status !== 404) return upstream;
    } catch {
      // try next referer
    }
  }
  return lastResponse;
}

async function probeCandidatePlayability(candidate, cookieHeader) {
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

async function orderCandidatesByReachability(candidates, cookieHeader) {
  if (candidates.length === 0) return { ordered: [], anyVerified: false };
  const head = candidates.slice(0, 8);
  const tail = candidates.slice(8);
  const checks = await Promise.all(
    head.map((c) => probeCandidatePlayability(c, cookieHeader).catch(() => false))
  );
  const verified = [];
  const unverified = [];
  head.forEach((c, idx) => {
    if (checks[idx]) verified.push(c);
    else unverified.push(c);
  });
  return {
    ordered: [...verified, ...unverified, ...tail],
    anyVerified: verified.length > 0
  };
}

async function fetchLiveVideoCandidatesFromParmar(courseId, videoId, ytFlag, token, userId) {
  const authHeaders = buildAppxAuthHeaders(token, userId);
  let vidObj = null;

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

  const extraCandidates = [];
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

async function resolveVideoStream(assetId, title, token, userId, forceRefresh = false) {
  const cleanAsset = String(assetId || '').trim();
  const cleanTitle = String(title || '').trim() || 'L2R STUDY Lecture';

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

    const storedStream = syncedDb.batches[courseId]?.videoStreams?.[cleanAsset] || null;
    const storedCandidates = storedStream ? sanitizeStreamCandidates(storedStream.candidates) : [];
    const shouldUpgradeWithDetails =
      Boolean(token && userId && courseId && videoId && videoId !== 'demo') &&
      (forceRefresh || !storedStream || !storedStream.resolvedFromDetails);

    if (storedStream && storedCandidates.length > 0 && !shouldUpgradeWithDetails) {
      const probed = await orderCandidatesByReachability(
        storedCandidates,
        storedStream.cookieHeader
      );
      const staleAuthStream =
        !probed.anyVerified && Boolean(token && userId && courseId && videoId && videoId !== 'demo');
      const unauthenticatedNeedsLogin = !probed.anyVerified && !token;

      if (!staleAuthStream && !unauthenticatedNeedsLogin) {
        const playback = buildClientPlaybackUrls(probed.ordered, storedStream.cookieHeader);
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
    }

    let candidates = [];
    let resolvedTitle = storedStream?.title || cleanTitle;
    let resolvedCookieHeader = storedStream?.cookieHeader;
    let resolvedFromDetails = false;
    let resolvedFreeFlag = storedStream?.freeFlag;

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
        const topicItemsRes = await fetchJsonWithTimeout(
          `${PARMAR_API_BASE}/get/livecourseclassbycoursesubtopconceptapiv3?courseid=${encodeURIComponent(courseId)}&subjectid=${encodeURIComponent(subjectId)}&topicid=${encodeURIComponent(topicId || '-1')}&conceptid=-1&start=-1`,
          { headers: authHeaders },
          9000
        );
        const match = (topicItemsRes?.data || []).find((it) => String(it?.id) === videoId);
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
      const match = (freeRes?.data || []).find((it) => String(it?.id) === videoId);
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

    if (storedCandidates.length > 0) {
      candidates = sanitizeStreamCandidates([...candidates, ...storedCandidates]);
    } else {
      candidates = sanitizeStreamCandidates(candidates);
    }

    if (candidates.length > 0) {
      const probed = await orderCandidatesByReachability(candidates, resolvedCookieHeader);
      if (!probed.anyVerified && !token) {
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

      const streamEntry = {
        title: resolvedTitle,
        ytFlag,
        candidates: probed.ordered,
        updatedAt: Date.now(),
        resolvedFromDetails: Boolean(resolvedFromDetails || storedStream?.resolvedFromDetails),
        ...(resolvedCookieHeader ? { cookieHeader: resolvedCookieHeader } : {}),
        ...(resolvedFreeFlag !== undefined ? { freeFlag: resolvedFreeFlag } : {})
      };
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

export async function handler(event) {
  const method = (event.httpMethod || 'GET').toUpperCase();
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

  const { token, userId } = extractAuthContext(event.headers);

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
    const rawDigits = String(body?.mobile || body?.phone || '').replace(/\D/g, '');
    const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    if (mobile.length !== 10) {
      return jsonResponse(400, { success: false, error: 'Please enter a valid 10-digit mobile number.' });
    }
    try {
      const upstream = await fetch(
        `${PARMAR_API_BASE}/get/sendotp?phone=${encodeURIComponent(mobile)}`,
        { method: 'GET', headers: APPX_BASE_HEADERS, signal: AbortSignal.timeout(10000) }
      );
      const data = await upstream.json().catch(() => ({}));
      const ok = upstream.ok && (Number(data?.status) === 200 || data?.success === true);
      if (!ok) {
        return jsonResponse(400, {
          success: false,
          error: data?.message || data?.msg || 'Could not send OTP. Please check your mobile number.'
        });
      }
      return jsonResponse(200, {
        success: true,
        message: data?.message || 'OTP sent to your Parmar Academy mobile number.'
      });
    } catch (err) {
      return jsonResponse(502, {
        success: false,
        error: err?.message || 'Failed to reach Parmar Academy OTP service.'
      });
    }
  }

  // 2. Auth: Verify OTP
  if (apiPath === '/api/auth/verify-otp' && method === 'POST') {
    const body = parseJsonBody();
    const rawDigits = String(body?.mobile || body?.phone || '').replace(/\D/g, '');
    const mobile = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    const code = String(body?.code || body?.otp || '').trim();
    if (mobile.length !== 10 || code.length < 4) {
      return jsonResponse(400, { success: false, error: 'Valid 10-digit mobile number and OTP code are required.' });
    }
    try {
      const upstream = await fetch(
        `${PARMAR_API_BASE}/get/otpverify?useremail=${encodeURIComponent(mobile)}&otp=${encodeURIComponent(code)}`,
        { method: 'GET', headers: APPX_BASE_HEADERS, signal: AbortSignal.timeout(10000) }
      );
      const json = await upstream.json().catch(() => ({}));
      const data = json?.data || {};
      const resolvedToken = String(data?.token || json?.token || '').trim();
      const resolvedUserId = String(data?.userid ?? data?.id ?? extractUserIdFromJwt(resolvedToken) ?? '').trim();

      if (upstream.ok && Number(json?.status) === 200 && resolvedToken) {
        return jsonResponse(200, {
          success: true,
          token: resolvedToken,
          userId: resolvedUserId,
          user: {
            userid: resolvedUserId,
            phone: String(data?.phone || mobile),
            email: String(data?.email || ''),
            name: String(data?.name || data?.username || `Student (${mobile.slice(-4)})`)
          }
        });
      }
      return jsonResponse(401, {
        success: false,
        error: json?.message || json?.msg || 'Invalid OTP code. Please try again.'
      });
    } catch (err) {
      return jsonResponse(502, {
        success: false,
        error: err?.message || 'Failed to verify OTP with Parmar Academy.'
      });
    }
  }

  // 2b. Auth: Password Login
  if (apiPath === '/api/auth/login' && method === 'POST') {
    const body = parseJsonBody();
    const identifier = String(body?.identifier || body?.email || body?.mobile || '').trim();
    const password = String(body?.password || '').trim();
    if (!identifier || !password) {
      return jsonResponse(400, {
        success: false,
        error: 'Please enter your Parmar Academy phone/email and password.'
      });
    }
    try {
      const formBody = new URLSearchParams({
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
        body: formBody,
        signal: AbortSignal.timeout(10000)
      });
      const json = await upstream.json().catch(() => ({}));
      const data = json?.data || {};
      const resolvedToken = String(data?.token || json?.token || '').trim();
      const resolvedUserId = String(data?.userid ?? data?.id ?? extractUserIdFromJwt(resolvedToken) ?? '').trim();

      if (upstream.ok && Number(json?.status) === 200 && resolvedToken) {
        const phone = String(data?.phone || (/^\d{10}$/.test(identifier) ? identifier : '')).trim();
        return jsonResponse(200, {
          success: true,
          token: resolvedToken,
          userId: resolvedUserId,
          user: {
            userid: resolvedUserId,
            phone: phone || identifier,
            email: String(data?.email || ''),
            name: String(data?.name || data?.username || identifier)
          }
        });
      }
      return jsonResponse(401, {
        success: false,
        error: json?.message || json?.msg || 'Invalid Parmar Academy login credentials.'
      });
    } catch (err) {
      return jsonResponse(502, {
        success: false,
        error: err?.message || 'Failed to sign in with Parmar Academy.'
      });
    }
  }

  // 2c. Auth: Session validation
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
    if (!userId) {
      return jsonResponse(200, { authenticated: true, valid: true, expired: false });
    }
    try {
      const upstream = await fetch(
        `${PARMAR_API_BASE}/get/mycoursev2?userid=${encodeURIComponent(userId)}`,
        {
          method: 'GET',
          headers: buildAppxAuthHeaders(reqToken, userId),
          signal: AbortSignal.timeout(8000)
        }
      );
      if (upstream.status === 401) {
        return jsonResponse(401, {
          authenticated: false,
          valid: false,
          expired: true,
          error: 'Session expired or invalid.'
        });
      }
      const payload = await upstream.json().catch(() => null);
      if (Number(payload?.status) === 401) {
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
        expired: false,
        userId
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

  // 3. Sync logged-in user's batches into persistent store
  if (apiPath === '/api/sync-batches' && method === 'POST') {
    if (!token || !userId) {
      return jsonResponse(401, {
        success: false,
        error: 'Authentication is required to sync enrolled batches.'
      });
    }
    try {
      const summary = await syncUserBatchesToStore(token, userId);
      const courses = await getAllMergedCourses(token, userId);
      return jsonResponse(200, {
        success: true,
        ...summary,
        courses
      });
    } catch (err) {
      return jsonResponse(500, {
        success: false,
        error: err?.message || 'Failed to sync batches.'
      });
    }
  }

  // 4. Courses list
  if (apiPath === '/api/courses' && method === 'GET') {
    try {
      const courses = await getAllMergedCourses(token, userId);
      return jsonResponse(200, {
        status: 'success',
        total: courses.length,
        syncedCount: Object.keys(syncedDb.batches).length,
        courses
      });
    } catch (err) {
      return jsonResponse(500, { error: err?.message || 'Failed to load Parmar Academy courses' });
    }
  }

  // 5. Course detail
  if (apiPath.startsWith('/api/course/') && method === 'GET') {
    const courseId = decodeURIComponent(apiPath.slice('/api/course/'.length)).split('/')[0];
    try {
      const result = await handleCourseDetail(courseId, token, userId);
      return jsonResponse(result.statusCode, result.data);
    } catch (err) {
      return jsonResponse(500, { error: err?.message || 'Failed to load course details' });
    }
  }

  // 6. Video resolver
  if (apiPath === '/api/video' && method === 'GET') {
    const assetId = String(queryParams.get('asset') || '').trim();
    const title = String(queryParams.get('title') || '').trim();
    const forceRefresh = queryParams.get('refresh') === '1' || queryParams.get('refresh') === 'true';
    if (!assetId) {
      return jsonResponse(400, { status: 'error', error: 'asset query param is required' });
    }
    const resolved = await resolveVideoStream(assetId, title, token, userId, forceRefresh);
    return jsonResponse(resolved.statusCode, resolved.payload);
  }

  // 7. Same-origin HLS / MP4 / PDF proxy
  if (apiPath === '/api/stream-proxy' && method === 'GET') {
    const target = validateSafeProxyUrl(queryParams.get('url'));
    if (!target) {
      return jsonResponse(400, { error: 'Invalid stream URL' });
    }

    const sk = String(queryParams.get('sk') || '').trim();
    const authCtx = sk ? streamProxyAuthMap.get(sk) : undefined;
    const cookieHeader = authCtx && authCtx.expiresAt > Date.now() ? authCtx.cookieHeader : undefined;

    try {
      const upstream = await fetchUpstreamMediaWithFallback(target, {
        method: 'GET',
        range: getHeader(event.headers, 'range'),
        userAgent: getHeader(event.headers, 'user-agent'),
        cookieHeader,
        timeoutMs: 15000
      });

      if (!upstream || (!upstream.ok && upstream.status !== 206)) {
        return {
          statusCode: upstream?.status || 502,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          body: 'Upstream media unavailable'
        };
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const isPlaylist =
        contentType.toLowerCase().includes('mpegurl') ||
        target.pathname.toLowerCase().endsWith('.m3u8');

      const outHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      };

      if (isPlaylist) {
        const text = await upstream.text();
        const baseHref = upstream.url || target.href;
        const skSuffix = sk ? `&sk=${encodeURIComponent(sk)}` : '';
        const rewriteUri = (rawUri) => {
          try {
            const abs = new URL(rawUri, baseHref).href;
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

        return {
          statusCode: 200,
          headers: {
            ...outHeaders,
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8'
          },
          body: rewritten
        };
      }

      outHeaders['Content-Type'] = contentType;
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (contentLength) outHeaders['Content-Length'] = contentLength;
      if (contentRange) outHeaders['Content-Range'] = contentRange;
      if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;

      const buf = Buffer.from(await upstream.arrayBuffer());
      return {
        statusCode: upstream.status,
        headers: outHeaders,
        body: buf.toString('base64'),
        isBase64Encoded: true
      };
    } catch (err) {
      return jsonResponse(502, { error: err?.message || 'Media proxy failed' });
    }
  }

  return jsonResponse(404, { error: `Unknown API route: ${apiPath}` });
}
