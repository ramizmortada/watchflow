export const POSTER_IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif"] as const;

export interface PosterUrlValidation {
  url: string | null;
  error: string | null;
}

/** Normalizes a poster file extension to the canonical extension used on disk. */
export function normalizePosterExtension(ext: string): string | null {
  const clean = ext.trim().toLowerCase().replace(/^\./, "");
  switch (clean) {
    case "jpg":
    case "jpeg":
      return "jpg";
    case "png":
      return "png";
    case "webp":
      return "webp";
    case "gif":
      return "gif";
    default:
      return null;
  }
}

export function isAllowedPosterExtension(ext: string): boolean {
  return normalizePosterExtension(ext) !== null;
}

/** Maps an HTTP Content-Type header to a canonical poster extension. */
export function posterExtensionFromContentType(
  contentType: string | null | undefined,
): string | null {
  if (!contentType) return null;
  const mime = contentType.split(";")[0].trim().toLowerCase();
  switch (mime) {
    case "image/jpeg":
    case "image/jpg":
    case "image/pjpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return null;
  }
}

/** Extracts a canonical poster extension from a file path or image URL. */
export function posterExtensionFromPath(pathOrUrl: string): string | null {
  const withoutQuery = pathOrUrl.split(/[?#]/)[0];
  const base = withoutQuery.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  return normalizePosterExtension(base.slice(dot + 1));
}

/**
 * Validates a user-supplied poster URL: http/https only, a host is required,
 * and embedded credentials are rejected.
 */
export function validatePosterUrl(raw: string): PosterUrlValidation {
  const trimmed = raw.trim();
  if (!trimmed) return { url: null, error: "Enter a poster image URL." };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { url: null, error: "Poster URL is not valid." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      url: null,
      error: "Poster URL must start with http:// or https://.",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      url: null,
      error: "Poster URL must not include a username or password.",
    };
  }
  if (!parsed.hostname) {
    return { url: null, error: "Poster URL must include a host." };
  }
  return { url: trimmed, error: null };
}
