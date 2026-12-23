import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  CheckSquare,
  Eye,
  EyeOff,
  LayoutGrid,
  Search,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { FacetCombobox } from "@/components/ui/facet-combobox";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { MediaCard, mediaFromLibraryItem } from "@/components/MediaCard";
import { MediaGridSkeleton } from "@/components/ui/skeleton";
import {
  MediaTable,
  type SortDirection,
  type SortField,
} from "@/components/MediaTable";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { Select } from "@/components/ui/select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { TierFilterSelect } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import type { QuickPlayContext } from "@/lib/playback";
import type { FacetOption } from "@/lib/tmdbFacets";
import { cn } from "@/lib/utils";
import type {
  DiscoverItem,
  MediaItem,
  Tier,
  TorrentItem,
} from "@/types";
import type { MediaTypeFilter, NavTab, ViewMode } from "./appHelpers";

interface LibraryPageProps {
  viewMode: ViewMode;
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
  hasActiveFilters: boolean;
  clearFilters: () => void;
  updateViewMode: (mode: ViewMode) => void;
  setLibraryType: Dispatch<SetStateAction<MediaTypeFilter>>;
  setMediaTypeFilter: Dispatch<SetStateAction<MediaTypeFilter>>;
  dimWatched: boolean;
  toggleDimWatched: () => void;
  selectionMode: boolean;
  clearSelection: () => void;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
  aiOpen: boolean;
  showInlineStatusFilter: boolean;
  moodWatchStatus: string;
  setMoodWatchStatus: Dispatch<SetStateAction<string>>;
  libraryPresence: StorageFilter;
  setLibraryPresence: Dispatch<SetStateAction<StorageFilter>>;
  tierFilter: "all" | Tier | "unrated";
  setTierFilter: Dispatch<SetStateAction<"all" | Tier | "unrated">>;
  genres: string[];
  setGenres: Dispatch<SetStateAction<string[]>>;
  filterOptions: {
    genres: { name: string; count: number }[];
    years: number[];
  };
  year: string;
  setYear: Dispatch<SetStateAction<string>>;
  languageFilter: string;
  setLanguageFilter: Dispatch<SetStateAction<string>>;
  languageSelectOptions: FacetOption[];
  countryFilter: string;
  setCountryFilter: Dispatch<SetStateAction<string>>;
  countrySelectOptions: FacetOption[];
  sortBy: `${SortField}:${SortDirection}`;
  setSortBy: Dispatch<SetStateAction<`${SortField}:${SortDirection}`>>;
  effectiveWatchStatus: string;
  libraryMediaTypeFilter: MediaTypeFilter;
  filtersPopoverRef: RefObject<HTMLDivElement | null>;
  filtersPopoverOpen: boolean;
  setFiltersPopoverOpen: Dispatch<SetStateAction<boolean>>;
  isLoading: boolean;
  sortedItems: MediaItem[];
  paginatedItems: MediaItem[];
  sortField: SortField;
  sortDir: SortDirection;
  openDetail: (id: number, logId?: number) => void;
  handleQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  setContextMenu: Dispatch<
    SetStateAction<{
      x: number;
      y: number;
      item: MediaItem;
      discoverItem?: DiscoverItem;
    } | null>
  >;
  selectedIds: Set<number>;
  toggleSelectId: (id: number, shiftKey?: boolean) => void;
  isLibraryTypePage: boolean;
  switchTab: (nextTab: NavTab, nextStatus?: string, nextMood?: string) => void;
  filterByYear: (y: number) => void;
  filterByDirector: (dir: string) => void;
  filterByGenre: (g: string) => void;
  gridClass: string;
  wishlistKeySet: Set<string>;
  findDownloadForItem: (item: MediaItem) => TorrentItem | undefined;
  safePage: number;
  totalPages: number;
  pageSize: number;
  setPage: Dispatch<SetStateAction<number>>;
}

