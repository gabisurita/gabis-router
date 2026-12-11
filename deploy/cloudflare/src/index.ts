import { Container, getContainer } from '@cloudflare/containers';

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  RSROUTER_CONTAINER: DurableObjectNamespace<RsrouterContainer>;
  ROUTE_BURST_LIMITER: RateLimitBinding;
  ROUTE_RATE_LIMITER: RateLimitBinding;
  GPX_RATE_LIMITER: RateLimitBinding;
  GLOBAL_RATE_LIMITER: RateLimitBinding;
}

const ALLOWED_ORIGINS = new Set([
  'https://router.surita.dev',
  'http://localhost:3000',
  'https://localhost:3000',
  'https://localhost',
  'capacitor://localhost',
]);

interface RouteRule {
  method: string;
  maxBodyBytes: number;
  limiter?: 'route' | 'gpx';
}

const ALLOWED_ROUTES: Record<string, RouteRule> = {
  '/health': { method: 'GET', maxBodyBytes: 0 },
  '/api/inspect': { method: 'GET', maxBodyBytes: 0, limiter: 'route' },
  '/api/route': { method: 'POST', maxBodyBytes: 256 * 1024, limiter: 'route' },
  '/api/profile/validate': { method: 'POST', maxBodyBytes: 160 * 1024, limiter: 'route' },
  '/api/match-gpx': { method: 'POST', maxBodyBytes: 4 * 1024 * 1024, limiter: 'gpx' },
};

function applyResponseHeaders(headers: Headers, origin: string | null): void {
  headers.delete('Access-Control-Allow-Origin');
  headers.delete('Access-Control-Allow-Methods');
  headers.delete('Access-Control-Allow-Headers');
  headers.delete('Access-Control-Max-Age');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
  }
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
  headers.set('Access-Control-Max-Age', '86400');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'no-store');
}

function edgeJsonError(
  status: number,
  error: string,
  origin: string | null,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json',
    ...extraHeaders,
  });
  applyResponseHeaders(headers, origin);
  return new Response(JSON.stringify({ error }), { status, headers });
}

export class RsrouterContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = '5m';
  envVars = {
    RSROUTER_HOST: '0.0.0.0',
    RSROUTER_PORT: '8080',
    RSROUTER_PROFILES_DIR: '/profiles',
    RSROUTER_CACHE_DIR: '/cache',
    RSROUTER_R2_BASE_URL: 'https://tiles.surita.dev/segments4',
    RSROUTER_MAX_CACHE_MB: '5500',
    RSROUTER_MAX_CONCURRENCY: '3',
    RSROUTER_MAX_QUEUE: '16',
    RSROUTER_MAX_ROUTE_KM: '1500',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    // Answer CORS preflight at the edge without waking a sleeping container.
    if (request.method === 'OPTIONS') {
      const headers = new Headers();
      applyResponseHeaders(headers, origin);
      return new Response(null, { status: 204, headers });
    }

    // Reject browser requests from disallowed origins before waking the container.
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return edgeJsonError(403, 'Origin not allowed', null);
    }

    // Reject unknown routes, wrong methods, and oversized payloads before waking the container.
    const rule = ALLOWED_ROUTES[url.pathname];
    if (!rule) {
      return edgeJsonError(404, 'Not found', origin);
    }
    if (request.method !== rule.method) {
      return edgeJsonError(405, 'Method not allowed', origin, { Allow: `${rule.method}, OPTIONS` });
    }
    const contentLengthHeader = request.headers.get('Content-Length');
    if (contentLengthHeader) {
      const len = Number(contentLengthHeader);
      if (!Number.isFinite(len) || len < 0 || len > rule.maxBodyBytes) {
        return edgeJsonError(413, 'Request payload too large', origin);
      }
    }

    // Enforce global and per-IP rate limits at the edge before touching container compute.
    if (rule.limiter) {
      const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
      const checks: Array<Promise<{ success: boolean }>> = [
        env.GLOBAL_RATE_LIMITER.limit({ key: 'global' }),
      ];
      if (rule.limiter === 'gpx') {
        checks.push(env.GPX_RATE_LIMITER.limit({ key: `gpx:${clientIp}` }));
      } else {
        checks.push(
          env.ROUTE_BURST_LIMITER.limit({ key: `burst:${clientIp}` }),
          env.ROUTE_RATE_LIMITER.limit({ key: `route:${clientIp}` }),
        );
      }
      const results = await Promise.all(checks);
      if (results.some((r) => !r.success)) {
        return edgeJsonError(429, 'Rate limit exceeded, please retry shortly', origin, {
          'Retry-After': '10',
        });
      }
    }

    // Route traffic to one warm instance so users share the ephemeral R2 square cache and cell LRU.
    const container = getContainer(env.RSROUTER_CONTAINER, 'primary');
    const upstream = await container.fetch(request);

    const headers = new Headers(upstream.headers);
    applyResponseHeaders(headers, origin);

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
