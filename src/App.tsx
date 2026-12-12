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
  Mail,
  User
} from 'lucide-react';
import { Course, CourseDetailResponse, LectureVideo, LecturePdf, TreeNode, ActiveVideoState } from './types';
import {
  AuthUser,
  loadStoredAuthSession,
  saveStoredAuthSession,
  clearStoredAuthSession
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
import { LiveClassesView, DailyUpdatesView } from './components/LiveUpdatesView';

const SYNCED_CATALOG_SNAPSHOT_KEY = 'l2r_synced_batches_snapshot';
const DEVICE_ID_STORAGE_KEY = 'l2r_parmar_device_id';

function getBrowserDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const arr = new Uint8Array(8);
    window.crypto.getRandomValues(arr);
    const created = `l2r_${Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return 'l2r_web_device_01';
  }
}

function matchesCategory(course: Course, cat: string): boolean {
  if (cat === 'all') return true;
  if (cat === 'enrolled') return Boolean(course.enrolled || course.unlockedForAll);
  if (cat === 'free') return course.price === 0 || course.isPaid === false;
  const text = `${course.name || ''} ${course.title || ''} ${course.group || ''}`.toLowerCase();
  if (cat === 'ssc') return text.includes('ssc') || text.includes('cgl') || text.includes('chsl') || text.includes('mts') || text.includes('cpo') || text.includes('steno');
  if (cat === 'railway') return text.includes('railway') || text.includes('ntpc') || text.includes('rrb') || text.includes('group d') || text.includes('alp');
  if (cat === 'state') return text.includes('state') || text.includes('police') || text.includes('up') || text.includes('bihar') || text.includes('delhi');
  if (cat === 'combo') return text.includes('combo') || text.includes('+');
  return true;
}

function buildAuthHeaders(token: string | null, userId?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest'
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (userId) {
    headers['X-User-ID'] = userId;
  }
  return headers;
}

function updateTreeNodeById(nodes: TreeNode[], targetId: string, updated: TreeNode): TreeNode[] {
  return (nodes || []).map((node) => {
    if (node.id === targetId) {
      return {
        ...node,
        ...updated,
        children: updated.children ?? node.children ?? [],
        videos: updated.videos ?? node.videos ?? [],
        pdfs: updated.pdfs ?? node.pdfs ?? [],
        tests: updated.tests ?? node.tests ?? []
      };
    }
    if (node.children && node.children.length > 0) {
      return {
        ...node,
        children: updateTreeNodeById(node.children, targetId, updated)
      };
    }
    return node;
  });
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

  // Restore in-memory session synchronously if already present, and verify HttpOnly cookie on mount
  const [initialSession] = useState(() => loadStoredAuthSession());
  const [authChecking, setAuthChecking] = useState<boolean>(() => !initialSession);
  const [authToken, setAuthToken] = useState<string | null>(() => initialSession?.token ?? null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => Boolean(initialSession));
  const [showLoginModal, setShowLoginModal] = useState<boolean>(false);
  const [loginMethod, setLoginMethod] = useState<'account' | 'otp' | 'password' | 'pin'>('otp');
  const [accountId, setAccountId] = useState<string>('');
  const [phone, setPhone] = useState<string>(() => initialSession?.user.phone ?? '');
  const [identifier, setIdentifier] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [pinUsername, setPinUsername] = useState<string>('');
  const [pinCode, setPinCode] = useState<string>('');
  const [setupPinUsername, setSetupPinUsername] = useState<string>(() => initialSession?.user.username ?? '');
  const [setupPinCode, setSetupPinCode] = useState<string>('');
  const [pinSetupLoading, setPinSetupLoading] = useState<boolean>(false);
  const [pinSetupError, setPinSetupError] = useState<string>('');
  const [pinSetupSuccess, setPinSetupSuccess] = useState<string>('');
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

  const syncPollSeqRef = useRef<number>(0);
  const activeViewRef = useRef<'home' | 'course' | 'saved' | 'live' | 'updates'>('home');
  const selectedCourseRef = useRef<Course | null>(null);
  const setCourseDetailRef = useRef<React.Dispatch<React.SetStateAction<CourseDetailResponse | null>>>(() => {});

  const refreshOpenCourseDuringSync = useCallback(
    async (token: string, userId?: string, syncedIds?: string[], force = false) => {
      const openCourse = selectedCourseRef.current;
      if (activeViewRef.current !== 'course' || !openCourse?.id) return;
      if (!force && syncedIds && !syncedIds.includes(openCourse.id)) return;
      try {
        const res = await fetch(`/api/course/${encodeURIComponent(openCourse.id)}`, {
          credentials: 'include',
          headers: buildAuthHeaders(token, userId)
        });
        if (!res.ok) return;
        const detail: CourseDetailResponse = await res.json();
        if (selectedCourseRef.current?.id === openCourse.id && detail) {
          setCourseDetailRef.current(detail);
          if (detail.course) {
            setSelectedCourse((prev) =>
              prev && prev.id === openCourse.id
                ? { ...prev, ...detail.course, thumbnail: detail.course.thumbnail || prev.thumbnail }
                : prev
            );
          }
        }
      } catch {
        // Ignore transient poll refresh errors
      }
    },
    []
  );

  const syncEnrolledBatchesAfterLogin = useCallback(
    async (token: string, userId?: string, pollOnly = false) => {
      const seq = ++syncPollSeqRef.current;
      setSyncingBatches(true);
      setSyncStatusText('Syncing all purchased batch folders, videos & PDFs...');
      let lastSyncedCount = 0;

      const applySyncCourses = (list: Course[]) => {
        setCourses(list);
        try {
          localStorage.setItem(SYNCED_CATALOG_SNAPSHOT_KEY, JSON.stringify(list));
        } catch {}
      };

      const formatProgressText = (progress: any, fallbackSyncedCount: number): string => {
        if (progress && Number(progress.totalBatches) > 0) {
          const total = Number(progress.totalBatches);
          const done = Number(progress.completedBatches || 0);
          const vids = Number(progress.totalVideos || 0);
          const pdfs = Number(progress.totalPdfs || 0);
          const batchHint = progress.currentBatchName ? `: ${progress.currentBatchName}` : '';
          return `Syncing batch ${done}/${total}${batchHint} (${vids} lectures, ${pdfs} PDFs)...`;
        }
        return fallbackSyncedCount > 0
          ? `Syncing batches (${fallbackSyncedCount} completed)...`
          : 'Discovering all purchased batches & lectures...';
      };

      try {
        let shouldPoll = pollOnly;

        if (!pollOnly) {
          const res = await fetch('/api/sync-batches', {
            method: 'POST',
            credentials: 'include',
            headers: buildAuthHeaders(token, userId),
            signal: AbortSignal.timeout(30000)
          });
          if (syncPollSeqRef.current !== seq) return;

          if (res.ok) {
            const data = await res.json().catch(() => null);
            if (data && Array.isArray(data.courses)) {
              applySyncCourses(data.courses);
            }
            const syncedIds = Array.isArray(data?.syncedBatchIds) ? (data.syncedBatchIds as string[]) : [];
            lastSyncedCount = syncedIds.length || Number(data?.syncedCount || 0);

            if (data?.inProgress) {
              shouldPoll = true;
              setSyncStatusText(formatProgressText(data.progress, lastSyncedCount));
              await refreshOpenCourseDuringSync(token, userId, syncedIds, false);
            } else {
              const p = data?.progress;
              const vids = Number(p?.totalVideos || 0);
              const pdfs = Number(p?.totalPdfs || 0);
              const statsSuffix = vids > 0 || pdfs > 0 ? ` (${vids} lectures, ${pdfs} PDFs)` : '';
              setSyncStatusText(
                lastSyncedCount > 0
                  ? `Synced ${lastSyncedCount} batch(es)${statsSuffix} — 100% ready.`
                  : 'Catalog synced and ready for all users.'
              );
              await refreshOpenCourseDuringSync(token, userId, syncedIds, true);
              return;
            }
          }
        }

        if (shouldPoll) {
          for (let attempt = 0; attempt < 240; attempt++) {
            await new Promise((r) => setTimeout(r, 2000));
            if (syncPollSeqRef.current !== seq) return;

            const statusRes = await fetch('/api/sync-status?includeCourses=1', {
              method: 'GET',
              credentials: 'include',
              headers: buildAuthHeaders(token, userId),
              signal: AbortSignal.timeout(15000)
            }).catch(() => null);

            if (!statusRes || !statusRes.ok) continue;
            const statusData = await statusRes.json().catch(() => null);
            if (!statusData || syncPollSeqRef.current !== seq) return;

            if (Array.isArray(statusData.courses) && statusData.courses.length > 0) {
              applySyncCourses(statusData.courses);
            }

            const p = statusData.progress;
            const syncedIds = Array.isArray(p?.syncedBatchIds) ? (p.syncedBatchIds as string[]) : [];
            if (syncedIds.length > lastSyncedCount) {
              lastSyncedCount = syncedIds.length;
              await refreshOpenCourseDuringSync(token, userId, syncedIds, false);
            }

            if (statusData.inProgress) {
              setSyncStatusText(formatProgressText(p, lastSyncedCount));
            } else {
              const finalCount = syncedIds.length || Number(p?.completedBatches || lastSyncedCount || 0);
              const vids = Number(p?.totalVideos || 0);
              const pdfs = Number(p?.totalPdfs || 0);
              const statsSuffix = vids > 0 || pdfs > 0 ? ` (${vids} lectures, ${pdfs} PDFs)` : '';
              setSyncStatusText(
                finalCount > 0
                  ? `Synced ${finalCount} batch(es)${statsSuffix} — 100% ready.`
                  : 'Catalog synced and ready for all users.'
              );
              await refreshOpenCourseDuringSync(token, userId, syncedIds, true);
              return;
            }
          }
        }
      } catch {
        // Fallback handled by loadCourses effect when authToken updates
      } finally {
        if (syncPollSeqRef.current === seq) {
          setSyncingBatches(false);
        }
      }
    },
    [refreshOpenCourseDuringSync]
  );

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
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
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

  // Handle Quick Account / User ID Login (automatically generates & binds session token + user ID)
  const handleAccountLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAccount = accountId.trim();
    if (cleanAccount.length < 2) {
      setAuthError('Please enter your User ID, Account ID, mobile number, or email.');
      return;
    }

    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await fetch('/api/auth/account', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({ accountId: cleanAccount })
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setAuthError('Authentication service is temporarily unavailable. Please retry in a moment.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setAuthError(data.message || data.error || 'Unable to generate session for this account.');
        return;
      }

      const resolvedToken = String(data.token || '').trim();
      const resolvedUserId = String(data.userId || data.user?.userid || '').trim();
      const userObj = data.user || {};

      if (resolvedToken && resolvedUserId) {
        const user: AuthUser = {
          userId: resolvedUserId,
          phone: String(userObj.phone || ''),
          ...(userObj.email ? { email: String(userObj.email) } : {}),
          name: String(userObj.name || cleanAccount),
          accountType: 'account'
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
        setAuthError('Unexpected response while generating session credentials.');
      }
    } catch {
      setAuthError('Network error while generating session. Please check your connection and retry.');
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
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({ mobile: cleanPhone, code: cleanOtp, deviceId: getBrowserDeviceId() })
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
          name: userObj?.name || `Student (${cleanPhone.slice(-4)})`,
          accountType: 'parmar',
          ...(userObj?.username ? { username: String(userObj.username) } : {})
        };
        saveStoredAuthSession(resolvedToken, user);
        setAuthToken(resolvedToken);
        setIsAuthenticated(true);
        setCurrentUser(user);
        setSetupPinUsername(user.username || '');
        setPinSetupSuccess('');
        setPinSetupError('');
        setPhone(user.phone);
        setAuthStep('success');
        if (Array.isArray(data.courses) && data.courses.length > 0) {
          setCourses(data.courses);
          try {
            localStorage.setItem(SYNCED_CATALOG_SNAPSHOT_KEY, JSON.stringify(data.courses));
          } catch {}
        }
        if (Number(data.enrolledCount || 0) > 0) {
          setCategory('enrolled');
        }
        setShowLoginModal(false);
        syncEnrolledBatchesAfterLogin(resolvedToken, resolvedUserId).catch(() => {});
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
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({
          identifier: cleanIdentifier,
          password: cleanPassword,
          deviceId: getBrowserDeviceId()
        })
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
          name: String(userObj?.name || cleanIdentifier),
          accountType: 'parmar',
          ...(userObj?.username ? { username: String(userObj.username) } : {})
        };
        saveStoredAuthSession(resolvedToken, user);
        setAuthToken(resolvedToken);
        setIsAuthenticated(true);
        setCurrentUser(user);
        setSetupPinUsername(user.username || '');
        setPinSetupSuccess('');
        setPinSetupError('');
        setPhone(user.phone);
        setPassword('');
        setAuthStep('success');
        if (Array.isArray(data.courses) && data.courses.length > 0) {
          setCourses(data.courses);
          try {
            localStorage.setItem(SYNCED_CATALOG_SNAPSHOT_KEY, JSON.stringify(data.courses));
          } catch {}
        }
        if (Number(data.enrolledCount || 0) > 0) {
          setCategory('enrolled');
        }
        setShowLoginModal(false);
        syncEnrolledBatchesAfterLogin(resolvedToken, resolvedUserId).catch(() => {});
      } else {
        setAuthError(data.message || data.error || 'Unexpected response from Parmar Academy authentication server.');
      }
    } catch {
      setAuthError('Network error while signing in. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  // Handle Username + PIN Quick Login (maps to cloud-saved tokens & cached batches without OTP)
  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = pinUsername.trim();
    const cleanPin = pinCode.trim();
    if (cleanUsername.length < 2 || cleanPin.length < 4) {
      setAuthError('Please enter your saved username and 4–16 character PIN.');
      return;
    }

    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await fetch('/api/auth/pin-login', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({ username: cleanUsername, pin: cleanPin })
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setAuthError('PIN login service is temporarily unavailable. Please retry in a moment.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setAuthError(data.message || data.error || 'Invalid username or PIN.');
        return;
      }

      const resolvedToken = String(data.token || '').trim();
      const resolvedUserId = String(data.userId || data.user?.userid || '').trim();
      const userObj = data.user || {};

      if (resolvedToken) {
        const user: AuthUser = {
          ...(resolvedUserId ? { userId: resolvedUserId } : {}),
          phone: String(userObj.phone || ''),
          ...(userObj.email ? { email: String(userObj.email) } : {}),
          name: String(userObj.name || cleanUsername),
          accountType: 'parmar',
          username: String(userObj.username || cleanUsername)
        };
        saveStoredAuthSession(resolvedToken, user);
        setAuthToken(resolvedToken);
        setIsAuthenticated(true);
        setCurrentUser(user);
        setSetupPinUsername(user.username || cleanUsername);
        setPhone(user.phone);
        setPinCode('');
        setAuthStep('success');
        if (Array.isArray(data.courses) && data.courses.length > 0) {
          setCourses(data.courses);
          try {
            localStorage.setItem(SYNCED_CATALOG_SNAPSHOT_KEY, JSON.stringify(data.courses));
          } catch {}
        }
        if (Number(data.enrolledCount || 0) > 0) {
          setCategory('enrolled');
        }
        setSyncStatusText(
          data.hydratedFromCloud
            ? `Instant login via @${user.username} — checking latest batch lectures...`
            : 'Session restored from cloud.'
        );
        setShowLoginModal(false);
        syncEnrolledBatchesAfterLogin(resolvedToken, resolvedUserId, Boolean(data.syncStarted)).catch(() => {});
      } else {
        setAuthError('Unexpected response while signing in with PIN.');
      }
    } catch {
      setAuthError('Network error while signing in with PIN. Please retry.');
    } finally {
      setAuthLoading(false);
    }
  };

  // Save or update Username + PIN inside logged-in Student Profile
  const handleSavePinSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = setupPinUsername.trim();
    const cleanPin = setupPinCode.trim();
    if (cleanUsername.length < 2) {
      setPinSetupError('Username must be at least 2 characters (letters, numbers, "_", ".", "-").');
      return;
    }
    if (cleanPin.length < 4) {
      setPinSetupError('PIN must be 4–16 characters without spaces.');
      return;
    }

    setPinSetupLoading(true);
    setPinSetupError('');
    setPinSetupSuccess('');
    try {
      const res = await fetch('/api/auth/pin-setup', {
        method: 'POST',
        credentials: 'include',
        headers: {
          ...buildAuthHeaders(authToken, currentUser?.userId),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ username: cleanUsername, pin: cleanPin })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setPinSetupError(data?.error || 'Could not save PIN login.');
        return;
      }

      const linkedUsername = String(data.username || cleanUsername);
      if (authToken && currentUser) {
        const updatedUser: AuthUser = { ...currentUser, username: linkedUsername };
        saveStoredAuthSession(authToken, updatedUser);
        setCurrentUser(updatedUser);
      }
      setSetupPinUsername(linkedUsername);
      setSetupPinCode('');
      setPinSetupSuccess(`Saved! Use @${linkedUsername} + PIN on any deployment without OTP.`);
    } catch {
      setPinSetupError('Network error while saving PIN. Please retry.');
    } finally {
      setPinSetupLoading(false);
    }
  };

  const clearAuthSessionState = useCallback(() => {
    syncPollSeqRef.current++;
    setSyncingBatches(false);
    clearStoredAuthSession();
    setAuthToken(null);
    setIsAuthenticated(false);
    setCurrentUser(null);
    setPhone('');
    setOtp('');
    setPassword('');
    setPinCode('');
    setSetupPinUsername('');
    setSetupPinCode('');
    setPinSetupError('');
    setPinSetupSuccess('');
    setAuthStep('phone');
    setAuthError('');
    setSyncStatusText('');
  }, []);

  const handleLogout = useCallback(() => {
    fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: buildAuthHeaders(authToken, currentUser?.userId)
    }).catch(() => {});
    clearAuthSessionState();
    setShowLoginModal(true);
  }, [authToken, currentUser?.userId, clearAuthSessionState]);

  const openLoginModal = useCallback(() => {
    setAuthError('');
    if (authToken && isAuthenticated && currentUser) {
      setAuthStep('success');
    } else if (authStep !== 'otp') {
      setAuthStep('phone');
    }
    setShowLoginModal(true);
  }, [authToken, isAuthenticated, currentUser, authStep]);

  // Restore & validate active server session (HttpOnly cookie) into React memory on startup
  useEffect(() => {
    let cancelled = false;
    const stored = loadStoredAuthSession();
    fetch('/api/auth/session', {
      method: 'GET',
      credentials: 'include',
      headers: buildAuthHeaders(stored?.token ?? null, stored?.user.userId)
    })
      .then(async (res) => {
        if (cancelled) return;
        const payload = await res.json().catch(() => null);
        if (res.ok && payload?.authenticated && payload?.token) {
          const user: AuthUser = {
            ...(payload.userId ? { userId: String(payload.userId) } : {}),
            phone: String(payload.user?.phone || ''),
            ...(payload.user?.email ? { email: String(payload.user.email) } : {}),
            name: String(payload.user?.name || payload.userId || 'Student'),
            ...(payload.user?.accountType ? { accountType: payload.user.accountType } : {}),
            ...(payload.user?.username ? { username: String(payload.user.username) } : {})
          };
          saveStoredAuthSession(String(payload.token), user);
          setAuthToken(String(payload.token));
          setIsAuthenticated(true);
          setCurrentUser(user);
          if (user.username) setSetupPinUsername(user.username);
          setPhone(user.phone);
          setAuthStep('success');
          if (user.accountType === 'parmar') {
            syncEnrolledBatchesAfterLogin(String(payload.token), user.userId, false).catch(() => {});
          }
        } else if (res.status === 401 && payload?.valid === false) {
          clearAuthSessionState();
        }
      })
      .catch(() => {
        // Keep in-memory session if temporarily offline
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clearAuthSessionState]);

  // Active view: 'home' | 'course' | 'saved' | 'live' | 'updates'
  const [view, setView] = useState<'home' | 'course' | 'saved' | 'live' | 'updates'>(() => {
    if (typeof window !== 'undefined') {
      if (window.location.hash === '#saved') return 'saved';
      if (window.location.hash === '#live') return 'live';
      if (window.location.hash === '#updates') return 'updates';
    }
    return 'home';
  });
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);

  // Course detail & folder tree data
  const [courseDetail, setCourseDetail] = useState<CourseDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string>('');
  const [loadingFolder, setLoadingFolder] = useState<boolean>(false);
  const [folderError, setFolderError] = useState<string>('');

  useEffect(() => {
    activeViewRef.current = view;
    selectedCourseRef.current = selectedCourse;
    setCourseDetailRef.current = setCourseDetail;
  }, [view, selectedCourse]);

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

  // Closing community popup goes straight to dashboard (login remains available anytime via header/course card)
  const handleCloseCommunityPopup = useCallback(() => {
    setShowTelegramModal(false);
  }, []);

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
      const res = await fetch('/api/courses', {
        credentials: 'include',
        headers,
        signal: AbortSignal.timeout(15000)
      });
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

  const courseAbortRef = useRef<AbortController | null>(null);
  const courseLoadSeqRef = useRef<number>(0);
  const folderAbortRef = useRef<AbortController | null>(null);
  const folderLoadSeqRef = useRef<number>(0);

  // Open a course dynamically using active session credentials & aborting stale requests
  const handleOpenCourse = useCallback(async (course: Course, options?: { pushHistory?: boolean; refresh?: boolean }) => {
    const shouldPushHistory = options?.pushHistory !== false;
    const refreshSuffix = options?.refresh ? '?refresh=1' : '';
    if (shouldPushHistory && typeof window !== 'undefined') {
      const targetHash = `#course=${encodeURIComponent(course.id)}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState({ view: 'course', courseId: course.id }, '', targetHash);
      }
    }

    if (courseAbortRef.current) {
      courseAbortRef.current.abort();
    }
    if (folderAbortRef.current) {
      folderAbortRef.current.abort();
    }
    folderLoadSeqRef.current++;

    const controller = new AbortController();
    courseAbortRef.current = controller;
    const reqSeq = ++courseLoadSeqRef.current;

    const timeoutId = window.setTimeout(() => {
      controller.abort();
    }, 25000);

    setSelectedCourse(course);
    setCourseDetail(null);
    setView('course');
    setActiveVideo(null);
    setShowVideoModal(false);
    setDetailError('');
    setFolderError('');
    setLoadingFolder(false);
    setLoadingDetail(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Store in continue learning
    setLastCourse(course);
    try {
      localStorage.setItem('l2r_study_last_course_parmar', JSON.stringify(course));
    } catch {}

    // Fetch live Parmar Academy course details, folders, videos, live streams & PDFs
    try {
      const headers = buildAuthHeaders(authToken, currentUser?.userId);
      const res = await fetch(`/api/course/${encodeURIComponent(course.id)}${refreshSuffix}`, {
        credentials: 'include',
        headers,
        signal: controller.signal
      });

      if (reqSeq !== courseLoadSeqRef.current) return;

      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        setCourseDetail(null);
        setDetailError(
          errPayload?.error ||
            'Unable to load batch curriculum right now. Please check your connection and retry.'
        );
        return;
      }

      const detail: CourseDetailResponse = await res.json();
      if (reqSeq !== courseLoadSeqRef.current) return;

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
    } catch (err: any) {
      if (reqSeq !== courseLoadSeqRef.current) return;
      setCourseDetail(null);
      setDetailError(
        err?.name === 'AbortError'
          ? 'Loading batch content timed out. Please retry.'
          : 'Unable to load batch curriculum right now. Please retry.'
      );
    } finally {
      window.clearTimeout(timeoutId);
      if (reqSeq === courseLoadSeqRef.current) {
        setLoadingDetail(false);
      }
    }
  }, [authToken, currentUser?.userId]);

  // Dynamically fetch selected folder's subfolders, lectures, PDFs, and pre-resolved video streams
  const handleOpenFolder = useCallback(
    async (node: TreeNode, forceRefresh = false) => {
      const activeCourseId = selectedCourse?.id;
      if (!activeCourseId || !node?.id) return;

      if (folderAbortRef.current) {
        folderAbortRef.current.abort();
      }
      const controller = new AbortController();
      folderAbortRef.current = controller;
      const reqSeq = ++folderLoadSeqRef.current;

      const timeoutId = window.setTimeout(() => {
        controller.abort();
      }, 25000);

      setFolderError('');
      setLoadingFolder(true);

      try {
        const headers = buildAuthHeaders(authToken, currentUser?.userId);
        const refreshSuffix = forceRefresh ? '?refresh=1' : '';
        const res = await fetch(
          `/api/course/${encodeURIComponent(activeCourseId)}/folder/${encodeURIComponent(node.id)}${refreshSuffix}`,
          {
            credentials: 'include',
            headers,
            signal: controller.signal
          }
        );

        if (reqSeq !== folderLoadSeqRef.current) return;

        if (!res.ok) {
          const errPayload = await res.json().catch(() => ({}));
          setFolderError(
            errPayload?.error || 'Unable to fetch updated contents for this folder.'
          );
          return;
        }

        const payload = await res.json();
        if (reqSeq !== folderLoadSeqRef.current) return;

        const updatedNode: TreeNode = payload?.folder || {
          ...node,
          children: Array.isArray(payload?.children) ? payload.children : node.children || [],
          videos: Array.isArray(payload?.videos) ? payload.videos : node.videos || [],
          pdfs: Array.isArray(payload?.pdfs) ? payload.pdfs : node.pdfs || [],
          tests: Array.isArray(payload?.tests) ? payload.tests : node.tests || []
        };

        setCourseDetail((prev) => {
          if (!prev || prev.course_id !== activeCourseId) return prev;
          return {
            ...prev,
            tree: updateTreeNodeById(prev.tree || [], node.id, updatedNode)
          };
        });
      } catch (err: any) {
        if (reqSeq !== folderLoadSeqRef.current) return;
        setFolderError(
          err?.name === 'AbortError'
            ? 'Loading folder contents timed out. Please retry.'
            : 'Network error while loading folder contents.'
        );
      } finally {
        window.clearTimeout(timeoutId);
        if (reqSeq === folderLoadSeqRef.current) {
          setLoadingFolder(false);
        }
      }
    },
    [selectedCourse?.id, authToken, currentUser?.userId]
  );

  const navigateToHome = useCallback((pushHistory = true) => {
    if (courseAbortRef.current) {
      courseAbortRef.current.abort();
    }
    if (folderAbortRef.current) {
      folderAbortRef.current.abort();
    }
    courseLoadSeqRef.current++;
    folderLoadSeqRef.current++;
    setLoadingDetail(false);
    setLoadingFolder(false);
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
    if (courseAbortRef.current) {
      courseAbortRef.current.abort();
    }
    if (folderAbortRef.current) {
      folderAbortRef.current.abort();
    }
    courseLoadSeqRef.current++;
    folderLoadSeqRef.current++;
    setLoadingDetail(false);
    setLoadingFolder(false);
    if (pushHistory && typeof window !== 'undefined' && window.location.hash !== '#saved') {
      window.history.pushState({ view: 'saved', courseId: null }, '', '#saved');
    }
    setView('saved');
    setShowVideoModal(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const navigateToLive = useCallback((pushHistory = true) => {
    if (courseAbortRef.current) courseAbortRef.current.abort();
    if (folderAbortRef.current) folderAbortRef.current.abort();
    courseLoadSeqRef.current++;
    folderLoadSeqRef.current++;
    setLoadingDetail(false);
    setLoadingFolder(false);
    if (pushHistory && typeof window !== 'undefined' && window.location.hash !== '#live') {
      window.history.pushState({ view: 'live', courseId: null }, '', '#live');
    }
    setView('live');
    setShowVideoModal(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const navigateToUpdates = useCallback((pushHistory = true) => {
    if (courseAbortRef.current) courseAbortRef.current.abort();
    if (folderAbortRef.current) folderAbortRef.current.abort();
    courseLoadSeqRef.current++;
    folderLoadSeqRef.current++;
    setLoadingDetail(false);
    setLoadingFolder(false);
    if (pushHistory && typeof window !== 'undefined' && window.location.hash !== '#updates') {
      window.history.pushState({ view: 'updates', courseId: null }, '', '#updates');
    }
    setView('updates');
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
    } else if (!loadingCourses && targetId) {
      initialHashRestoredRef.current = true;
      handleOpenCourse({ id: targetId, name: 'Parmar Academy Batch' }, { pushHistory: false });
    }
  }, [courses, lastCourse, loadingCourses, handleOpenCourse]);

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
      if (hash === '#live') {
        setView('live');
        setShowVideoModal(false);
        return;
      }
      if (hash === '#updates') {
        setView('updates');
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
        { credentials: 'include', headers }
      );
      const data = await res.json().catch(() => ({}));
      const resolvedUrl = data?.embed_url || data?.video_url || '';

      const fallbackHintUrls = Array.isArray(video.fallbackUrls) ? video.fallbackUrls : [];
      const combinedFallbacks = Array.from(
        new Set([
          ...(Array.isArray(data?.fallback_urls) ? data.fallback_urls : []),
          ...(video.streamUrl ? [video.streamUrl] : []),
          ...fallbackHintUrls
        ].filter(Boolean))
      );

      if (res.ok && resolvedUrl) {
        setActiveVideo({
          assetId: video.asset,
          title: video.title,
          courseTitle,
          index,
          loading: false,
          videoUrl: resolvedUrl,
          embedUrl: resolvedUrl,
          fallbackUrls: combinedFallbacks,
          streamType: data.stream_type || video.streamType,
          error: undefined,
          requiresAuth: Boolean(data?.requiresUpstreamAuth)
        });
        if (view !== 'course') {
          setShowVideoModal(true);
        }
      } else if (video.streamUrl || fallbackHintUrls.length > 0) {
        const primaryFallback = video.streamUrl || fallbackHintUrls[0];
        setActiveVideo({
          assetId: video.asset,
          title: video.title,
          courseTitle,
          index,
          loading: false,
          videoUrl: primaryFallback,
          embedUrl: primaryFallback,
          fallbackUrls: combinedFallbacks,
          streamType: video.streamType,
          error: undefined,
          requiresAuth: Boolean(data?.requiresAuth || data?.requiresUpstreamAuth || res.status === 401)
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
      const fallbackHintUrls = Array.isArray(video.fallbackUrls) ? video.fallbackUrls : [];
      if (video.streamUrl || fallbackHintUrls.length > 0) {
        const primaryFallback = video.streamUrl || fallbackHintUrls[0];
        setActiveVideo({
          assetId: video.asset,
          title: video.title,
          courseTitle,
          index,
          loading: false,
          videoUrl: primaryFallback,
          embedUrl: primaryFallback,
          fallbackUrls: Array.from(new Set([primaryFallback, ...fallbackHintUrls].filter(Boolean))),
          streamType: video.streamType,
          error: undefined,
          requiresAuth: false
        });
      } else {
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
    if (view === 'course' && selectedCourse && !loadingDetail) {
      fetch(`/api/course/${encodeURIComponent(selectedCourse.id)}`, {
        credentials: 'include',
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
  const hasFreeSeries = courses.some((c) => c.price === 0 || c.isPaid === false);
  const categoryTabs = [
    { id: 'all', label: 'All Batches' },
    ...(hasEnrolledOrUnlocked ? [{ id: 'enrolled', label: 'Unlocked & Enrolled' }] : []),
    ...(hasFreeSeries ? [{ id: 'free', label: 'Free Series' }] : []),
    { id: 'ssc', label: 'SSC' },
    { id: 'railway', label: 'Railway' },
    { id: 'state', label: 'State Exams' },
    { id: 'combo', label: 'Combo' }
  ];

  const isAuthGateBlocked = false;
  const shouldRenderAuthModal = showLoginModal;
  void authChecking;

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
            if (!isAuthGateBlocked) setShowLoginModal(false);
          }}
        >
          <div
            className="relative w-full max-w-md bg-[#09090b] rounded-3xl border border-white/15 shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="relative px-6 pt-6 pb-4 bg-[#0d0d10] border-b border-white/10">
              {!isAuthGateBlocked && (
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
                  <button
                    type="button"
                    onClick={() => setShowLoginModal(false)}
                    className="btn-white-primary py-2.5 px-5 rounded-xl font-semibold text-xs cursor-pointer"
                  >
                    Continue in Background
                  </button>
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
                    {currentUser.userId && (
                      <p className="text-[11px] text-zinc-400 mt-0.5 font-mono">
                        Session ID: {currentUser.userId}
                      </p>
                    )}
                    {currentUser.phone && (
                      <p className="text-xs text-zinc-400 mt-0.5 font-mono">
                        +91 {currentUser.phone}
                      </p>
                    )}
                    {currentUser.username && (
                      <p className="text-xs text-amber-300 mt-0.5 font-mono">
                        Quick PIN Username: @{currentUser.username}
                      </p>
                    )}
                    <p className="text-[11px] text-zinc-400 mt-1.5">
                      {syncStatusText || 'Session token active (1-year cloud session synced).'}
                    </p>
                  </div>

                  {/* Quick PIN Setup / Update for instant cross-domain login without OTP */}
                  {currentUser.accountType === 'parmar' && (
                    <form
                      onSubmit={handleSavePinSetup}
                      className="text-left p-3.5 rounded-2xl bg-[#0d0d10] border border-white/10 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                          <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                          <span>{currentUser.username ? 'Update Quick PIN Login' : 'Set Quick PIN Login'}</span>
                        </span>
                        {currentUser.username && (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            @{currentUser.username}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        Link a Username &amp; PIN to log in on any future domain or deployment without needing OTP again.
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={setupPinUsername}
                          onChange={(e) => {
                            setSetupPinUsername(e.target.value);
                            if (pinSetupError) setPinSetupError('');
                            if (pinSetupSuccess) setPinSetupSuccess('');
                          }}
                          placeholder="Username"
                          className="w-full px-3 py-2 rounded-xl bg-black border border-white/15 text-white placeholder-zinc-500 text-xs focus:outline-none focus:border-white/40"
                        />
                        <input
                          type="password"
                          value={setupPinCode}
                          onChange={(e) => {
                            setSetupPinCode(e.target.value);
                            if (pinSetupError) setPinSetupError('');
                            if (pinSetupSuccess) setPinSetupSuccess('');
                          }}
                          placeholder="PIN (4-16 chars)"
                          maxLength={16}
                          className="w-full px-3 py-2 rounded-xl bg-black border border-white/15 text-white placeholder-zinc-500 text-xs font-mono focus:outline-none focus:border-white/40"
                        />
                      </div>
                      {pinSetupError && (
                        <p className="text-[11px] text-rose-400">{pinSetupError}</p>
                      )}
                      {pinSetupSuccess && (
                        <p className="text-[11px] text-emerald-400">{pinSetupSuccess}</p>
                      )}
                      <button
                        type="submit"
                        disabled={pinSetupLoading || setupPinUsername.trim().length < 2 || setupPinCode.trim().length < 4}
                        className="w-full py-2 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-black font-semibold text-xs disabled:opacity-45 cursor-pointer transition"
                      >
                        {pinSetupLoading ? 'Saving PIN...' : currentUser.username ? 'Update PIN Login' : 'Save Quick PIN'}
                      </button>
                    </form>
                  )}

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
                  {/* Method Toggle: Mobile OTP | Password | PIN Login | Account / ID */}
                  <div className="bg-[#0d0d10] border border-white/10 rounded-xl p-1 grid grid-cols-4 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('otp');
                        setAuthError('');
                      }}
                      className={`min-h-[36px] rounded-lg text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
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
                      className={`min-h-[36px] rounded-lg text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
                        loginMethod === 'password'
                          ? 'bg-white text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Password
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('pin');
                        setAuthError('');
                      }}
                      className={`min-h-[36px] rounded-lg text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
                        loginMethod === 'pin'
                          ? 'bg-white text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      PIN Login
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('account');
                        setAuthError('');
                      }}
                      className={`min-h-[36px] rounded-lg text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
                        loginMethod === 'account'
                          ? 'bg-white text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Account / ID
                    </button>
                  </div>

                  {loginMethod === 'pin' ? (
                    <form onSubmit={handlePinLogin} className="space-y-4">
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Sign in instantly with your saved Username &amp; PIN. Restores your cloud tokens and cached batches without OTP.
                      </p>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          Username
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={pinUsername}
                            onChange={(e) => {
                              setPinUsername(e.target.value);
                              if (authError) setAuthError('');
                            }}
                            placeholder="Enter saved username"
                            className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm focus:outline-none focus:border-white/40"
                            autoFocus
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          PIN
                        </label>
                        <div className="relative">
                          <KeyRound className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="password"
                            maxLength={16}
                            value={pinCode}
                            onChange={(e) => {
                              setPinCode(e.target.value);
                              if (authError) setAuthError('');
                            }}
                            placeholder="Enter 4–16 character PIN"
                            className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm font-mono tracking-wider focus:outline-none focus:border-white/40"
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
                        disabled={authLoading || pinUsername.trim().length < 2 || pinCode.trim().length < 4}
                        className="w-full btn-white-primary py-3 px-5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {authLoading ? (
                          <div className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                        ) : (
                          <>
                            <KeyRound className="w-4 h-4" />
                            <span>Sign In with PIN</span>
                          </>
                        )}
                      </button>
                    </form>
                  ) : loginMethod === 'account' ? (
                    <form onSubmit={handleAccountLogin} className="space-y-4">
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Sign in with your User ID, Student Account, phone, or email. A session token and user ID are generated automatically.
                      </p>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          User ID or Account Identifier
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={accountId}
                            onChange={(e) => {
                              setAccountId(e.target.value);
                              if (authError) setAuthError('');
                            }}
                            placeholder="e.g. Student ID, phone, or email"
                            className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0d0d10] border border-white/15 text-white placeholder-zinc-500 text-sm focus:outline-none focus:border-white/40"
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
                        disabled={authLoading || accountId.trim().length < 2}
                        className="w-full btn-white-primary py-3 px-5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {authLoading ? (
                          <div className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Continue &amp; Generate Session</span>
                          </>
                        )}
                      </button>
                    </form>
                  ) : loginMethod === 'password' ? (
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
              onLiveClick={() => navigateToLive()}
              onUpdatesClick={() => navigateToUpdates()}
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

            {syncingBatches && (
              <div className="p-3.5 rounded-2xl bg-[#141108] border border-amber-500/30 flex items-center justify-between gap-3 text-xs text-amber-200">
                <div className="flex items-center gap-2.5 min-w-0">
                  <RefreshCw className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
                  <span className="truncate">
                    {syncStatusText || 'Caching batch folders, lectures & PDFs in background... You can open any batch right now.'}
                  </span>
                </div>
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
            onRetryDetail={() => handleOpenCourse(selectedCourse, { pushHistory: false, refresh: true })}
            loadingFolder={loadingFolder}
            folderError={folderError}
            onOpenFolder={(node) => handleOpenFolder(node, false)}
            onRetryFolder={(node) => handleOpenFolder(node, true)}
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

        {/* VIEW 4: LIVE CLASSES VIEW */}
        {view === 'live' && (
          <LiveClassesView
            authHeaders={buildAuthHeaders(authToken, currentUser?.userId)}
            onPlayVideo={(video, chapterTitle, index, courseOverride) =>
              handlePlayVideo(video, chapterTitle, index, courseOverride)
            }
            onViewPdf={handleViewPdf}
            onOpenCourse={(course) => handleOpenCourse(course)}
            onBack={() => navigateToHome()}
          />
        )}

        {/* VIEW 5: DAILY UPDATES VIEW */}
        {view === 'updates' && (
          <DailyUpdatesView
            onViewPdf={handleViewPdf}
            onBack={() => navigateToHome()}
          />
        )}
          </main>

          {/* Footer (shown on Home, Saved, Live & Updates) */}
          {view !== 'course' && (
            <Footer
              onTelegramClick={openTelegramPopup}
              onWhatsAppClick={openWhatsAppPopup}
              onHomeClick={() => navigateToHome()}
              onSavedClick={() => navigateToSaved()}
              onLiveClick={() => navigateToLive()}
              onUpdatesClick={() => navigateToUpdates()}
            />
          )}

          {/* Mobile Fixed Bottom Navigation */}
          <MobileBottomNav
            currentView={view}
            onHomeClick={() => navigateToHome()}
            onSearchClick={() => setShowSearchModal(true)}
            onSavedClick={() => navigateToSaved()}
            onLiveClick={() => navigateToLive()}
            onUpdatesClick={() => navigateToUpdates()}
            onTelegramClick={openTelegramPopup}
            onWhatsAppClick={openWhatsAppPopup}
            savedCount={savedCourses.length}
          />
        </>
      )}
    </div>
  );
}
