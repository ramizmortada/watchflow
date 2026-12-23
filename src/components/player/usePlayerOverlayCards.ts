import { useEffect, useMemo } from "react";

import type { ToastContent } from "@/components/ui/toast";
import { playerApi, playerCommands } from "@/lib/player/api";
import { layoutOverlayCards, type OverlayCardSpec } from "@/lib/player/overlayCards";
import type { EpisodeTarget } from "@/lib/player/playlist";
import { episodeCode } from "./NextEpisodeCard";
import {
  CARDS_OVERLAY_ID,
  FULLSCREEN_FOOTER_ZONE,
  FULLSCREEN_HEADER_ZONE,
  type PlayerStatus,
} from "./playerWindowHelpers";

export interface PlayerOverlayCardsParams {
  toast: ToastContent | null;
  countdown: { key: string; target: EpisodeTarget; remaining: number } | null;
  handleFindEpisodeDownload: (season: number, episode: number) => void;
  handlePlayNextNow: () => void;
  handleCancelCountdown: () => void;
  status: PlayerStatus;
  mini: boolean;
  errorMessage: string | null;
  hasFile: boolean;
  stageVisible: boolean;
  stagePx: [number, number] | null;
  fullscreenOverlay: boolean;
  runCommandQuiet: (command: unknown[]) => Promise<void>;
  overlayActionsRef: { current: Map<string, () => void> };
}

export function usePlayerOverlayCards(params: PlayerOverlayCardsParams): void {
  const {
    toast,
    countdown,
    handleFindEpisodeDownload,
    handlePlayNextNow,
    handleCancelCountdown,
    status,
    mini,
    errorMessage,
    hasFile,
    stageVisible,
    stagePx,
    fullscreenOverlay,
    runCommandQuiet,
    overlayActionsRef,
  } = params;

  // ----- Bottom-right overlay cards (Round 4/5) ------------------------------
  // The completion toast and next-episode countdown are drawn over the video
  // by mpv (`osd-overlay` id 2) side by side at the bottom-right, bottom
  // aligned. Buttons are hit regions handled by the Rust pointer watcher,
  // which emits `player://overlay-action` with the region id.
  const overlayCards = useMemo<OverlayCardSpec[]>(() => {
    const cards: OverlayCardSpec[] = [];
    if (toast) {
      const options = typeof toast === "string" ? { message: toast } : toast;
      const buttons: OverlayCardSpec["buttons"] = [];
      if (options.actionLabel && options.onAction) {
        buttons.push({
          id: "toast:action:legacy",
          label: options.actionLabel,
          onPress: options.onAction,
          kind: "primary",
        });
      }
      options.actions?.forEach((action, index) => {
        buttons.push({
          id: `toast:action:${index}`,
          label: action.label,
          onPress: () => action.onAction(),
          kind: buttons.length === 0 ? "primary" : "secondary",
        });
      });
      cards.push({
        id: "toast",
        icon: "✓",
        title: options.message,
        meta: options.meta,
        tone: "toast",
        buttons,
      });
    }
    if (countdown) {
      const missing = !countdown.target.filePath;
      const code = episodeCode(countdown.target.season, countdown.target.episode);
      cards.push({
        id: "countdown",
        title: missing
          ? "Not downloaded"
          : `Next episode in ${Math.max(0, countdown.remaining)} s`,
        meta: countdown.target.name ? `${code} · ${countdown.target.name}` : code,
        tone: "plain",
        buttons: missing
          ? [
              {
                id: "countdown:find",
                label: "Find download",
                kind: "primary",
                onPress: () =>
                  handleFindEpisodeDownload(
                    countdown.target.season,
                    countdown.target.episode,
                  ),
              },
              {
                id: "countdown:cancel",
                label: "Cancel",
                kind: "ghost",
                onPress: handleCancelCountdown,
              },
            ]
          : [
              {
                id: "countdown:play",
                label: "Play now",
                kind: "primary",
                onPress: handlePlayNextNow,
              },
              {
                id: "countdown:cancel",
                label: "Cancel",
                kind: "ghost",
                onPress: handleCancelCountdown,
              },
            ],
      });
    }
    return cards;
  }, [
    toast,
    countdown,
    handleFindEpisodeDownload,
    handlePlayNextNow,
    handleCancelCountdown,
  ]);

  const overlayActionMap = useMemo(() => {
    const map = new Map<string, () => void>();
    for (const card of overlayCards) {
      for (const button of card.buttons) map.set(button.id, button.onPress);
    }
    return map;
  }, [overlayCards]);
  overlayActionsRef.current = overlayActionMap;

  const cardsVisible =
    status === "ready" &&
    !mini &&
    !errorMessage &&
    hasFile &&
    stageVisible &&
    stagePx !== null &&
    overlayCards.length > 0;

  useEffect(() => {
    if (!stagePx) return;
    const [width, height] = stagePx;
    const clear = () => {
      void playerApi.setOverlayRegions([]).catch(() => {});
      void playerApi
        .command(playerCommands.clearOsdOverlay(CARDS_OVERLAY_ID, width, height))
        .catch(() => {});
    };
    if (!cardsVisible) {
      clear();
      return;
    }
    // Fullscreen overlay chrome: keep the cards above the footer hover zone
    // (and below the header zone) so an overlay bar appearing on hover never
    // covers them. Docked layouts already exclude the DOM chrome from the
    // stage, so no insets are needed there.
    const layout = layoutOverlayCards(
      overlayCards,
      width,
      height,
      window.devicePixelRatio || 1,
      fullscreenOverlay
        ? { top: FULLSCREEN_HEADER_ZONE, bottom: FULLSCREEN_FOOTER_ZONE }
        : undefined,
    );
    void playerApi.setOverlayRegions(layout.regions).catch(() => {});
    if (layout.data) {
      void runCommandQuiet(
        playerCommands.osdOverlay(CARDS_OVERLAY_ID, layout.data, width, height),
      );
    } else {
      void runCommandQuiet(
        playerCommands.clearOsdOverlay(CARDS_OVERLAY_ID, width, height),
      );
    }
  }, [cardsVisible, stagePx, overlayCards, fullscreenOverlay, runCommandQuiet]);
}
