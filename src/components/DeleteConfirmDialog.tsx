import { EyeOff, Loader2, RotateCcw, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface DeleteConfirmDialogProps {
  open: boolean;
  busy: boolean;
  title: string;
  /** Optional short line under the title. */
  description?: string;
  untrackLabel?: string;
  /** One-line explanation shown under the untrack option. */
  untrackDescription?: string;
  keepFilesLabel?: string;
  /** One-line explanation shown under the keep-files option. */
  keepFilesDescription?: string;
  /** Omit together with `onDeleteFiles` to hide the destructive option. */
  deleteFilesLabel?: string;
  /** One-line explanation shown under the destructive option. */
  deleteFilesDescription?: string;
  /** File names (or other items) permanently deleted by the destructive option. */
  deleteFilesDetail?: string[] | null;
  onOpenChange: (open: boolean) => void;
  onUntrack?: () => void;
  onKeepFiles?: () => void;
  onDeleteFiles?: () => void;
}

const optionBase =
  "flex w-full cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50";

function OptionBody({
  label,
  description,
  detail,
}: {
  label: string;
  description?: string;
  detail?: string[] | null;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-medium">{label}</span>
      {description && (
        <span className="mt-0.5 block text-xs leading-relaxed opacity-75">
          {description}
        </span>
      )}
      {detail && detail.length > 0 && (
        <span className="mt-1.5 block max-h-24 space-y-0.5 overflow-y-auto rounded-md border border-white/5 bg-black/20 px-2 py-1.5 font-mono text-[11px] leading-relaxed opacity-80">
          {detail.map((name, index) => (
            <Tooltip key={`${name}-${index}`} content={name} side="top" className="flex w-full" multiline>
              <span className="block truncate">{name}</span>
            </Tooltip>
          ))}
        </span>
      )}
    </span>
  );
}

export function DeleteConfirmDialog({
  open,
  busy,
  title,
  description,
  untrackLabel,
  untrackDescription,
  keepFilesLabel,
  keepFilesDescription,
  deleteFilesLabel,
  deleteFilesDescription,
  deleteFilesDetail,
  onOpenChange,
  onUntrack,
  onKeepFiles,
  onDeleteFiles,
}: DeleteConfirmDialogProps) {
  const hasChoiceOptions = Boolean(
    (untrackLabel && onUntrack) || (keepFilesLabel && onKeepFiles),
  );
  const showDelete = Boolean(deleteFilesLabel && onDeleteFiles);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onOpenChange(false)}>
      <DialogContent className="max-w-md p-6">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <div className="flex flex-col gap-2">
          {untrackLabel && onUntrack && (
            <button
              type="button"
              disabled={busy}
              onClick={onUntrack}
              className={cn(
                optionBase,
                "border-white/10 bg-white/[0.03] text-zinc-200 hover:border-white/20 hover:bg-white/[0.06] hover:text-white",
              )}
            >
              <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <OptionBody label={untrackLabel} description={untrackDescription} />
            </button>
          )}

          {keepFilesLabel && onKeepFiles && (
            <button
              type="button"
              disabled={busy}
              onClick={onKeepFiles}
              className={cn(
                optionBase,
                "border-white/10 bg-white/[0.03] text-zinc-200 hover:border-white/20 hover:bg-white/[0.06] hover:text-white",
              )}
            >
              <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <OptionBody label={keepFilesLabel} description={keepFilesDescription} />
            </button>
          )}

          {deleteFilesLabel && onDeleteFiles && (
            <button
              type="button"
              disabled={busy}
              onClick={onDeleteFiles}
              className={cn(
                optionBase,
                "border-red-500/25 bg-red-500/[0.06] text-red-300 hover:border-red-500/40 hover:bg-red-500/[0.12] hover:text-red-200",
              )}
            >
              {busy ? (
                <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" strokeWidth={1.75} />
              ) : (
                <Trash2 className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
              )}
              <OptionBody
                label={deleteFilesLabel}
                description={deleteFilesDescription}
                detail={deleteFilesDetail}
              />
            </button>
          )}
        </div>

        {hasChoiceOptions ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpenChange(false)}
            className="mx-auto mt-3 block cursor-pointer rounded px-2 py-1 text-xs font-medium text-zinc-500 transition-colors hover:text-zinc-300 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          >
            Cancel
          </button>
        ) : (
          showDelete && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onOpenChange(false)}
              className="mt-2 flex w-full cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-transparent px-3 py-2 text-sm font-medium text-zinc-300 transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
            >
              Cancel
            </button>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
