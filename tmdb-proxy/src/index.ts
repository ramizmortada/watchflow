const TMDB_ORIGIN = "https://api.themoviedb.org";

const ALLOWED_QUERY_PARAMS = new Set([
  "query",
  "year",
  "first_air_date_year",
  "page",
  "include_adult",
  "language",
  "append_to_response",
  "external_source",
]);

const ALLOWED_ROUTE_PATTERNS: Array<{ regex: RegExp; ttlSeconds: number }> = [
  { regex: /^\/3\/trending\/(movie|tv|all)\/week$/, ttlSeconds: 7200 },
  { regex: /^\/3\/search\/(movie|tv|multi|person)$/, ttlSeconds: 21600 },
  { regex: /^\/3\/movie\/\d+$/, ttlSeconds: 86400 },
  { regex: /^\/3\/movie\/\d+\/(credits|keywords|images|external_ids)$/, ttlSeconds: 86400 },
  { regex: /^\/3\/tv\/\d+$/, ttlSeconds: 86400 },
  { regex: /^\/3\/tv\/\d+\/(keywords|images|external_ids)$/, ttlSeconds: 86400 },
  { regex: /^\/3\/tv\/\d+\/season\/\d+$/, ttlSeconds: 86400 },
  { regex: /^\/3\/person\/\d+$/, ttlSeconds: 86400 },
  { regex: /^\/3\/find\/[A-Za-z0-9_-]+$/, ttlSeconds: 86400 },
];

function matchRoute(pathname: string): number | null {
  for (const route of ALLOWED_ROUTE_PATTERNS) {
    if (route.regex.test(pathname)) {
      return route.ttlSeconds;
    }
  }
  return null;
}

function buildNormalizedSearchParams(rawParams: URLSearchParams): URLSearchParams {
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of rawParams.entries()) {
    if (ALLOWED_QUERY_PARAMS.has(k) && v.trim() !== "") {
      pairs.push([k, v]);
    }
  }
  pairs.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const normalized = new URLSearchParams();
  for (const [k, v] of pairs) {
    normalized.append(k, v);
  }
  return normalized;
}

function jsonError(status: number, message: string, extraHeaders?: HeadersInit): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((v, k) => headers.set(k, v));
  }
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (request.method !== "GET") {
      return jsonError(405, "Method not allowed");
    }

    const url = new URL(request.url);
    const ttlSeconds = matchRoute(url.pathname);
    if (ttlSeconds === null) {
      return jsonError(404, "Endpoint not allowlisted");
    }

    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";

    // Tier 1: Burst limiter on all requests (protects Worker & cache layer)
    const burst = await env.TMDB_BURST_LIMITER.limit({ key: clientIp });
    if (!burst.success) {
      console.log(JSON.stringify({ event: "rate_limit_burst", ip: clientIp, path: url.pathname }));
      return jsonError(429, "Rate limit exceeded. Please slow down.", {
        "Retry-After": "10",
      });
    }

    const normalizedParams = buildNormalizedSearchParams(url.searchParams);
    const cacheUrl = new URL(url.origin + url.pathname);
    cacheUrl.search = normalizedParams.toString();
    const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });

    const cache = caches.default;
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set("X-Cache", "HIT");
      hitHeaders.set("Access-Control-Allow-Origin", "*");
      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers: hitHeaders,
      });
    }

    // Tier 2: Strict limiter on cache misses only (protects TMDB API quota)
    const miss = await env.TMDB_MISS_LIMITER.limit({ key: clientIp });
    if (!miss.success) {
      console.log(JSON.stringify({ event: "rate_limit_miss", ip: clientIp, path: url.pathname }));
      return jsonError(429, "TMDB proxy quota reached. Try again in a minute or add your own TMDB API key in Settings.", {
        "Retry-After": "60",
      });
    }

    if (!env.TMDB_API_KEY) {
      console.error(JSON.stringify({ event: "missing_secret", secret: "TMDB_API_KEY" }));
      return jsonError(500, "TMDB proxy is not configured");
    }

    const upstreamUrl = new URL(TMDB_ORIGIN + url.pathname);
    upstreamUrl.search = normalizedParams.toString();
    upstreamUrl.searchParams.set("api_key", env.TMDB_API_KEY);

    let upstreamResp: Response;
    try {
      upstreamResp = await fetch(upstreamUrl.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "Watchflow-TMDB-Proxy/1.0",
        },
      });
    } catch (err) {
      console.error(JSON.stringify({ event: "upstream_error", path: url.pathname, error: String(err) }));
      return jsonError(502, "Failed to reach TMDB upstream");
    }

    const respHeaders = new Headers();
    respHeaders.set(
      "Content-Type",
      upstreamResp.headers.get("Content-Type") || "application/json; charset=utf-8",
    );
    respHeaders.set("Access-Control-Allow-Origin", "*");
    respHeaders.set("X-Cache", "MISS");

    let cacheTtl = 0;
    if (upstreamResp.status >= 200 && upstreamResp.status < 300) {
      cacheTtl = ttlSeconds;
    } else if (upstreamResp.status === 404) {
      cacheTtl = 300;
    }

    if (cacheTtl > 0) {
      respHeaders.set(
        "Cache-Control",
        `public, max-age=${cacheTtl}, s-maxage=${cacheTtl}, stale-while-revalidate=86400`,
      );
      const [bodyForClient, bodyForCache] = upstreamResp.body
        ? upstreamResp.body.tee()
        : [null, null];

      const cacheResponse = new Response(bodyForCache, {
        status: upstreamResp.status,
        statusText: upstreamResp.statusText,
        headers: respHeaders,
      });
      ctx.waitUntil(cache.put(cacheKey, cacheResponse));

      return new Response(bodyForClient, {
        status: upstreamResp.status,
        statusText: upstreamResp.statusText,
        headers: respHeaders,
      });
    }

    respHeaders.set("Cache-Control", "no-store");
    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      statusText: upstreamResp.statusText,
      headers: respHeaders,
    });
  },
} satisfies ExportedHandler<Env>;
