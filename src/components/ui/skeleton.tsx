import { cn } from "@/lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "animate-pulse rounded-md bg-white/[0.06]",
        className,
      )}
    />
  );
}

export function MediaCardSkeleton() {
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
      <Skeleton className="aspect-[2/3] w-full rounded-none" />
      <div className="space-y-2 p-2.5">
        <Skeleton className="h-3.5 w-4/5" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-3 w-10" />
          <Skeleton className="h-3 w-14" />
        </div>
      </div>
    </div>
  );
}

export function MediaGridSkeleton({
  count = 12,
  showSectionTitle = false,
  className,
}: {
  count?: number;
  showSectionTitle?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("space-y-3", className)}>
      {showSectionTitle && <Skeleton className="h-4 w-36" />}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {Array.from({ length: count }).map((_, i) => (
          <MediaCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

export function MediaDetailSkeleton() {
  return (
    <div className="space-y-8 p-6">
      <div className="flex items-center gap-3">
        <Skeleton className="h-8 w-20 rounded-lg" />
      </div>
      <div className="flex flex-col gap-6 md:flex-row">
        <Skeleton className="aspect-[2/3] w-48 shrink-0 rounded-xl md:w-56" />
        <div className="flex-1 space-y-4">
          <Skeleton className="h-8 w-2/3" />
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-5 w-14 rounded-full" />
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <div className="space-y-2 pt-2">
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-11/12" />
            <Skeleton className="h-3.5 w-3/4" />
          </div>
          <div className="flex flex-wrap gap-2 pt-3">
            <Skeleton className="h-9 w-28 rounded-lg" />
            <Skeleton className="h-9 w-32 rounded-lg" />
            <Skeleton className="h-9 w-24 rounded-lg" />
          </div>
        </div>
      </div>
      <MediaGridSkeleton count={6} showSectionTitle />
    </div>
  );
}

/** Mirrors DiaryView's month-pill ledger and per-row table layout. */
export function DiaryLedgerSkeleton() {
  return (
    <div className="space-y-5" aria-hidden="true">
      {[4, 3].map((rowCount, group) => (
        <section key={group} className="space-y-2.5">
          <div className="flex items-center justify-between rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <Skeleton className="h-4 w-4 rounded" />
              <Skeleton className="h-4 w-28" />
            </div>
            <Skeleton className="h-3 w-14" />
          </div>
          <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
            <div className="flex items-center gap-3 border-b border-[hsl(var(--border))] px-3 py-3">
              <Skeleton className="h-3 w-8" />
              <Skeleton className="h-3 w-24" />
              <Skeleton className="ml-auto h-3 w-10" />
              <Skeleton className="h-3 w-10" />
              <Skeleton className="hidden h-3 w-20 md:block" />
              <Skeleton className="h-3 w-12" />
            </div>
            <div className="divide-y divide-[hsl(var(--border))]">
              {Array.from({ length: rowCount }).map((_, row) => (
                <div key={row} className="flex items-center gap-3 px-3 py-2.5">
                  <Skeleton className="h-11 w-11 shrink-0 rounded-lg" />
                  <Skeleton className="h-12 w-8 shrink-0 rounded-md" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-2/5" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <Skeleton className="hidden h-3 w-24 md:block" />
                  <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                  <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}

/** Shared toolbar placeholder for the Diary and Entries page shells. */
function PageToolbarSkeleton() {
  const controlWidths = ["w-24", "w-24", "w-24", "w-28", "w-8", "w-28", "w-24"];
  return (
    <div className="flex min-h-16 shrink-0 -mx-6 -mt-6 flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-6 py-2">
      <Skeleton className="h-8 w-56 rounded-lg" />
      <div className="flex flex-wrap items-center gap-1.5">
        {controlWidths.map((width, i) => (
          <Skeleton key={i} className={cn("h-8 rounded-lg", width)} />
        ))}
      </div>
    </div>
  );
}

/** Page-level fallback while the lazy Diary route chunk loads. */
export function DiaryPageSkeleton() {
  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label="Loading diary"
    >
      <PageToolbarSkeleton />
      <DiaryLedgerSkeleton />
    </div>
  );
}

/** Mirrors EntriesView's feed of EntryCard rows. */
export function EntryFeedSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-4" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="flex gap-3.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3.5"
        >
          <Skeleton className="h-20 w-14 shrink-0 rounded-md" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1.5">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-20" />
              </div>
              <Skeleton className="h-5 w-20 rounded-md" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Skeleton className="h-5 w-16 rounded-md" />
              <Skeleton className="h-5 w-12 rounded-md" />
            </div>
            <div className="space-y-1.5 pt-0.5">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Page-level fallback while the lazy Entries route chunk loads. */
export function EntriesPageSkeleton() {
  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label="Loading entries"
    >
      <PageToolbarSkeleton />
      <div className="mx-auto w-full max-w-xl">
        <EntryFeedSkeleton />
      </div>
    </div>
  );
}

export function SettingsSkeleton() {
  return (
    <div className="flex h-full w-full overflow-hidden">
      <div className="hidden w-64 shrink-0 flex-col gap-2 border-r border-[hsl(var(--border))] px-3 py-4 sm:flex">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-9 w-full rounded-lg" />
        ))}
      </div>
      <div className="flex-1 px-6 py-6">
        <div className="mx-auto max-w-3xl space-y-8">
          <div className="space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-64" />
          </div>
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-36 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
