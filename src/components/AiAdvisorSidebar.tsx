import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Film,
  Loader2,
  MessageSquare,
  Play,
  Send,
  Square,
  Star,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { AiChatMessage, MediaItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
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
  onSelectMedia: (id: number) => void;
  onPlayFile: (filePath: string) => void;
  onOpenSettings: () => void;
}

const MOOD_PRESETS = [
  "Cozy & light movie tonight",
  "Mind-bending sci-fi or mystery",
  "Something under 100 minutes",
  "Pick from my Up Next list",
  "A great rewatch favorite",
];

export function AiAdvisorSidebar({
  open,
  onClose,
  allItems,
  onSelectMedia,
  onPlayFile,
  onOpenSettings,
}: AiAdvisorSidebarProps) {
  const [scope, setScope] = useState<"library" | "unwatched" | "open">(
    "unwatched",
  );
  const [mediaFilter, setMediaFilter] = useState<"all" | "movie" | "tv">("all");
  const [copied, setCopied] = useState(false);
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestGenRef = useRef(0);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, loading]);

  const scopedItems = useMemo(() => {
    return allItems.filter((item) => {
      if (mediaFilter !== "all" && item.media_type !== mediaFilter) {
        return false;
      }
      if (
        scope === "unwatched" &&
        item.watch_status !== "unwatched" &&
        item.watch_status !== "plan_to_watch"
      ) {
        return false;
      }
      return true;
    });
  }, [allItems, mediaFilter, scope]);

  if (!open) return null;

  const itemMap = new Map(allItems.map((i) => [i.id, i]));

  async function handleCopyPrompt() {
    const scopeLabel =
      scope === "unwatched"
        ? "Unwatched & Up Next"
        : scope === "library"
          ? "Entire Library"
          : "Library + Outside Suggestions";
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
      return `- ${i.title}${yr} | ${i.media_type}${dir}${gen}${rt}${rat} | status:${i.watch_status}`;
    });

    const prompt = [
      `Here is my local media library (Scope: ${scopeLabel}, Type: ${typeLabel}, ${scopedItems.length} titles).`,
      scope === "open"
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
      const res = await api.chatWithAi(apiMessages, scope, mediaFilter);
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
    <aside className="flex w-96 shrink-0 flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--sidebar))]">
      {/* Header */}
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-4">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
          <span className="text-sm font-medium">AI Companion</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleCopyPrompt}
            title={`Copy ${scopedItems.length} titles as a prompt for external AI`}
            className="inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-400">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Copy Prompt</span>
              </>
            )}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setError(null);
              }}
              title="Clear conversation"
              className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Close AI Sidebar"
            className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scope & Media Type Controls */}
      <div className="space-y-2 border-b border-[hsl(var(--border))] px-4 py-2.5">
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-0.5">
          {(
            [
              { id: "all", label: "Both" },
              { id: "movie", label: "Movies" },
              { id: "tv", label: "TV Shows" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMediaFilter(t.id)}
              className={cn(
                "h-7 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer",
                mediaFilter === t.id
                  ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                  : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
            Scope ({scopedItems.length})
          </span>
          <Select
            size="sm"
            value={scope}
            onChange={(e) =>
              setScope(e.target.value as "library" | "unwatched" | "open")
            }
          >
            <option value="unwatched">Unwatched &amp; Up Next</option>
            <option value="library">Entire Library</option>
            <option value="open">Library + New Ideas</option>
          </Select>
        </div>
      </div>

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
                            <Button
                              size="icon"
                              className="h-8 w-8 shrink-0"
                              title="Play Video"
                              onClick={(e) => {
                                e.stopPropagation();
                                onPlayFile(playTarget);
                              }}
                            >
                              <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                            </Button>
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
        className="border-t border-[hsl(var(--border))] p-3"
      >
        <div className="flex items-end gap-2">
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
            className="flex-1 resize-none rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--background))] px-3 py-2 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
          />
          {loading ? (
            <Button
              type="button"
              variant="destructive"
              size="icon"
              onClick={handleStop}
              title="Stop generating"
              className="h-9 w-9 shrink-0"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              variant="secondary"
              size="icon"
              disabled={!input.trim()}
              title="Send"
              className="h-9 w-9 shrink-0"
            >
              <Send className="h-4 w-4" />
            </Button>
          )}
        </div>
      </form>
    </aside>
  );
}
