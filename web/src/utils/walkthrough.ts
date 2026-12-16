import type { LatLon } from '../types.ts';

export const WALKTHROUGH_STORAGE_KEY = 'rsrouter_walkthrough_seen';
export const WALKTHROUGH_VERSION = '1';
export const WALKTHROUGH_DESKTOP_CARD_WIDTH = 448;

// Short sample route strictly inside W5_N50 (England and Wales) with mixed surfaces, traffic, noise, and hills.
export const WALKTHROUGH_DEMO_WAYPOINTS: readonly LatLon[] = [
  { lat: 51.41989, lon: -0.16161, name: 'Tooting' },
  { lat: 51.4418, lon: -0.2735, name: 'Richmond Park' },
];

export type WalkthroughStepId =
  | 'routing'
  | 'route-inspector'
  | 'compare-tune'
  | 'profile-editor'
  | 'save-export'
  | 'menu-library'
  | 'map-offline';

export type WalkthroughPlacement = 'right' | 'left' | 'top' | 'bottom' | 'center';
export type WalkthroughOpenMenu = 'app' | 'compare' | 'export';

export type IntroDataMode = 'online' | 'offline-on-demand' | 'fully-offline';

export interface IntroDataModeOption {
  id: IntroDataMode;
  title: string;
  recommended?: boolean;
  summary: string;
}

export const INTRO_DATA_MODES: readonly IntroDataModeOption[] = [
  {
    id: 'online',
    title: 'Online',
    summary: 'Routes on the server. Instant start with no map graph download.',
  },
  {
    id: 'offline-on-demand',
    title: 'Offline on demand',
    recommended: true,
    summary: 'Routes in your browser. Downloads each region once when first used.',
  },
  {
    id: 'fully-offline',
    title: 'Fully offline',
    summary: 'Downloads UK routing data and offline map tiles now for use without internet.',
  },
] as const;

export interface WalkthroughStep {
  id: WalkthroughStepId;
  title: string;
  body: string;
  asksRoutingMode?: boolean;
  regionNotice?: string;
  downloadConsentNote?: string;
  targetSelector?: string;
  openMenu?: WalkthroughOpenMenu;
  preferredPlacement: WalkthroughPlacement;
  fallbackPlacement?: WalkthroughPlacement;
  requiresSidebarExpanded?: boolean;
  collapseSidebarOnMobile?: boolean;
  demonstratesRoute?: boolean;
  spotlightPadding?: number;
  missingTargetNote?: string;
}

export const WALKTHROUGH_STEPS: readonly WalkthroughStep[] = [
  {
    id: 'routing',
    title: 'Plot a route on the map',
    body: 'Click the map or search places to set start and end points. Drag the route line to bend it, or right-click any road to inspect tags. Choose how you want routing to work:',
    asksRoutingMode: true,
    targetSelector: '.waypoints-section',
    preferredPlacement: 'right',
    requiresSidebarExpanded: true,
    spotlightPadding: 8,
  },
  {
    id: 'route-inspector',
    title: 'Elevation, breakdown, and warnings',
    body: 'Inspect climbs, surface types, road classes, traffic, and noise in the bottom route drawer. Hover any bar or warning chip to highlight those segments on the map.',
    targetSelector: '#route-info',
    preferredPlacement: 'top',
    fallbackPlacement: 'center',
    collapseSidebarOnMobile: true,
    demonstratesRoute: true,
    spotlightPadding: 8,
    missingTargetNote: 'Appears at the bottom once a route is plotted',
  },
  {
    id: 'compare-tune',
    title: 'Try variants and compare routes',
    body: 'Open Compare & tune to try Find variants first for alternative detours, compare up to 3 cycling profiles, clone a route to branch off, or add a separate route.',
    targetSelector: '#compare-menu',
    openMenu: 'compare',
    preferredPlacement: 'right',
    fallbackPlacement: 'center',
    requiresSidebarExpanded: true,
    demonstratesRoute: true,
    spotlightPadding: 6,
    missingTargetNote: 'Available under Compare & tune once a route is plotted',
  },
  {
    id: 'profile-editor',
    title: 'Switch or customize cycling profiles',
    body: 'Switch built-in profiles at the top anytime. When you want deeper control after trying variants, pick Edit profile here for live sliders or BRouter DSL.',
    targetSelector: '#btn-open-profile-editor',
    openMenu: 'compare',
    preferredPlacement: 'right',
    fallbackPlacement: 'center',
    requiresSidebarExpanded: true,
    demonstratesRoute: true,
    spotlightPadding: 4,
    missingTargetNote: 'Available under Compare & tune once a route is plotted',
  },
  {
    id: 'save-export',
    title: 'Export GPX, save, and share',
    body: 'Open Save & export to download a GPX file for your bike computer, save the route locally on this device, or copy a link that opens this exact route.',
    targetSelector: '#export-menu',
    openMenu: 'export',
    preferredPlacement: 'right',
    fallbackPlacement: 'center',
    requiresSidebarExpanded: true,
    demonstratesRoute: true,
    spotlightPadding: 6,
    missingTargetNote: 'Available once a route is plotted',
  },
  {
    id: 'menu-library',
    title: 'Menu, route library, and GPX upload',
    body: 'Open Menu to switch between Route planner, curated UK and Ireland rides in Route library with multi-select filters, your Saved routes, or Upload GPX to import an existing track.',
    targetSelector: '#app-menu',
    openMenu: 'app',
    preferredPlacement: 'right',
    fallbackPlacement: 'center',
    requiresSidebarExpanded: true,
    spotlightPadding: 6,
  },
  {
    id: 'map-offline',
    title: 'Map layers, 3D terrain, and offline mode',
    body: 'Use the map controls to switch styles, view the legend, set cycle route overlays (Thin, Wide, or Off), or tilt into 3D terrain. Open Menu → Settings & offline data anytime to switch between Online, Offline on demand, and Fully offline mode.',
    targetSelector: '#map .maplibregl-ctrl-top-right',
    preferredPlacement: 'left',
    collapseSidebarOnMobile: true,
    spotlightPadding: 8,
  },
] as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage;
}

