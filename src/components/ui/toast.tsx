import { useCallback, useState } from "react";
import { CheckCircle2 } from "lucide-react";

interface ToastProps {
  message: string | null;
}

export function useToast(durationMs = 2600) {
  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback(
    (msg: string) => {
      setToast(msg);
      setTimeout(() => {
        setToast((prev) => (prev === msg ? null : prev));
      }, durationMs);
    },
    [durationMs],
  );
  return { toast, showToast, setToast };
}

export function Toast({ message }: ToastProps) {
  if (!message) return null;
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-[hsl(var(--card))] px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
      <span>{message}</span>
    </div>
  );
}
