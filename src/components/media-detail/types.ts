import type { Dispatch, SetStateAction } from "react";
import type { MediaFile } from "@/types";
import type { ToastContent } from "@/components/ui/toast";

/** Which file/episode the Subtitles tab (or picker) targets. */
export type SubtitleTarget = {
  filePath: string;
  label: string;
  season?: number | null;
  episode?: number | null;
};

/** Right-click menu state for a local file card. */
export type FileMenuState = {
  x: number;
  y: number;
  file: MediaFile;
} | null;

export type ShowToast = (input: ToastContent) => void;

export type Setter<T> = Dispatch<SetStateAction<T>>;
