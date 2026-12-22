import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface ToastOptions {
  message: string;
  /** Optional dim second line shown by the player's over-video card. */
  meta?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Extra buttons shown after the legacy single action (e.g. Undo + Log entry). */
  actions?: ToastAction[];
  durationMs?: number;
}

export type ToastContent = string | ToastOptions;

interface ToastProps {
  message: ToastContent | null;
  /** `inline` drops the fixed bottom-right positioning so a parent can place it in a DOM strip. */
  inline?: boolean;
}

export function useToast(durationMs = 2600) {
  const [toast, setToast] = useState<ToastContent | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback(
    (input: ToastContent) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      // An action toast dismisses itself before running the action.
      const wrapped: ToastContent =
        typeof input === "string"
          ? input
          : {
              ...input,
              onAction: () => {
                if (timerRef.current) clearTimeout(timerRef.current);
                setToast((prev) => (prev === wrapped ? null : prev));
                input.onAction?.();
              },
              actions: input.actions?.map((action) => ({
                label: action.label,
                onAction: () => {
                  if (timerRef.current) clearTimeout(timerRef.current);
                  setToast((prev) => (prev === wrapped ? null : prev));
                  action.onAction();
                },
              })),
            };
      setToast(wrapped);
      const ms =
        typeof input === "string" ? durationMs : input.durationMs ?? durationMs;
      timerRef.current = setTimeout(() => {
        setToast((prev) => (prev === wrapped ? null : prev));
      }, ms);
    },
    [durationMs],
  );
  return { toast, showToast, setToast };
}

// App-wide action toast (e.g. Undo after saving a Completed diary entry,
// shown by the composer while it closes). A single <ToastHost /> mounted at
// the app root displays it.

let appToast: ToastContent | null = null;
let appToastTimer: ReturnType<typeof setTimeout> | null = null;
const appToastListeners = new Set<(content: ToastContent | null) => void>();

function emitAppToast() {
  for (const listener of appToastListeners) listener(appToast);
}

export function dismissAppToast() {
  if (appToastTimer) {
    clearTimeout(appToastTimer);
    appToastTimer = null;
  }
  appToast = null;
  emitAppToast();
}

export function showAppToast(input: ToastContent) {
  if (appToastTimer) clearTimeout(appToastTimer);
  const wrapped: ToastContent =
    typeof input === "string"
      ? input
      : {
          ...input,
          onAction: () => {
            dismissAppToast();
            input.onAction?.();
          },
          actions: input.actions?.map((action) => ({
            label: action.label,
            onAction: () => {
              dismissAppToast();
              action.onAction();
            },
          })),
        };
  appToast = wrapped;
  emitAppToast();
  const ms =
    typeof input === "string" ? 3000 : input.durationMs ?? 3000;
  appToastTimer = setTimeout(() => {
    if (appToast === wrapped) {
      appToast = null;
      appToastTimer = null;
      emitAppToast();
    }
  }, ms);
}

export function ToastHost() {
  const [content, setContent] = useState<ToastContent | null>(appToast);
  useEffect(() => {
    appToastListeners.add(setContent);
    setContent(appToast);
    return () => {
      appToastListeners.delete(setContent);
    };
  }, []);
  return <Toast message={content} />;
}

export function Toast({ message, inline = false }: ToastProps) {
  if (!message) return null;
  const options: ToastOptions =
    typeof message === "string" ? { message } : message;
  const hasLegacyAction = Boolean(options.actionLabel && options.onAction);
  const actions = options.actions ?? [];
  const hasAction = hasLegacyAction || actions.length > 0;
  const actionClass =
    "ml-1 rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/20 cursor-pointer";
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-[hsl(var(--card))] px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-[0_12px_32px_rgba(0,0,0,0.5)]",
        inline ? "relative" : "fixed bottom-5 right-5 z-[60]",
        hasAction ? "pointer-events-auto" : "pointer-events-none",
      )}
    >
      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
      <span>{options.message}</span>
      {hasLegacyAction && (
        <button
          type="button"
          onClick={() => options.onAction?.()}
          className={actionClass}
        >
          {options.actionLabel}
        </button>
      )}
      {actions.map((action, index) => (
        <button
          key={`${action.label}-${index}`}
          type="button"
          onClick={() => action.onAction()}
          className={actionClass}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
