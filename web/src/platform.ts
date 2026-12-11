/**
 * Platform detection and environment-aware helpers for Web (PWA) and Android (Capacitor).
 */

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
    AndroidNative?: {
      exportGpx?: (gpxContent: string, filename: string) => boolean;
      shareText?: (title: string, text: string) => boolean;
    };
  }
}

const env = (import.meta as any).env || {};
const DEFAULT_R2_BASE_URL = 'https://tiles.surita.dev';
const DEFAULT_PUBLIC_WEB_URL = 'https://router.surita.dev';
const DEFAULT_ROUTING_API_URL = 'https://router-api.surita.dev';

/**
 * Returns true when running inside a native Capacitor WebView shell (Android/iOS).
 */
export function isNativePlatform(): boolean {
  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform) {
    return Boolean(window.Capacitor.isNativePlatform());
  }
  return false;
}

/**
 * Returns true on touch-primary devices (phones, tablets, native Capacitor shells) where
 * dragging waypoints or route lines directly on the map conflicts with pinch-zoom and panning.
 */
export function isTouchPrimaryDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return isNativePlatform() || Boolean(window.matchMedia?.('(pointer: coarse)').matches);
}

/**
 * Resolves the network URL used to download a 5°×5° `.rd5` routing segment.
 * Note: CacheStorage always keys segments under `/segments4/<id>.rd5` regardless of download URL.
 */
export function getSegmentDownloadUrl(segmentId: string): string {
  const defaultBase = env.DEV ? '/segments4' : `${DEFAULT_R2_BASE_URL}/segments4`;
  const base = env.VITE_SEGMENTS_BASE_URL
    ? String(env.VITE_SEGMENTS_BASE_URL).replace(/\/+$/, '')
    : defaultBase;
  return `${base}/${segmentId}.rd5`;
}

/**
 * Resolves the network URL used to download a 5°×5° `.pmtiles` offline map archive.
 */
export function getMapTileDownloadUrl(segmentId: string): string {
  const defaultBase = env.DEV ? '/map-tiles' : `${DEFAULT_R2_BASE_URL}/map-tiles`;
  const base = env.VITE_MAP_TILES_BASE_URL
    ? String(env.VITE_MAP_TILES_BASE_URL).replace(/\/+$/, '')
    : defaultBase;
  return `${base}/${segmentId}.pmtiles`;
}

/**
 * Resolves the base URL for the online routing API server (`rsrouter-server`).
 * In Vite dev mode, returns `''` so `/api/*` requests go through the dev proxy.
 */
export function getRoutingApiBaseUrl(): string {
  const defaultBase = env.DEV ? '' : DEFAULT_ROUTING_API_URL;
  return env.VITE_ROUTING_API_URL
    ? String(env.VITE_ROUTING_API_URL).replace(/\/+$/, '')
    : defaultBase;
}

/**
 * Returns a shareable URL for the current route.
 * Inside a native Capacitor shell (`https://localhost`), rewrites the origin to `VITE_PUBLIC_WEB_URL`
 * so shared links open on the web rather than pointing to `localhost`.
 */
export function getShareableRouteUrl(): string {
  if (typeof window === 'undefined') return '';
  if (isNativePlatform() || window.location.hostname === 'localhost') {
    const publicBase = env.VITE_PUBLIC_WEB_URL
      ? String(env.VITE_PUBLIC_WEB_URL).replace(/\/+$/, '')
      : DEFAULT_PUBLIC_WEB_URL;
    return `${publicBase}${window.location.pathname}${window.location.search}${window.location.hash}`;
  }
  return window.location.href;
}
