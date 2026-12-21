import { useEffect, useState } from "react";
import { Copy, Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

interface AddProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeProfileName?: string;
  onCreate: (name: string, copyCurrent: boolean) => Promise<void>;
}

export function AddProfileDialog({
  open,
  onOpenChange,
  activeProfileName,
  onCreate,
}: AddProfileDialogProps) {
  const [name, setName] = useState("");
  const [copyCurrent, setCopyCurrent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setCopyCurrent(false);
      setError(null);
      setSaving(false);
    }
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Please enter a profile name.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onCreate(trimmed, copyCurrent);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Add Profile</DialogTitle>
            <DialogDescription>
              Create an isolated profile for testing or separate watch tracking. API keys are shared across profiles.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[hsl(var(--foreground))]">
                Profile Name
              </label>
              <Input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Testing, Guest, Anime"
              />
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-[hsl(var(--foreground))]">
                Initial Data
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCopyCurrent(false)}
                  className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                    !copyCurrent
                      ? "border-white/25 bg-white/[0.06] text-[hsl(var(--foreground))]"
                      : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-white/[0.03]"
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <UserPlus className="h-3.5 w-3.5" />
                    Empty Profile
                  </span>
                  <span className="text-[11px] opacity-80">
                    Fresh library, diary &amp; folders.
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setCopyCurrent(true)}
                  className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                    copyCurrent
                      ? "border-white/25 bg-white/[0.06] text-[hsl(var(--foreground))]"
                      : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-white/[0.03]"
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <Copy className="h-3.5 w-3.5" />
                    Copy Current
                  </span>
                  <span className="text-[11px] opacity-80">
                    Clone {activeProfileName ? `"${activeProfileName}"` : "current data"}.
                  </span>
                </button>
              </div>
            </div>

            {error && <p className="text-xs text-rose-400">{error}</p>}
          </div>

          <div className="mt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create &amp; Switch
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
