import React from 'react';
import { Search, Heart, Send, MessageCircle, ArrowLeft, User, Radio, Newspaper } from 'lucide-react';
import { AuthUser } from '../utils/authSession';

interface NavbarProps {
  onSearchClick: () => void;
  onHomeClick: () => void;
  onSavedClick: () => void;
  onLiveClick?: () => void;
  onUpdatesClick?: () => void;
  onTelegramClick: () => void;
  onWhatsAppClick?: () => void;
  onLoginClick?: () => void;
  currentUser?: AuthUser | null;
  savedCount: number;
  currentView: 'home' | 'course' | 'saved' | 'live' | 'updates';
  courseName?: string;
  totalBatches?: number;
}

export const Navbar: React.FC<NavbarProps> = ({
  onSearchClick,
  onHomeClick,
  onSavedClick,
  onLiveClick,
  onUpdatesClick,
  onTelegramClick,
  onWhatsAppClick,
  onLoginClick,
  currentUser,
  savedCount,
  currentView,
  totalBatches
}) => {
  const userShortLabel = currentUser
    ? currentUser.phone && /^\d{4,}$/.test(currentUser.phone)
      ? `+91 ${currentUser.phone.slice(-4)}`
      : currentUser.name.split(' ')[0].slice(0, 12)
    : 'Login';

  return (
    <header className="sticky top-0 z-40 w-full oled-header">
      <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-2 sm:gap-4">
        {/* Left: Brand Logo + Tracked Wordmark */}
        <div className="flex items-center gap-2.5 shrink-0">
          {(currentView === 'saved' || currentView === 'live' || currentView === 'updates') && (
            <button
              onClick={onHomeClick}
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-white/10 transition cursor-pointer"
              title="Back to all batches"
              aria-label="Back to all batches"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={onHomeClick}
            className="flex items-center gap-2.5 cursor-pointer group select-none text-left min-h-[44px]"
          >
            <img
              src="https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg"
              alt="L2R STUDY Logo"
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg object-cover border border-white/15 shrink-0"
              onError={(e) => {
                (e.target as HTMLImageElement).src = 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg';
              }}
            />

            <span className="text-sm sm:text-base font-bold tracking-[0.22em] uppercase text-[#e6d59f] font-heading">
              L2R STUDY
            </span>
          </button>
        </div>

        {/* Center Desktop Quick Search */}
        <div className="flex-1 max-w-md mx-2 hidden md:block">
          <button
            onClick={onSearchClick}
            className="w-full flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#0d0d10] hover:bg-[#141418] border border-white/10 text-zinc-400 text-xs transition cursor-pointer"
          >
            <Search className="w-3.5 h-3.5 text-zinc-500" />
            <span className="truncate">
              Search {totalBatches ? `${totalBatches}` : 'all'} Parmar Academy batches...
            </span>
            <kbd className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-white/10 font-mono">
              Ctrl K
            </kbd>
          </button>
        </div>

        {/* Right: Live, Updates, Saved, Account */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {onLiveClick && (
            <button
              onClick={onLiveClick}
              className={`hidden sm:flex min-h-[38px] px-2.5 rounded-xl border text-xs items-center gap-1.5 transition cursor-pointer ${
                currentView === 'live'
                  ? 'bg-rose-500 text-white border-rose-400 font-semibold'
                  : 'bg-[#0d0d10] hover:bg-zinc-900 text-zinc-300 border-white/10'
              }`}
              title="Live Classes"
            >
              <Radio className="w-3.5 h-3.5 text-rose-400" />
              <span className="hidden lg:inline">Live</span>
            </button>
          )}

          {onUpdatesClick && (
            <button
              onClick={onUpdatesClick}
              className={`hidden sm:flex min-h-[38px] px-2.5 rounded-xl border text-xs items-center gap-1.5 transition cursor-pointer ${
                currentView === 'updates'
                  ? 'bg-amber-400 text-black border-amber-300 font-semibold'
                  : 'bg-[#0d0d10] hover:bg-zinc-900 text-zinc-300 border-white/10'
              }`}
              title="Current Affairs & Magazines"
            >
              <Newspaper className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden lg:inline">Updates</span>
            </button>
          )}

          {/* Saved Batches */}
          <button
            onClick={onSavedClick}
            className={`relative min-h-[38px] min-w-[38px] px-2.5 rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
              currentView === 'saved'
                ? 'bg-white text-black border-white font-semibold'
                : 'bg-[#0d0d10] hover:bg-zinc-900 text-zinc-300 border-white/10'
            }`}
            title="Saved Batches"
            aria-label="Saved Batches"
          >
            <Heart className={`w-4 h-4 ${savedCount > 0 ? (currentView === 'saved' ? 'fill-black text-black' : 'fill-amber-400 text-amber-400') : ''}`} />
            <span className="hidden lg:inline text-xs font-medium">Saved</span>
            {savedCount > 0 && (
              <span className={`text-[10px] font-bold px-1.5 rounded-full ${
                currentView === 'saved' ? 'bg-black text-white' : 'bg-zinc-800 text-zinc-200'
              }`}>
                {savedCount}
              </span>
            )}
          </button>

          {/* Login / Student Account */}
          {onLoginClick && (
            <button
              onClick={onLoginClick}
              className={`min-h-[38px] min-w-[38px] px-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
                currentUser
                  ? 'bg-[#0d0d10] hover:bg-zinc-900 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#0d0d10] hover:bg-zinc-900 text-zinc-300 border-white/10'
              }`}
              title={currentUser ? `Signed in: ${currentUser.name}` : 'Parmar Academy Login'}
              aria-label={currentUser ? `Signed in: ${currentUser.name}` : 'Parmar Academy Login'}
            >
              <User className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{userShortLabel}</span>
            </button>
          )}

          {/* Telegram */}
          <button
            onClick={onTelegramClick}
            className="hidden sm:flex min-h-[38px] px-3 rounded-xl bg-white hover:bg-zinc-200 text-black font-semibold text-xs items-center gap-1.5 transition cursor-pointer"
            title="Join Telegram"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Telegram</span>
          </button>

          {/* WhatsApp */}
          {onWhatsAppClick && (
            <button
              onClick={onWhatsAppClick}
              className="hidden sm:flex min-h-[38px] px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs items-center gap-1.5 transition cursor-pointer"
              title="Join WhatsApp Channel"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
