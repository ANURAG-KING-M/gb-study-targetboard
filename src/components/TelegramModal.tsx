import React from 'react';
import { Send, MessageCircle, X, Bell, BookOpen, FileText, ShieldCheck } from 'lucide-react';

export type CommunityModalMode = 'community' | 'telegram' | 'whatsapp';

interface TelegramModalProps {
  isOpen: boolean;
  onClose: () => void;
  telegramUrl?: string;
  whatsappUrl?: string;
  mode?: CommunityModalMode;
  totalBatches?: number;
}

export const TelegramModal: React.FC<TelegramModalProps> = ({
  isOpen,
  onClose,
  telegramUrl = 'https://t.me/+Jlp6eWIQqDU4NzM1',
  whatsappUrl = 'https://whatsapp.com/channel/0029VbCOwsiGpLHMwYEiHK3w',
  mode = 'community',
  totalBatches
}) => {
  if (!isOpen) return null;

  const heading =
    mode === 'whatsapp'
      ? 'Join L2R STUDY on WhatsApp'
      : mode === 'telegram'
        ? 'Join L2R STUDY on Telegram'
        : 'Join L2R STUDY Community';

  const subtitle =
    mode === 'whatsapp'
      ? 'Follow our official WhatsApp Channel for instant class alerts, PDF notes, and daily batch updates.'
      : 'Get instant class alerts, chapter panel notes, revision PDFs, and daily practice updates on Telegram & WhatsApp.';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-md bg-[#09090b] rounded-3xl border border-white/15 shadow-2xl overflow-hidden p-6 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-white/10 transition cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex flex-col items-center mb-4">
          <div className="relative mb-3">
            <img
              src="https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg"
              alt="L2R STUDY"
              className="w-16 h-16 rounded-2xl object-cover border border-white/15"
              onError={(e) => {
                (e.target as HTMLImageElement).src = 'https://i.ibb.co/GfN6H9cB/IMG-20261128-091909-354.jpg';
              }}
            />
          </div>

          <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#e6d59f] mb-1.5">
            {mode === 'whatsapp' ? 'L2R STUDY WHATSAPP' : 'L2R STUDY COMMUNITY'}
          </span>

          <h3 className="text-xl font-bold text-white font-heading">
            {heading}
          </h3>
        </div>

        <p className="text-zinc-400 text-xs sm:text-sm mb-5 leading-relaxed">
          {subtitle}
        </p>

        <div className="grid grid-cols-2 gap-2 mb-6 text-left">
          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#0d0d10] border border-white/10 text-xs text-zinc-300">
            <FileText className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Panel Notes</span>
          </div>
          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#0d0d10] border border-white/10 text-xs text-zinc-300">
            <Bell className="w-4 h-4 text-sky-400 shrink-0" />
            <span>Live Alerts</span>
          </div>
          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#0d0d10] border border-white/10 text-xs text-zinc-300">
            <BookOpen className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{totalBatches ? `${totalBatches}` : 'All'} Batches</span>
          </div>
          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#0d0d10] border border-white/10 text-xs text-zinc-300">
            <ShieldCheck className="w-4 h-4 text-zinc-300 shrink-0" />
            <span>100% Free</span>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {mode === 'whatsapp' ? (
              <>
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-4 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-black transition cursor-pointer"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Join WhatsApp</span>
                </a>
                <a
                  href={telegramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-4 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/35 transition cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  <span>Join Telegram</span>
                </a>
              </>
            ) : (
              <>
                <a
                  href={telegramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-white-primary py-3 px-4 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  <span>Join Telegram</span>
                </a>
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-4 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-black transition cursor-pointer"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Join WhatsApp</span>
                </a>
              </>
            )}
          </div>

          <button
            onClick={onClose}
            className="w-full py-2.5 px-5 rounded-xl font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-sm transition cursor-pointer"
          >
            Continue Studying
          </button>
        </div>

        <div className="mt-4 text-[11px] text-zinc-500 font-mono">
          L2R STUDY Official Telegram &amp; WhatsApp Channels
        </div>
      </div>
    </div>
  );
};
