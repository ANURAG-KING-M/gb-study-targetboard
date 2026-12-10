import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  Clock,
  ArrowRight,
  ShieldCheck,
  X,
  Phone,
  KeyRound,
  CheckCircle2,
  RefreshCw,
  AlertCircle,
  Lock,
  Mail
} from 'lucide-react';
import { Course, CourseDetailResponse, LectureVideo, LecturePdf, TreeNode, ActiveVideoState } from './types';
import {
  AuthUser,
  AUTH_STORAGE_KEY,
  loadStoredAuthSession,
  saveStoredAuthSession,
  clearStoredAuthSession,
  isStoredSessionExpired
} from './utils/authSession';
import { isInspectionBlocked, onInspectionBlocked } from './utils/antiInspect';
import { Navbar } from './components/Navbar';
import { CourseCard } from './components/CourseCard';
import { CourseDetailView } from './components/CourseDetailView';
import { SavedBatchesView } from './components/SavedBatchesView';
import { TelegramModal, CommunityModalMode } from './components/TelegramModal';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import { PdfModal } from './components/PdfModal';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { MobileBottomNav } from './components/MobileBottomNav';
import { Footer } from './components/Footer';

const SYNCED_CATALOG_SNAPSHOT_KEY = 'l2r_synced_batches_snapshot';

function matchesCategory(course: Course, cat: string): boolean {
  if (cat === 'all') return true;
  if (cat === 'enrolled') return Boolean(course.enrolled || course.unlockedForAll);
  const text = `${course.name || ''} ${course.title || ''} ${course.group || ''}`.toLowerCase();
  if (cat === 'ssc') return text.includes('ssc') || text.includes('cgl') || text.includes('chsl') || text.includes('mts') || text.includes('cpo') || text.includes('steno');
  if (cat === 'railway') return text.includes('railway') || text.includes('ntpc') || text.includes('rrb') || text.includes('group d') || text.includes('alp');
  if (cat === 'state') return text.includes('state') || text.includes('police') || text.includes('up') || text.includes('bihar') || text.includes('delhi');
  if (cat === 'combo') return text.includes('combo') || text.includes('+');
  return true;
}

function buildAuthHeaders(token: string | null, userId?: string | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (userId) {
    headers['X-User-ID'] = userId;
  }
  return headers;
}

