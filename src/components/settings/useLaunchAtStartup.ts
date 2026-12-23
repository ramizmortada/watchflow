import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export interface LaunchAtStartupController {
  enabled: boolean;
  toggling: boolean;
  toggle: () => Promise<void>;
}

/**
 * Launch-at-startup is OS state behind its own Tauri commands, not part of
 * the `save_settings` payload, so it has its own small owner.
 */
export function useLaunchAtStartup(onError: (error: unknown) => void): LaunchAtStartupController {
  const queryClient = useQueryClient();
  const { data: enabled = false } = useQuery({
    queryKey: ["launch-at-startup"],
    queryFn: api.getLaunchAtStartup,
  });
  const [toggling, setToggling] = useState(false);

  async function toggle() {
    if (toggling) return;
    const next = !enabled;
    setToggling(true);
    try {
      await api.setLaunchAtStartup(next);
      await queryClient.invalidateQueries({ queryKey: ["launch-at-startup"] });
    } catch (error) {
      onError(error);
    } finally {
      setToggling(false);
    }
  }

  return { enabled, toggling, toggle };
}
