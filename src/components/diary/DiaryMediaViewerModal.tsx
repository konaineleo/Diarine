import { useEffect } from 'react';
import { Lock, X } from 'lucide-react';
import type { MediaViewerItem } from '../../hooks/useDiaryEntryMedia';

interface DiaryMediaViewerModalProps {
  photo: MediaViewerItem | null;
  onClose: () => void;
}

export function DiaryMediaViewerModal({ photo, onClose }: DiaryMediaViewerModalProps) {
  useEffect(() => {
    if (!photo || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [photo, onClose]);

  if (!photo) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Private diary photo viewer"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#463533]/75 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="paper-card relative w-full max-w-3xl max-h-[90dvh] rounded-3xl p-4 sm:p-5 flex flex-col gap-3 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#604B49]">
            <Lock className="w-3.5 h-3.5 text-[#5D8570]" />
            <span>
              {photo.revokable
                ? 'In-App Decrypted Viewer (cleared on lock or close)'
                : 'Diary Photo Viewer'}
            </span>
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close photo viewer"
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-full p-2 text-[#846E6B] hover:bg-[#E8DCD2]/60 hover:text-[#604B49] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-auto rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 flex items-center justify-center max-h-[calc(90dvh-5.5rem)]">
          <img
            src={photo.url}
            alt="Diary memory full view"
            className="max-w-full max-h-[calc(90dvh-6rem)] object-contain"
          />
        </div>
      </div>
    </div>
  );
}