export function LibraryPage({
  viewMode,
  search,
  setSearch,
  hasActiveFilters,
  clearFilters,
  updateViewMode,
  setLibraryType,
  setMediaTypeFilter,
  dimWatched,
  toggleDimWatched,
  selectionMode,
  clearSelection,
  setSelectionMode,
  aiOpen,
  showInlineStatusFilter,
  moodWatchStatus,
  setMoodWatchStatus,
  libraryPresence,
  setLibraryPresence,
  tierFilter,
  setTierFilter,
  genres,
  setGenres,
  filterOptions,
  year,
  setYear,
  languageFilter,
  setLanguageFilter,
  languageSelectOptions,
  countryFilter,
  setCountryFilter,
  countrySelectOptions,
  sortBy,
  setSortBy,
  effectiveWatchStatus,
  libraryMediaTypeFilter,
  filtersPopoverRef,
  filtersPopoverOpen,
  setFiltersPopoverOpen,
  isLoading,
  sortedItems,
  paginatedItems,
  sortField,
  sortDir,
  openDetail,
  handleQuickPlay,
  setContextMenu,
  selectedIds,
  toggleSelectId,
  isLibraryTypePage,
  switchTab,
  filterByYear,
  filterByDirector,
  filterByGenre,
  gridClass,
  wishlistKeySet,
  findDownloadForItem,
  safePage,
  totalPages,
  pageSize,
  setPage,
}: LibraryPageProps) {
  return (
    /* Unified Library View */
    <div
      className={cn(
        viewMode === "table"
          ? "flex min-h-0 flex-1 flex-col gap-3"
          : "space-y-5",
      )}
    >
      <div
        className={cn(
          "flex h-16 flex-nowrap items-center justify-between gap-2 -mx-6 -mt-6 border-b border-[hsl(var(--border))] px-6",
          viewMode === "table"
            ? "shrink-0 bg-[hsl(var(--background))]"
            : "sticky -top-6 z-30 bg-[hsl(var(--background))]/95 backdrop-blur-md",
        )}
      >
        {/* Contextual Library Search */}
        <div className="relative w-64 shrink-0">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter library"
            className={cn("h-8 text-xs", search ? "pl-8 pr-7" : "pl-8")}
          />
          {search && (
            <Tooltip
              content="Clear search"
              side="bottom"
              className="absolute right-1.5 top-1.5"
            >
              <button
                type="button"
                onClick={() => setSearch("")}
                className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
        </div>

        {/* Filter Bar */}
        <div className="flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-1.5 [&>*]:shrink-0">
          {hasActiveFilters && (
            <Tooltip content="Clear filters" side="bottom">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Clear filters"
                className="h-8 w-8 p-0"
                onClick={clearFilters}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          )}

          {/* View Mode Toggle */}
          <div className="inline-flex h-8 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
            {(
              [
                { id: "table", label: "Table View", Icon: Table2 },
                { id: "medium", label: "Posters", Icon: LayoutGrid },
              ] as const
            ).map(({ id, label, Icon }) => (
              <Tooltip key={id} content={label} side="bottom">
                <button
                  type="button"
                  onClick={() => updateViewMode(id)}
                  className={cn(
                    "flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                    viewMode === id
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                      : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            ))}
          </div>
          <Tooltip
            content={
              dimWatched
                ? "Show watched titles at full brightness"
                : "Dim watched titles"
            }
            side="bottom"
          >
            <Button
              variant={dimWatched ? "secondary" : "outline"}
              size="sm"
              onClick={toggleDimWatched}
              className="px-2.5"
            >
              {dimWatched ? (
                <EyeOff className="h-3.5 w-3.5 text-[#4cc38a]" />
              ) : (
                <Eye className="h-3.5 w-3.5" />
              )}
            </Button>
          </Tooltip>
          <Tooltip
            content={selectionMode ? "Done selecting" : "Select titles"}
            side="bottom"
          >
            <Button
              variant={selectionMode ? "secondary" : "outline"}
              size="sm"
              aria-label={selectionMode ? "Done selecting" : "Select titles"}
              className="h-8 w-8 p-0"
              onClick={(e) => {
                e.stopPropagation();
                if (selectionMode) clearSelection();
                else setSelectionMode(true);
              }}
            >
              <CheckSquare className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
          {/* Inline Filters on wide screens when AI sidebar is closed */}
          <div
            className={cn(
              "items-center gap-1.5",
              aiOpen ? "hidden" : "hidden 2xl:flex",
            )}
          >
            {showInlineStatusFilter && (
              <StatusFilterSelect
                value={moodWatchStatus}
                onChange={setMoodWatchStatus}
              />
            )}
            <StorageFilterSelect
              value={libraryPresence}
              onChange={setLibraryPresence}
            />
            <TierFilterSelect
              value={tierFilter}
              onChange={setTierFilter}
            />
            <GenreMultiSelect
              selected={genres}
              onChange={setGenres}
              options={filterOptions.genres}
            />
            <YearDecadePicker
              value={year}
              onChange={setYear}
              availableYears={filterOptions.years}
            />
            <FacetCombobox
              value={languageFilter}
              onChange={setLanguageFilter}
              options={languageSelectOptions}
              allLabel="All Languages"
              searchPlaceholder="Search languages..."
              popoverClassName="w-56"
              className="w-32"
            />
            <FacetCombobox
              value={countryFilter}
              onChange={setCountryFilter}
              options={countrySelectOptions}
              allLabel="All Countries"
              searchPlaceholder="Search countries..."
              showFlags
              popoverClassName="w-64"
              className="w-36"
            />
          </div>

          <Select
            size="sm"
            align="right"
            menuClassName="max-h-none overflow-visible"
            value={sortBy}
            onChange={(e) =>
              setSortBy(e.target.value as `${SortField}:${SortDirection}`)
            }
          >
            <option value="added_at:desc">Recently Added</option>
            <option value="added_at:asc">Oldest Added</option>
            <option value="year:desc">Release Year (Newest)</option>
            <option value="year:asc">Release Year (Oldest)</option>
            <option value="title:asc">Title (Aâ€“Z)</option>
            <option value="title:desc">Title (Zâ€“A)</option>
            <option value="director:asc">Director (Aâ€“Z)</option>
            <option value="director:desc">Director (Zâ€“A)</option>
            {(effectiveWatchStatus === "to_watch" ||
              effectiveWatchStatus === "planned" ||
              effectiveWatchStatus === "revisit" ||
              effectiveWatchStatus.startsWith("prio_")) && (
              <option value="planned_priority:asc">Priority (Up Next First)</option>
            )}
            {effectiveWatchStatus !== "to_watch" &&
              effectiveWatchStatus !== "untracked" && (
                <>
                  <option value="last_watched_at:desc">Last Watched (Newest)</option>
                  <option value="last_watched_at:asc">Last Watched (Oldest)</option>
                </>
              )}
            {effectiveWatchStatus === "all" && (
              <option value="watch_status:asc">Status</option>
            )}
            {libraryMediaTypeFilter === "all" && (
              <>
                <option value="media_type:asc">Type (Movies â†’ TV)</option>
                <option value="media_type:desc">Type (TV â†’ Movies)</option>
              </>
            )}
          </Select>

          {/* Collapsed Filters Popover on far right when AI sidebar is open or window is narrower */}
          {(() => {
            const collapsedFilterCount =
              (showInlineStatusFilter && moodWatchStatus !== "all" ? 1 : 0) +
              (libraryPresence !== "all" ? 1 : 0) +
              (tierFilter !== "all" ? 1 : 0) +
              (genres.length > 0 ? 1 : 0) +
              (year !== "all" ? 1 : 0) +
              (languageFilter !== "all" ? 1 : 0) +
              (countryFilter !== "all" ? 1 : 0);
            return (
              <div
                ref={filtersPopoverRef}
                className={cn(
                  "relative",
                  aiOpen ? "inline-block" : "inline-block 2xl:hidden",
                )}
              >
                <Tooltip content="Filter library" side="bottom">
                  <Button
                    variant={collapsedFilterCount > 0 ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => setFiltersPopoverOpen((o) => !o)}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Filters</span>
                    {collapsedFilterCount > 0 && (
                      <span className="rounded-full bg-[hsl(var(--primary))]/20 px-1.5 font-mono text-[10px] font-semibold text-[hsl(var(--primary))] tabular-nums">
                        {collapsedFilterCount}
                      </span>
                    )}
                  </Button>
                </Tooltip>
                {filtersPopoverOpen && (
                  <div className="absolute right-0 z-50 mt-1.5 w-72 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-3 shadow-xl space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        Filters
                      </span>
                      {collapsedFilterCount > 0 && (
                        <button
                          type="button"
                          onClick={clearFilters}
                          className="text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                        >
                          Clear all
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                      {showInlineStatusFilter && (
                        <>
                          <span className="text-xs text-[hsl(var(--muted-foreground))]">
                            Status
                          </span>
                          <StatusFilterSelect
                            value={moodWatchStatus}
                            onChange={setMoodWatchStatus}
                            className="w-full"
                          />
                        </>
                      )}
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        Storage
                      </span>
                      <StorageFilterSelect
                        value={libraryPresence}
                        onChange={setLibraryPresence}
                        className="w-full"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        Tier
                      </span>
                      <TierFilterSelect
                        value={tierFilter}
                        onChange={setTierFilter}
                        className="w-full"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        Genres
                      </span>
                      <GenreMultiSelect
                        selected={genres}
                        onChange={setGenres}
                        options={filterOptions.genres}
                        className="w-full"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        Year
                      </span>
                      <YearDecadePicker
                        value={year}
                        onChange={setYear}
                        availableYears={filterOptions.years}
                        className="w-full"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        Language
                      </span>
                      <FacetCombobox
                        value={languageFilter}
                        onChange={setLanguageFilter}
                        options={languageSelectOptions}
                        allLabel="All Languages"
                        searchPlaceholder="Search languages..."
                        align="right"
                        className="w-full"
                        popoverClassName="w-60"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        Country
                      </span>
                      <FacetCombobox
                        value={countryFilter}
                        onChange={setCountryFilter}
                        options={countrySelectOptions}
                        allLabel="All Countries"
                        searchPlaceholder="Search countries..."
                        showFlags
                        align="right"
                        className="w-full"
                        popoverClassName="w-64"
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {isLoading ? (
        <MediaGridSkeleton count={18} />
      ) : sortedItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] py-16 text-center text-sm text-[hsl(var(--muted-foreground))]">
          <p>No items match your current filters</p>
          {hasActiveFilters && (
            <Button
              variant="outline"
              size="sm"
              onClick={clearFilters}
              className="mt-3"
            >
              <X className="h-3.5 w-3.5" />
              Clear filters
            </Button>
          )}
        </div>
      ) : viewMode === "table" ? (
        <MediaTable
          items={paginatedItems}
          sortField={sortField}
          sortDir={sortDir}
          onSortChange={(f, d) => setSortBy(`${f}:${d}`)}
          onSelect={(i) => openDetail(i.id)}
          onQuickPlay={handleQuickPlay}
          onContextMenu={(e, it) =>
            setContextMenu({ x: e.clientX, y: e.clientY, item: it })
          }
          selectionMode={selectionMode}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelectId}
          hideTypeColumn={libraryMediaTypeFilter !== "all"}
          hideStatusColumn={effectiveWatchStatus !== "all"}
          hideLastWatchedColumn={
            effectiveWatchStatus === "to_watch" ||
            effectiveWatchStatus === "untracked"
          }
          dimWatched={dimWatched}
          onSelectMediaType={(type) => {
            if (isLibraryTypePage) setLibraryType(type);
            else setMediaTypeFilter(type);
          }}
          onSelectStatus={(status) => switchTab("library", status)}
          onSelectYear={filterByYear}
          onSelectDirector={filterByDirector}
          onSelectGenre={filterByGenre}
        />
      ) : (
        <div className={gridClass}>
          {paginatedItems.map((item: MediaItem) => (
            <MediaCard
              key={item.id}
              media={mediaFromLibraryItem(item, {
                inWishlist:
                  item.tmdb_id != null &&
                  wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
              })}
              downloadMatch={findDownloadForItem(item)}
              onSelect={() => openDetail(item.id)}
              onQuickPlay={handleQuickPlay}
              onContextMenu={(e) =>
                setContextMenu({ x: e.clientX, y: e.clientY, item })
              }
              onSelectYear={filterByYear}
              onSelectDirector={filterByDirector}
              onToggleGenre={filterByGenre}
              selectionMode={selectionMode}
              selected={selectedIds.has(item.id)}
              onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
              dimWatched={dimWatched}
            />
          ))}
        </div>
      )}

      {!isLoading && sortedItems.length > 0 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={sortedItems.length}
          pageSize={pageSize}
          onPageChange={setPage}
          className={viewMode === "table" ? "mt-0 shrink-0" : "mt-4"}
        />
      )}
    </div>
  );
}
