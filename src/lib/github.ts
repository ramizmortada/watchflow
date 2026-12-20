const REPO = "ramizmortada/watchflow";
const CACHE_KEY = "watchflow_github_download_stats_v1";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

export const GITHUB_RELEASES_URL = `https://github.com/${REPO}/releases`;

export interface GitHubDownloadStats {
  /** Downloads of installer binaries (.exe) across all releases. */
  installers: number;
  /** Downloads of every release asset, including updater manifests and signatures. */
  allAssets: number;
  releases: number;
}

interface CachedStats extends GitHubDownloadStats {
  fetchedAt: number;
}

interface GitHubReleaseAsset {
  name?: string;
  download_count?: number;
}

interface GitHubRelease {
  assets?: GitHubReleaseAsset[];
}

function isCachedStats(value: unknown): value is CachedStats {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.installers === "number" &&
    typeof candidate.allAssets === "number" &&
    typeof candidate.releases === "number" &&
    typeof candidate.fetchedAt === "number"
  );
}

function readCache(): CachedStats | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isCachedStats(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCache(stats: CachedStats) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota / privacy-mode errors.
  }
}

function toStats(cached: CachedStats): GitHubDownloadStats {
  return {
    installers: cached.installers,
    allAssets: cached.allAssets,
    releases: cached.releases,
  };
}

/**
 * Returns cumulative GitHub Releases download counts for Watchflow.
 * Results are cached in localStorage for 24 hours to stay well under GitHub's
 * unauthenticated API rate limit. Returns stale cache (or null) on failure.
 */
export async function getGitHubDownloadStats(): Promise<GitHubDownloadStats | null> {
  const cached = readCache();
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return toStats(cached);
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.github.com/repos/${REPO}/releases?per_page=100`,
      {
        headers: { Accept: "application/vnd.github+json" },
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      throw new Error(`GitHub Releases API returned ${response.status}`);
    }
    const releases = (await response.json()) as unknown;
    if (!Array.isArray(releases)) {
      throw new Error("Unexpected GitHub Releases API response");
    }

    let installers = 0;
    let allAssets = 0;
    for (const release of releases as GitHubRelease[]) {
      for (const asset of release.assets ?? []) {
        const count =
          typeof asset.download_count === "number" ? asset.download_count : 0;
        allAssets += count;
        if (asset.name?.toLowerCase().endsWith(".exe")) {
          installers += count;
        }
      }
    }

    const fresh: CachedStats = {
      installers,
      allAssets,
      releases: releases.length,
      fetchedAt: Date.now(),
    };
    writeCache(fresh);
    return toStats(fresh);
  } catch {
    return cached ? toStats(cached) : null;
  } finally {
    window.clearTimeout(timeout);
  }
}
