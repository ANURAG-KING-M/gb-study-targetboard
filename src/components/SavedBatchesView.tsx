import React from 'react';
import { ArrowLeft, Heart, BookOpen, Trash2 } from 'lucide-react';
import { Course } from '../types';
import { CourseCard } from './CourseCard';

interface SavedBatchesViewProps {
  savedCourses: Course[];
  onSelectCourse: (course: Course) => void;
  onToggleSave: (course: Course) => void;
  onBack: () => void;
  onClearAll: () => void;
}

export const SavedBatchesView: React.FC<SavedBatchesViewProps> = ({
  savedCourses,
  onSelectCourse,
  onToggleSave,
  onBack,
  onClearAll
}) => {
  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 space-y-6">
      {/* Top Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <button
          onClick={onBack}
          className="min-h-[40px] flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#0d0d10] hover:bg-zinc-900 text-zinc-200 border border-white/10 text-xs sm:text-sm font-medium transition cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 text-zinc-300" />
          <span>Back to All Batches</span>
        </button>

        {savedCourses.length > 0 && (
          <button
            onClick={onClearAll}
            className="min-h-[40px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0d0d10] hover:bg-rose-950/60 text-rose-300 border border-rose-500/25 text-xs font-medium transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear All Saved</span>
          </button>
        )}
      </div>

      {/* Title */}
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl bg-[#221a09] border border-[#4a3810] text-amber-400 flex items-center justify-center shrink-0">
          <Heart className="w-5 h-5 fill-current" />
        </div>
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white font-heading">
            Saved Batches ({savedCourses.length})
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400">
            Quickly open your bookmarked batches anytime.
          </p>
        </div>
      </div>

      {/* Grid of Saved Courses */}
      {savedCourses.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {savedCourses.map((course, idx) => (
            <CourseCard
              key={course.id}
              course={course}
              onSelect={onSelectCourse}
              isSaved={true}
              onToggleSave={onToggleSave}
              accentIndex={idx}
            />
          ))}
        </div>
      ) : (
        <div className="p-10 text-center rounded-2xl oled-card max-w-lg mx-auto space-y-4">
          <Heart className="w-11 h-11 text-zinc-600 mx-auto" />
          <h3 className="text-base font-semibold text-white font-heading">No Saved Batches Yet</h3>
          <p className="text-xs sm:text-sm text-zinc-400">
            Tap the heart icon on any batch card to pin it here for quick access.
          </p>
          <button
            onClick={onBack}
            className="btn-white-primary py-2.5 px-6 rounded-xl font-semibold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer"
          >
            <BookOpen className="w-4 h-4" />
            <span>Browse All Batches</span>
          </button>
        </div>
      )}
    </div>
  );
};
