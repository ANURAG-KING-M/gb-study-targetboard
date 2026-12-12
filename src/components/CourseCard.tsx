import React from 'react';
import { Play, Heart, CheckCircle2 } from 'lucide-react';
import { Course } from '../types';

interface CourseCardProps {
  course: Course;
  onSelect: (course: Course) => void;
  isSaved: boolean;
  onToggleSave: (course: Course) => void;
  accentIndex?: number;
}

const ACCENTS = [
  {
    border: 'border-rose-500/25 hover:border-rose-400/45',
    glow: 'from-rose-500/10 via-transparent to-transparent',
    dot: 'bg-rose-400',
    label: 'text-rose-300/90'
  },
  {
    border: 'border-sky-500/25 hover:border-sky-400/45',
    glow: 'from-sky-500/10 via-transparent to-transparent',
    dot: 'bg-sky-400',
    label: 'text-sky-300/90'
  },
  {
    border: 'border-amber-500/25 hover:border-amber-400/45',
    glow: 'from-amber-500/10 via-transparent to-transparent',
    dot: 'bg-amber-400',
    label: 'text-amber-300/90'
  }
];

const DEFAULT_THUMB = 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg';

export const CourseCard: React.FC<CourseCardProps> = ({
  course,
  onSelect,
  isSaved,
  onToggleSave,
  accentIndex = 0
}) => {
  const thumbnail = course.thumbnail || DEFAULT_THUMB;
  const accent = ACCENTS[accentIndex % ACCENTS.length];
  const groupText = course.group ? course.group.trim() : '';

  return (
    <div
      className={`relative rounded-2xl bg-[#09090b] border ${accent.border} overflow-hidden flex flex-col transition-all duration-200 hover:bg-[#0d0d10]`}
    >
      {/* Subtle top edge ambient tint */}
      <div className={`pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b ${accent.glow}`} />

      <div className="relative p-3.5 sm:p-4 flex-1 flex flex-col justify-between gap-3.5">
        <div className="space-y-3">
          {/* Card Kicker Row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  course.unlockedForAll || course.enrolled ? 'bg-emerald-400' : accent.dot
                }`}
              />
              <span className={`text-[11px] font-semibold tracking-[0.2em] uppercase truncate ${accent.label}`}>
                L2R STUDY{groupText ? ` · ${groupText}` : ''}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(course.unlockedForAll || course.enrolled) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold uppercase tracking-wider">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{course.unlockedForAll ? 'Unlocked' : 'Enrolled'}</span>
                </span>
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSave(course);
                }}
                className={`min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl transition cursor-pointer ${
                  isSaved
                    ? 'text-amber-400 bg-zinc-900 border border-amber-400/30'
                    : 'text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900'
                }`}
                title={isSaved ? 'Remove from Saved' : 'Save Batch'}
                aria-label={isSaved ? 'Remove from Saved' : 'Save Batch'}
              >
                <Heart className={`w-4 h-4 ${isSaved ? 'fill-amber-400' : ''}`} />
              </button>
            </div>
          </div>

          {/* Inset Rounded Thumbnail */}
          <div
            onClick={() => onSelect(course)}
            className="aspect-[16/9] w-full rounded-xl overflow-hidden bg-black border border-white/10 cursor-pointer"
          >
            <img
              src={thumbnail}
              alt={course.name}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover object-center transition-transform duration-300 hover:scale-[1.02]"
              onError={(e) => {
                (e.target as HTMLImageElement).src = DEFAULT_THUMB;
              }}
            />
          </div>

          {/* Centered Batch Title */}
          <div className="text-center px-1 space-y-1">
            <h3
              onClick={() => onSelect(course)}
              className="text-[15px] sm:text-base font-semibold text-white font-heading hover:text-zinc-200 cursor-pointer line-clamp-2 leading-snug"
            >
              {course.name}
            </h3>
            {course.validity && (
              <p className="text-[11px] font-medium text-zinc-400 truncate">
                Validity: {course.validity}
              </p>
            )}
          </div>
        </div>

        {/* High-Contrast Solid White CTA Button */}
        <button
          onClick={() => onSelect(course)}
          className="btn-white-primary w-full h-11 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          <span>Enter Batch</span>
        </button>
      </div>
    </div>
  );
};
