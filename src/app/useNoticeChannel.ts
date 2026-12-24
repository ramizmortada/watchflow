import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import type { AppNotice, NoticeInput } from "./noticeChannel";
import { createNotice, noticeAutoDismissMs } from "./noticeChannel";

/**
 * Owns the single transient notice channel for `App.tsx`: the visible notice,
 * its token and one auto-dismiss timer shared by scan events and caller
 * notices. Showing or clearing cancels the pending timer, and the token guard
 * keeps a stale timeout from clearing a newer notice.
 */
export function useNoticeChannel() {
  const [notice, setNotice] = useState<AppNotice | null>(null);
  const tokenRef = useRef(0);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDismissTimer = useCallback(() => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const clear = useCallback(() => {
    clearDismissTimer();
    tokenRef.current += 1;
    setNotice(null);
  }, [clearDismissTimer]);

  const show = useCallback(
    (input: NoticeInput) => {
      clearDismissTimer();
      tokenRef.current += 1;
      const token = tokenRef.current;
      setNotice(createNotice(input, token));
      const delay = noticeAutoDismissMs(input);
      if (delay !== null) {
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null;
          if (tokenRef.current === token) {
            tokenRef.current += 1;
            setNotice(null);
          }
        }, delay);
      }
    },
    [clearDismissTimer],
  );

  const cancelScan = useCallback(() => {
    void api.cancelScan();
  }, []);

  useEffect(() => clearDismissTimer, [clearDismissTimer]);

  const applyingPosters = notice?.stage === "applying_posters";

  return { notice, applyingPosters, show, clear, cancelScan };
}
