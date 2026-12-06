import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

type ToastTone = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  toast: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      const id = crypto.randomUUID();
      setItems((prev) => [...prev, { id, message, tone }]);
      window.setTimeout(() => {
        dismiss(id);
      }, 4200);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        className="fixed top-20 right-4 lg:top-auto lg:bottom-6 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className="pointer-events-auto flex items-start gap-3 rounded-2xl bg-[#FAF6F0] px-4 py-3 text-sm text-[#604B49] shadow-lg border border-[#604B49]/15 transition-all"
          >
            {item.tone === 'success' && (
              <CheckCircle2 className="w-4 h-4 text-[#5D8570] shrink-0 mt-0.5" />
            )}
            {item.tone === 'error' && (
              <AlertCircle className="w-4 h-4 text-[#9A544E] shrink-0 mt-0.5" />
            )}
            {item.tone === 'info' && (
              <Info className="w-4 h-4 text-[#7D6A9C] shrink-0 mt-0.5" />
            )}
            <p className="flex-1 leading-snug">{item.message}</p>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="-my-2 -mr-2 min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-full text-[#846E6B] hover:text-[#604B49] hover:bg-[#E8DCD2]/50 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used inside ToastProvider');
  }
  return ctx;
}
