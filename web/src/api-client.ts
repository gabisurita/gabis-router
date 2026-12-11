/**
 * Typed HTTP client for the remote rsrouter-server API (https://router-api.surita.dev).
 */

import { getRoutingApiBaseUrl } from './platform.ts';
import type {
  AvoidArea,
  ImportGpxResponse,
  LatLon,
  PointWayInfo,
  ProfileName,
  RouteResponse,
} from './types.ts';

export class ApiHttpError extends Error {
  readonly status: number;
  readonly retryAfterSec?: number;

  constructor(status: number, message: string, retryAfterSec?: number) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

export interface ApiRoutePayload {
  waypoints: LatLon[];
  profile: ProfileName;
  profileDsl?: string;
  alternativeIdx?: number;
  nogos?: AvoidArea[];
  maxNodes?: number;
}

export interface ApiMatchGpxPayload {
  gpxXml: string;
  profile: ProfileName;
  profileDsl?: string;
  toleranceM?: number;
}

export interface ApiValidateProfileResult {
  ok: boolean;
  error?: string;
}

function buildUrl(path: string, baseUrl?: string): string {
  const base = baseUrl !== undefined ? baseUrl.replace(/\/+$/, '') : getRoutingApiBaseUrl();
  return `${base}${path}`;
}

async function parseErrorResponse(res: Response): Promise<ApiHttpError> {
  const retryHeader = res.headers.get('retry-after');
  const retryNum = retryHeader ? Number(retryHeader) : NaN;
  const retryAfterSec = Number.isFinite(retryNum) && retryNum > 0 ? retryNum : undefined;

  let msg = `Server request failed (HTTP ${res.status})`;
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: unknown };
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          msg = parsed.error.trim();
        }
      } catch {
        msg = text.slice(0, 200);
      }
    }
  } catch {
    // Keep fallback status message
  }
  return new ApiHttpError(res.status, msg, retryAfterSec);
}

export async function apiRoute(
  payload: ApiRoutePayload,
  options?: ApiClientOptions,
): Promise<RouteResponse> {
  const fetchFn = options?.fetchFn ?? fetch;
  const url = buildUrl('/api/route', options?.baseUrl);
  const body = {
    waypoints: payload.waypoints.map((w) => ({ lat: w.lat, lon: w.lon })),
    profile: payload.profile,
    ...(payload.profileDsl !== undefined ? { profileDsl: payload.profileDsl } : {}),
    ...(payload.alternativeIdx !== undefined ? { alternativeIdx: payload.alternativeIdx } : {}),
    ...(payload.nogos && payload.nogos.length > 0 ? { nogos: payload.nogos } : {}),
    ...(payload.maxNodes !== undefined ? { maxNodes: payload.maxNodes } : {}),
  };

  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: options?.signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as RouteResponse;
}

export async function apiMatchGpx(
  payload: ApiMatchGpxPayload,
  options?: ApiClientOptions,
): Promise<ImportGpxResponse> {
  const fetchFn = options?.fetchFn ?? fetch;
  const url = buildUrl('/api/match-gpx', options?.baseUrl);
  const body = {
    gpxXml: payload.gpxXml,
    profile: payload.profile,
    ...(payload.profileDsl !== undefined ? { profileDsl: payload.profileDsl } : {}),
    ...(payload.toleranceM !== undefined ? { toleranceM: payload.toleranceM } : {}),
  };

  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: options?.signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as ImportGpxResponse;
}

export async function apiInspectPoint(
  lon: number,
  lat: number,
  maxDistanceM = 45,
  options?: ApiClientOptions,
): Promise<PointWayInfo | null> {
  const fetchFn = options?.fetchFn ?? fetch;
  const params = new URLSearchParams({
    lon: String(lon),
    lat: String(lat),
    maxDistanceM: String(maxDistanceM),
  });
  const url = buildUrl(`/api/inspect?${params.toString()}`, options?.baseUrl);

  const res = await fetchFn(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: options?.signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as PointWayInfo | null;
}

export async function apiValidateProfile(
  content: string,
  options?: ApiClientOptions,
): Promise<ApiValidateProfileResult> {
  const fetchFn = options?.fetchFn ?? fetch;
  const url = buildUrl('/api/profile/validate', options?.baseUrl);

  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ content }),
    signal: options?.signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as ApiValidateProfileResult;
}
