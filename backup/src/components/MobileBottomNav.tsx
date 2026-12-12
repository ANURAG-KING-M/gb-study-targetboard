import React from 'react';
import { Home, Search, Heart, Radio, Newspaper } from 'lucide-react';

interface MobileBottomNavProps {
  currentView: 'home' | 'course' | 'saved' | 'live' | 'updates';
  onHomeClick: () => void;
  onSearchClick: () => void;
  onSavedClick: () => void;
  onLiveClick?: () => void;
  onUpdatesClick?: () => void;
  onTelegramClick?: () => void;
  onWhatsAppClick?: () => void;
  savedCount: number;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  currentView,
  onHomeClick,
  onSearchClick,
  onSavedClick,
  onLiveClick,
  onUpdatesClick,
  savedCount
}) => {
  // Hide bottom bar inside course detail so the study view stays clean
  if (currentView === 'course') return null;

  return (
    <nav className="sm:hidden fixed bottom-0 left-0 right-0 z-40 bg-black/95 backdrop-blur-md border-t border-white/10 px-1.5 py-1 grid grid-cols-5 items-center">
      {/* Home / Batches */}
      <button
        onClick={onHomeClick}
        className={`min-h-[44px] flex flex-col items-center justify-center rounded-xl transition cursor-pointer ${
          currentView === 'home' ? 'text-white font-semibold' : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        <Home className="w-5 h-5 mb-0.5" />
        <span className="text-[10px]">Batches</span>
      </button>

      {/* Live Classes */}
      <button
        onClick={onLiveClick}
        className={`min-h-[44px] flex flex-col items-center justify-center rounded-xl transition cursor-pointer ${
          currentView === 'live' ? 'text-rose-400 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        <Radio className="w-5 h-5 mb-0.5" />
        <span className="text-[10px]">Live</span>
      </button>

      {/* Daily Updates / CA */}
      <button
        onClick={onUpdatesClick}
        className={`min-h-[44px] flex flex-col items-center justify-center rounded-xl transition cursor-pointer ${
          currentView === 'updates' ? 'text-amber-400 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        <Newspaper className="w-5 h-5 mb-0.5" />
        <span className="text-[10px]">Updates</span>
      </button>

      {/* Search */}
      <button
        onClick={onSearchClick}
        className="min-h-[44px] flex flex-col items-center justify-center rounded-xl text-zinc-500 hover:text-zinc-300 transition cursor-pointer"
      >
        <Search className="w-5 h-5 mb-0.5" />
        <span className="text-[10px]">Search</span>
      </button>

      {/* Saved */}
      <button
        onClick={onSavedClick}
        className={`relative min-h-[44px] flex flex-col items-center justify-center rounded-xl transition cursor-pointer ${
          currentView === 'saved' ? 'text-white font-semibold' : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        <Heart className={`w-5 h-5 mb-0.5 ${savedCount > 0 ? 'fill-amber-400 text-amber-400' : ''}`} />
        <span className="text-[10px]">Saved</span>
        {savedCount > 0 && (
          <span className="absolute top-1 right-3.5 px-1 min-w-[16px] text-center text-[9px] font-bold bg-zinc-800 text-zinc-100 rounded-full border border-white/15">
            {savedCount}
          </span>
        )}
      </button>
    </nav>
  );
};

