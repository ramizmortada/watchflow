import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface DeleteConfirmDialogProps {
  open: boolean;
  busy: boolean;
  title: string;
  description: string;
  keepFilesLabel?: string;
  deleteFilesLabel: string;
  onOpenChange: (open: boolean) => void;
  onKeepFiles?: () => void;
  onDeleteFiles: () => void;
}

export function DeleteConfirmDialog({
  open,
  busy,
  title,
  description,
  keepFilesLabel,
  deleteFilesLabel,
  onOpenChange,
  onKeepFiles,
  onDeleteFiles,
}: DeleteConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onOpenChange(false)}>
      <DialogContent
        className="max-w-md p-6"
        onClose={() => !busy && onOpenChange(false)}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="mt-4 flex flex-col gap-2">
          {keepFilesLabel && onKeepFiles ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onKeepFiles}
            >
              {keepFilesLabel}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={onDeleteFiles}
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            {deleteFilesLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
