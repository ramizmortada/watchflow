import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildPageItems } from "@/lib/pagination";
import { cn } from "@/lib/utils";

export interface PaginationFooterContextValue {
  /** App-level footer element outside every scroll area; null until mounted. */
  footerEl: HTMLElement | null;
  /** True while the active page has a visible pagination bar. */
  footerActive: boolean;
  /**
   * Marks a pagination bar as active in the footer. Call the returned cleanup
   * when the bar hides or unmounts. Stable for the provider's lifetime.
   */
  registerFooter: (id: symbol) => () => void;
}

export const PaginationFooterContext =
  createContext<PaginationFooterContextValue | null>(null);

/**
 * Owns the shared footer state for App: whether the footer strip shows, its
 * DOM node, and the registration used by PaginationBar.
 */
export function usePaginationFooterState() {
  const ownersRef = useRef<Set<symbol>>(new Set());
  const [footerEl, setFooterEl] = useState<HTMLElement | null>(null);
  const [footerActive, setFooterActive] = useState(false);

  const registerFooter = useCallback((id: symbol) => {
    ownersRef.current.add(id);
    setFooterActive(true);
    return () => {
      ownersRef.current.delete(id);
      if (ownersRef.current.size === 0) setFooterActive(false);
    };
  }, []);

  const footerRef = useCallback((el: HTMLElement | null) => {
    setFooterEl(el);
  }, []);

  const contextValue = useMemo(
    () => ({ footerEl, footerActive, registerFooter }),
    [footerEl, footerActive, registerFooter],
  );

  return { footerActive, footerRef, contextValue };
}

/**
 * Scrolls the page's scroll container back to the top after a page change, so
 * the next/previous page is browsed from its start instead of wherever the
 * pagination bar was clicked. Prefers the scroller marked with
 * `data-page-scroll` (needed when the bar lives in the app footer, outside the
 * scroll area), then the nearest scrollable ancestor, `<main>`, or the window.
 */
function scrollContainerToTop(from: HTMLElement | null) {
  const marked = document.querySelector<HTMLElement>("[data-page-scroll]");
  if (marked) {
    marked.scrollTop = 0;
    return;
  }
  let node: HTMLElement | null = from?.parentElement ?? null;
  while (node) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight
    ) {
      node.scrollTop = 0;
      return;
    }
    node = node.parentElement;
  }
  const main = document.querySelector<HTMLElement>("main");
  if (main && main.scrollHeight > main.clientHeight) {
    main.scrollTop = 0;
    return;
  }
  window.scrollTo({ top: 0 });
}

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize?: number;
  itemCountOnPage?: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize = 36,
  itemCountOnPage,
  onPageChange,
  className,
}: PaginationBarProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ownerIdRef = useRef<symbol>(Symbol("pagination-bar"));
  const footer = useContext(PaginationFooterContext);
  const registerFooter = footer?.registerFooter;
  const active = totalPages > 1 && totalItems > 0;

  useEffect(() => {
    if (!active || !registerFooter) return;
    return registerFooter(ownerIdRef.current);
  }, [active, registerFooter]);

  if (!active) return null;

  const changePage = (next: number) => {
    scrollContainerToTop(rootRef.current);
    onPageChange(next);
  };

  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageItems = buildPageItems(safePage, totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end =
    itemCountOnPage != null
      ? Math.min(start + Math.max(0, itemCountOnPage - 1), totalItems)
      : Math.min(safePage * pageSize, totalItems);

  const content = (
    <div
      ref={rootRef}
      className={cn(
        footer
          ? "flex w-full flex-wrap items-center justify-between gap-2 text-[11px] text-[hsl(var(--muted-foreground))]"
          : "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-xs text-[hsl(var(--muted-foreground))]",
        !footer && className,
      )}
    >
      <span className="tabular-nums">
        Showing {start.toLocaleString()}-{end.toLocaleString()} of{" "}
        {totalItems.toLocaleString()}
      </span>

      <div className={cn("flex items-center", footer ? "gap-1" : "gap-2")}>
        <Button
          variant="secondary"
          size="sm"
          disabled={safePage <= 1}
          onClick={() => changePage(Math.max(1, safePage - 1))}
          className={cn(
            "gap-1",
            footer ? "h-6 px-1.5 text-[10px]" : "px-2.5",
          )}
        >
          <ChevronLeft className={footer ? "h-3 w-3" : "h-3.5 w-3.5"} />
          Prev
        </Button>

        <nav
          aria-label="Pagination"
          className={cn("flex items-center", footer ? "gap-0.5" : "gap-1")}
        >
          {pageItems.map((item, index) =>
            item === "ellipsis" ? (
              <span
                key={`ellipsis-${index}`}
                aria-hidden="true"
                className="px-0.5 text-[hsl(var(--muted-foreground))]"
              >
                .
              </span>
            ) : (
              <Button
                key={item}
                variant={item === safePage ? "default" : "secondary"}
                size="sm"
                aria-label={`Page ${item}`}
                aria-current={item === safePage ? "page" : undefined}
                onClick={() => {
                  if (item !== safePage) changePage(item);
                }}
                className={cn(
                  "tabular-nums",
                  footer ? "h-6 min-w-5 px-1.5 text-[10px]" : "min-w-8 px-2",
                )}
              >
                {item}
              </Button>
            ),
          )}
        </nav>

        <Button
          variant="secondary"
          size="sm"
          disabled={safePage >= totalPages}
          onClick={() => changePage(Math.min(totalPages, safePage + 1))}
          className={cn(
            "gap-1",
            footer ? "h-6 px-1.5 text-[10px]" : "px-2.5",
          )}
        >
          Next
          <ChevronRight className={footer ? "h-3 w-3" : "h-3.5 w-3.5"} />
        </Button>
      </div>
    </div>
  );

  if (footer) {
    // App owns the footer strip; the bar renders into it so it stays outside
    // the page's scroll area. Until the strip mounts, render nothing.
    return footer.footerEl
      ? createPortal(content, footer.footerEl)
      : null;
  }
  return content;
}

/** Inline fallback for contexts without the App footer provider. */
export function PaginationFooterProvider({
  value,
  children,
}: {
  value: PaginationFooterContextValue;
  children: ReactNode;
}) {
  return (
    <PaginationFooterContext.Provider value={value}>
      {children}
    </PaginationFooterContext.Provider>
  );
}
