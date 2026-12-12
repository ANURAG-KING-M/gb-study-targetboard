import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  Folder,
  ChevronRight,
  Video,
  FileText,
  Play,
  Heart,
  Send,
  MessageCircle,
  Search,
  BookOpen,
  X,
  ChevronLeft,
  Volume2,
  Maximize2,
  AlertCircle,
  RefreshCw,
  ShieldCheck,
  Radio,
  ExternalLink,
  RotateCw,
  Calendar,
  Clock,
  Bell
} from 'lucide-react';
import {
  Course,
  CourseDetailResponse,
  TreeNode,
  LectureVideo,
  LecturePdf,
  ActiveVideoState,
  LiveClassItem
} from '../types';
import { StreamPlayer } from './StreamPlayer';

interface CourseDetailViewProps {
  course: Course;
  detailData: CourseDetailResponse | null;
  loading: boolean;
  detailError?: string;
  onRetryDetail?: () => void;
  loadingFolder?: boolean;
  folderError?: string;
  onOpenFolder?: (node: TreeNode) => void;
  onRetryFolder?: (node: TreeNode) => void;
  onBack: () => void;
  isSaved: boolean;
  onToggleSave: (course: Course) => void;
  onPlayVideo: (video: LectureVideo, chapterTitle: string, index: number) => void;
  onViewPdf: (pdf: LecturePdf, chapterTitle: string, index: number) => void;
  onJoinTelegram: () => void;
  onJoinWhatsApp?: () => void;
  activeVideo?: ActiveVideoState | null;
  onCloseActiveVideo?: () => void;
  onExpandVideoModal?: () => void;
  onNextLecture?: () => void;
  onPrevLecture?: () => void;
  onRetryVideo?: () => void;
  onOpenLogin?: () => void;
  hasNext?: boolean;
  hasPrev?: boolean;
}

function getRecursiveStats(node: TreeNode): { videos: number; pdfs: number; tests: number; subfolders: number } {
  let videos = node.videos?.length || 0;
  let pdfs = node.pdfs?.length || 0;
  let tests = node.tests?.length || 0;
  const children = node.children || [];
  let subfolders = children.length;

  for (const child of children) {
    const sub = getRecursiveStats(child);
    videos += sub.videos;
    pdfs += sub.pdfs;
    tests += sub.tests;
    subfolders += sub.subfolders;
  }

  return { videos, pdfs, tests, subfolders };
}

function formatFolderSubtitle(node: TreeNode): string {
  const stats = getRecursiveStats(node);
  const parts: string[] = [];
  if (stats.videos > 0) parts.push(`${stats.videos} videos`);
  if (stats.pdfs > 0) parts.push(`${stats.pdfs} notes`);
  if (parts.length === 0 && (node.children?.length || 0) > 0) {
    parts.push(`${node.children!.length} folders`);
  }
  if (parts.length === 0 && node.total_items) {
    parts.push(`${node.total_items} items`);
  }
  if (parts.length === 0) {
    parts.push('Open folder');
  }
  return parts.join(' • ');
}

