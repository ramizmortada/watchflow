import type { Tier } from "@/types";

export const TIERS: readonly Tier[] = [
  "favorite",
  "loved",
  "liked",
  "mixed",
  "disliked",
] as const;

export interface TierMeta {
  key: Tier;
  label: string;
  glyph: string;
  description: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  badgeClasses: string;
}

export const TIER_CONFIG: Record<Tier, TierMeta> = {
  favorite: {
    key: "favorite",
    label: "Favorite",
    glyph: "★",
    description: "All-time favorite",
    textColor: "text-amber-300",
    bgColor: "bg-amber-500/15",
    borderColor: "border-amber-500/35",
    badgeClasses: "text-amber-300 bg-amber-500/15 border-amber-500/35",
  },
  loved: {
    key: "loved",
    label: "Loved",
    glyph: "♥",
    description: "High personal enthusiasm",
    textColor: "text-rose-300",
    bgColor: "bg-rose-500/15",
    borderColor: "border-rose-500/35",
    badgeClasses: "text-rose-300 bg-rose-500/15 border-rose-500/35",
  },
  liked: {
    key: "liked",
    label: "Liked",
    glyph: "▲",
    description: "Solid enjoyment",
    textColor: "text-sky-300",
    bgColor: "bg-sky-500/15",
    borderColor: "border-sky-500/35",
    badgeClasses: "text-sky-300 bg-sky-500/15 border-sky-500/35",
  },
  mixed: {
    key: "mixed",
    label: "Mixed",
    glyph: "●",
    description: "Divided or lukewarm feelings",
    textColor: "text-slate-200",
    bgColor: "bg-slate-500/15",
    borderColor: "border-slate-500/35",
    badgeClasses: "text-slate-200 bg-slate-500/15 border-slate-500/35",
  },
  disliked: {
    key: "disliked",
    label: "Disliked",
    glyph: "▼",
    description: "Didn't land",
    textColor: "text-orange-300/90",
    bgColor: "bg-orange-900/25",
    borderColor: "border-orange-700/40",
    badgeClasses: "text-orange-300/90 bg-orange-900/25 border-orange-700/40",
  },
};

export function isTier(value: unknown): value is Tier {
  return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

export function mapRatingToTier(score: number, maxScore: 5 | 10 = 5): Tier {
  const normalizedOutOf5 = maxScore === 10 ? score / 2 : score;
  if (normalizedOutOf5 >= 4.75) return "favorite";
  if (normalizedOutOf5 >= 3.75) return "loved";
  if (normalizedOutOf5 >= 2.75) return "liked";
  if (normalizedOutOf5 >= 1.75) return "mixed";
  return "disliked";
}