export default function App() {
  const [inspectionBlocked, setInspectionBlocked] = useState<boolean>(() => isInspectionBlocked());

  useEffect(() => {
    return onInspectionBlocked(() => {
      setInspectionBlocked(true);
    });
  }, []);

  // Courses catalog state
  const [courses, setCourses] = useState<Course[]>([]);
  const [loadingCourses, setLoadingCourses] = useState<boolean>(true);
  const [coursesError, setCoursesError] = useState<string>('');

  // Restore persisted Parmar Academy session synchronously on app load
  const [initialSession] = useState(() => loadStoredAuthSession());
  const [authToken, setAuthToken] = useState<string | null>(() => initialSession?.token ?? null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => Boolean(initialSession));
  const [showLoginModal, setShowLoginModal] = useState<boolean>(false);
  const [loginMethod, setLoginMethod] = useState<'otp' | 'password'>('otp');
  const [phone, setPhone] = useState<string>(() => initialSession?.user.phone ?? '');
  const [identifier, setIdentifier] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [otp, setOtp] = useState<string>('');
  const [authStep, setAuthStep] = useState<'phone' | 'otp' | 'success'>(() =>
    initialSession ? 'success' : 'phone'
  );
  const [authLoading, setAuthLoading] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string>('');
  const [syncingBatches, setSyncingBatches] = useState<boolean>(false);
  const [syncStatusText, setSyncStatusText] = useState<string>('');
  const [timer, setTimer] = useState<number>(30);
  const [canResend, setCanResend] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => initialSession?.user ?? null);

  const syncEnrolledBatchesAfterLogin = useCallback(async (token: string, userId?: string) => {
    setSyncingBatches(true);
    setSyncStatusText('Syncing your Parmar Academy batches, folders, videos & PDFs...');
    try {
      const res = await fetch('/api/sync-batches', {
        method: 'POST',
        headers: buildAuthHeaders(token, userId)
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && Array.isArray(data.courses)) {
          setCourses(data.courses);
          try {
            localStorage.setItem(SYNCED_CATALOG_SNAPSHOT_KEY, JSON.stringify(data.courses));
          } catch {}
          const syncedCount = Number(data.syncedCount || 0);
          setSyncStatusText(
            syncedCount > 0
              ? `Synced ${syncedCount} enrolled batch(es) to permanent database.`
              : 'Catalog synced and ready for all users.'
          );
          return;
        }
      }
    } catch {
      // Fallback handled by loadCourses effect when authToken updates
    } finally {
      setSyncingBatches(false);
    }
  }, []);

  // Countdown timer for OTP
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (showLoginModal && loginMethod === 'otp' && authStep === 'otp' && timer > 0) {
      interval = setInterval(() => {
        setTimer((prev) => prev - 1);
      }, 1000);
    } else if (timer === 0) {
      setCanResend(true);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [showLoginModal, loginMethod, authStep, timer]);

  // Handle Send OTP against Parmar Academy API proxy
  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const rawDigits = phone.replace(/\D/g, '');
    const cleanPhone = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    if (cleanPhone.length !== 10) {
      setAuthError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile: cleanPhone })
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setAuthError('OTP service is temporarily unavailable on this server. Please retry in a moment.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setAuthError(data.message || data.error || 'Could not send OTP. Please check your mobile number.');
        return;
      }
      setPhone(cleanPhone);
      setAuthStep('otp');
      setOtp('');
      setTimer(30);
      setCanResend(false);
    } catch {
      setAuthError('Network error while sending OTP. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  // Handle Verify OTP against Parmar Academy API proxy
  const handleVerifyOtp = async (e?: React.FormEvent | React.MouseEvent) => {
    if (e) e.preventDefault();
    const rawDigits = phone.replace(/\D/g, '');
    const cleanPhone = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    const cleanOtp = otp.trim();
    if (cleanPhone.length !== 10 || cleanOtp.length < 4) {
      setAuthError('Please enter a valid OTP code.');
      return;
    }

    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile: cleanPhone, code: cleanOtp })
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setAuthError('OTP verification service is temporarily unavailable on this server.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setAuthError(data.message || data.error || 'Invalid OTP code. Please try again.');
        return;
      }

      const resolvedToken = data.token || data.data?.token;
      const resolvedUserId = String(data.userId || data.user?.userid || data.data?.userid || '').trim();
      const userObj = data.user || data.data;

      if (resolvedToken) {
        const user: AuthUser = {
          ...(resolvedUserId ? { userId: resolvedUserId } : {}),
          phone: userObj?.phone || cleanPhone,
          ...(userObj?.email ? { email: userObj.email } : {}),
          name: userObj?.name || `Student (${cleanPhone.slice(-4)})`
        };
        saveStoredAuthSession(resolvedToken, user);
        setAuthToken(resolvedToken);
        setIsAuthenticated(true);
        setCurrentUser(user);
        setPhone(user.phone);
        setAuthStep('success');
        await syncEnrolledBatchesAfterLogin(resolvedToken, resolvedUserId);
        setShowLoginModal(false);
      } else {
        setAuthError(data.message || data.error || 'Unexpected response from Parmar Academy authentication server.');
      }
    } catch {
      setAuthError('Network error while verifying OTP. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  // Handle Password Login against Parmar Academy API proxy
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanIdentifier = identifier.trim();
    const cleanPassword = password.trim();
    if (!cleanIdentifier || !cleanPassword) {
      setAuthError('Please enter your Parmar Academy phone/email and password.');
      return;
    }

    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: cleanIdentifier, password: cleanPassword })
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setAuthError('Login service is temporarily unavailable. Please retry in a moment.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setAuthError(data.message || data.error || 'Invalid login credentials. Please try again.');
        return;
      }

      const resolvedToken = data.token || data.data?.token;
      const resolvedUserId = String(data.userId || data.user?.userid || '').trim();
      const userObj = data.user || data.data;

      if (resolvedToken) {
        const user: AuthUser = {
          ...(resolvedUserId ? { userId: resolvedUserId } : {}),
          phone: String(userObj?.phone || ''),
          ...(userObj?.email ? { email: String(userObj.email) } : {}),
          name: String(userObj?.name || cleanIdentifier)
        };
        saveStoredAuthSession(resolvedToken, user);
        setAuthToken(resolvedToken);
        setIsAuthenticated(true);
        setCurrentUser(user);
        setPhone(user.phone);
        setPassword('');
        setAuthStep('success');
        await syncEnrolledBatchesAfterLogin(resolvedToken, resolvedUserId);
        setShowLoginModal(false);
      } else {
        setAuthError(data.message || data.error || 'Unexpected response from Parmar Academy authentication server.');
      }
    } catch {
      setAuthError('Network error while signing in. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  const clearAuthSessionState = useCallback(() => {
    clearStoredAuthSession();
    setAuthToken(null);
    setIsAuthenticated(false);
    setCurrentUser(null);
    setPhone('');
    setOtp('');
    setPassword('');
    setAuthStep('phone');
    setAuthError('');
    setSyncStatusText('');
  }, []);

  const handleLogout = useCallback(() => {
    clearAuthSessionState();
    setShowLoginModal(true);
  }, [clearAuthSessionState]);

  const openLoginModal = useCallback(() => {
    setAuthError('');
    if (authToken && isAuthenticated && currentUser) {
      setAuthStep('success');
    } else if (authStep !== 'otp') {
      setAuthStep('phone');
    }
    setShowLoginModal(true);
  }, [authToken, isAuthenticated, currentUser, authStep]);

  // Validate restored token against backend on startup & sync login/logout across tabs
  useEffect(() => {
    let cancelled = false;
    const stored = loadStoredAuthSession();
    if (stored?.token) {
      fetch('/api/auth/session', {
        method: 'GET',
        headers: buildAuthHeaders(stored.token, stored.user.userId)
      })
        .then(async (res) => {
          if (cancelled) return;
          if (res.status === 401) {
            const payload = await res.json().catch(() => ({}));
            if (payload?.valid === false) {
              clearAuthSessionState();
            }
          }
        })
        .catch(() => {
          // Keep locally restored non-expired session if network is temporarily offline
        });
    }

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key !== AUTH_STORAGE_KEY) return;
      const latest = loadStoredAuthSession();
      if (latest && !isStoredSessionExpired(latest)) {
        setAuthToken(latest.token);
        setIsAuthenticated(true);
        setCurrentUser(latest.user);
        setPhone(latest.user.phone);
        setAuthStep('success');
      } else {
        setAuthToken(null);
        setIsAuthenticated(false);
        setCurrentUser(null);
        setPhone('');
        setOtp('');
        setPassword('');
        setAuthStep('phone');
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [clearAuthSessionState]);

  // Active view: 'home' | 'course' | 'saved'
  const [view, setView] = useState<'home' | 'course' | 'saved'>(() => {
    if (typeof window !== 'undefined') {
      if (window.location.hash === '#saved') return 'saved';
    }
    return 'home';
  });
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);

  // Course detail & folder tree data
  const [courseDetail, setCourseDetail] = useState<CourseDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string>('');

  // Saved / Bookmarked courses in localStorage
  const [savedCourses, setSavedCourses] = useState<Course[]>(() => {
    try {
      const stored = localStorage.getItem('l2r_study_saved_parmar');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Last visited course for "Continue Studying"
  const [lastCourse, setLastCourse] = useState<Course | null>(() => {
    try {
      const stored = localStorage.getItem('l2r_study_last_course_parmar');
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  // Selected Category filter
  const [category, setCategory] = useState<string>('all');
  const [homeSearchQuery, setHomeSearchQuery] = useState<string>('');

  // Modals: always show Telegram & WhatsApp join popup first on startup
  const [showTelegramModal, setShowTelegramModal] = useState<boolean>(true);
  const [communityModalMode, setCommunityModalMode] = useState<CommunityModalMode>('community');
  const [showSearchModal, setShowSearchModal] = useState<boolean>(false);

  // Sequential startup flow: closing community popup checks auth and opens Parmar Academy login gate if unauthenticated
  const handleCloseCommunityPopup = useCallback(() => {
    setShowTelegramModal(false);
    if (!authToken || !isAuthenticated) {
      setAuthError('');
      setAuthStep((prev) => (prev === 'otp' ? 'otp' : 'phone'));
      setShowLoginModal(true);
    }
  }, [authToken, isAuthenticated]);

  const openTelegramPopup = () => {
    setCommunityModalMode('telegram');
    setShowTelegramModal(true);
  };

  const openWhatsAppPopup = () => {
    setCommunityModalMode('whatsapp');
    setShowTelegramModal(true);
  };

  // Video Player state
  const [activeVideo, setActiveVideo] = useState<ActiveVideoState | null>(null);
  const [showVideoModal, setShowVideoModal] = useState<boolean>(false);
  const [lastPlayedArgs, setLastPlayedArgs] = useState<{
    video: LectureVideo;
    chapterTitle: string;
    index: number;
    courseOverride?: Course;
  } | null>(null);

  // PDF Notes Viewer state
  const [activePdf, setActivePdf] = useState<{
    title: string;
    link?: string;
    courseTitle?: string;
    chapterTitle?: string;
    index?: number;
  } | null>(null);

  // 1. Fetch ALL Parmar Academy batches (public catalog + permanently synced + user enrolled)
  const loadCourses = useCallback(async () => {
    try {
      setLoadingCourses(true);
      setCoursesError('');

      const headers = buildAuthHeaders(authToken, currentUser?.userId);
      const res = await fetch('/api/courses', { headers });
      if (!res.ok) {
        try {
          const snapshot = localStorage.getItem(SYNCED_CATALOG_SNAPSHOT_KEY);
          if (snapshot) {
            const parsed = JSON.parse(snapshot);
            if (Array.isArray(parsed) && parsed.length > 0) {
              setCourses(parsed);
              return;
            }
          }
        } catch {}
        setCoursesError('Unable to load Parmar Academy batches right now. Please try again.');
        setCourses([]);
        return;
      }

      const json = await res.json();
      const data: Course[] = Array.isArray(json?.courses) ? json.courses : [];
      if (data.length === 0) {
        setCoursesError('No batches returned from Parmar Academy right now. Please retry.');
      } else {
        try {
          localStorage.setItem(SYNCED_CATALOG_SNAPSHOT_KEY, JSON.stringify(data));
        } catch {}
      }
      setCourses(data);
    } catch {
      try {
        const snapshot = localStorage.getItem(SYNCED_CATALOG_SNAPSHOT_KEY);
        if (snapshot) {
          const parsed = JSON.parse(snapshot);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setCourses(parsed);
            return;
          }
        }
      } catch {}
      setCoursesError('Unable to load Parmar Academy batches right now. Please try again.');
    } finally {
      setLoadingCourses(false);
    }
  }, [authToken, currentUser?.userId]);

  useEffect(() => {
    loadCourses();
  }, [loadCourses]);

  // Keyboard shortcut Ctrl+K to open search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowSearchModal(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Save courses to localStorage
  const handleToggleSave = (course: Course) => {
    setSavedCourses(prev => {
      const exists = prev.some(c => c.id === course.id);
      const updated = exists
        ? prev.filter(c => c.id !== course.id)
        : [...prev, course];
      try {
        localStorage.setItem('l2r_study_saved_parmar', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const handleClearSaved = () => {
    setSavedCourses([]);
    try {
      localStorage.removeItem('l2r_study_saved_parmar');
    } catch {}
  };

  // Open a course (with optional history push for clean back-button navigation)
  const handleOpenCourse = useCallback(async (course: Course, options?: { pushHistory?: boolean }) => {
    const shouldPushHistory = options?.pushHistory !== false;
    if (shouldPushHistory && typeof window !== 'undefined') {
      const targetHash = `#course=${encodeURIComponent(course.id)}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState({ view: 'course', courseId: course.id }, '', targetHash);
      }
    }

    setSelectedCourse(course);
    setView('course');
    setActiveVideo(null);
    setShowVideoModal(false);
    setDetailError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Store in continue learning
    setLastCourse(course);
    try {
      localStorage.setItem('l2r_study_last_course_parmar', JSON.stringify(course));
    } catch {}

    // Fetch live Parmar Academy course details & lectures
    try {
      setLoadingDetail(true);
      const headers = buildAuthHeaders(authToken, currentUser?.userId);
      const res = await fetch(`/api/course/${encodeURIComponent(course.id)}`, { headers });

      if (!res.ok) {
        setCourseDetail(null);
        setDetailError('Unable to load batch curriculum right now. Please check your connection and retry.');
        return;
      }

      const detail: CourseDetailResponse = await res.json();
      setCourseDetail(detail);
      if (detail?.course) {
        const mergedSelected: Course = {
          ...course,
          ...detail.course,
          thumbnail: detail.course.thumbnail || course.thumbnail
        };
        setSelectedCourse(mergedSelected);
        setCourses((prev) =>
          prev.map((c) => (c.id === course.id ? { ...c, ...mergedSelected } : c))
        );
      }
    } catch {
      setCourseDetail(null);
      setDetailError('Unable to load batch curriculum right now. Please retry.');
    } finally {
      setLoadingDetail(false);
    }
  }, [authToken, currentUser?.userId]);

  const navigateToHome = useCallback((pushHistory = true) => {
    if (pushHistory && typeof window !== 'undefined' && window.location.hash) {
      window.history.pushState(
        { view: 'home', courseId: null },
        '',
        `${window.location.pathname}${window.location.search}`
      );
    }
    setView('home');
    setShowVideoModal(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const navigateToSaved = useCallback((pushHistory = true) => {
    if (pushHistory && typeof window !== 'undefined' && window.location.hash !== '#saved') {
      window.history.pushState({ view: 'saved', courseId: null }, '', '#saved');
    }
    setView('saved');
    setShowVideoModal(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const coursesRef = useRef<Course[]>(courses);
  coursesRef.current = courses;
  const lastCourseRef = useRef<Course | null>(lastCourse);
  lastCourseRef.current = lastCourse;
  const initialHashRestoredRef = useRef<boolean>(false);

  // Restore #course=<id> view if user reloaded directly inside a batch
  useEffect(() => {
    if (initialHashRestoredRef.current) return;
    if (typeof window === 'undefined') return;
    const hash = window.location.hash;
    if (!hash.startsWith('#course=')) {
      initialHashRestoredRef.current = true;
      return;
    }
    const targetId = decodeURIComponent(hash.slice('#course='.length));
    const found =
      courses.find((c) => c.id === targetId) ||
      (lastCourse?.id === targetId ? lastCourse : null);
    if (found) {
      initialHashRestoredRef.current = true;
      handleOpenCourse(found, { pushHistory: false });
    }
  }, [courses, lastCourse, handleOpenCourse]);

  // Handle browser/mobile Back & Forward navigation without resetting auth state
  useEffect(() => {
    const handlePopState = () => {
      const hash = window.location.hash;
      if (hash.startsWith('#course=')) {
        const courseId = decodeURIComponent(hash.slice('#course='.length));
        const match =
          coursesRef.current.find((c) => c.id === courseId) ||
          (lastCourseRef.current?.id === courseId ? lastCourseRef.current : null);
        if (match) {
          handleOpenCourse(match, { pushHistory: false });
          return;
        }
      }
      if (hash === '#saved') {
        setView('saved');
        setShowVideoModal(false);
        return;
      }
      setView('home');
      setShowVideoModal(false);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [handleOpenCourse]);

  // Flat list of videos in current course for next/prev playlist navigation
  const allCourseVideos = React.useMemo(() => {
    if (!courseDetail || !courseDetail.tree) return [];
    const list: Array<{ video: LectureVideo; chapterTitle: string; index: number }> = [];
    let count = 0;
    function traverse(nodes: TreeNode[], parentName = '') {
      for (const node of nodes) {
        const chapter = parentName ? `${parentName} > ${node.name}` : node.name;
        if (node.videos && node.videos.length > 0) {
          for (const v of node.videos) {
            count++;
            list.push({ video: v, chapterTitle: chapter, index: count });
          }
        }
        if (node.children && node.children.length > 0) {
          traverse(node.children, chapter);
        }
      }
    }
    traverse(courseDetail.tree);
    return list;
  }, [courseDetail]);

  const currentVideoIndex = activeVideo
    ? allCourseVideos.findIndex(item => item.video.asset === activeVideo.assetId)
    : -1;

  const hasPrev = currentVideoIndex > 0;
  const hasNext = currentVideoIndex >= 0 && currentVideoIndex < allCourseVideos.length - 1;

  // Play video lecture strictly inside the app
  const handlePlayVideo = async (
    video: LectureVideo,
    chapterTitle: string,
    index: number,
    courseOverride?: Course,
    forceRefresh = false
  ) => {
    const activeCourse = courseOverride || selectedCourse;
    const courseTitle = activeCourse ? `${activeCourse.name} • ${chapterTitle}` : chapterTitle;
    setLastPlayedArgs({ video, chapterTitle, index, courseOverride });

    if (!video.asset) {
      setActiveVideo({
        assetId: `missing_${index}`,
        title: video.title,
        courseTitle,
        index,
        loading: false,
        embedUrl: '',
        videoUrl: '',
        error: 'No stream asset ID is available for this lecture.'
      });
      return;
    }

    setActiveVideo({
      assetId: video.asset,
      title: video.title,
      courseTitle,
      index,
      loading: true,
      videoUrl: '',
      embedUrl: '',
      error: undefined,
      requiresAuth: false
    });

    try {
      const headers = buildAuthHeaders(authToken, currentUser?.userId);
      const refreshQuery = forceRefresh ? '&refresh=1' : '';
      const res = await fetch(
        `/api/video?asset=${encodeURIComponent(video.asset)}&title=${encodeURIComponent(video.title)}${refreshQuery}`,
        { headers }
      );
      const data = await res.json().catch(() => ({}));
      const resolvedUrl = data?.embed_url || data?.video_url || '';

      if (res.ok && resolvedUrl) {
        setActiveVideo({
          assetId: video.asset,
          title: video.title,
          courseTitle,
          index,
          loading: false,
          videoUrl: resolvedUrl,
          embedUrl: resolvedUrl,
          fallbackUrls: Array.isArray(data.fallback_urls) ? data.fallback_urls : undefined,
          streamType: data.stream_type,
          error: undefined,
          requiresAuth: false
        });
      } else {
        if (data?.tokenExpired && authToken) {
          clearAuthSessionState();
        }
        setActiveVideo({
          assetId: video.asset,
          title: video.title,
          courseTitle,
          index,
          loading: false,
          videoUrl: '',
          embedUrl: '',
          error:
            data?.error ||
            'Unable to resolve a playable stream for this lecture right now. Please try again.',
          requiresAuth: Boolean(data?.requiresAuth || res.status === 401)
        });
      }
    } catch {
      setActiveVideo({
        assetId: video.asset,
        title: video.title,
        courseTitle,
        index,
        loading: false,
        videoUrl: '',
        embedUrl: '',
        error: 'Network error while resolving lecture stream. Please check your connection and retry.',
        requiresAuth: false
      });
    }
  };

  const handleRetryVideo = () => {
    if (lastPlayedArgs) {
      handlePlayVideo(
        lastPlayedArgs.video,
        lastPlayedArgs.chapterTitle,
        lastPlayedArgs.index,
        lastPlayedArgs.courseOverride,
        true
      );
    }
  };

  // Refresh open course curriculum & retry locked video automatically after Parmar Academy login
  useEffect(() => {
    if (!authToken) return;
    if (view === 'course' && selectedCourse) {
      fetch(`/api/course/${encodeURIComponent(selectedCourse.id)}`, {
        headers: buildAuthHeaders(authToken, currentUser?.userId)
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((detail) => {
          if (detail) setCourseDetail(detail);
        })
        .catch(() => {});
    }
    if (activeVideo?.requiresAuth && lastPlayedArgs) {
      handlePlayVideo(
        lastPlayedArgs.video,
        lastPlayedArgs.chapterTitle,
        lastPlayedArgs.index,
        lastPlayedArgs.courseOverride,
        true
      );
    }
  }, [authToken, currentUser?.userId]);

  const handlePrevLecture = () => {
    if (hasPrev) {
      const prev = allCourseVideos[currentVideoIndex - 1];
      handlePlayVideo(prev.video, prev.chapterTitle, prev.index);
    }
  };

  const handleNextLecture = () => {
    if (hasNext) {
      const next = allCourseVideos[currentVideoIndex + 1];
      handlePlayVideo(next.video, next.chapterTitle, next.index);
    }
  };

  // View PDF Notes
  const handleViewPdf = (pdf: LecturePdf, chapterTitle: string, index: number) => {
    setActivePdf({
      title: pdf.title,
      link: pdf.link || pdf.url,
      courseTitle: selectedCourse?.name,
      chapterTitle,
      index
    });
  };

  // Filter courses by category & query
  const filteredCourses = courses.filter(c => {
    const matchCat = matchesCategory(c, category);
    let matchQuery = true;
    if (homeSearchQuery.trim()) {
      const q = homeSearchQuery.trim().toLowerCase();
      matchQuery =
        c.name.toLowerCase().includes(q) ||
        Boolean(c.title && c.title.toLowerCase().includes(q)) ||
        Boolean(c.group && c.group.toLowerCase().includes(q));
    }
    return Boolean(matchCat && matchQuery);
  });

  if (inspectionBlocked) {
    return <div className="min-h-screen bg-black" />;
  }

  const hasEnrolledOrUnlocked = courses.some((c) => Boolean(c.enrolled || c.unlockedForAll));
  const categoryTabs = [
    { id: 'all', label: 'All Batches' },
    ...(hasEnrolledOrUnlocked ? [{ id: 'enrolled', label: 'Unlocked & Enrolled' }] : []),
    { id: 'ssc', label: 'SSC' },
    { id: 'railway', label: 'Railway' },
    { id: 'state', label: 'State Exams' },
    { id: 'combo', label: 'Combo' }
  ];

  const isAuthGateBlocked = !isAuthenticated || !authToken;
  const shouldRenderAuthModal = showLoginModal || (isAuthGateBlocked && !showTelegramModal);

  return (
    <div className="min-h-screen bg-black text-zinc-100 flex flex-col selection:bg-amber-400 selection:text-black">
      {/* Telegram & WhatsApp Community Popup (Shown first on app open) */}
      <TelegramModal
        isOpen={showTelegramModal}
        onClose={handleCloseCommunityPopup}
        telegramUrl="https://t.me/+Jlp6eWIQqDU4NzM1"
        whatsappUrl="https://whatsapp.com/channel/0029VbCOwsiGpLHMwYEiHK3w"
        mode={communityModalMode}
        totalBatches={courses.length || undefined}
      />

      {/* Parmar Academy Login Screen / Account Modal */}
      {shouldRenderAuthModal && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center p-3 sm:p-4 bg-black/95 backdrop-blur-md animate-in fade-in duration-200"
          onClick={() => {
            if (!isAuthGateBlocked && !syncingBatches) setShowLoginModal(false);
          }}
        >
          <div
            className="relative w-full max-w-md bg-[#09090b] rounded-3xl border border-white/15 shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="relative px-6 pt-6 pb-4 bg-[#0d0d10] border-b border-white/10">
              {!isAuthGateBlocked && !syncingBatches && (
                <button
                  onClick={() => setShowLoginModal(false)}
                  className="absolute top-5 right-5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-white/10 transition cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              )}

              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-[#221a09] border border-[#4a3810] flex items-center justify-center text-amber-400">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#e6d59f]">
                    L2R STUDY · PARMAR ACADEMY
                  </span>
                  <h3 className="text-lg font-bold text-white font-heading">
                    {syncingBatches
                      ? 'Syncing Batches...'
                      : currentUser && isAuthenticated && authToken
                        ? 'Student Profile'
                        : authStep === 'otp' && loginMethod === 'otp'
                          ? 'Verify OTP'
                          : 'Parmar Academy Login'}
                  </h3>
                </div>
              </div>
            </div>

            {/* Modal Content */}
            <div className="p-6 space-y-5">
              {syncingBatches ? (
                <div className="text-center space-y-4 py-6">
                  <div className="w-12 h-12 mx-auto border-2 border-amber-400/30 border-t-amber-400 rounded-full animate-spin" />
                  <div>
                    <h4 className="text-base font-semibold text-white">Extracting &amp; Saving Batches</h4>
                    <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                      {syncStatusText || 'Fetching enrolled folders, video streams, and PDF notes into permanent storage...'}
                    </p>
                  </div>
                </div>
              ) : currentUser && isAuthenticated && authToken ? (
                <div className="text-center space-y-4 py-2">
                  <div className="w-14 h-14 mx-auto rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                  <div>
                    <h4 className="text-base font-semibold text-white">Logged in Successfully</h4>
                    <p className="text-xs text-zinc-300 mt-1">
                      Account: <span className="font-mono text-white font-semibold">{currentUser.name}</span>
                    </p>
                    {currentUser.phone && (
                      <p className="text-xs text-zinc-400 mt-0.5 font-mono">
                        +91 {currentUser.phone}
                      </p>
                    )}
                    <p className="text-[11px] text-zinc-400 mt-1.5">
                      {syncStatusText || 'Synced with Parmar Academy API and saved permanently for all portal users.'}
                    </p>
                  </div>
                  <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      onClick={() => setShowLoginModal(false)}
                      className="btn-white-primary py-2.5 px-5 rounded-xl font-semibold text-xs sm:text-sm cursor-pointer"
                    >
                      Continue Learning
                    </button>
                    <button
                      onClick={() => {
                        if (authToken) {
                          syncEnrolledBatchesAfterLogin(authToken, currentUser.userId);
                        }
                      }}
                      className="py-2.5 px-4 rounded-xl font-medium text-xs text-amber-300 hover:text-amber-200 bg-[#221a09] border border-[#4a3810] flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Re-Sync Batches</span>
                    </button>
                    <button
                      onClick={handleLogout}
                      className="py-2.5 px-4 rounded-xl font-medium text-xs text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-white/10 transition cursor-pointer"
                    >
                      Logout
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Method Toggle: OTP | Password */}
                  <div className="bg-[#0d0d10] border border-white/10 rounded-xl p-1 grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('otp');
                        setAuthError('');
                      }}
                      className={`min-h-[36px] rounded-lg text-xs font-semibold transition cursor-pointer ${
                        loginMethod === 'otp'
                          ? 'bg-white text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Mobile OTP
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('password');
                        setAuthError('');
                      }}
                      className={`min-h-[36px] rounded-lg text-xs font-semibold transition cursor-pointer ${
                        loginMethod === 'password'
                          ? 'bg-white text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Password Login
                    </button>
                  </div>

                  {loginMethod === 'password' ? (
                    <form onSubmit={handlePasswordLogin} className="space-y-4">
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Sign in with your Parmar Academy registered phone or email &amp; password to sync enrolled batches.
                      </p>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          Mobile Number or Email
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={identifier}
                            onChange={(e) => {
                              setIdentifier(e.target.value);
                              if (authError) setAuthError('');
                            }}
                            placeholder="Phone number or email"
                            className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm focus:outline-none focus:border-white/40"
                            autoFocus
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          Password
                        </label>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="password"
                            value={password}
                            onChange={(e) => {
                              setPassword(e.target.value);
                              if (authError) setAuthError('');
                            }}
                            placeholder="Enter password"
                            className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm focus:outline-none focus:border-white/40"
                          />
                        </div>
                      </div>

                      {authError && (
                        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-300 text-xs">
                          {authError}
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={authLoading || !identifier.trim() || !password.trim()}
                        className="w-full btn-white-primary py-3 px-5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {authLoading ? (
                          <div className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Sign In</span>
                          </>
                        )}
                      </button>
                    </form>
                  ) : authStep === 'phone' ? (
                    <form onSubmit={handleSendOtp} className="space-y-4">
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Sign in with your Parmar Academy mobile number to sync enrolled batches and unlock restricted lecture streams.
                      </p>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          Mobile Number
                        </label>
                        <div className="relative">
                          <div className="absolute left-3.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5 text-zinc-400 font-medium text-xs">
                            <Phone className="w-4 h-4" />
                            <span>+91</span>
                          </div>
                          <input
                            type="tel"
                            maxLength={14}
                            value={phone}
                            onChange={(e) => {
                              const digits = e.target.value.replace(/\D/g, '');
                              const normalized = digits.length > 10 ? digits.slice(-10) : digits;
                              setPhone(normalized);
                              if (authError) setAuthError('');
                            }}
                            placeholder="Enter 10-digit number"
                            className="w-full pl-16 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm font-medium focus:outline-none focus:border-white/40 tracking-wider"
                            autoFocus
                          />
                        </div>
                      </div>

                      {authError && (
                        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-300 text-xs space-y-2">
                          <p>{authError}</p>
                          {/already sent/i.test(authError) && (
                            <button
                              type="button"
                              onClick={() => {
                                setAuthError('');
                                setAuthStep('otp');
                              }}
                              className="text-amber-400 hover:text-amber-300 font-semibold underline cursor-pointer"
                            >
                              I already received the OTP → Enter code
                            </button>
                          )}
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={authLoading || phone.replace(/\D/g, '').length < 10}
                        className="w-full btn-white-primary py-3 px-5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {authLoading ? (
                          <div className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                        ) : (
                          <>
                            <span>Send OTP</span>
                            <ArrowRight className="w-4 h-4" />
                          </>
                        )}
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleVerifyOtp} className="space-y-4">
                      <div className="flex items-center justify-between text-xs text-zinc-400">
                        <span>OTP sent to <b className="text-white font-mono">+91 {phone}</b></span>
                        <button
                          type="button"
                          onClick={() => {
                            setAuthStep('phone');
                            setAuthError('');
                          }}
                          className="text-amber-400 hover:text-amber-300 font-semibold underline cursor-pointer"
                        >
                          Edit
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          Verification Code (OTP)
                        </label>
                        <div className="relative">
                          <KeyRound className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            maxLength={6}
                            value={otp}
                            onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                            placeholder="Enter OTP"
                            className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm font-mono tracking-widest text-center focus:outline-none focus:border-white/40"
                            autoFocus
                          />
                        </div>
                      </div>

                      {authError && (
                        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-300 text-xs">
                          {authError}
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={authLoading || otp.length < 4}
                        className="w-full btn-white-primary py-3 px-5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {authLoading ? (
                          <div className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Verify &amp; Login</span>
                          </>
                        )}
                      </button>

                      <div className="flex items-center justify-between text-xs text-zinc-400 pt-1">
                        <span>Didn't receive code?</span>
                        {canResend ? (
                          <button
                            type="button"
                            onClick={() => handleSendOtp()}
                            className="text-white hover:text-amber-400 font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Resend OTP</span>
                          </button>
                        ) : (
                          <span className="text-zinc-500 font-mono">
                            Resend in {timer}s
                          </span>
                        )}
                      </div>
                    </form>
                  )}
                  {isAuthGateBlocked && (
                    <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                      <span>Need updates?</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={openTelegramPopup}
                          className="text-sky-400 hover:text-sky-300 font-semibold cursor-pointer"
                        >
                          Telegram
                        </button>
                        <span className="text-zinc-600">·</span>
                        <button
                          type="button"
                          onClick={openWhatsAppPopup}
                          className="text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
                        >
                          WhatsApp
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Block main dashboard, search, video/pdf modals & navigation until login is complete */}
      {!isAuthGateBlocked && (
        <>
          {/* Video Streaming Modal (In-App Theater Mode) */}
          <VideoPlayerModal
            isOpen={Boolean(activeVideo && showVideoModal)}
            onClose={() => setShowVideoModal(false)}
            assetId={activeVideo?.assetId || ''}
            videoTitle={activeVideo?.title || ''}
            embedUrl={activeVideo?.embedUrl}
            videoUrl={activeVideo?.videoUrl}
            fallbackUrls={activeVideo?.fallbackUrls}
            streamType={activeVideo?.streamType}
            loading={activeVideo?.loading}
            error={activeVideo?.error}
            requiresAuth={activeVideo?.requiresAuth}
            courseTitle={activeVideo?.courseTitle}
            lectureNumber={activeVideo?.index}
            onNextLecture={handleNextLecture}
            onPrevLecture={handlePrevLecture}
            onRetry={handleRetryVideo}
            onOpenLogin={() => {
              setShowVideoModal(false);
              openLoginModal();
            }}
            hasNext={hasNext}
            hasPrev={hasPrev}
          />

          {/* PDF Notes Modal */}
          <PdfModal
            isOpen={Boolean(activePdf)}
            onClose={() => setActivePdf(null)}
            title={activePdf?.title || ''}
            link={activePdf?.link}
            courseTitle={activePdf?.courseTitle}
            chapterTitle={activePdf?.chapterTitle}
            pdfIndex={activePdf?.index}
          />

          {/* Global Search Modal (Ctrl+K or Header search) */}
          <GlobalSearchModal
            isOpen={showSearchModal}
            onClose={() => setShowSearchModal(false)}
            courses={courses}
            onSelectCourse={handleOpenCourse}
          />

          {/* Top Navigation */}
          {view !== 'course' && (
            <Navbar
              onSearchClick={() => setShowSearchModal(true)}
              onHomeClick={() => navigateToHome()}
              onSavedClick={() => navigateToSaved()}
              onTelegramClick={openTelegramPopup}
              onWhatsAppClick={openWhatsAppPopup}
              onLoginClick={openLoginModal}
              currentUser={currentUser}
              savedCount={savedCourses.length}
              currentView={view}
              courseName={selectedCourse?.name}
              totalBatches={courses.length || undefined}
            />
          )}

          {/* Main Content Area */}
          <main className="flex-1">
        {/* VIEW 1: HOME CATALOG */}
        {view === 'home' && (
          <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-4 pb-8 space-y-5">
            {/* Full-width Search Input */}
            <div className="relative">
              <Search className="w-4 h-4 text-zinc-400 absolute left-4 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={homeSearchQuery}
                onChange={(e) => setHomeSearchQuery(e.target.value)}
                placeholder="Search Parmar Academy batches..."
                className="w-full h-12 pl-11 pr-10 rounded-xl bg-[#0e0e11] border border-white/10 text-zinc-100 placeholder-zinc-500 text-sm focus:outline-none focus:border-white/25"
              />
              {homeSearchQuery && (
                <button
                  onClick={() => setHomeSearchQuery('')}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white text-xs cursor-pointer"
                  aria-label="Clear search"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Category Filter Tabs */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
              {categoryTabs.map(tab => {
                const count = courses.filter(c => matchesCategory(c, tab.id)).length;
                const active = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setCategory(tab.id)}
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs sm:text-sm whitespace-nowrap transition cursor-pointer ${
                      active
                        ? 'bg-white text-black font-semibold'
                        : 'bg-[#0d0d10] hover:bg-zinc-900 text-zinc-400 hover:text-white border border-white/10 font-medium'
                    }`}
                  >
                    {tab.label} <span className="opacity-65 text-[11px]">({count})</span>
                  </button>
                );
              })}
            </div>

            {/* Compact Continue Learning Strip */}
            {lastCourse && (
              <div className="p-3.5 sm:p-4 rounded-2xl oled-card flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-[#221a09] border border-[#4a3810] text-amber-400 flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-400">
                      Continue Studying
                    </p>
                    <h4 className="text-sm font-semibold text-white font-heading truncate">
                      {lastCourse.name}
                    </h4>
                  </div>
                </div>
                <button
                  onClick={() => handleOpenCourse(lastCourse)}
                  className="btn-white-primary py-2 px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <span>Resume</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {coursesError && (
              <div className="p-4 rounded-2xl bg-rose-950/30 border border-rose-500/30 flex items-center justify-between gap-3 text-xs sm:text-sm text-rose-200">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{coursesError}</span>
                </div>
                <button
                  onClick={loadCourses}
                  className="px-3 py-1.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {/* Courses Grid */}
            {loadingCourses ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                {[...Array(6)].map((_, i) => (
                  <div key={i} className="rounded-2xl h-80 animate-pulse bg-[#09090b] border border-white/10" />
                ))}
              </div>
            ) : filteredCourses.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                {filteredCourses.map((course, idx) => (
                  <CourseCard
                    key={course.id}
                    course={course}
                    onSelect={handleOpenCourse}
                    isSaved={savedCourses.some(sc => sc.id === course.id)}
                    onToggleSave={handleToggleSave}
                    accentIndex={idx}
                  />
                ))}
              </div>
            ) : (
              <div className="p-10 text-center rounded-2xl oled-card max-w-md mx-auto space-y-3">
                <Search className="w-9 h-9 text-zinc-500 mx-auto" />
                <h4 className="font-semibold text-white text-base">No batches found</h4>
                <p className="text-xs text-zinc-400">
                  Try searching for another keyword like &quot;SSC&quot;, &quot;GK&quot;, &quot;Maths&quot;, or &quot;Railway&quot;.
                </p>
                <button
                  onClick={() => {
                    setCategory('all');
                    setHomeSearchQuery('');
                  }}
                  className="btn-white-primary py-2 px-4 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Reset Filters
                </button>
              </div>
            )}
          </div>
        )}

        {/* VIEW 2: COURSE DETAIL VIEW */}
        {view === 'course' && selectedCourse && (
          <CourseDetailView
            course={selectedCourse}
            detailData={courseDetail}
            loading={loadingDetail}
            detailError={detailError}
            onRetryDetail={() => handleOpenCourse(selectedCourse)}
            onBack={() => navigateToHome()}
            isSaved={savedCourses.some(sc => sc.id === selectedCourse.id)}
            onToggleSave={handleToggleSave}
            onPlayVideo={handlePlayVideo}
            onViewPdf={handleViewPdf}
            onJoinTelegram={openTelegramPopup}
            onJoinWhatsApp={openWhatsAppPopup}
            activeVideo={activeVideo}
            onCloseActiveVideo={() => setActiveVideo(null)}
            onExpandVideoModal={() => setShowVideoModal(true)}
            onNextLecture={handleNextLecture}
            onPrevLecture={handlePrevLecture}
            onRetryVideo={handleRetryVideo}
            onOpenLogin={openLoginModal}
            hasNext={hasNext}
            hasPrev={hasPrev}
          />
        )}

        {/* VIEW 3: SAVED BATCHES VIEW */}
        {view === 'saved' && (
          <SavedBatchesView
            savedCourses={savedCourses}
            onSelectCourse={handleOpenCourse}
            onToggleSave={handleToggleSave}
            onBack={() => navigateToHome()}
            onClearAll={handleClearSaved}
          />
        )}
          </main>

          {/* Footer (shown on Home & Saved) */}
          {view !== 'course' && (
            <Footer
              onTelegramClick={openTelegramPopup}
              onWhatsAppClick={openWhatsAppPopup}
              onHomeClick={() => navigateToHome()}
              onSavedClick={() => navigateToSaved()}
            />
          )}

          {/* Mobile Fixed Bottom Navigation */}
          <MobileBottomNav
            currentView={view}
            onHomeClick={() => navigateToHome()}
            onSearchClick={() => setShowSearchModal(true)}
            onSavedClick={() => navigateToSaved()}
            onTelegramClick={openTelegramPopup}
            onWhatsAppClick={openWhatsAppPopup}
            savedCount={savedCourses.length}
          />
        </>
      )}
    </div>
  );
}
