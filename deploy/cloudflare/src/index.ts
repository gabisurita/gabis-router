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
  HEALTH_RATE_LIMITER: RateLimitBinding;
}

interface RouteRule {
  method: 'GET' | 'POST';
  maxBodyBytes: number;
  requireJson?: boolean;
  limiter: 'health' | 'route' | 'gpx';
}

const ALLOWED_ROUTES: Record<string, RouteRule> = {
  '/health': { method: 'GET', maxBodyBytes: 0, limiter: 'health' },
  '/api/inspect': { method: 'GET', maxBodyBytes: 0, limiter: 'route' },
  '/api/route': { method: 'POST', maxBodyBytes: 256 * 1024, requireJson: true, limiter: 'route' },
  '/api/profile/validate': {
    method: 'POST',
    maxBodyBytes: 160 * 1024,
    requireJson: true,
    limiter: 'route',
  },
  '/api/match-gpx': {
    method: 'POST',
    maxBodyBytes: 4 * 1024 * 1024,
    requireJson: true,
    limiter: 'gpx',
  },
};

function isJsonContentType(headerVal: string | null): boolean {
  if (!headerVal) return false;
  const mediaType = headerVal.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

function applyResponseHeaders(headers: Headers): void {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
  headers.set('Access-Control-Max-Age', '86400');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'no-store');
}

function logEdgeRejection(request: Request, url: URL, status: number, reason: string): void {
  const cf = request.cf as
    | { country?: string; asn?: number; asOrganization?: string }
    | undefined;
  const ua = (request.headers.get('User-Agent') || '').slice(0, 120);
  console.log(
    JSON.stringify({
      event: 'edge_reject',
      reason,
      status,
      method: request.method,
      path: url.pathname.slice(0, 200),
      country: cf?.country ?? null,
      asn: cf?.asn ?? null,
      asOrg: cf?.asOrganization ?? null,
      ua,
    }),
  );
}

function edgeJsonError(
  request: Request,
  url: URL,
  status: number,
  reason: string,
  error: string,
  extraHeaders?: Record<string, string>,
): Response {
  logEdgeRejection(request, url, status, reason);
  const headers = new Headers({
    'Content-Type': 'application/json',
    ...extraHeaders,
  });
  applyResponseHeaders(headers);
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
    RSROUTER_CORS_ORIGINS: '*',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Answer CORS preflight at the edge without waking a sleeping container.
    if (request.method === 'OPTIONS') {
      const headers = new Headers();
      applyResponseHeaders(headers);
      return new Response(null, { status: 204, headers });
    }

    // Reject unknown routes, wrong methods, missing Content-Type, and oversized payloads before waking the container.
    const rule = ALLOWED_ROUTES[url.pathname];
    if (!rule) {
      return edgeJsonError(request, url, 404, 'unknown_path', 'Not found');
    }
    if (request.method !== rule.method) {
      return edgeJsonError(request, url, 405, 'method_not_allowed', 'Method not allowed', {
        Allow: `${rule.method}, OPTIONS`,
      });
    }
    if (rule.requireJson && !isJsonContentType(request.headers.get('Content-Type'))) {
      return edgeJsonError(
        request,
        url,
        415,
        'unsupported_media_type',
        'Content-Type must be application/json',
      );
    }
    const contentLengthHeader = request.headers.get('Content-Length');
    if (contentLengthHeader) {
      const len = Number(contentLengthHeader);
      if (!Number.isFinite(len) || len < 0 || len > rule.maxBodyBytes) {
        return edgeJsonError(request, url, 413, 'payload_too_large', 'Request payload too large');
      }
    }

    // Enforce Cloudflare edge rate limits on every endpoint before touching container compute.
    const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    const checks: Array<Promise<{ success: boolean }>> = [
      env.GLOBAL_RATE_LIMITER.limit({ key: 'global' }),
    ];
    if (rule.limiter === 'health') {
      checks.push(env.HEALTH_RATE_LIMITER.limit({ key: `health:${clientIp}` }));
    } else if (rule.limiter === 'gpx') {
      checks.push(env.GPX_RATE_LIMITER.limit({ key: `gpx:${clientIp}` }));
    } else {
      checks.push(
        env.ROUTE_BURST_LIMITER.limit({ key: `burst:${clientIp}` }),
        env.ROUTE_RATE_LIMITER.limit({ key: `route:${clientIp}` }),
      );
    }
    const results = await Promise.all(checks);
    if (results.some((r) => !r.success)) {
      return edgeJsonError(
        request,
        url,
        429,
        `rate_limited_${rule.limiter}`,
        'Rate limit exceeded, please retry shortly',
        { 'Retry-After': '10' },
      );
    }

    // Answer /health at the edge without waking the container unless ?deep=1 is requested.
    if (url.pathname === '/health' && url.searchParams.get('deep') !== '1') {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      applyResponseHeaders(headers);
      return new Response(JSON.stringify({ status: 'ok', edge: true }), { status: 200, headers });
    }

    // Route traffic to one warm instance so users share the ephemeral R2 square cache and cell LRU.
    const container = getContainer(env.RSROUTER_CONTAINER, 'primary');
    const upstream = await container.fetch(request);

    const headers = new Headers(upstream.headers);
    applyResponseHeaders(headers);

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
