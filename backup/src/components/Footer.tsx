import React from 'react';
import { Send, MessageCircle, ShieldCheck } from 'lucide-react';

interface FooterProps {
  onTelegramClick: () => void;
  onWhatsAppClick?: () => void;
  onHomeClick: () => void;
  onSavedClick: () => void;
  onLiveClick?: () => void;
  onUpdatesClick?: () => void;
}

export const Footer: React.FC<FooterProps> = ({
  onTelegramClick,
  onWhatsAppClick,
  onHomeClick,
  onSavedClick,
  onLiveClick,
  onUpdatesClick
}) => {
  return (
    <footer className="mt-14 border-t border-white/10 bg-[#050507] pb-20 sm:pb-8 pt-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col md:flex-row items-center justify-between gap-5 pb-6 border-b border-white/10 text-center md:text-left">
          <div className="flex items-center gap-3">
            <img
              src="https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg"
              alt="L2R STUDY"
              className="w-10 h-10 rounded-xl object-cover border border-white/15"
              onError={(e) => {
                (e.target as HTMLImageElement).src = 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg';
              }}
            />
            <div>
              <span className="text-base font-bold tracking-[0.18em] uppercase text-[#e6d59f] font-heading">
                L2R STUDY
              </span>
              <p className="text-xs text-zinc-400">
                Parmar Academy Batches, Lectures &amp; PDF Notes
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-4 sm:gap-5 text-xs sm:text-sm font-medium text-zinc-400">
            <button onClick={onHomeClick} className="hover:text-white transition cursor-pointer min-h-[44px]">
              All Batches
            </button>
            {onLiveClick && (
              <button onClick={onLiveClick} className="hover:text-rose-400 transition cursor-pointer min-h-[44px]">
                Live Classes
              </button>
            )}
            {onUpdatesClick && (
              <button onClick={onUpdatesClick} className="hover:text-amber-400 transition cursor-pointer min-h-[44px]">
                CA &amp; Magazines
              </button>
            )}
            <button onClick={onSavedClick} className="hover:text-white transition cursor-pointer min-h-[44px]">
              Saved Batches
            </button>
            <button onClick={onTelegramClick} className="hover:text-white transition flex items-center gap-1.5 cursor-pointer min-h-[44px]">
              <Send className="w-3.5 h-3.5 text-zinc-300" />
              <span>Telegram</span>
            </button>
            {onWhatsAppClick && (
              <button onClick={onWhatsAppClick} className="hover:text-emerald-400 transition flex items-center gap-1.5 cursor-pointer min-h-[44px]">
                <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                <span>WhatsApp</span>
              </button>
            )}
          </div>
        </div>

        <div className="pt-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-zinc-500 text-center sm:text-left">
          <p>© {new Date().getFullYear()} L2R STUDY. SSC, Railway &amp; Competitive Exam Learning.</p>
          <div className="flex items-center gap-1.5 text-zinc-400">
            <ShieldCheck className="w-4 h-4 text-zinc-400" />
            <span>Parmar Academy Sync • SSC &amp; Railway</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
