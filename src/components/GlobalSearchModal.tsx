import React, { useState, useEffect, useRef } from 'react';
import { Search, ArrowRight, Folder, CheckCircle2 } from 'lucide-react';
import { Course } from '../types';

interface GlobalSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  courses: Course[];
  onSelectCourse: (course: Course) => void;
  onPlayLecture?: (course: Course, lecture: { title: string; asset?: string }, index: number) => void;
  onViewPdfNote?: (course: Course, pdf: { title: string }, index: number) => void;
}

const DEFAULT_THUMB = 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg';

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  isOpen,
  onClose,
  courses,
  onSelectCourse
}) => {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 50);
    } else {
      setQuery('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const cleanQuery = query.trim().toLowerCase();

  const matchedCourses = cleanQuery
    ? courses.filter(c =>
        c.name.toLowerCase().includes(cleanQuery) ||
        Boolean(c.group && c.group.toLowerCase().includes(cleanQuery)) ||
        Boolean(c.description && c.description.toLowerCase().includes(cleanQuery))
      )
    : courses.slice(0, 8);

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
            placeholder="Search Parmar Academy batches, SSC, Railway, GK/GS, Maths..."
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
                <span>Parmar Academy Batches ({matchedCourses.length})</span>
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
                        src={c.thumbnail || DEFAULT_THUMB}
                        alt={c.name}
                        className="w-11 h-11 rounded-lg object-cover border border-white/10 shrink-0"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = DEFAULT_THUMB;
                        }}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-xs sm:text-sm font-semibold text-white truncate">
                            {c.name}
                          </p>
                          {c.enrolled && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                          {c.group || 'Parmar Academy'}
                          {c.enrolled ? ' · Enrolled' : ''}
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-zinc-500 group-hover:text-white group-hover:translate-x-0.5 transition shrink-0" />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-500 py-2">No Parmar Academy batches found matching "{query}"</p>
            )}
          </div>
        </div>

        <div className="px-4 py-2.5 bg-[#0d0d10] border-t border-white/10 flex items-center justify-between text-[11px] text-zinc-500">
          <span>Search across {courses.length} Parmar Academy Batches</span>
          <span className="hidden sm:inline">Press ESC to close</span>
        </div>
      </div>
    </div>
  );
};
