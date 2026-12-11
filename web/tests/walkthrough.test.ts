import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTRO_DATA_MODES,
  WALKTHROUGH_DEMO_WAYPOINTS,
  WALKTHROUGH_DESKTOP_CARD_WIDTH,
  WALKTHROUGH_STEPS,
  WALKTHROUGH_STORAGE_KEY,
  WALKTHROUGH_VERSION,
  clampSpotlightRect,
  computeWalkthroughCardLayout,
  hasSeenWalkthrough,
  hasSharedRouteInHash,
  markWalkthroughSeen,
  shouldAutoStartWalkthrough,
  type StorageLike,
} from '../src/utils/walkthrough.ts';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test('WALKTHROUGH_STEPS has 7 distinct, well-formed steps in beginner-to-advanced order', () => {
  assert.equal(WALKTHROUGH_STEPS.length, 7);
  assert.deepEqual(
    WALKTHROUGH_STEPS.map((s) => s.id),
    [
      'routing',
      'route-inspector',
      'compare-tune',
      'profile-editor',
      'save-export',
      'menu-library',
      'map-offline',
    ],
  );
  assert.equal(WALKTHROUGH_STEPS[0].asksRoutingMode, true);
  assert.deepEqual(
    INTRO_DATA_MODES.map((m) => m.id),
    ['online', 'offline-on-demand', 'fully-offline'],
  );
  assert.equal(
    INTRO_DATA_MODES.find((m) => m.id === 'offline-on-demand')?.recommended,
    true,
  );
  assert.equal(WALKTHROUGH_STEPS[1].demonstratesRoute, true);
  assert.equal(WALKTHROUGH_STEPS[2].demonstratesRoute, true);
  assert.equal(WALKTHROUGH_STEPS[2].openMenu, 'compare');
  assert.equal(WALKTHROUGH_STEPS[3].openMenu, 'compare');
  assert.equal(WALKTHROUGH_STEPS[4].openMenu, 'export');
  assert.equal(WALKTHROUGH_STEPS[5].openMenu, 'app');
  assert.equal(WALKTHROUGH_DEMO_WAYPOINTS.length, 2);
  assert.ok(WALKTHROUGH_DESKTOP_CARD_WIDTH >= 440);
  for (const step of WALKTHROUGH_STEPS) {
    assert.ok(step.title.trim().length > 0);
    assert.ok(step.body.trim().length > 0);
  }
});

test('walkthrough seen persistence tracks versioned flag and handles storage failures', () => {
  const storage = createMemoryStorage();
  assert.equal(hasSeenWalkthrough(storage), false);

  markWalkthroughSeen(storage);
  assert.equal(storage.getItem(WALKTHROUGH_STORAGE_KEY), WALKTHROUGH_VERSION);
  assert.equal(hasSeenWalkthrough(storage), true);

  const brokenStorage: StorageLike = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(hasSeenWalkthrough(brokenStorage), true);
  assert.doesNotThrow(() => markWalkthroughSeen(brokenStorage));
});

test('shouldAutoStartWalkthrough triggers only on fresh visit without a shared route hash', () => {
  const fresh = createMemoryStorage();
  assert.equal(shouldAutoStartWalkthrough({ storage: fresh, hash: '' }), true);
  assert.equal(shouldAutoStartWalkthrough({ storage: fresh, hash: '#p=gabis-fast-city' }), true);

  assert.equal(
    shouldAutoStartWalkthrough({ storage: fresh, hash: '#r=51.5,-0.1;51.52,-0.08' }),
    false,
  );
  assert.equal(
    shouldAutoStartWalkthrough({ storage: fresh, hash: '#p=gravel&r2=51.5,-0.1;51.6,-0.2' }),
    false,
  );
  assert.equal(
    shouldAutoStartWalkthrough({ storage: fresh, hash: '#r3=51.5,-0.1;51.6,-0.2' }),
    false,
  );

  assert.equal(hasSharedRouteInHash('#r=51.5,-0.1'), true);
  assert.equal(hasSharedRouteInHash('#p=fastbike'), false);

  markWalkthroughSeen(fresh);
  assert.equal(shouldAutoStartWalkthrough({ storage: fresh, hash: '' }), false);
});

