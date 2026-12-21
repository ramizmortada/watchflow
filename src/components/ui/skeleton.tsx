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
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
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
