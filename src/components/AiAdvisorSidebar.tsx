import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  CircleDashed,
  CloudRain,
  Compass,
  Copy,
  Film,
  Flame,
  Library,
  Loader2,
  MessageSquare,
  PanelRightClose,
  Play,
  Send,
  Sparkles,
  Square,
  Star,
  Sun,
  Trash2,
  Tv,
  X,
  XCircle,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type {
  AiChatMessage,
  AiMoodSuggestion,
  MediaItem,
  Mood,
  PlannedPriority,
} from "@/types";
import { PlannedPriorityIcon } from "@/components/ui/tier-badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";

interface ChatEntry {
  role: "user" | "model";
  text: string;
  recommendedIds?: number[];
}

interface AiAdvisorSidebarProps {
  open: boolean;
  onClose: () => void;
  allItems: MediaItem[];
  hasApiKey?: boolean;
  onSelectMedia: (id: number) => void;
  onPlayFile: (filePath: string) => void;
  onOpenSettings: () => void;
  onMoodsApplied?: (count: number) => Promise<void> | void;
  selectedIds?: number[];
  aiMoodTrigger?: { ids: number[]; seq: number } | null;
}

const MOOD_BADGE_META: Record<
  Mood,
  { label: string; Icon: typeof Sun; badgeClass: string }
> = {
  light: {
    label: "Light",
    Icon: Sun,
    badgeClass: "border-amber-400/30 bg-amber-400/15 text-amber-300",
  },
  heavy: {
    label: "Heavy",
    Icon: CloudRain,
    badgeClass: "border-blue-400/30 bg-blue-400/15 text-blue-400",
  },
  intense: {
    label: "Intense",
    Icon: Flame,
    badgeClass: "border-rose-400/30 bg-rose-400/15 text-rose-400",
  },
  curious: {
    label: "Curious",
    Icon: Compass,
    badgeClass: "border-teal-400/30 bg-teal-400/15 text-teal-400",
  },
  uncategorized: {
    label: "Uncategorized",
    Icon: CircleDashed,
    badgeClass:
      "border-[hsl(var(--border))] bg-white/5 text-[hsl(var(--muted-foreground))]",
  },
};

const MOOD_PRESETS = [
  "Cozy & light movie tonight",
  "Mind-bending sci-fi or mystery",
  "Something under 100 minutes",
  "Pick from my To Watch list",
  "A great rewatch favorite",
];

const PLANNED_PRIORITY_OPTIONS: {
  id: PlannedPriority;
  label: string;
  color: string;
}[] = [
  { id: "up_next", label: "Up Next", color: "text-amber-400" },
  { id: "high", label: "High Priority", color: "text-amber-400" },
  { id: "normal", label: "Someday", color: "text-amber-400" },
];