export function hasSeenWalkthrough(storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(WALKTHROUGH_STORAGE_KEY) === WALKTHROUGH_VERSION;
  } catch {
    return true;
  }
}

export function markWalkthroughSeen(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(WALKTHROUGH_STORAGE_KEY, WALKTHROUGH_VERSION);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function hasSharedRouteInHash(hash: string): boolean {
  if (!hash) return false;
  return /(?:^#|&)(?:r|r2|r3)=[^&]+/.test(hash);
}

export function shouldAutoStartWalkthrough(options?: {
  storage?: StorageLike | null;
  hash?: string;
}): boolean {
  const storage = options && 'storage' in options ? (options.storage ?? null) : getDefaultStorage();
  const hash =
    options && typeof options.hash === 'string'
      ? options.hash
      : typeof location !== 'undefined'
        ? location.hash
        : '';

  if (hasSharedRouteInHash(hash)) return false;
  return !hasSeenWalkthrough(storage);
}

export interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type CardArrowSide = 'left' | 'right' | 'top' | 'bottom' | 'none';

export interface WalkthroughCardLayout {
  left: number;
  top: number;
  width: number;
  placement: WalkthroughPlacement;
  arrowSide: CardArrowSide;
  arrowOffset: number;
}

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

function rectsOverlap(a: RectBox, b: RectBox, pad = 0): boolean {
  return !(
    a.left + a.width + pad <= b.left ||
    b.left + b.width + pad <= a.left ||
    a.top + a.height + pad <= b.top ||
    b.top + b.height + pad <= a.top
  );
}

export function clampSpotlightRect(
  rect: RectBox,
  viewport: { width: number; height: number },
  padding = 8,
): RectBox {
  const inset = 4;
  const rawLeft = rect.left - padding;
  const rawTop = rect.top - padding;
  const rawRight = rect.left + rect.width + padding;
  const rawBottom = rect.top + rect.height + padding;

  const left = clamp(rawLeft, inset, Math.max(inset, viewport.width - inset));
  const top = clamp(rawTop, inset, Math.max(inset, viewport.height - inset));
  const right = clamp(rawRight, left, Math.max(left, viewport.width - inset));
  const bottom = clamp(rawBottom, top, Math.max(top, viewport.height - inset));

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function computeWalkthroughCardLayout(params: {
  viewport: { width: number; height: number };
  targetRect: RectBox | null;
  preferredPlacement: WalkthroughPlacement;
  cardSize: { width: number; height: number };
  sidebarWidth?: number;
  margin?: number;
  gap?: number;
}): WalkthroughCardLayout {
  const {
    viewport,
    targetRect,
    preferredPlacement,
    cardSize,
    sidebarWidth = 0,
    margin = 12,
    gap = 14,
  } = params;

  const isMobile = viewport.width <= 860;
  const cardWidth = isMobile
    ? Math.min(Math.max(260, viewport.width - 24), 420)
    : Math.min(cardSize.width, Math.max(280, viewport.width - margin * 2));
  const cardHeight = Math.min(cardSize.height, Math.max(180, viewport.height - margin * 2));

  // Centered fallback when no target is present
  if (!targetRect) {
    const usableLeft =
      !isMobile && sidebarWidth > 0 && viewport.width - sidebarWidth > cardWidth + margin * 2
        ? sidebarWidth
        : 0;
    const usableWidth = viewport.width - usableLeft;
    const left = clamp(
      usableLeft + (usableWidth - cardWidth) / 2,
      margin,
      viewport.width - cardWidth - margin,
    );
    const top = clamp((viewport.height - cardHeight) / 2, margin, viewport.height - cardHeight - margin);
    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(cardWidth),
      placement: 'center',
      arrowSide: 'none',
      arrowOffset: 0,
    };
  }

  const targetCx = targetRect.left + targetRect.width / 2;
  const targetCy = targetRect.top + targetRect.height / 2;

  // Mobile / tablet layout (<= 860px)
  if (isMobile) {
    const mobileMargin = 12;
    const mobileGap = 14;

    if (preferredPlacement === 'left') {
      const sideLeft = targetRect.left - cardWidth - mobileGap;
      if (sideLeft >= mobileMargin) {
        const sideTop = clamp(targetCy - cardHeight / 2, mobileMargin, viewport.height - cardHeight - mobileMargin);
        const sideBox: RectBox = { left: sideLeft, top: sideTop, width: cardWidth, height: cardHeight };
        if (!rectsOverlap(sideBox, targetRect, 4)) {
          return {
            left: Math.round(sideLeft),
            top: Math.round(sideTop),
            width: Math.round(cardWidth),
            placement: 'left',
            arrowSide: 'right',
            arrowOffset: Math.round(clamp(targetCy - sideTop, 28, cardHeight - 28)),
          };
        }
      }
    }

    const left = clamp(targetCx - cardWidth / 2, mobileMargin, viewport.width - cardWidth - mobileMargin);
    const spaceBelow = viewport.height - (targetRect.top + targetRect.height) - mobileMargin;
    const spaceAbove = targetRect.top - mobileMargin;

    const placeBelow =
      preferredPlacement === 'bottom'
        ? spaceBelow >= cardHeight + mobileGap || spaceBelow >= spaceAbove
        : preferredPlacement === 'top'
          ? !(spaceAbove >= cardHeight + mobileGap || spaceAbove > spaceBelow)
          : spaceBelow >= cardHeight + mobileGap || spaceBelow >= spaceAbove;

    const rawTop = placeBelow
      ? targetRect.top + targetRect.height + mobileGap
      : targetRect.top - cardHeight - mobileGap;
    const top = clamp(rawTop, mobileMargin, viewport.height - cardHeight - mobileMargin);

    const candidateBox: RectBox = { left, top, width: cardWidth, height: cardHeight };
    const overlaps = rectsOverlap(candidateBox, targetRect, 4);
    const targetAlignsHorizontally = targetCx >= left + 16 && targetCx <= left + cardWidth - 16;
    const arrowSide: CardArrowSide =
      overlaps || !targetAlignsHorizontally ? 'none' : placeBelow ? 'top' : 'bottom';
    const arrowOffset = clamp(targetCx - left, 24, cardWidth - 24);

    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(cardWidth),
      placement: placeBelow ? 'bottom' : 'top',
      arrowSide,
      arrowOffset: Math.round(arrowOffset),
    };
  }

  // Desktop layout: try preferred placement, then remaining cardinal sides
  const order: WalkthroughPlacement[] = [];
  const candidates: WalkthroughPlacement[] = [preferredPlacement, 'right', 'left', 'bottom', 'top'];
  for (const c of candidates) {
    if (c !== 'center' && !order.includes(c)) {
      order.push(c);
    }
  }

  for (const side of order) {
    let left = 0;
    let top = 0;
    let fits = false;

    if (side === 'right') {
      left = targetRect.left + targetRect.width + gap;
      top = clamp(targetCy - cardHeight / 2, margin, viewport.height - cardHeight - margin);
      fits = left + cardWidth <= viewport.width - margin;
    } else if (side === 'left') {
      left = targetRect.left - cardWidth - gap;
      top = clamp(targetCy - cardHeight / 2, margin, viewport.height - cardHeight - margin);
      fits = left >= margin;
    } else if (side === 'top') {
      left = clamp(targetCx - cardWidth / 2, margin, viewport.width - cardWidth - margin);
      top = targetRect.top - cardHeight - gap;
      fits = top >= margin;
    } else if (side === 'bottom') {
      left = clamp(targetCx - cardWidth / 2, margin, viewport.width - cardWidth - margin);
      top = targetRect.top + targetRect.height + gap;
      fits = top + cardHeight <= viewport.height - margin;
    }

    const box: RectBox = { left, top, width: cardWidth, height: cardHeight };
    if (fits && !rectsOverlap(box, targetRect, 4)) {
      let arrowSide: CardArrowSide = 'none';
      let arrowOffset = 0;
      if (side === 'right') {
        arrowSide = 'left';
        arrowOffset = clamp(targetCy - top, 28, cardHeight - 28);
      } else if (side === 'left') {
        arrowSide = 'right';
        arrowOffset = clamp(targetCy - top, 28, cardHeight - 28);
      } else if (side === 'top') {
        arrowSide = 'bottom';
        arrowOffset = clamp(targetCx - left, 28, cardWidth - 28);
      } else if (side === 'bottom') {
        arrowSide = 'top';
        arrowOffset = clamp(targetCx - left, 28, cardWidth - 28);
      }

      return {
        left: Math.round(left),
        top: Math.round(top),
        width: Math.round(cardWidth),
        placement: side,
        arrowSide,
        arrowOffset: Math.round(arrowOffset),
      };
    }
  }

  // Fallback centered inside viewport if target fills most of the screen
  const left = clamp((viewport.width - cardWidth) / 2, margin, viewport.width - cardWidth - margin);
  const top = clamp((viewport.height - cardHeight) / 2, margin, viewport.height - cardHeight - margin);
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(cardWidth),
    placement: 'center',
    arrowSide: 'none',
    arrowOffset: 0,
  };
}
