// Routing engine setting: compute routes locally in the browser (offline on demand)
// or remotely via the online routing API server.

export type RoutingEngine = 'browser' | 'server';

export const ROUTING_ENGINE_STORAGE_KEY = 'rsrouter_routing_engine';

const listeners: Array<() => void> = [];

function parseRoutingEngine(raw: string | null): RoutingEngine {
  return raw === 'server' ? 'server' : 'browser';
}

function readStoredEngine(): RoutingEngine {
  if (typeof localStorage === 'undefined') return 'browser';
  try {
    return parseRoutingEngine(localStorage.getItem(ROUTING_ENGINE_STORAGE_KEY));
  } catch {
    return 'browser';
  }
}

let setting: RoutingEngine = readStoredEngine();

export function getRoutingEngine(): RoutingEngine {
  return setting;
}

export function setRoutingEngine(next: RoutingEngine): void {
  const normalized: RoutingEngine = next === 'server' ? 'server' : 'browser';
  if (setting === normalized) return;
  setting = normalized;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ROUTING_ENGINE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }
  listeners.forEach((fn) => fn());
}

export function onRoutingEngineChange(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const idx = listeners.indexOf(fn);
    if (idx !== -1) listeners.splice(idx, 1);
  };
}

/**
 * Offline mode always forces local browser routing regardless of the online/browser preference.
 */
export function resolveEffectiveRoutingEngine(
  preferred: RoutingEngine,
  isOfflineMode: boolean,
): RoutingEngine {
  return isOfflineMode ? 'browser' : preferred;
}