export function AiAdvisorSidebar({
  open,
  onClose,
  allItems,
  hasApiKey = true,
  onSelectMedia,
  onPlayFile,
  onOpenSettings,
  onMoodsApplied,
  selectedIds = [],
  aiMoodTrigger = null,
}: AiAdvisorSidebarProps) {
  const [mode, setMode] = useState<"chat" | "moods">("chat");
  const [moodScope, setMoodScope] = useState<
    "uncategorized" | "all_unlocked" | "selected"
  >("all_unlocked");
  const [moodLoading, setMoodLoading] = useState(false);
  const [moodApplying, setMoodApplying] = useState(false);
  const [moodError, setMoodError] = useState<string | null>(null);
  const [moodProgress, setMoodProgress] = useState<{
    current: number;
    total: number;
    message: string;
  } | null>(null);
  const [moodElapsedSecs, setMoodElapsedSecs] = useState(0);
  const [moodSuggestions, setMoodSuggestions] = useState<
    AiMoodSuggestion[] | null
  >(null);
  const [moodDecisions, setMoodDecisions] = useState<
    Record<number, "accepted" | "declined">
  >({});
  const moodReqGenRef = useRef(0);

  const uncategorizedCount = useMemo(
    () => allItems.filter((i) => i.mood === "uncategorized").length,
    [allItems],
  );

  useEffect(() => {
    const unlistenPromise = listen<{
      current: number;
      total: number;
      message: string;
    }>("ai-mood-progress", (event) => {
      setMoodProgress(event.payload);
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, []);

  useEffect(() => {
    if (!moodLoading) {
      setMoodElapsedSecs(0);
      return;
    }
    const timer = setInterval(() => {
      setMoodElapsedSecs((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [moodLoading]);

  async function runMoodAnalysis(
    targetScope = moodScope,
    targetIds?: number[],
  ) {
    const gen = ++moodReqGenRef.current;
    setMode("moods");
    setMoodLoading(true);
    setMoodError(null);
    setMoodProgress(null);
    setMoodSuggestions(null);
    setMoodDecisions({});
    try {
      const idsToSend =
        targetScope === "selected" ? (targetIds ?? selectedIds) : undefined;
      const res = await api.suggestMoodsWithAi(targetScope, idsToSend);
      if (moodReqGenRef.current !== gen) return;
      setMoodSuggestions(res);
      const initial: Record<number, "accepted" | "declined"> = {};
      for (const s of res) {
        initial[s.id] = "accepted";
      }
      setMoodDecisions(initial);
    } catch (e) {
      if (moodReqGenRef.current !== gen) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== "Cancelled") {
        setMoodError(msg);
      }
    } finally {
      if (moodReqGenRef.current === gen) {
        setMoodLoading(false);
        setMoodProgress(null);
      }
    }
  }

  async function handleCancelMoodAnalysis() {
    moodReqGenRef.current += 1;
    setMoodLoading(false);
    setMoodProgress(null);
    setMoodError(null);
    try {
      await api.cancelAiChat();
    } catch {
      // ignore cancel errors
    }
  }

  useEffect(() => {
    if (!aiMoodTrigger || aiMoodTrigger.ids.length === 0) return;
    setMoodScope("selected");
    void runMoodAnalysis("selected", aiMoodTrigger.ids);
  }, [aiMoodTrigger?.seq]);

  async function acceptSingleSuggestion(s: AiMoodSuggestion) {
    if (moodApplying) return;
    setMoodApplying(true);
    setMoodError(null);
    try {
      const count = await api.applyMoodUpdates([
        { media_id: s.id, mood: s.suggested_mood },
      ]);
      setMoodSuggestions((prev) =>
        prev ? prev.filter((item) => item.id !== s.id) : null,
      );
      await onMoodsApplied?.(count);
    } catch (e) {
      setMoodError(e instanceof Error ? e.message : String(e));
    } finally {
      setMoodApplying(false);
    }
  }

  function declineSingleSuggestion(id: number) {
    setMoodSuggestions((prev) =>
      prev ? prev.filter((item) => item.id !== id) : null,
    );
  }

  async function acceptAllSuggestions() {
    if (!moodSuggestions || moodSuggestions.length === 0 || moodApplying) return;
    setMoodApplying(true);
    setMoodError(null);
    try {
      const updates = moodSuggestions.map((s) => ({
        media_id: s.id,
        mood: s.suggested_mood,
      }));
      const count = await api.applyMoodUpdates(updates);
      await onMoodsApplied?.(count);
      setMoodSuggestions(null);
      setMoodDecisions({});
    } catch (e) {
      setMoodError(e instanceof Error ? e.message : String(e));
    } finally {
      setMoodApplying(false);
    }
  }

  function declineAllSuggestions() {
    setMoodSuggestions(null);
    setMoodDecisions({});
  }

  async function applyMoodUpdates() {
    await acceptAllSuggestions();
  }
  const [selectedPriorities, setSelectedPriorities] = useState<PlannedPriority[]>([
    "up_next",
    "high",
    "normal",
  ]);
  const [allowOutside, setAllowOutside] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const scopeRef = useRef<HTMLDivElement>(null);
  const [mediaFilter, setMediaFilter] = useState<"all" | "movie" | "tv">("all");
  const [copied, setCopied] = useState(false);
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestGenRef = useRef(0);

  useEffect(() => {
    if (!scopeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (scopeRef.current && !scopeRef.current.contains(e.target as Node)) {
        setScopeOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setScopeOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [scopeOpen]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, loading]);

  const scopedItems = useMemo(() => {
    const allowed = new Set(selectedPriorities);
    return allItems.filter((item) => {
      if (mediaFilter !== "all" && item.media_type !== mediaFilter) {
        return false;
      }
      if (!item.want_to_watch) return false;
      const prio = (item.planned_priority ?? "normal") as PlannedPriority;
      return allowed.has(prio);
    });
  }, [allItems, mediaFilter, selectedPriorities]);

  if (!open) return null;

  const itemMap = new Map(allItems.map((i) => [i.id, i]));

  function togglePriority(prio: PlannedPriority) {
    setSelectedPriorities((prev) =>
      prev.includes(prio) ? prev.filter((p) => p !== prio) : [...prev, prio],
    );
  }

  const scopeSummary = (() => {
    if (selectedPriorities.length === PLANNED_PRIORITY_OPTIONS.length) {
      return allowOutside ? "All Planned + Ideas" : "All Planned";
    }
    if (selectedPriorities.length === 1) {
      const label =
        PLANNED_PRIORITY_OPTIONS.find((p) => p.id === selectedPriorities[0])?.label ??
        "1 priority";
      return allowOutside ? `${label} + Ideas` : label;
    }
    if (selectedPriorities.length === 0) {
      return allowOutside ? "New Ideas Only" : "None selected";
    }
    return allowOutside
      ? `${selectedPriorities.length} priorities + Ideas`
      : `${selectedPriorities.length} priorities`;
  })();

  async function handleCopyPrompt() {
    const scopeLabel = scopeSummary;
    const typeLabel =
      mediaFilter === "movie"
        ? "Movies"
        : mediaFilter === "tv"
          ? "TV Shows"
          : "Movies & TV Shows";

    const lines = scopedItems.map((i) => {
      const yr = i.year ? ` (${i.year})` : "";
      const dir = i.director ? ` | Dir: ${i.director}` : "";
      const gen = i.genres.length > 0 ? ` | ${i.genres.join(", ")}` : "";
      const rt = i.runtime ? ` | ${formatDuration(i.runtime)}` : "";
      const rat = i.rating ? ` | ★${i.rating.toFixed(1)}` : "";
      const prio = i.planned_priority ?? "normal";
      return `- ${i.title}${yr} | ${i.media_type}${dir}${gen}${rt}${rat} | planned:${prio}`;
    });

    const prompt = [
      `Here is my local media library (Scope: ${scopeLabel}, Type: ${typeLabel}, ${scopedItems.length} titles).`,
      allowOutside
        ? "Please recommend what to watch based on my mood. Prioritize titles from my library, and feel free to suggest outside titles if needed."
        : "Please recommend what to watch based on my mood using only the titles in this list, and explain why each pick fits.",
      "",
      "LIBRARY:",
      ...(lines.length > 0 ? lines : ["(No matching titles in this filter)"]),
      "",
      "My mood / request:",
    ].join("\n");

    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleStop() {
    requestGenRef.current += 1;
    setLoading(false);
    await api.cancelAiChat();
  }

  async function sendMessage(textToSend?: string) {
    const trimmed = (textToSend ?? input).trim();
    if (!trimmed || loading) return;

    const gen = ++requestGenRef.current;
    const nextHistory: ChatEntry[] = [
      ...messages,
      { role: "user", text: trimmed },
    ];
    setMessages(nextHistory);
    if (!textToSend) setInput("");
    setLoading(true);
    setError(null);

    try {
      const apiMessages: AiChatMessage[] = nextHistory.map((m) => ({
        role: m.role,
        text: m.text,
      }));
      const res = await api.chatWithAi(
        apiMessages,
        selectedPriorities,
        allowOutside,
        mediaFilter,
      );
      if (requestGenRef.current !== gen) return;
      setMessages([
        ...nextHistory,
        {
          role: "model",
          text: res.reply,
          recommendedIds: res.recommended_ids,
        },
      ]);
    } catch (err) {
      if (requestGenRef.current !== gen) return;
      const msg = String(err);
      if (msg !== "Cancelled") {
        setError(msg);
      }
    } finally {
      if (requestGenRef.current === gen) {
        setLoading(false);
      }
    }
  }

  return (
    <aside className="relative z-10 flex w-96 shrink-0 flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--sidebar))]">
      {/* Header */}
      <div className="flex h-16 shrink-0 items-center gap-2 border-b border-[hsl(var(--border))] px-3">
        <Tooltip content="Collapse AI Sidebar" side="bottom">
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <PanelRightClose className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </Tooltip>

        <SegmentedTabs
          fullWidth
          ariaLabel="AI Mode"
          value={mode}
          onChange={setMode}
          className="flex-1 min-w-0"
          items={[
            { id: "chat", label: "Advisor", Icon: MessageSquare },
            { id: "moods", label: "Moods", Icon: Sparkles },
          ]}
        />

        {(!hasApiKey || (mode === "chat" && messages.length > 0)) && (
          <div className="flex shrink-0 items-center gap-1">
            {!hasApiKey && (
              <Tooltip content="Set your Gemini API key in Settings" side="bottom">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-400 transition-colors hover:bg-amber-500/20 cursor-pointer"
                >
                  <AlertCircle className="h-3 w-3" />
                  Setup API
                </button>
              </Tooltip>
            )}
            {mode === "chat" && messages.length > 0 && (
              <Tooltip content="Clear conversation" side="bottom">
                <button
                  type="button"
                  onClick={() => {
                    setMessages([]);
                    setError(null);
                  }}
                  className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </div>

      {mode === "moods" ? (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b border-[hsl(var(--border))] p-3 space-y-2.5">
            {!hasApiKey ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                <span>Add a Gemini API key first.</span>
                <Button size="sm" variant="secondary" onClick={onOpenSettings}>
                  Settings
                </Button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <SegmentedTabs
                    fullWidth
                    ariaLabel="Mood scope"
                    value={moodScope}
                    onChange={setMoodScope}
                    className="flex-1 min-w-0"
                    items={[
                      {
                        id: "all_unlocked",
                        label: "All",
                        disabled: moodLoading || moodApplying,
                      },
                      {
                        id: "uncategorized",
                        label: "Uncategorized",
                        count: uncategorizedCount,
                        disabled: moodLoading || moodApplying,
                      },
                      ...(selectedIds.length > 0
                        ? [
                            {
                              id: "selected" as const,
                              label: "Selected",
                              count: selectedIds.length,
                              disabled: moodLoading || moodApplying,
                            },
                          ]
                        : []),
                    ]}
                  />
                  {moodLoading ? (
                    <Tooltip content="Cancel AI categorization" side="bottom">
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={handleCancelMoodAnalysis}
                      >
                        <Square className="h-3 w-3 fill-current" />
                        Cancel
                      </Button>
                    </Tooltip>
                  ) : (
                    <Button
                      size="sm"
                      disabled={moodApplying}
                      onClick={() => runMoodAnalysis(moodScope)}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {moodSuggestions ? "Re-run" : "Analyze"}
                    </Button>
                  )}
                </div>
                {moodSuggestions && moodSuggestions.length > 0 && (
                  <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))]">
                    <span>
                      {moodSuggestions.length} suggestion
                      {moodSuggestions.length === 1 ? "" : "s"}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={moodApplying}
                        onClick={acceptAllSuggestions}
                        className="inline-flex items-center gap-1 font-medium text-[#4cc38a] hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        <CheckCheck className="h-3 w-3" />
                        Accept All
                      </button>
                      <button
                        type="button"
                        disabled={moodApplying}
                        onClick={declineAllSuggestions}
                        className="inline-flex items-center gap-1 font-medium text-rose-400 hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        <XCircle className="h-3 w-3" />
                        Decline All
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            {moodError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
                {moodError}
              </div>
            )}

            {moodLoading && (
              <div className="space-y-2.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2 font-medium text-[hsl(var(--foreground))]">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--primary))]" />
                    <span className="truncate">
                      {moodProgress?.message ?? "Getting your titles ready..."}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                    {moodProgress && moodProgress.total > 0
                      ? `${moodProgress.current}/${moodProgress.total} · ${moodElapsedSecs}s`
                      : `${moodElapsedSecs}s`}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--accent))]">
                  <div
                    className="h-full rounded-full bg-[hsl(var(--primary))] transition-all duration-300"
                    style={{
                      width:
                        moodProgress && moodProgress.total > 0
                          ? `${Math.max(
                              8,
                              Math.round(
                                (moodProgress.current / moodProgress.total) * 100,
                              ),
                            )}%`
                          : "12%",
                    }}
                  />
                </div>
              </div>
            )}

            {!moodLoading && !moodSuggestions && !moodError && (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-3.5 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                Click <strong className="text-[hsl(var(--foreground))]">Analyze</strong> to let AI Companion review your library using its own knowledge first, falling back to synopsis, genres, and keywords.
              </div>
            )}

            {!moodLoading && moodSuggestions && moodSuggestions.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center">
                <CheckCheck className="h-6 w-6 text-[#4cc38a]" />
                <p className="text-xs font-medium">No mood changes suggested</p>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  All analyzed titles already match the AI&apos;s assessment.
                </p>
              </div>
            )}

            {!moodLoading &&
              moodSuggestions &&
              moodSuggestions.map((s) => {
                const decision = moodDecisions[s.id] ?? "accepted";
                const isAccepted = decision === "accepted";
                const fromMeta =
                  MOOD_BADGE_META[s.current_mood] ??
                  MOOD_BADGE_META.uncategorized;
                const toMeta =
                  MOOD_BADGE_META[s.suggested_mood] ??
                  MOOD_BADGE_META.uncategorized;
                const FromIcon = fromMeta.Icon;
                const ToIcon = toMeta.Icon;
                const posterUrl = localImageUrl(s.poster_local_path);

                return (
                  <div
                    key={s.id}
                    className={cn(
                      "rounded-xl border p-2.5 transition-colors space-y-2",
                      isAccepted
                        ? "border-[#4cc38a]/30 bg-[#4cc38a]/5"
                        : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 opacity-60",
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectMedia(s.id)}
                        className="h-12 w-8 shrink-0 overflow-hidden rounded bg-[hsl(var(--background))] cursor-pointer"
                      >
                        {posterUrl ? (
                          <img
                            src={posterUrl}
                            alt={s.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                            <Film className="h-3.5 w-3.5 opacity-50" />
                          </div>
                        )}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => onSelectMedia(s.id)}
                            className="truncate text-left text-xs font-medium hover:underline cursor-pointer"
                          >
                            {s.title}
                            {s.year ? ` (${s.year})` : ""}
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            <Tooltip content="Accept and apply" side="top">
                              <button
                                type="button"
                                disabled={moodApplying}
                                onClick={() => acceptSingleSuggestion(s)}
                                className="flex h-6 w-6 items-center justify-center rounded border border-[#4cc38a]/40 bg-[#4cc38a]/15 text-[#4cc38a] transition-colors hover:bg-[#4cc38a]/30 disabled:opacity-50 cursor-pointer"
                              >
                                <Check className="h-3 w-3" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Decline" side="top">
                              <button
                                type="button"
                                disabled={moodApplying}
                                onClick={() => declineSingleSuggestion(s.id)}
                                className="flex h-6 w-6 items-center justify-center rounded border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] transition-colors hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-50 cursor-pointer"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </Tooltip>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                              fromMeta.badgeClass,
                            )}
                          >
                            <FromIcon className="h-2.5 w-2.5" />
                            {fromMeta.label}
                          </span>
                          <ArrowRight className="h-2.5 w-2.5 text-[hsl(var(--muted-foreground))]" />
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                              toMeta.badgeClass,
                            )}
                          >
                            <ToIcon className="h-2.5 w-2.5" />
                            {toMeta.label}
                          </span>
                          <span className="ml-auto text-[10px] text-[hsl(var(--muted-foreground))]">
                            {s.source === "knowledge" ? "Knowledge" : "Metadata"}
                          </span>
                        </div>

                        {s.reason && (
                          <p className="text-[11px] leading-snug text-[hsl(var(--muted-foreground))]">
                            {s.reason}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>

          {moodSuggestions && moodSuggestions.length > 0 && (
            <div className="flex items-center justify-end gap-2 border-t border-[hsl(var(--border))] p-3">
              <Button
                variant="ghost"
                size="sm"
                disabled={moodApplying}
                onClick={() => {
                  setMoodSuggestions(null);
                  setMoodDecisions({});
                }}
              >
                Clear
              </Button>
              <Button
                size="sm"
                disabled={moodSuggestions.length === 0 || moodApplying}
                onClick={applyMoodUpdates}
              >
                {moodApplying ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Applying...
                  </>
                ) : (
                  `Apply ${moodSuggestions.length} Change${moodSuggestions.length === 1 ? "" : "s"}`
                )}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
      {/* Messages Area */}
      <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <div className="space-y-4 pt-4">
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-4 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
              Tell me your mood, time limit, or favorite directors—I&apos;ll pick titles straight from your local library.
            </div>
            <div className="space-y-2">
              <div className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Quick Moods
              </div>
              <div className="flex flex-wrap gap-1.5">
                {MOOD_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => sendMessage(preset)}
                    className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2.5 py-1.5 text-left text-xs text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--accent))] cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => runMoodAnalysis()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[hsl(var(--primary))]/30 bg-[hsl(var(--primary))]/10 px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--primary))] transition-colors hover:bg-[hsl(var(--primary))]/20 cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" />
                  Categorize library moods with AI
                </button>
              </div>
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => (
            <div key={idx} className="space-y-2.5">
              <div
                className={
                  msg.role === "user"
                    ? "ml-8 rounded-xl bg-[hsl(var(--accent))] px-3.5 py-2.5 text-xs leading-relaxed text-[hsl(var(--foreground))]"
                    : "rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/80 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap"
                }
              >
                {msg.text}
              </div>

              {msg.role === "model" &&
                msg.recommendedIds &&
                msg.recommendedIds.length > 0 && (
                  <div className="space-y-1.5">
                    {msg.recommendedIds.map((id) => {
                      const item = itemMap.get(id);
                      if (!item) return null;
                      const posterUrl = localImageUrl(item.poster_local_path);
                      const playTarget =
                        item.media_type === "tv"
                          ? item.next_episode_file_path || item.primary_file_path
                          : item.primary_file_path;

                      return (
                        <div
                          key={id}
                          onClick={() => onSelectMedia(item.id)}
                          className="flex items-center justify-between gap-2.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-2 transition-colors hover:border-white/25 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="h-12 w-8 shrink-0 overflow-hidden rounded border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
                              {posterUrl ? (
                                <img
                                  src={posterUrl}
                                  alt={item.title}
                                  className="h-full w-full object-cover"
                                />
                              ) : item.media_type === "tv" ? (
                                <Tv className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                              ) : (
                                <Film className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium">
                                {item.title}
                              </div>
                              <div className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                                {item.year && <span>{item.year}</span>}
                                {item.rating && (
                                  <span className="inline-flex items-center gap-0.5 text-[hsl(var(--foreground))]">
                                    <Star className="h-2.5 w-2.5 fill-[hsl(var(--primary))] text-[hsl(var(--primary))]" />
                                    {item.rating.toFixed(1)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {playTarget && (
                            <Tooltip content="Play Video" side="left">
                              <Button
                                size="icon"
                                className="h-8 w-8 shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPlayFile(playTarget);
                                }}
                              >
                                <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                              </Button>
                            </Tooltip>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
            </div>
          ))
        )}

        {loading && (
          <div className="flex items-center gap-2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/80 px-3.5 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[hsl(var(--primary))]" />
            Thinking about your library
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300 space-y-2">
            <p>{error}</p>
            {error.toLowerCase().includes("api key") && (
              <Button size="sm" variant="secondary" onClick={onOpenSettings}>
                Open Settings
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Input Box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="border-t border-[hsl(var(--border))] p-3 space-y-2"
      >
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
          placeholder="Ask for a recommendation"
          className="w-full resize-none rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3 py-2 text-xs text-[hsl(var(--foreground))] transition-colors duration-150 placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:bg-[hsl(var(--background))] focus-visible:border-white/15"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Select
              size="sm"
              direction="up"
              value={mediaFilter}
              icons={{
                all: <Library className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
                movie: <Film className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
                tv: <Tv className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
              }}
              onChange={(e) =>
                setMediaFilter(e.target.value as "all" | "movie" | "tv")
              }
            >
              <option value="all">All</option>
              <option value="movie">Movies</option>
              <option value="tv">TV</option>
            </Select>

            <div ref={scopeRef} className="relative min-w-0">
              <Tooltip content={`Scope (${scopedItems.length} titles)`} side="top" className="w-full">
                <button
                  type="button"
                  onClick={() => setScopeOpen((v) => !v)}
                  className="flex h-8 max-w-[190px] items-center justify-between gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors duration-150 hover:bg-[hsl(var(--accent))] cursor-pointer"
                >
                  <span className="truncate">{scopeSummary}</span>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))] transition-transform duration-150",
                      scopeOpen && "rotate-180",
                    )}
                  />
                </button>
              </Tooltip>

              {scopeOpen && (
                <div className="absolute bottom-full left-0 z-50 mb-1.5 w-56 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
                  <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                    <span>Planned ({scopedItems.length})</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedPriorities.length === PLANNED_PRIORITY_OPTIONS.length) {
                          setSelectedPriorities(["up_next"]);
                        } else {
                          setSelectedPriorities(
                            PLANNED_PRIORITY_OPTIONS.map((p) => p.id),
                          );
                        }
                      }}
                      className="text-[hsl(var(--primary))] hover:underline cursor-pointer"
                    >
                      {selectedPriorities.length === PLANNED_PRIORITY_OPTIONS.length
                        ? "Reset"
                        : "Select All"}
                    </button>
                  </div>

                  <div className="space-y-0.5">
                    {PLANNED_PRIORITY_OPTIONS.map(({ id, label, color }) => {
                      const checked = selectedPriorities.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => togglePriority(id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                            checked
                              ? "bg-[hsl(var(--accent))]/60 text-[hsl(var(--foreground))]"
                              : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/40 hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <PlannedPriorityIcon
                              priority={id}
                              className={cn("h-3.5 w-3.5 shrink-0", color)}
                            />
                            <span>{label}</span>
                          </span>
                          <span
                            className={cn(
                              "flex h-4 w-4 items-center justify-center rounded border",
                              checked
                                ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                : "border-white/30 bg-transparent text-transparent",
                            )}
                          >
                            <Check className="h-3 w-3 stroke-[3]" />
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="my-1.5 border-t border-[hsl(var(--border))]" />

                  <button
                    type="button"
                    role="switch"
                    aria-checked={allowOutside}
                    onClick={() => setAllowOutside((v) => !v)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                      allowOutside
                        ? "bg-[hsl(var(--primary))]/10 text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/40 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Sparkles
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          allowOutside && "text-[hsl(var(--primary))]",
                        )}
                        strokeWidth={1.75}
                      />
                      <span>Allow new ideas</span>
                    </span>
                    <span
                      className={cn(
                        "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-150",
                        allowOutside
                          ? "bg-[hsl(var(--primary))]"
                          : "bg-white/20",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform duration-150",
                          allowOutside ? "translate-x-3.5" : "translate-x-0.5",
                        )}
                      />
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Tooltip
              content={
                copied
                  ? "Copied to clipboard"
                  : `Copy ${scopedItems.length} titles as a prompt`
              }
              side="top"
            >
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={handleCopyPrompt}
                className="h-8 w-8 shrink-0"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
            </Tooltip>

            {loading ? (
              <Tooltip content="Stop generating" side="top">
                <Button
                  type="button"
                  variant="destructive"
                  size="icon"
                  onClick={handleStop}
                  className="h-8 w-8 shrink-0"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </Button>
              </Tooltip>
            ) : (
              <Tooltip content="Send" side="top">
                <Button
                  type="submit"
                  variant="secondary"
                  size="icon"
                  disabled={!input.trim()}
                  className="h-8 w-8 shrink-0"
                >
                  <Send className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>
      </form>
        </>
      )}
    </aside>
  );
}
