import React from 'react';
import { X, Printer, Download, FileText, CheckCircle2 } from 'lucide-react';

interface PdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  courseTitle?: string;
  chapterTitle?: string;
  pdfIndex?: number;
}

export const PdfModal: React.FC<PdfModalProps> = ({
  isOpen,
  onClose,
  title,
  courseTitle,
  chapterTitle,
  pdfIndex
}) => {
  if (!isOpen) return null;

  const handlePrint = () => {
    window.print();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-3xl bg-[#09090b] rounded-2xl sm:rounded-3xl border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 sm:px-6 sm:py-4 bg-[#0d0d10] border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <span className="font-semibold text-emerald-400">
                {pdfIndex ? `Note #${pdfIndex}` : 'Digital Notes'}
              </span>
              <span className="truncate">L2R STUDY Official Faculty Panel</span>
            </div>
            <h3 className="text-sm sm:text-base font-semibold text-white font-heading truncate mt-0.5">
              {title || 'Lecture Notes'}
            </h3>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handlePrint}
              className="btn-white-primary px-3 py-1.5 rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
              title="Print or Save as PDF"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Print / Save PDF</span>
            </button>
            <button
              onClick={onClose}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white border border-white/10 transition cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Notes Content Body */}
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
                <span>Verified Material</span>
              </div>
            </div>

            <div className="space-y-4 text-sm text-zinc-300 leading-relaxed">
              <div className="p-3.5 rounded-xl bg-[#0d0d10] border border-white/10">
                <p className="font-semibold text-white text-xs sm:text-sm mb-1 flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-amber-400" />
                  बिहार बोर्ड एवं राज्य बोर्ड परीक्षा विशेष डिजिटल पैनल नोट्स
                </p>
                <p className="text-xs text-zinc-400">
                  यह नोट्स L2R STUDY के विशेषज्ञ शिक्षकों द्वारा नवीनतम पाठ्यक्रम और परीक्षा पैटर्न के आधार पर तैयार किए गए हैं।
                </p>
              </div>

              <div className="space-y-2">
                <h5 className="font-semibold text-xs sm:text-sm uppercase tracking-wider text-zinc-400">
                  मुख्य विशेषताएं (Key Highlights)
                </h5>
                <ul className="space-y-2 text-xs sm:text-sm pl-1 text-zinc-300">
                  <li className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">•</span>
                    <span>सभी महत्वपूर्ण परिभाषाएं, सूत्र (Formulas) और थ्योरम्स का विस्तृत संकलन।</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">•</span>
                    <span>विगत वर्षों के बोर्ड परीक्षा में पूछे गए महत्वपूर्ण प्रश्नोत्तर (Previous Years Questions - PYQs)।</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">•</span>
                    <span>स्पष्ट रेखाचित्र एवं आरेख (Clean Diagrams & Flowcharts) त्वरित पुनरावृत्ति (Quick Revision) के लिए।</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">•</span>
                    <span>बोर्ड टॉपर्स द्वारा अनुशंसित अध्ययन रणनीति और पॉइंट-वाइज उत्तर लेखन विधि।</span>
                  </li>
                </ul>
              </div>

              <div className="pt-4 border-t border-white/10 flex justify-center">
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

        {/* Footer */}
        <div className="px-4 py-3 bg-[#0d0d10] border-t border-white/10 flex items-center justify-between text-xs text-zinc-500">
          <span>L2R STUDY Digital Repository</span>
          <span>Free Educational Access</span>
        </div>
      </div>
    </div>
  );
};
