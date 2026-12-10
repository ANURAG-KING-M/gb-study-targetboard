import React from 'react';
import { X, Printer, Download, FileText, CheckCircle2, ExternalLink } from 'lucide-react';

interface PdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  link?: string;
  courseTitle?: string;
  chapterTitle?: string;
  pdfIndex?: number;
}

export const PdfModal: React.FC<PdfModalProps> = ({
  isOpen,
  onClose,
  title,
  link,
  courseTitle,
  chapterTitle,
  pdfIndex
}) => {
  if (!isOpen) return null;

  const safeLink = link && /^https?:\/\//i.test(link) ? link : '';
  const proxiedIframeSrc = safeLink ? `/api/stream-proxy?url=${encodeURIComponent(safeLink)}` : '';

  const handlePrint = () => {
    window.print();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-4xl bg-[#09090b] rounded-2xl sm:rounded-3xl border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 sm:px-6 sm:py-4 bg-[#0d0d10] border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <span className="font-semibold text-emerald-400">
                {pdfIndex ? `PDF #${pdfIndex}` : 'Study PDF'}
              </span>
              <span className="truncate">L2R STUDY · Parmar Academy Notes</span>
            </div>
            <h3 className="text-sm sm:text-base font-semibold text-white font-heading truncate mt-0.5">
              {title || 'Lecture Notes'}
            </h3>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {safeLink ? (
              <a
                href={proxiedIframeSrc}
                download={`${(title || 'notes').replace(/[^a-zA-Z0-9_-]+/g, '_')}.pdf`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-white-primary px-3 py-1.5 rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Download PDF</span>
              </a>
            ) : (
              <button
                onClick={handlePrint}
                className="btn-white-primary px-3 py-1.5 rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                title="Print or Save as PDF"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Print / Save PDF</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white border border-white/10 transition cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Real Embedded PDF Viewer when link exists, summary fallback otherwise */}
        {safeLink ? (
          <div className="flex-1 bg-black flex flex-col min-h-[65vh]">
            <iframe
              src={proxiedIframeSrc}
              title={title}
              className="w-full flex-1 border-0 bg-zinc-950"
            />
            <div className="px-4 py-2.5 bg-[#0d0d10] border-t border-white/10 flex items-center justify-between gap-2 text-xs">
              <span className="text-zinc-400 truncate">
                {courseTitle ? `${courseTitle} · ` : ''}{chapterTitle || 'Parmar Academy Material'}
              </span>
              <a
                href={safeLink}
                target="_blank"
                rel="noopener noreferrer"
                className="text-amber-400 hover:text-amber-300 font-semibold flex items-center gap-1 shrink-0"
              >
                <span>Open PDF</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        ) : (
          <div className="p-4 sm:p-8 overflow-y-auto bg-black text-zinc-200 flex-1 space-y-6">
            <div className="max-w-2xl mx-auto bg-[#09090b] border border-white/10 rounded-2xl p-5 sm:p-7">
              <div className="border-b border-white/10 pb-4 mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-lg sm:text-xl text-white font-heading">
                    {title}
                  </h4>
                  {chapterTitle && (
                    <p className="text-xs text-zinc-400 mt-1">
                      {chapterTitle}
                    </p>
                  )}
                  {courseTitle && (
                    <p className="text-xs text-amber-400 mt-0.5">
                      {courseTitle}
                    </p>
                  )}
                </div>
                <div className="shrink-0 flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Parmar Academy Notes</span>
                </div>
              </div>

              <div className="space-y-4 text-sm text-zinc-300 leading-relaxed">
                <div className="p-3.5 rounded-xl bg-[#0d0d10] border border-white/10">
                  <p className="font-semibold text-white text-xs sm:text-sm mb-1 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-amber-400" />
                    SSC, Railway &amp; Competitive Exam Study Material
                  </p>
                  <p className="text-xs text-zinc-400">
                    Sign in with your Parmar Academy account to unlock direct encrypted PDF downloads for enrolled batches.
                  </p>
                </div>

                <div className="pt-2 flex justify-center">
                  <button
                    onClick={handlePrint}
                    className="w-full sm:w-auto btn-white-primary py-2.5 px-6 rounded-xl font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Save PDF / Print Notes</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="px-4 py-3 bg-[#0d0d10] border-t border-white/10 flex items-center justify-between text-xs text-zinc-500">
          <span>L2R STUDY · Parmar Academy</span>
          <span>Study Repository</span>
        </div>
      </div>
    </div>
  );
};