export const CourseDetailView: React.FC<CourseDetailViewProps> = ({
  course,
  detailData,
  loading,
  detailError,
  onRetryDetail,
  loadingFolder = false,
  folderError,
  onOpenFolder,
  onRetryFolder,
  onBack,
  isSaved,
  onToggleSave,
  onPlayVideo,
  onViewPdf,
  onJoinTelegram,
  onJoinWhatsApp,
  activeVideo,
  onCloseActiveVideo,
  onExpandVideoModal,
  onNextLecture,
  onPrevLecture,
  onRetryVideo,
  onOpenLogin,
  hasNext,
  hasPrev
}) => {
  const [sectionTab, setSectionTab] = useState<'live' | 'content' | 'pdf'>('content');
  const [folderPathIds, setFolderPathIds] = useState<string[]>([]);
  const [mediaTab, setMediaTab] = useState<'videos' | 'pdfs'>('videos');
  const [localSearch, setLocalSearch] = useState<string>('');
  const [playerError, setPlayerError] = useState<string>('');

  // Reset folder drill-down when switching batches
  useEffect(() => {
    setFolderPathIds([]);
    setSectionTab('content');
    setLocalSearch('');
  }, [course.id]);

  // Auto-scroll smoothly to inline video player when lecture starts
  useEffect(() => {
    setPlayerError('');
    if (activeVideo && activeVideo.assetId) {
      setTimeout(() => {
        const el = document.getElementById('active-video-player');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, 50);
    }
  }, [activeVideo?.assetId, activeVideo?.embedUrl, activeVideo?.error, activeVideo?.loading]);

  const tree = detailData?.tree || [];

  // Resolve current breadcrumb path nodes from tree
  const pathNodes = useMemo(() => {
    const resolved: TreeNode[] = [];
    let currentList = tree;
    for (const id of folderPathIds) {
      const found = currentList.find((n) => n.id === id);
      if (!found) break;
      resolved.push(found);
      currentList = found.children || [];
    }
    return resolved;
  }, [tree, folderPathIds]);

  const currentFolder = pathNodes.length > 0 ? pathNodes[pathNodes.length - 1] : null;
  const visibleSubfolders = currentFolder ? currentFolder.children || [] : tree;
  const currentVideos = currentFolder?.videos || [];
  const currentPdfs = currentFolder?.pdfs || [];

  // Auto-select Videos or Notes tab depending on what exists in the opened folder
  useEffect(() => {
    if (currentVideos.length > 0) {
      setMediaTab('videos');
    } else if (currentPdfs.length > 0) {
      setMediaTab('pdfs');
    }
  }, [currentFolder?.id, currentVideos.length, currentPdfs.length]);

  // Flatten live lectures and PDFs across the batch tree for Live / PDF tabs
  const { liveLectures, allPdfs, searchResults } = useMemo(() => {
    const lives: Array<{ video: LectureVideo; chapter: string }> = [];
    const pdfs: Array<{ pdf: LecturePdf; chapter: string }> = [];
    const matchedFolders: Array<{ node: TreeNode; pathIds: string[]; pathLabel: string }> = [];
    const matchedVideos: Array<{ video: LectureVideo; chapter: string }> = [];
    const matchedPdfs: Array<{ pdf: LecturePdf; chapter: string }> = [];

    const q = localSearch.trim().toLowerCase();

    function walk(nodes: TreeNode[], ancestorIds: string[], ancestorNames: string[]) {
      for (const node of nodes) {
        const nextIds = [...ancestorIds, node.id];
        const nextNames = [...ancestorNames, node.name];
        const chapterLabel = nextNames.join(' › ');

        if (q && node.name.toLowerCase().includes(q)) {
          matchedFolders.push({ node, pathIds: nextIds, pathLabel: chapterLabel });
        }

        for (const v of node.videos || []) {
          if (v.isLive || /\blive\b|लाइव/i.test(v.title)) {
            lives.push({ video: v, chapter: chapterLabel });
          }
          if (q && v.title.toLowerCase().includes(q)) {
            matchedVideos.push({ video: v, chapter: chapterLabel });
          }
        }

        for (const p of node.pdfs || []) {
          pdfs.push({ pdf: p, chapter: chapterLabel });
          if (q && p.title.toLowerCase().includes(q)) {
            matchedPdfs.push({ pdf: p, chapter: chapterLabel });
          }
        }

        if (node.children && node.children.length > 0) {
          walk(node.children, nextIds, nextNames);
        }
      }
    }

    walk(tree, [], []);

    const batchLiveClasses: LiveClassItem[] = Array.isArray(detailData?.liveClasses)
      ? detailData.liveClasses
      : [];
    const seenLiveAssets = new Set<string>(batchLiveClasses.map((l) => l.asset).filter(Boolean));
    const combinedLives: Array<{
      video: LectureVideo;
      chapter: string;
      liveStatus?: 'live' | 'upcoming' | 'recorded';
      dateAndTime?: string;
      duration?: string;
      pdfLink?: string;
    }> = [
      ...batchLiveClasses.map((lc) => ({
        video: {
          title: lc.title,
          asset: lc.asset,
          isLive: lc.isLive,
          streamUrl: lc.streamUrl,
          streamType: lc.streamType,
          fallbackUrls: lc.fallbackUrls
        },
        chapter: lc.courseName || course.name,
        liveStatus: lc.liveStatus,
        dateAndTime: lc.dateAndTime,
        duration: lc.duration,
        pdfLink: lc.pdfLink
      })),
      ...lives.filter((l) => !seenLiveAssets.has(l.video.asset))
    ];

    return {
      liveLectures: combinedLives,
      allPdfs: pdfs,
      searchResults: { matchedFolders, matchedVideos, matchedPdfs }
    };
  }, [tree, localSearch, detailData?.liveClasses, course.name]);

  const handleOpenFolder = (node: TreeNode) => {
    setFolderPathIds((prev) => [...prev, node.id]);
    onOpenFolder?.(node);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBreadcrumbClick = (depthIndex: number) => {
    if (depthIndex < 0) {
      setFolderPathIds([]);
    } else {
      const targetNode = pathNodes[depthIndex];
      setFolderPathIds((prev) => prev.slice(0, depthIndex + 1));
      if (targetNode) {
        onOpenFolder?.(targetNode);
      }
    }
  };

  const currentChapterTitle = pathNodes.map((n) => n.name).join(' > ') || course.name;

  return (
    <div className="min-h-screen bg-black text-zinc-100 pb-12">
      {/* Compact Sticky Batch Header matching Screenshot 1 */}
      <header className="sticky top-0 z-40 bg-black/95 backdrop-blur-md border-b border-white/10">
        <div className="max-w-5xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => {
                if (folderPathIds.length > 0 && sectionTab === 'content' && !localSearch) {
                  setFolderPathIds((prev) => prev.slice(0, -1));
                } else {
                  onBack();
                }
              }}
              className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center rounded-xl text-white hover:bg-zinc-900 transition cursor-pointer shrink-0"
              title={folderPathIds.length > 0 ? 'Go Back' : 'Back to All Batches'}
              aria-label="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <h1 className="text-[15px] sm:text-lg font-semibold text-white font-heading truncate">
              {currentFolder ? currentFolder.name : course.name}
            </h1>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => onToggleSave(course)}
              className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl transition cursor-pointer ${
                isSaved ? 'text-amber-400 hover:bg-zinc-900' : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
              }`}
              title={isSaved ? 'Saved Batch' : 'Save Batch'}
              aria-label="Bookmark Batch"
            >
              <Heart className={`w-4 h-4 ${isSaved ? 'fill-amber-400' : ''}`} />
            </button>

            {onRetryDetail && (
              <button
                onClick={onRetryDetail}
                disabled={loading}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-zinc-200 hover:bg-zinc-900 transition cursor-pointer disabled:opacity-50"
                title="Refresh Batch Content"
                aria-label="Refresh Batch Content"
              >
                <RotateCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-400' : ''}`} />
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-3.5 sm:px-6 pt-4 space-y-5">
        {/* 3-Tab Segmented Switcher: Live | Content | Test */}
        <div className="bg-[#0a0a0d] border border-white/10 rounded-xl p-1 grid grid-cols-3 gap-1">
          <button
            onClick={() => setSectionTab('live')}
            className={`min-h-[40px] rounded-lg text-xs sm:text-sm flex items-center justify-center gap-2 transition cursor-pointer ${
              sectionTab === 'live'
                ? 'bg-[#1a1a1f] border border-white/15 text-white font-semibold'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent font-medium'
            }`}
          >
            <Radio className="w-4 h-4 text-rose-400" />
            <span>Live</span>
          </button>

          <button
            onClick={() => setSectionTab('content')}
            className={`min-h-[40px] rounded-lg text-xs sm:text-sm flex items-center justify-center gap-2 transition cursor-pointer ${
              sectionTab === 'content'
                ? 'bg-[#1a1a1f] border border-white/15 text-white font-semibold'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent font-medium'
            }`}
          >
            <Folder className="w-4 h-4 text-amber-400" />
            <span>Content</span>
          </button>

          <button
            onClick={() => setSectionTab('pdf')}
            className={`min-h-[40px] rounded-lg text-xs sm:text-sm flex items-center justify-center gap-2 transition cursor-pointer ${
              sectionTab === 'pdf'
                ? 'bg-[#1a1a1f] border border-white/15 text-white font-semibold'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent font-medium'
            }`}
          >
            <FileText className="w-4 h-4 text-sky-400" />
            <span>PDF</span>
          </button>
        </div>

        {/* INLINE VIDEO PLAYER (Preserved identically with OLED chrome) */}
        {activeVideo && activeVideo.assetId && (() => {
          const rawSrc = (activeVideo.embedUrl || activeVideo.videoUrl || '').trim();
          const playerSrc =
            /^https?:\/\//i.test(rawSrc) || (rawSrc.startsWith('/api/') && !rawSrc.startsWith('//'))
              ? rawSrc
              : '';
          const externalSafeUrl = [rawSrc, ...(activeVideo.fallbackUrls || [])].find((u) =>
            /^https?:\/\//i.test(String(u || '').trim())
          );
          const displayError =
            activeVideo.error ||
            (playerError ? `${playerError} Please retry or sign in with Parmar Academy.` : '');

          return (
            <div
              id="active-video-player"
              className="rounded-2xl overflow-hidden bg-[#09090b] border border-white/15 shadow-2xl scroll-mt-16"
            >
              <div className="px-4 py-3 bg-[#0d0d10] border-b border-white/10 flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-zinc-400">
                    <span className="font-semibold text-amber-400">
                      {activeVideo.index ? `Lecture #${activeVideo.index}` : 'Now Playing'}
                    </span>
                    <span className="truncate">{activeVideo.courseTitle || course.name}</span>
                  </div>
                  <h3 className="text-sm sm:text-base font-semibold text-white font-heading truncate mt-0.5">
                    {activeVideo.title}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {onExpandVideoModal && (
                    <button
                      onClick={onExpandVideoModal}
                      className="min-h-[36px] px-3 rounded-xl bg-white hover:bg-zinc-200 text-black text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                      title="Expand to Theater Player"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>Theater</span>
                    </button>
                  )}
                  {hasPrev && onPrevLecture && (
                    <button
                      onClick={onPrevLecture}
                      className="min-h-[36px] px-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 text-xs font-medium flex items-center gap-1 cursor-pointer transition"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span className="hidden sm:inline">Prev</span>
                    </button>
                  )}
                  {hasNext && onNextLecture && (
                    <button
                      onClick={onNextLecture}
                      className="min-h-[36px] px-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 text-xs font-medium flex items-center gap-1 cursor-pointer transition"
                    >
                      <span className="hidden sm:inline">Next</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                  {onCloseActiveVideo && (
                    <button
                      onClick={onCloseActiveVideo}
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white border border-white/10 cursor-pointer transition"
                      title="Close Player"
                      aria-label="Close Player"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="relative aspect-video w-full bg-black flex items-center justify-center overflow-hidden">
                {activeVideo.loading ? (
                  <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                    <div className="w-9 h-9 border-2 border-white/20 border-t-amber-400 rounded-full animate-spin" />
                    <p className="text-sm font-medium text-zinc-200 font-heading">
                      Loading lecture stream...
                    </p>
                    <p className="text-xs text-zinc-500 truncate max-w-xs">
                      {activeVideo.title}
                    </p>
                  </div>
                ) : displayError || !playerSrc ? (
                  <div className="flex flex-col items-center justify-center gap-4 p-6 text-center max-w-md mx-auto">
                    <div className="w-11 h-11 rounded-xl bg-zinc-900 border border-white/10 flex items-center justify-center text-rose-400">
                      <AlertCircle className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-sm sm:text-base font-semibold text-white font-heading">
                        Stream Unavailable
                      </h4>
                      <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                        {displayError || 'Unable to resolve a playable in-app video stream for this lecture.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2.5">
                      {activeVideo.requiresAuth && onOpenLogin && (
                        <button
                          onClick={onOpenLogin}
                          className="btn-white-primary py-2 px-4 rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <ShieldCheck className="w-4 h-4" />
                          <span>Sign In with Parmar Academy</span>
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setPlayerError('');
                          onRetryVideo?.();
                        }}
                        className="py-2 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Retry Stream</span>
                      </button>
                      {externalSafeUrl && (
                        <a
                          href={externalSafeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="py-2 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 text-xs font-medium transition"
                        >
                          Open Direct Link
                        </a>
                      )}
                    </div>
                  </div>
                ) : (
                  <StreamPlayer
                    primarySrc={playerSrc}
                    fallbackUrls={activeVideo.fallbackUrls}
                    streamType={activeVideo.streamType}
                    title={activeVideo.title}
                    onPlaybackError={(reason) =>
                      setPlayerError(reason || 'Unable to load the video stream inside the player.')
                    }
                  />
                )}
              </div>
            </div>
          );
        })()}

        {/* LOADING / ERROR STATES */}
        {loading ? (
          <div className="p-10 text-center rounded-2xl oled-card space-y-3">
            <div className="w-8 h-8 border-2 border-white/20 border-t-amber-400 rounded-full animate-spin mx-auto" />
            <p className="text-zinc-300 font-medium text-sm">Loading batch folders, videos, and notes...</p>
          </div>
        ) : detailError ? (
          <div className="p-8 text-center rounded-2xl oled-card border border-rose-500/30 space-y-3">
            <AlertCircle className="w-9 h-9 text-rose-400 mx-auto" />
            <h4 className="text-base font-semibold text-white">Failed to Load Batch Content</h4>
            <p className="text-xs text-zinc-400 max-w-md mx-auto">{detailError}</p>
            {onRetryDetail && (
              <button
                onClick={onRetryDetail}
                className="btn-white-primary py-2 px-5 rounded-xl font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            )}
          </div>
        ) : sectionTab === 'live' ? (
          /* LIVE TAB */
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-rose-400 text-sm font-semibold">
              <Radio className="w-4 h-4" />
              <span>Live &amp; Streamed Sessions ({liveLectures.length})</span>
            </div>

            {liveLectures.length > 0 ? (
              <div className="space-y-2.5">
                {liveLectures.map((item, idx) => {
                  const isCurrent = activeVideo?.assetId === item.video.asset;
                  return (
                    <div
                      key={`${item.video.asset}_${idx}`}
                      onClick={() => onPlayVideo(item.video, item.chapter, idx + 1)}
                      className={`oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer ${
                        isCurrent ? 'border-amber-400/50 bg-[#15130d]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-rose-950/70 border border-rose-500/30 text-rose-400 flex items-center justify-center shrink-0">
                          <Radio className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            {item.liveStatus === 'live' && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold uppercase tracking-wider">
                                LIVE
                              </span>
                            )}
                            {item.liveStatus === 'upcoming' && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500 text-black text-[10px] font-bold uppercase tracking-wider">
                                UPCOMING
                              </span>
                            )}
                            {item.dateAndTime && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
                                <Clock className="w-3 h-3" />
                                <span>{item.dateAndTime}</span>
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-semibold text-white truncate mt-0.5">{item.video.title}</p>
                          <p className="text-xs text-zinc-400 truncate mt-0.5">{item.chapter}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {item.pdfLink && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onViewPdf(
                                { title: `${item.video.title} - Notes`, link: item.pdfLink },
                                item.chapter,
                                idx + 1
                              );
                            }}
                            className="px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 text-xs font-semibold cursor-pointer hidden sm:inline-flex"
                          >
                            PDF
                          </button>
                        )}
                        <button className="btn-white-primary px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 flex items-center gap-1.5 cursor-pointer">
                          <Play className="w-3 h-3 fill-current" />
                          <span>{isCurrent ? 'Playing' : 'Watch'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-8 text-center rounded-2xl oled-card space-y-3">
                <Radio className="w-9 h-9 text-zinc-600 mx-auto" />
                <h4 className="text-base font-semibold text-white">No Live Stream Scheduled</h4>
                <p className="text-xs text-zinc-400 max-w-md mx-auto">
                  All recorded lectures and panel notes for this batch are available inside the Content tab.
                </p>
                <button
                  onClick={() => setSectionTab('content')}
                  className="btn-white-primary py-2 px-5 rounded-xl font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Folder className="w-3.5 h-3.5" />
                  <span>Browse Content Folders</span>
                </button>
              </div>
            )}

            {Array.isArray(detailData?.dailyUpdates) && detailData.dailyUpdates.length > 0 && (
              <div className="pt-2 space-y-2.5">
                <div className="flex items-center gap-2 text-amber-400 text-sm font-semibold">
                  <Bell className="w-4 h-4" />
                  <span>Batch Announcements &amp; Updates ({detailData.dailyUpdates.length})</span>
                </div>
                {detailData.dailyUpdates.map((notice, idx) => (
                  <div key={`${notice.id}_${idx}`} className="p-4 rounded-2xl oled-card space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                      <span className="font-semibold text-amber-400">{notice.author || 'Parmar Academy'}</span>
                      {notice.addedOn && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          <span>{notice.addedOn}</span>
                        </span>
                      )}
                    </div>
                    <h4 className="text-sm font-semibold text-white">{notice.title}</h4>
                    {notice.summary && (
                      <p className="text-xs text-zinc-300 leading-relaxed whitespace-pre-line">{notice.summary}</p>
                    )}
                    {notice.links.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {notice.links.map((href, linkIdx) =>
                          /^https?:\/\//i.test(href) ? (
                            <a
                              key={`${href}_${linkIdx}`}
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="py-1.5 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-sky-300 text-xs font-medium inline-flex items-center gap-1.5"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>{notice.links.length > 1 ? `Link ${linkIdx + 1}` : 'Open Link'}</span>
                            </a>
                          ) : null
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : sectionTab === 'pdf' ? (
          /* PDF TAB */
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sky-400 text-sm font-semibold">
              <FileText className="w-4 h-4" />
              <span>PDF Notes ({allPdfs.length})</span>
            </div>

            {allPdfs.length > 0 ? (
              <div className="space-y-2.5">
                {allPdfs.map((item, idx) => (
                  <div
                    key={`${item.pdf.title}_${idx}`}
                    onClick={() => onViewPdf(item.pdf, item.chapter, idx + 1)}
                    className="oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-sky-950/70 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">
                          {item.pdf.title}
                        </p>
                        <p className="text-xs text-zinc-400 truncate mt-0.5">{item.chapter}</p>
                      </div>
                    </div>

                    <button className="px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/15 text-zinc-100 text-xs font-semibold shrink-0 flex items-center gap-1 cursor-pointer">
                      <span>Read</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center rounded-2xl oled-card space-y-3">
                <FileText className="w-9 h-9 text-zinc-600 mx-auto" />
                <h4 className="text-base font-semibold text-white">No PDFs Uploaded Yet</h4>
                <p className="text-xs text-zinc-400 max-w-md mx-auto">
                  Chapter PDFs and panel notes will appear here once added to this batch.
                </p>
              </div>
            )}
          </div>
        ) : (
          /* CONTENT TAB (Matches Screenshot 1 Folder List + Drill-Down) */
          <div className="space-y-5">
            {/* Breadcrumb bar when inside a subfolder */}
            {pathNodes.length > 0 && !localSearch && (
              <div className="flex items-center justify-between gap-2 flex-wrap bg-[#0a0a0d] border border-white/10 rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 flex-wrap text-xs text-zinc-400">
                  <button
                    onClick={() => handleBreadcrumbClick(-1)}
                    className="hover:text-white font-medium transition cursor-pointer"
                  >
                    All Folders
                  </button>
                  {pathNodes.map((node, idx) => (
                    <React.Fragment key={node.id}>
                      <ChevronRight className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                      <button
                        onClick={() => handleBreadcrumbClick(idx)}
                        className={`truncate max-w-[200px] cursor-pointer transition ${
                          idx === pathNodes.length - 1
                            ? 'text-amber-400 font-semibold'
                            : 'hover:text-white'
                        }`}
                      >
                        {node.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                {loadingFolder && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-400 font-medium">
                    <RotateCw className="w-3 h-3 animate-spin" />
                    <span>Syncing folder...</span>
                  </span>
                )}
              </div>
            )}

            {/* Compact Search inside batch */}
            {tree.length > 0 && (
              <div className="relative">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="Search folders, lectures, or PDF notes..."
                  className="w-full h-11 pl-10 pr-9 rounded-xl bg-[#0d0d10] border border-white/10 text-zinc-100 placeholder-zinc-500 text-xs sm:text-sm focus:outline-none focus:border-white/25"
                />
                {localSearch && (
                  <button
                    onClick={() => setLocalSearch('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white text-xs cursor-pointer"
                    aria-label="Clear search"
                  >
                    ✕
                  </button>
                )}
              </div>
            )}

            {localSearch.trim() ? (
              /* SEARCH RESULTS INSIDE BATCH */
              <div className="space-y-5">
                {searchResults.matchedFolders.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-amber-400 text-sm font-semibold">
                      <Folder className="w-4 h-4" />
                      <span>Folders ({searchResults.matchedFolders.length})</span>
                    </div>
                    {searchResults.matchedFolders.map((item) => (
                      <div
                        key={item.node.id}
                        onClick={() => {
                          setLocalSearch('');
                          setFolderPathIds(item.pathIds);
                          onOpenFolder?.(item.node);
                        }}
                        className="oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div className="w-11 h-11 rounded-xl bg-[#221a09] border border-[#4a3810] text-[#eab308] flex items-center justify-center shrink-0">
                            <Folder className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <h4 className="text-[15px] font-semibold text-white truncate">
                              {item.node.name}
                            </h4>
                            <p className="text-xs text-zinc-400 truncate mt-0.5">
                              {item.pathLabel}
                            </p>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                      </div>
                    ))}
                  </div>
                )}

                {searchResults.matchedVideos.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-zinc-200 text-sm font-semibold">
                      <Video className="w-4 h-4 text-amber-400" />
                      <span>Videos ({searchResults.matchedVideos.length})</span>
                    </div>
                    {searchResults.matchedVideos.map((item, idx) => {
                      const isCurrent = activeVideo?.assetId === item.video.asset;
                      return (
                        <div
                          key={`${item.video.asset}_${idx}`}
                          onClick={() => onPlayVideo(item.video, item.chapter, idx + 1)}
                          className={`oled-row rounded-2xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer ${
                            isCurrent ? 'border-amber-400/50 bg-[#15130d]' : ''
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                              isCurrent
                                ? 'bg-white text-black'
                                : 'bg-zinc-900 border border-white/10 text-zinc-300'
                            }`}>
                              {isCurrent ? <Volume2 className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-white truncate">{item.video.title}</p>
                              <p className="text-xs text-zinc-400 truncate mt-0.5">{item.chapter}</p>
                            </div>
                          </div>
                          <span className="btn-white-primary px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0">
                            {isCurrent ? 'Playing' : 'Play'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {searchResults.matchedPdfs.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-zinc-200 text-sm font-semibold">
                      <FileText className="w-4 h-4 text-emerald-400" />
                      <span>PDF Notes ({searchResults.matchedPdfs.length})</span>
                    </div>
                    {searchResults.matchedPdfs.map((item, idx) => (
                      <div
                        key={`${item.pdf.title}_${idx}`}
                        onClick={() => onViewPdf(item.pdf, item.chapter, idx + 1)}
                        className="oled-row rounded-2xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-emerald-950/60 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                            <FileText className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-white truncate">{item.pdf.title}</p>
                            <p className="text-xs text-zinc-400 truncate mt-0.5">{item.chapter}</p>
                          </div>
                        </div>
                        <span className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-white/10 text-zinc-200 text-xs font-semibold shrink-0">
                          Read
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {searchResults.matchedFolders.length === 0 &&
                  searchResults.matchedVideos.length === 0 &&
                  searchResults.matchedPdfs.length === 0 && (
                    <div className="p-8 text-center rounded-2xl oled-card">
                      <p className="text-sm text-zinc-400">
                        No folders, lectures, or notes matched "{localSearch}".
                      </p>
                    </div>
                  )}
              </div>
            ) : tree.length > 0 ? (
              <div className="space-y-5">
                {/* Subfolders List matching Screenshot 1 */}
                {visibleSubfolders.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-amber-400 text-sm font-semibold">
                      <Folder className="w-4 h-4" />
                      <span>Folders ({visibleSubfolders.length})</span>
                    </div>

                    <div className="space-y-2.5">
                      {visibleSubfolders.map((node) => (
                        <button
                          key={node.id}
                          onClick={() => handleOpenFolder(node)}
                          className="w-full text-left oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer min-h-[68px]"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div className="w-11 h-11 rounded-xl bg-[#221a09] border border-[#4a3810] text-[#eab308] flex items-center justify-center shrink-0">
                              <Folder className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                              <h4 className="text-[15px] font-semibold text-white font-heading truncate">
                                {node.name}
                              </h4>
                              <p className="text-xs text-zinc-400 mt-0.5 truncate">
                                {formatFolderSubtitle(node)}
                              </p>
                            </div>
                          </div>

                          <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Direct Videos & PDFs inside opened folder */}
                {(currentVideos.length > 0 || currentPdfs.length > 0) && (
                  <div className="space-y-3">
                    {currentVideos.length > 0 && currentPdfs.length > 0 && (
                      <div className="bg-[#0a0a0d] border border-white/10 rounded-xl p-1 grid grid-cols-2 gap-1 max-w-sm">
                        <button
                          onClick={() => setMediaTab('videos')}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                            mediaTab === 'videos'
                              ? 'bg-[#1a1a1f] border border-white/15 text-white'
                              : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                          }`}
                        >
                          <Video className="w-3.5 h-3.5 text-amber-400" />
                          <span>Videos ({currentVideos.length})</span>
                        </button>
                        <button
                          onClick={() => setMediaTab('pdfs')}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                            mediaTab === 'pdfs'
                              ? 'bg-[#1a1a1f] border border-white/15 text-white'
                              : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Notes ({currentPdfs.length})</span>
                        </button>
                      </div>
                    )}

                    {/* Videos List */}
                    {currentVideos.length > 0 && (mediaTab === 'videos' || currentPdfs.length === 0) && (
                      <div className="space-y-2.5">
                        {currentPdfs.length === 0 && (
                          <div className="flex items-center gap-2 text-zinc-200 text-sm font-semibold">
                            <Video className="w-4 h-4 text-amber-400" />
                            <span>Lectures ({currentVideos.length})</span>
                          </div>
                        )}
                        {currentVideos.map((video, vIdx) => {
                          const isCurrent = activeVideo?.assetId === video.asset;
                          return (
                            <div
                              key={`${video.asset}_${vIdx}`}
                              onClick={() => onPlayVideo(video, currentChapterTitle, vIdx + 1)}
                              className={`oled-row rounded-2xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer ${
                                isCurrent ? 'border-amber-400/50 bg-[#15130d]' : ''
                              }`}
                            >
                              <div className="flex items-center gap-3.5 min-w-0">
                                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition ${
                                  isCurrent
                                    ? 'bg-white text-black'
                                    : 'bg-zinc-900 border border-white/10 text-zinc-300'
                                }`}>
                                  {isCurrent ? (
                                    <Volume2 className="w-4 h-4" />
                                  ) : (
                                    <Play className="w-4 h-4 fill-current ml-0.5" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className={`text-sm font-medium truncate ${
                                    isCurrent ? 'text-amber-300 font-semibold' : 'text-white'
                                  }`}>
                                    {video.title}
                                  </p>
                                  <p className="text-xs text-zinc-400 mt-0.5">
                                    Lecture #{vIdx + 1}
                                  </p>
                                </div>
                              </div>

                              <button className={`px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 flex items-center gap-1.5 cursor-pointer ${
                                isCurrent
                                  ? 'bg-amber-400 text-black'
                                  : 'btn-white-primary'
                              }`}>
                                <Play className="w-3 h-3 fill-current" />
                                <span>{isCurrent ? 'Playing' : 'Play'}</span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* PDFs List */}
                    {currentPdfs.length > 0 && (mediaTab === 'pdfs' || currentVideos.length === 0) && (
                      <div className="space-y-2.5">
                        {currentVideos.length === 0 && (
                          <div className="flex items-center gap-2 text-zinc-200 text-sm font-semibold">
                            <FileText className="w-4 h-4 text-emerald-400" />
                            <span>Panel Notes ({currentPdfs.length})</span>
                          </div>
                        )}
                        {currentPdfs.map((pdf, pIdx) => (
                          <div
                            key={`${pdf.title}_${pIdx}`}
                            onClick={() => onViewPdf(pdf, currentChapterTitle, pIdx + 1)}
                            className="oled-row rounded-2xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="flex items-center gap-3.5 min-w-0">
                              <div className="w-10 h-10 rounded-xl bg-emerald-950/60 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-medium text-white truncate">
                                  {pdf.title}
                                </p>
                                <p className="text-xs text-zinc-400 mt-0.5">
                                  Panel Note #{pIdx + 1}
                                </p>
                              </div>
                            </div>

                            <button className="px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/15 text-zinc-100 text-xs font-semibold shrink-0 flex items-center gap-1 cursor-pointer">
                              <span>Read</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {folderError && currentFolder && (
                  <div className="p-4 rounded-2xl bg-rose-950/30 border border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-200">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      <span className="truncate">{folderError}</span>
                    </div>
                    {onRetryFolder && (
                      <button
                        onClick={() => onRetryFolder(currentFolder)}
                        className="px-3 py-1.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Retry</span>
                      </button>
                    )}
                  </div>
                )}

                {loadingFolder &&
                  visibleSubfolders.length === 0 &&
                  currentVideos.length === 0 &&
                  currentPdfs.length === 0 && (
                    <div className="p-8 text-center rounded-2xl oled-card space-y-3">
                      <div className="w-7 h-7 border-2 border-white/20 border-t-amber-400 rounded-full animate-spin mx-auto" />
                      <p className="text-xs sm:text-sm text-zinc-300 font-medium">
                        Fetching folder lectures, subfolders &amp; streams...
                      </p>
                    </div>
                  )}

                {!loadingFolder &&
                  visibleSubfolders.length === 0 &&
                  currentVideos.length === 0 &&
                  currentPdfs.length === 0 && (
                    <div className="p-8 text-center rounded-2xl oled-card space-y-3">
                      <BookOpen className="w-9 h-9 text-zinc-600 mx-auto" />
                      <p className="text-sm font-medium text-zinc-300">
                        {folderError ? 'Unable to load this folder right now.' : 'This folder is currently empty.'}
                      </p>
                      <div className="flex items-center justify-center gap-3">
                        {currentFolder && onRetryFolder && (
                          <button
                            onClick={() => onRetryFolder(currentFolder)}
                            className="px-3.5 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-xs text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Refresh Folder</span>
                          </button>
                        )}
                        <button
                          onClick={() => handleBreadcrumbClick(pathNodes.length - 2)}
                          className="text-xs text-amber-400 hover:underline cursor-pointer"
                        >
                          Go back
                        </button>
                      </div>
                    </div>
                  )}
              </div>
            ) : (
              <div className="p-10 text-center rounded-2xl oled-card space-y-3">
                <BookOpen className="w-10 h-10 text-zinc-600 mx-auto" />
                <h4 className="text-base font-semibold text-white">No Public Content Available Yet</h4>
                <p className="text-xs text-zinc-400 max-w-md mx-auto">
                  Lectures and panel notes for this batch will appear automatically once published, or sign in with an enrolled Parmar Academy OTP/password account to sync full batch folders.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  {onRetryDetail && (
                    <button
                      onClick={onRetryDetail}
                      className="py-2.5 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Refresh Batch</span>
                    </button>
                  )}
                  {onOpenLogin && (
                    <button
                      onClick={onOpenLogin}
                      className="btn-white-primary py-2.5 px-4 rounded-xl font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Sync Enrolled Account</span>
                    </button>
                  )}
                  <button
                    onClick={onJoinTelegram}
                    className="py-2.5 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Telegram</span>
                  </button>
                </div>
              </div>
            )}

            {/* Useful Links Section matching bottom of Screenshot 1 */}
            <div className="pt-2 space-y-2.5">
              <div className="flex items-center gap-2 text-sky-400 text-sm font-semibold">
                <ExternalLink className="w-4 h-4" />
                <span>Useful Links ({1 + (onJoinWhatsApp ? 1 : 0) + (onOpenLogin ? 1 : 0)})</span>
              </div>

              <button
                onClick={onJoinTelegram}
                className="w-full text-left oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-sky-950/70 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
                    <Send className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white">Telegram Channel</p>
                    <p className="text-xs text-zinc-400 mt-0.5">Get batch updates & PDF alerts</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
              </button>

              {onJoinWhatsApp && (
                <button
                  onClick={onJoinWhatsApp}
                  className="w-full text-left oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-emerald-950/70 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                      <MessageCircle className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white">WhatsApp Channel</p>
                      <p className="text-xs text-zinc-400 mt-0.5">Follow L2R STUDY on WhatsApp</p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                </button>
              )}

              {onOpenLogin && (
                <button
                  onClick={onOpenLogin}
                  className="w-full text-left oled-row rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-zinc-900 border border-white/10 text-zinc-300 flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white">Parmar Academy Student Sync</p>
                      <p className="text-xs text-zinc-400 mt-0.5">Sign in with OTP or password to sync enrolled batches</p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