test('clampSpotlightRect applies padding and keeps spotlight inside viewport', () => {
  const clamped = clampSpotlightRect(
    { left: 2, top: 4, width: 100, height: 40 },
    { width: 320, height: 240 },
    8,
  );
  assert.equal(clamped.left, 4);
  assert.equal(clamped.top, 4);
  assert.equal(clamped.left + clamped.width, 110);
  assert.equal(clamped.top + clamped.height, 52);
});

test('computeWalkthroughCardLayout places card to the right of desktop sidebar controls', () => {
  const target = { left: 16, top: 180, width: 340, height: 140 };
  const layout = computeWalkthroughCardLayout({
    viewport: { width: 1440, height: 900 },
    targetRect: target,
    preferredPlacement: 'right',
    cardSize: { width: 372, height: 390 },
    sidebarWidth: 372,
  });

  assert.equal(layout.placement, 'right');
  assert.equal(layout.arrowSide, 'left');
  assert.ok(layout.left >= target.left + target.width + 12);
  assert.ok(layout.left + layout.width <= 1440 - 12);
  assert.ok(layout.top >= 12 && layout.top + 390 <= 900 - 12);
});

test('computeWalkthroughCardLayout places card to the left of top-right map controls', () => {
  const target = { left: 1384, top: 12, width: 44, height: 240 };
  const layout = computeWalkthroughCardLayout({
    viewport: { width: 1440, height: 900 },
    targetRect: target,
    preferredPlacement: 'left',
    cardSize: { width: 448, height: 390 },
    sidebarWidth: 372,
  });

  assert.equal(layout.placement, 'left');
  assert.equal(layout.arrowSide, 'right');
  assert.ok(layout.left + layout.width <= target.left - 12);
});

test('computeWalkthroughCardLayout places card above expanded route drawer on 1280x800 desktop', () => {
  const target = { left: 376, top: 449, width: 854, height: 337 };
  const layout = computeWalkthroughCardLayout({
    viewport: { width: 1280, height: 800 },
    targetRect: target,
    preferredPlacement: 'top',
    cardSize: { width: 448, height: 388 },
    sidebarWidth: 372,
  });

  assert.equal(layout.placement, 'top');
  assert.equal(layout.arrowSide, 'bottom');
  assert.ok(layout.top >= 12);
  assert.ok(layout.top + 388 <= target.top - 12);
});

test('computeWalkthroughCardLayout centers card over map area when target is absent', () => {
  const layout = computeWalkthroughCardLayout({
    viewport: { width: 1440, height: 900 },
    targetRect: null,
    preferredPlacement: 'top',
    cardSize: { width: 372, height: 390 },
    sidebarWidth: 372,
  });

  assert.equal(layout.placement, 'center');
  assert.equal(layout.arrowSide, 'none');
  const expectedCenterX = 372 + (1440 - 372) / 2;
  const actualCenterX = layout.left + layout.width / 2;
  assert.ok(Math.abs(actualCenterX - expectedCenterX) <= 2);
});

test('computeWalkthroughCardLayout docks cleanly below target on mobile viewports', () => {
  const target = { left: 12, top: 64, width: 366, height: 150 };
  const layout = computeWalkthroughCardLayout({
    viewport: { width: 390, height: 844 },
    targetRect: target,
    preferredPlacement: 'right',
    cardSize: { width: 372, height: 360 },
  });

  assert.equal(layout.placement, 'bottom');
  assert.equal(layout.arrowSide, 'top');
  assert.ok(layout.top >= target.top + target.height + 10);
  assert.ok(layout.left >= 12);
  assert.ok(layout.left + layout.width <= 390 - 12);
});

test('computeWalkthroughCardLayout places step 7 card to the left of map controls on intermediate tablet widths', () => {
  const target = { left: 645, top: 60, width: 44, height: 270 };
  const layout = computeWalkthroughCardLayout({
    viewport: { width: 693, height: 962 },
    targetRect: target,
    preferredPlacement: 'left',
    cardSize: { width: 372, height: 380 },
  });

  assert.equal(layout.placement, 'left');
  assert.equal(layout.arrowSide, 'right');
  assert.ok(layout.left + layout.width <= target.left - 12);
});
