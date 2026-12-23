import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type ToastVariant = "info" | "success" | "error";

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
  /** 0 (or a non-finite value) keeps the toast up until it is dismissed or replaced. */
  durationMs?: number;
  /** Colour + icon. Defaults to the historical green success look. */
  variant?: ToastVariant;
  /** Show an X button on the right. */
  dismissible?: boolean;
  /** Called when the X is pressed (after the toast disappears). */
  onDismiss?: () => void;
}

export type ToastContent = string | ToastOptions;

interface ToastProps {
  message: ToastContent | null;
  /** `inline` drops the fixed bottom-right positioning so a parent can place it in a DOM strip. */
  inline?: boolean;
}

function isPersistent(ms: number) {
  return !Number.isFinite(ms) || ms <= 0;
}

export function useToast(durationMs = 2600) {
  const [toast, setToast] = useState<ToastContent | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  const showToast = useCallback(
    (input: ToastContent) => {
      clearTimer();
      // An action toast dismisses itself before running the action.
      const wrapped: ToastContent =
        typeof input === "string"
          ? input
          : {
              ...input,
              onAction: () => {
                clearTimer();
                setToast((prev) => (prev === wrapped ? null : prev));
                input.onAction?.();
              },
              onDismiss: () => {
                clearTimer();
                setToast((prev) => (prev === wrapped ? null : prev));
                input.onDismiss?.();
              },
              actions: input.actions?.map((action) => ({
                label: action.label,
                onAction: () => {
                  clearTimer();
                  setToast((prev) => (prev === wrapped ? null : prev));
                  action.onAction();
                },
              })),
            };
      setToast(wrapped);
      const ms =
        typeof input === "string" ? durationMs : (input.durationMs ?? durationMs);
      if (isPersistent(ms)) return;
      timerRef.current = setTimeout(() => {
        setToast((prev) => (prev === wrapped ? null : prev));
        timerRef.current = null;
      }, ms);
    },
    [clearTimer, durationMs],
  );

  useEffect(() => clearTimer, [clearTimer]);

  return { toast, showToast, setToast, dismissToast };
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
  if (appToastTimer) {
    clearTimeout(appToastTimer);
    appToastTimer = null;
  }
  const wrapped: ToastContent =
    typeof input === "string"
      ? input
      : {
          ...input,
          onAction: () => {
            dismissAppToast();
            input.onAction?.();
          },
          onDismiss: () => {
            dismissAppToast();
            input.onDismiss?.();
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
    typeof input === "string" ? 3000 : (input.durationMs ?? 3000);
  if (isPersistent(ms)) return;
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

const VARIANT_STYLES: Record<
  ToastVariant,
  { box: string; icon: string; text: string; action: string }
> = {
  success: {
    box: "border-emerald-500/40 text-emerald-300",
    icon: "text-emerald-400",
    text: "text-emerald-300",
    action:
      "border-emerald-400/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20",
  },
  info: {
    box: "border-sky-500/40 text-sky-200",
    icon: "text-sky-400",
    text: "text-sky-100",
    action:
      "border-sky-400/40 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20",
  },
  error: {
    box: "border-red-500/40 text-red-200",
    icon: "text-red-400",
    text: "text-red-100",
    action:
      "border-red-400/40 bg-red-500/10 text-red-200 hover:bg-red-500/20",
  },
};

export function Toast({ message, inline = false }: ToastProps) {
  if (!message) return null;
  const options: ToastOptions =
    typeof message === "string" ? { message } : message;
  const variant: ToastVariant = options.variant ?? "success";
  const styles = VARIANT_STYLES[variant];
  const hasLegacyAction = Boolean(options.actionLabel && options.onAction);
  const actions = options.actions ?? [];
  const hasAction = hasLegacyAction || actions.length > 0;
  const canDismiss = Boolean(options.dismissible || options.onDismiss);
  const interactive = hasAction || canDismiss;
  const actionClass = cn(
    "ml-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer",
    styles.action,
  );
  const Icon =
    variant === "error" ? AlertCircle : variant === "info" ? Info : CheckCircle2;
  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      className={cn(
        "flex items-center gap-2 rounded-xl border bg-[hsl(var(--card))] px-4 py-2.5 text-xs font-medium shadow-[0_12px_32px_rgba(0,0,0,0.5)]",
        styles.box,
        inline ? "relative" : "fixed bottom-5 right-5 z-[60]",
        interactive ? "pointer-events-auto" : "pointer-events-none",
      )}
    >
      <Icon className={cn("h-4 w-4 shrink-0", styles.icon)} />
      <span className={cn("min-w-0", styles.text)}>
        {options.message}
        {options.meta && (
          <span className="mt-0.5 block text-[11px] font-normal opacity-70">
            {options.meta}
          </span>
        )}
      </span>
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
      {canDismiss && (
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={() => {
            if (options.onDismiss) options.onDismiss();
            else dismissAppToast();
          }}
          className="-mr-1 ml-0.5 rounded-md p-1 text-current opacity-60 transition hover:bg-white/10 hover:opacity-100 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
