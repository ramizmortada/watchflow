// Pure notice-channel rules shared by App.tsx, the scan listener and the toast.

export type NoticeStage =
  | "scanning"
  | "matching"
  | "applying_posters"
  | "done"
  | "error";

export interface NoticeInput {
  stage: NoticeStage;
  message: string;
  current: number;
  total: number;
  dismissMs?: number;
}

export interface AppNotice extends NoticeInput {
  token: number;
}

export type NoticeTone = "done" | "error" | "busy";

export const SCAN_DONE_DISMISS_MS = 6000;
export const BULK_NOTICE_MS = 3000;
export const POSTER_NOTICE_MS = 3500;
export const AI_MOOD_NOTICE_MS = 4000;

export function createNotice(input: NoticeInput, token: number): AppNotice {
  return { ...input, token };
}

export function noticeTitle(stage: NoticeStage): string {
  switch (stage) {
    case "scanning":
      return "Scanning Folders";
    case "matching":
      return "Matching TMDB Metadata";
    case "applying_posters":
      return "Applying Folder Posters";
    case "done":
      return "Complete";
    default:
      return "Scan Notice";
  }
}

export function isCancellableStage(stage: NoticeStage): boolean {
  return stage === "scanning" || stage === "matching";
}

export function noticeTone(stage: NoticeStage): NoticeTone {
  if (stage === "done") return "done";
  if (stage === "error") return "error";
  return "busy";
}

export function noticeShowsProgress(stage: NoticeStage, total: number): boolean {
  return (stage === "matching" || stage === "applying_posters") && total > 0;
}

export function noticeProgressPercent(current: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.round((current / total) * 100));
}

export function noticeAutoDismissMs(input: {
  stage: NoticeStage;
  dismissMs?: number;
}): number | null {
  if (input.dismissMs != null) {
    return input.dismissMs > 0 ? input.dismissMs : null;
  }
  return input.stage === "done" ? SCAN_DONE_DISMISS_MS : null;
}
