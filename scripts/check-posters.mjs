// Poster source helpers check (no test runner needed). Usage: npm run check:posters
import {
  POSTER_IMAGE_EXTENSIONS,
  isAllowedPosterExtension,
  normalizePosterExtension,
  posterExtensionFromContentType,
  posterExtensionFromPath,
  validatePosterUrl,
} from "../src/lib/posterSource.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}

// ----- extensions -----------------------------------------------------------
eq(POSTER_IMAGE_EXTENSIONS, ["jpg", "jpeg", "png", "webp", "gif"], "extensions: picker list");
eq(normalizePosterExtension("jpg"), "jpg", "normalize: jpg");
eq(normalizePosterExtension("JPEG"), "jpg", "normalize: jpeg -> jpg");
eq(normalizePosterExtension(" .Png "), "png", "normalize: dot + spaces + case");
eq(normalizePosterExtension("webp"), "webp", "normalize: webp");
eq(normalizePosterExtension("gif"), "gif", "normalize: gif");
eq(normalizePosterExtension("svg"), null, "normalize: rejects svg");
eq(normalizePosterExtension("pdf"), null, "normalize: rejects pdf");
eq(normalizePosterExtension(""), null, "normalize: empty");
eq(isAllowedPosterExtension("jpeg"), true, "allowed: jpeg");
eq(isAllowedPosterExtension("svg"), false, "allowed: svg");

// ----- content types --------------------------------------------------------
eq(posterExtensionFromContentType("image/jpeg"), "jpg", "mime: jpeg");
eq(posterExtensionFromContentType("IMAGE/JPG"), "jpg", "mime: jpg");
eq(posterExtensionFromContentType("image/png; charset=binary"), "png", "mime: params stripped");
eq(posterExtensionFromContentType("image/webp"), "webp", "mime: webp");
eq(posterExtensionFromContentType("image/gif"), "gif", "mime: gif");
eq(posterExtensionFromContentType("image/svg+xml"), null, "mime: rejects svg");
eq(posterExtensionFromContentType("text/html"), null, "mime: rejects html");
eq(posterExtensionFromContentType(""), null, "mime: empty");
eq(posterExtensionFromContentType(null), null, "mime: null");
eq(posterExtensionFromContentType(undefined), null, "mime: undefined");

// ----- path / URL extensions ------------------------------------------------
eq(posterExtensionFromPath("C:\\Posters\\My Poster.JPEG"), "jpg", "path: Windows file");
eq(posterExtensionFromPath("/tmp/poster.webp"), "webp", "path: unix file");
eq(posterExtensionFromPath("https://example.com/img/poster.png?size=big#top"), "png", "path: URL with query/fragment");
eq(posterExtensionFromPath("https://example.com/poster.jpg/"), null, "path: trailing slash");
eq(posterExtensionFromPath("poster"), null, "path: no extension");
eq(posterExtensionFromPath(".jpg"), null, "path: hidden dotfile is not an extension");
eq(posterExtensionFromPath("poster.svg"), null, "path: rejects svg");
eq(posterExtensionFromPath(""), null, "path: empty");

// ----- URL validation -------------------------------------------------------
eq(validatePosterUrl("  https://example.com/poster.jpg  "), {
  url: "https://example.com/poster.jpg",
  error: null,
}, "url: accepts https and trims");
eq(validatePosterUrl("http://example.com/a.png"), {
  url: "http://example.com/a.png",
  error: null,
}, "url: accepts http");
eq(validatePosterUrl("https://example.com/poster.jpg?w=500").url, "https://example.com/poster.jpg?w=500", "url: keeps query");

eq(validatePosterUrl("").url, null, "url: rejects empty");
eq(validatePosterUrl("   ").url, null, "url: rejects whitespace");
eq(validatePosterUrl("example.com/poster.jpg").url, null, "url: rejects missing scheme");
eq(validatePosterUrl("file:///C:/poster.jpg").url, null, "url: rejects file scheme");
eq(validatePosterUrl("ftp://example.com/poster.jpg").url, null, "url: rejects ftp scheme");
eq(validatePosterUrl("javascript:alert(1)").url, null, "url: rejects javascript scheme");
eq(validatePosterUrl("data:image/png;base64,AAAA").url, null, "url: rejects data scheme");
eq(validatePosterUrl("https://user:pass@example.com/poster.jpg").url, null, "url: rejects user and password");
eq(validatePosterUrl("https://user@example.com/poster.jpg").url, null, "url: rejects username");
eq(validatePosterUrl("https://example.com/poster.jpg").error, null, "url: no error when valid");

console.log(`Poster source helpers: ${passed} checks passed.`);
