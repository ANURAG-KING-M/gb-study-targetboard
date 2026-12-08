import React, { useState, useEffect, useRef } from 'react';
import { Search, Video, FileText, ArrowRight, Folder } from 'lucide-react';
import { Course, SearchIndexItem } from '../types';

interface GlobalSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  courses: Course[];
  onSelectCourse: (course: Course) => void;
  onPlayLecture: (course: Course, lecture: { title: string; asset?: string }, index: number) => void;
  onViewPdfNote: (course: Course, pdf: { title: string }, index: number) => void;
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  isOpen,
  onClose,
  courses,
  onSelectCourse,
  onPlayLecture,
  onViewPdfNote
}) => {
  const [query, setQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState<SearchIndexItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 50);
      if (searchIndex.length === 0) {
        fetch('/data/search_index.json')
          .then(res => res.json())
          .then(data => setSearchIndex(data))
          .catch(err => console.warn('Could not load search index:', err));
      }
    } else {
      setQuery('');
    }
  }, [isOpen, searchIndex.length]);

  if (!isOpen) return null;

  const cleanQuery = query.trim().toLowerCase();

  const matchedCourses = cleanQuery
    ? courses.filter(c =>
        c.name.toLowerCase().includes(cleanQuery) ||
        (c.group && c.group.toLowerCase().includes(cleanQuery))
      )
    : courses.slice(0, 6);

  const matchedLectures: Array<{
    course: Course;
    title: string;
    asset?: string;
    path: string;
    type: 'video' | 'pdf';
  }> = [];

  if (cleanQuery && searchIndex.length > 0) {
    for (const item of searchIndex) {
      if (matchedLectures.length >= 20) break;
      const courseObj = courses.find(c => c.id === item.id) || (item as unknown as Course);
      if (item.sampleLectures) {
        for (const lec of item.sampleLectures) {
          if (lec.title.toLowerCase().includes(cleanQuery)) {
            matchedLectures.push({
              course: courseObj,
              title: lec.title,
              asset: lec.asset,
              path: lec.path,
              type: lec.type
            });
            if (matchedLectures.length >= 20) break;
          }
        }
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-10 sm:pt-16 px-3 sm:px-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#09090b] rounded-2xl border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Bar */}
        <div className="p-3.5 sm:p-4 bg-[#0d0d10] border-b border-white/10 flex items-center gap-3">
          <Search className="w-5 h-5 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search batches, 10th matric, 12th science, physics..."
            className="w-full bg-transparent text-white placeholder-zinc-500 text-sm sm:text-base focus:outline-none"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="p-1 rounded-lg text-zinc-400 hover:text-white cursor-pointer"
              aria-label="Clear"
            >
              ✕
            </button>
          )}
          <button
            onClick={onClose}
            className="px-2.5 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white border border-white/10 transition text-xs font-mono cursor-pointer"
          >
            ESC
          </button>
        </div>

        {/* Results List */}
        <div className="p-4 overflow-y-auto space-y-5 flex-1">
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <Folder className="w-3.5 h-3.5" />
                <span>Batches ({matchedCourses.length})</span>
              </span>
              {!cleanQuery && (
                <span className="text-[11px] text-zinc-500">Featured Batches</span>
              )}
            </div>

            {matchedCourses.length > 0 ? (
              <div className="space-y-2">
                {matchedCourses.map(c => (
                  <div
                    key={c.id}
                    onClick={() => {
                      onSelectCourse(c);
                      onClose();
                    }}
                    className="oled-row flex items-center justify-between gap-3 p-2.5 rounded-xl cursor-pointer group"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={c.thumbnail || 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg'}
                        alt={c.name}
                        className="w-11 h-11 rounded-lg object-cover border border-white/10 shrink-0"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg';
                        }}
                      />
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-white truncate">
                          {c.name}
                        </p>
                        <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                          {c.group ? `${c.group} · ` : ''}{c.total_videos || 0} videos · {c.total_pdfs || 0} notes
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-zinc-500 group-hover:text-white group-hover:translate-x-0.5 transition shrink-0" />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-500 py-2">No batches found matching "{query}"</p>
            )}
          </div>

          {cleanQuery && (
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300 flex items-center gap-1.5">
                  <Video className="w-3.5 h-3.5 text-amber-400" />
                  <span>Lectures & Notes ({matchedLectures.length})</span>
                </span>
              </div>

              {matchedLectures.length > 0 ? (
                <div className="space-y-2">
                  {matchedLectures.map((lec, idx) => (
                    <div
                      key={idx}
                      onClick={() => {
                        onClose();
                        if (lec.type === 'video' && lec.asset) {
                          onPlayLecture(lec.course, { title: lec.title, asset: lec.asset }, idx + 1);
                        } else {
                          onViewPdfNote(lec.course, { title: lec.title }, idx + 1);
                        }
                      }}
                      className="oled-row flex items-center justify-between gap-3 p-2.5 rounded-xl cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          lec.type === 'video'
                            ? 'bg-zinc-900 border border-white/10 text-amber-400'
                            : 'bg-emerald-950/60 border border-emerald-500/30 text-emerald-400'
                        }`}>
                          {lec.type === 'video' ? <Video className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-medium text-white truncate">
                            {lec.title}
                          </p>
                          <p className="text-[11px] text-zinc-400 truncate">
                            {lec.course.name} {lec.path ? `· ${lec.path}` : ''}
                          </p>
                        </div>
                      </div>

                      <span className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg shrink-0 ${
                        lec.type === 'video'
                          ? 'bg-white text-black'
                          : 'bg-zinc-900 border border-white/15 text-zinc-200'
                      }`}>
                        {lec.type === 'video' ? 'Play' : 'Read'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-zinc-500 py-2">
                  No individual lectures matched "{query}".
                </p>
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 bg-[#0d0d10] border-t border-white/10 flex items-center justify-between text-[11px] text-zinc-500">
          <span>Search across {courses.length} L2R STUDY Batches</span>
          <span className="hidden sm:inline">Press ESC to close</span>
        </div>
      </div>
    </div>
  );
};
