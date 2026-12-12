import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Radio,
  Play,
  FileText,
  Newspaper,
  BookOpen,
  Bell,
  Search,
  RefreshCw,
  ArrowLeft,
  Calendar,
  ExternalLink,
  AlertCircle
} from 'lucide-react';
import {
  LiveClassItem,
  DailyUpdatesResponse,
  LectureVideo,
  LecturePdf,
  Course
} from '../types';

interface LiveClassesViewProps {
  authHeaders: Record<string, string>;
  onPlayVideo: (video: LectureVideo, chapterTitle: string, index: number, courseOverride?: Course) => void;
  onViewPdf: (pdf: LecturePdf, chapterTitle: string, index: number) => void;
  onOpenCourse?: (course: Course) => void;
  onBack: () => void;
}

export const LiveClassesView: React.FC<LiveClassesViewProps> = ({
  authHeaders,
  onPlayVideo,
  onViewPdf,
  onOpenCourse,
  onBack
}) => {
  const [classes, setClasses] = useState<LiveClassItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [filter, setFilter] = useState<'all' | 'live' | 'recorded'>('all');

  const fetchLiveClasses = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/live-classes', {
        credentials: 'include',
        headers: authHeaders,
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) {
        setError('Unable to load live classes right now. Please retry.');
        return;
      }
      const data = await res.json().catch(() => null);
      setClasses(Array.isArray(data?.classes) ? data.classes : []);
    } catch {
      setError('Network error while loading live classes.');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    fetchLiveClasses();
  }, [fetchLiveClasses]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return classes.filter((item) => {
      if (filter === 'live' && item.status === 'recorded') return false;
      if (filter === 'recorded' && item.status !== 'recorded') return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.courseName.toLowerCase().includes(q) ||
        (item.chapterName || '').toLowerCase().includes(q)
      );
    });
  }, [classes, filter, query]);

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-4 pb-12 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <button
            onClick={onBack}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 cursor-pointer transition"
            aria-label="Back to Batches"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2 text-rose-400 text-xs font-semibold uppercase tracking-wider">
              <Radio className="w-3.5 h-3.5" />
              <span>Parmar Academy Live</span>
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-white font-heading">
              Live &amp; Recent Live Classes
            </h1>
          </div>
        </div>

        <button
          onClick={fetchLiveClasses}
          disabled={loading}
          className="min-h-[38px] px-3.5 rounded-xl bg-[#0d0d10] hover:bg-zinc-900 border border-white/10 text-zinc-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-amber-400' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search live classes by topic or batch..."
            className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0d0d10] border border-white/10 text-zinc-100 placeholder-zinc-500 text-xs sm:text-sm focus:outline-none focus:border-white/25"
          />
        </div>
        <div className="bg-[#0d0d10] border border-white/10 rounded-xl p-1 grid grid-cols-3 gap-1 shrink-0">
          {(['all', 'live', 'recorded'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold capitalize transition cursor-pointer ${
                filter === tab
                  ? 'bg-white text-black'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              {tab === 'all' ? 'All' : tab === 'live' ? 'Live' : 'Recorded'}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-950/30 border border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={fetchLiveClasses}
            className="px-3 py-1.5 rounded-xl bg-white text-black font-semibold text-xs cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(6)].map((_, idx) => (
            <div key={idx} className="h-56 rounded-2xl animate-pulse bg-[#09090b] border border-white/10" />
          ))}
        </div>
      ) : filtered.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((item, idx) => (
            <div
              key={`${item.id}_${idx}`}
              className="rounded-2xl bg-[#09090b] border border-white/10 hover:border-white/20 p-4 flex flex-col justify-between gap-3 transition"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg text-[10px] font-semibold uppercase tracking-wider border ${
                      item.status === 'live'
                        ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                    }`}
                  >
                    <Radio className="w-3 h-3" />
                    <span>{item.status === 'live' ? 'Live Now' : 'Live Recording'}</span>
                  </span>
                  {item.startTime && (
                    <span className="text-[11px] text-zinc-500 truncate">{item.startTime}</span>
                  )}
                </div>

                <h3 className="text-sm sm:text-[15px] font-semibold text-white font-heading line-clamp-2 leading-snug">
                  {item.title}
                </h3>

                <div className="space-y-1">
                  <button
                    onClick={() =>
                      onOpenCourse?.({
                        id: item.courseId,
                        name: item.courseName,
                        thumbnail: item.thumbnail
                      })
                    }
                    className="text-xs text-amber-400 hover:underline text-left truncate block max-w-full cursor-pointer"
                  >
                    {item.courseName}
                  </button>
                  {item.chapterName && (
                    <p className="text-xs text-zinc-400 truncate">{item.chapterName}</p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  onClick={() =>
                    onPlayVideo(
                      { title: item.title, asset: item.asset, isLive: true },
                      item.chapterName || item.courseName,
                      idx + 1,
                      { id: item.courseId, name: item.courseName, thumbnail: item.thumbnail }
                    )
                  }
                  className="flex-1 btn-white-primary h-10 rounded-xl font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Watch Class</span>
                </button>
                {item.pdfLink && (
                  <button
                    onClick={() =>
                      onViewPdf(
                        { title: `${item.title} (Class Notes)`, link: item.pdfLink },
                        item.courseName,
                        idx + 1
                      )
                    }
                    className="h-10 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    title="Open Class Notes PDF"
                  >
                    <FileText className="w-3.5 h-3.5 text-emerald-400" />
                    <span>PDF</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-10 text-center rounded-2xl oled-card space-y-3">
          <Radio className="w-9 h-9 text-zinc-600 mx-auto" />
          <h4 className="text-base font-semibold text-white">No Matching Live Classes</h4>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            Check back soon for new live sessions or open any batch to watch recorded chapter lectures.
          </p>
        </div>
      )}
    </div>
  );
};

interface DailyUpdatesViewProps {
  onViewPdf: (pdf: LecturePdf, chapterTitle: string, index: number) => void;
  onBack: () => void;
}

export const DailyUpdatesView: React.FC<DailyUpdatesViewProps> = ({
  onViewPdf,
  onBack
}) => {
  const [data, setData] = useState<DailyUpdatesResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [tab, setTab] = useState<'ca' | 'magazines' | 'notices'>('ca');
  const [query, setQuery] = useState<string>('');

  const fetchUpdates = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/daily-updates', {
        credentials: 'include',
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) {
        setError('Unable to load daily updates & magazines right now.');
        return;
      }
      const json: DailyUpdatesResponse = await res.json();
      setData(json);
    } catch {
      setError('Network error while loading daily updates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUpdates();
  }, [fetchUpdates]);

  const currentAffairs = data?.currentAffairs || [];
  const magazines = data?.magazines || [];
  const notices = data?.notices || [];

  const filteredCA = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? currentAffairs.filter((c) => c.title.toLowerCase().includes(q)) : currentAffairs;
  }, [currentAffairs, query]);

  const filteredMagazines = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? magazines.filter(
          (m) =>
            m.title.toLowerCase().includes(q) ||
            (m.description || '').toLowerCase().includes(q)
        )
      : magazines;
  }, [magazines, query]);

  const filteredNotices = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? notices.filter((n) => n.title.toLowerCase().includes(q)) : notices;
  }, [notices, query]);

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-4 pb-12 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <button
            onClick={onBack}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 cursor-pointer transition"
            aria-label="Back to Batches"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2 text-amber-400 text-xs font-semibold uppercase tracking-wider">
              <Newspaper className="w-3.5 h-3.5" />
              <span>Parmar Academy Updates</span>
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-white font-heading">
              Current Affairs, Bullet PDFs &amp; Magazines
            </h1>
          </div>
        </div>

        <button
          onClick={fetchUpdates}
          disabled={loading}
          className="min-h-[38px] px-3.5 rounded-xl bg-[#0d0d10] hover:bg-zinc-900 border border-white/10 text-zinc-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-amber-400' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Section Tabs */}
      <div className="bg-[#0a0a0d] border border-white/10 rounded-xl p-1 grid grid-cols-3 gap-1 max-w-xl">
        <button
          onClick={() => setTab('ca')}
          className={`min-h-[40px] rounded-lg text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer ${
            tab === 'ca'
              ? 'bg-[#1a1a1f] border border-white/15 text-white font-semibold'
              : 'text-zinc-400 hover:text-zinc-200 border border-transparent font-medium'
          }`}
        >
          <Newspaper className="w-3.5 h-3.5 text-amber-400" />
          <span>Current Affairs ({currentAffairs.length})</span>
        </button>

        <button
          onClick={() => setTab('magazines')}
          className={`min-h-[40px] rounded-lg text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer ${
            tab === 'magazines'
              ? 'bg-[#1a1a1f] border border-white/15 text-white font-semibold'
              : 'text-zinc-400 hover:text-zinc-200 border border-transparent font-medium'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
          <span>Magazines ({magazines.length})</span>
        </button>

        <button
          onClick={() => setTab('notices')}
          className={`min-h-[40px] rounded-lg text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer ${
            tab === 'notices'
              ? 'bg-[#1a1a1f] border border-white/15 text-white font-semibold'
              : 'text-zinc-400 hover:text-zinc-200 border border-transparent font-medium'
          }`}
        >
          <Bell className="w-3.5 h-3.5 text-sky-400" />
          <span>Notices ({notices.length})</span>
        </button>
      </div>

      <div className="relative max-w-xl">
        <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search current affairs PDFs or monthly magazines..."
          className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0d0d10] border border-white/10 text-zinc-100 placeholder-zinc-500 text-xs sm:text-sm focus:outline-none focus:border-white/25"
        />
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-950/30 border border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={fetchUpdates}
            className="px-3 py-1.5 rounded-xl bg-white text-black font-semibold text-xs cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[...Array(6)].map((_, idx) => (
            <div key={idx} className="h-20 rounded-2xl animate-pulse bg-[#09090b] border border-white/10" />
          ))}
        </div>
      ) : tab === 'ca' ? (
        filteredCA.length > 0 ? (
          <div className="space-y-2.5">
            {filteredCA.map((item, idx) => (
              <div
                key={`${item.id}_${idx}`}
                onClick={() =>
                  onViewPdf(
                    { title: item.title, link: item.pdfLink },
                    'Daily & Monthly Current Affairs',
                    idx + 1
                  )
                }
                className="oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-[#221a09] border border-[#4a3810] text-amber-400 flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">{item.title}</p>
                    {item.date && (
                      <p className="text-xs text-zinc-400 flex items-center gap-1 mt-0.5">
                        <Calendar className="w-3 h-3" />
                        <span>{item.date}</span>
                      </p>
                    )}
                  </div>
                </div>
                <button className="btn-white-primary px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 flex items-center gap-1 cursor-pointer">
                  <span>Read PDF</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center rounded-2xl oled-card">
            <p className="text-sm text-zinc-400">No Current Affairs PDFs matched your search.</p>
          </div>
        )
      ) : tab === 'magazines' ? (
        filteredMagazines.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredMagazines.map((mag, idx) => (
              <div
                key={`${mag.id}_${idx}`}
                onClick={() =>
                  onViewPdf(
                    { title: mag.title, link: mag.pdfLink },
                    'Study Magazines & Bullet PDFs',
                    idx + 1
                  )
                }
                className="rounded-2xl bg-[#09090b] border border-white/10 hover:border-emerald-500/35 p-4 flex flex-col justify-between gap-3 cursor-pointer transition"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      {mag.isSample ? 'Magazine PDF' : 'Full PDF'}
                    </span>
                  </div>
                  <h4 className="text-sm sm:text-[15px] font-semibold text-white font-heading line-clamp-2">
                    {mag.title}
                  </h4>
                  {mag.description && (
                    <p className="text-xs text-zinc-400 line-clamp-2">{mag.description}</p>
                  )}
                </div>
                <button className="btn-white-primary w-full h-10 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer">
                  <FileText className="w-3.5 h-3.5" />
                  <span>Open Magazine PDF</span>
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center rounded-2xl oled-card">
            <p className="text-sm text-zinc-400">No study magazines matched your search.</p>
          </div>
        )
      ) : filteredNotices.length > 0 ? (
        <div className="space-y-2.5">
          {filteredNotices.map((notice, idx) => (
            <div key={`${notice.id}_${idx}`} className="oled-row rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-white">{notice.title}</h4>
                {notice.date && <span className="text-xs text-zinc-500">{notice.date}</span>}
              </div>
              {notice.description && (
                <p className="text-xs text-zinc-400">{notice.description}</p>
              )}
              {notice.pdfLink && (
                <button
                  onClick={() =>
                    onViewPdf({ title: notice.title, link: notice.pdfLink }, 'Notices', idx + 1)
                  }
                  className="btn-white-primary px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  View Attachment
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="p-8 text-center rounded-2xl oled-card space-y-2">
          <Bell className="w-8 h-8 text-zinc-600 mx-auto" />
          <p className="text-sm font-medium text-zinc-300">All Caught Up</p>
          <p className="text-xs text-zinc-400">
            Daily Current Affairs and Monthly Magazines are updated inside the tabs above.
          </p>
        </div>
      )}
    </div>
  );
};
