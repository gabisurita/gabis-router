import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type maplibregl from 'maplibre-gl';
import type { SegmentHighlight } from './utils/classification.ts';
import { MAX_ROUTES, MAX_ROUTE_SLOTS } from './types.ts';
import type { SuggestionDimLevel } from './utils/map-layers.ts';
import { TEMPLATE_PRESETS } from './utils/profile-editor.ts';
import type { AlternativeBranch, AlternativeCorridor } from './utils/robustness.ts';
import {
  decodePolyline5,
  fetchLibraryIndex,
  filterAndSortLibraryRoutes,
  HOVER_FALLBACK_COLOR,
  libraryTrackToGpx,
  loadLibraryRouteCoordinates,
  routeIntersectsBounds,
  SUGGESTION_COLORS,
  TOP_SUGGESTION_COUNT,
  type LibraryFilterState,
  type LibraryIndex,
  type LibraryRoute,
  type LibrarySource,
  type MapBoundsBox,
  type PreviewLibraryRoute,
  type SuggestedLibraryTrack,
} from './utils/route-library.ts';
import {
  buildSavedRouteRecord,
  downloadJsonFile,
  loadSavedRoutesFromStorage,
  mergeImportedSavedRoutes,
  nextSavedRouteId,
  parseSavedRoutesBackup,
  savedRouteToLibraryRoute,
  saveRoutesToStorage,
  serializeSavedRoutesBackup,
  type SavedRouteRecord,
} from './utils/saved-routes.ts';
import { PopoverProvider } from './components/TooltipPopover.tsx';
import { MapView } from './components/MapView.tsx';
import { ControlsPanel } from './components/ControlsPanel.tsx';
import { RouteLibraryPanel, type RouteLibraryTab } from './components/RouteLibraryPanel.tsx';
import { RouteInfoDrawer } from './components/RouteInfoDrawer.tsx';
import { SettingsSection } from './components/SettingsSection.tsx';
import { AboutModal } from './components/AboutModal.tsx';
import { WalkthroughTour } from './components/WalkthroughTour.tsx';
import {
  markWalkthroughSeen,
  shouldAutoStartWalkthrough,
  WALKTHROUGH_DEMO_WAYPOINTS,
  type IntroDataMode,
  type WalkthroughOpenMenu,
  type WalkthroughStep,
} from './utils/walkthrough.ts';
import { useRouting } from './hooks/useRouting.ts';
import { useRobustness } from './hooks/useRobustness.ts';
import { useOffline } from './hooks/useOffline.ts';
import { useSettings } from './hooks/useSettings.ts';
import { useMcpBridge } from './mcp-bridge.ts';

function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const rootW = typeof document !== 'undefined' ? document.getElementById('root')?.clientWidth : 0;
  return (rootW || window.innerWidth) <= 860;
}

export const App: React.FC = () => {
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);

  const settings = useSettings();

  const offline = useOffline(
    (recompute) => routing.clearWorkerGraph(recompute),
    (msg) => routing.setStatus(msg),
  );

  const routing = useRouting(offline.isOfflineMode, settings.routingEngine);

  const allCustomProfiles = useMemo(
    () => [...routing.customProfiles, ...routing.ephemeralProfiles],
    [routing.customProfiles, routing.ephemeralProfiles],
  );

  const robustness = useRobustness({
    activeSlot: routing.slots[routing.activeSlotIdx],
    activeSlotIdx: routing.activeSlotIdx,
    isOfflineMode: offline.isOfflineMode,
    routingEngine: settings.routingEngine,
    customProfiles: allCustomProfiles,
    draftProfile: routing.draftProfile,
    getProfileMeta: routing.getProfileMeta,
  });

  const activeRouteSlotCount = useMemo(
    () =>
      routing.slots.filter((s) => (s.routeIdx ?? 0) === routing.activeRouteIdx).length,
    [routing.slots, routing.activeRouteIdx],
  );

  const handleCompareRobustnessOption = useCallback(
    (option: Pick<AlternativeBranch, 'id' | 'label' | 'description' | 'baseTemplate' | 'axes' | 'fullDsl'>) => {
      const baseMeta = routing.getProfileMeta(routing.profile);
      const baseLabel = baseMeta.shortLabel || baseMeta.label || routing.profile;
      const slug = `${routing.profile}-${option.id}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const customId = `custom:variant-${slug}`;
      const tpl = option.baseTemplate || 'gabis-fast-city';
      routing.registerEphemeralProfile({
        id: customId,
        name: `${baseLabel} · ${option.label}`,
        summary: option.description,
        baseTemplate: tpl,
        mode: option.axes ? 'detailed' : 'dsl',
        axes: option.axes || { ...TEMPLATE_PRESETS[tpl].axes },
        dsl: option.fullDsl,
        updatedAt: Date.now(),
      });
      routing.addProfileSlot(customId);
    },
    [routing],
  );

  const handleUseRobustnessBranch = useCallback(
    (branch: AlternativeBranch) => {
      void routing.applyBranchCoordinates(branch.coordinates, branch.midpoint, {
        kind: 'segment',
        baseStartM: branch.baseStartM,
        baseEndM: branch.baseEndM,
      });
    },
    [routing],
  );

  const handleUseRobustnessVariant = useCallback(
    (corridor: AlternativeCorridor) => {
      void routing.applyBranchCoordinates(corridor.coordinates, corridor.midpoint, {
        kind: 'variant',
      });
    },
    [routing],
  );

  // Responsive drawer states
  const isMobile = typeof window !== 'undefined' && window.matchMedia('(max-width: 860px)').matches;
  const [isControlsCollapsed, setIsControlsCollapsed] = useState<boolean>(false);
  const [isProfileEditorOpen, setIsProfileEditorOpen] = useState<boolean>(false);
  const [isRouteLibraryOpen, setIsRouteLibraryOpen] = useState<boolean>(false);
  const [isRouteInfoCollapsed, setIsRouteInfoCollapsed] = useState<boolean>(isMobile);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isAboutOpen, setIsAboutOpen] = useState<boolean>(false);
  const [isWalkthroughOpen, setIsWalkthroughOpen] = useState<boolean>(false);
  const [introDataMode, setIntroDataMode] = useState<IntroDataMode>(() =>
    offline.isOfflineMode
      ? 'fully-offline'
      : settings.routingEngine === 'server'
        ? 'online'
        : 'offline-on-demand',
  );
  const [walkthroughMenu, setWalkthroughMenu] = useState<WalkthroughOpenMenu | null>(null);
  const preWalkthroughUiRef = useRef<{
    controlsCollapsed: boolean;
    profileEditorOpen: boolean;
    routeLibraryOpen: boolean;
    routeInfoCollapsed: boolean;
    hadRouteBeforeTour: boolean;
  } | null>(null);
  const walkthroughDemoActiveRef = useRef<boolean>(false);
  const hasAnyWaypointsRef = useRef<boolean>(false);
  hasAnyWaypointsRef.current = routing.slots.some((s) => s.waypoints.length > 0);
  const walkthroughAutoTimerRef = useRef<number | null>(null);
  const [hoverPosition, setHoverPosition] = useState<{ lat: number; lon: number } | null>(null);
  const [segmentHighlight, setSegmentHighlight] = useState<SegmentHighlight | null>(null);
  const [editingWaypointIndex, setEditingWaypointIndex] = useState<number | null>(null);

  // Route Library & Saved Routes state
  const [libraryTab, setLibraryTab] = useState<RouteLibraryTab>('curated');
  const [savedRoutes, setSavedRoutes] = useState<SavedRouteRecord[]>(() =>
    loadSavedRoutesFromStorage(),
  );
  const [libraryIndex, setLibraryIndex] = useState<LibraryIndex | null>(null);
  const [isLoadingLibrary, setIsLoadingLibrary] = useState<boolean>(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [curatedFilters, setCuratedFilters] = useState<LibraryFilterState>({
    query: '',
    inMapView: true,
    surfaces: [],
    distances: [],
    shape: 'all',
    source: 'all',
    sort: 'nearby',
  });
  const [savedFilters, setSavedFilters] = useState<LibraryFilterState>({
    query: '',
    inMapView: false,
    surfaces: [],
    distances: [],
    shape: 'all',
    source: 'all',
    sort: 'recent',
  });
  const libraryFilters = libraryTab === 'saved' ? savedFilters : curatedFilters;
  const [selectedLibraryRouteId, setSelectedLibraryRouteId] = useState<number | null>(null);
  const [hoveredLibraryRoute, setHoveredLibraryRoute] = useState<LibraryRoute | null>(null);
  const [suggestedLibraryTracks, setSuggestedLibraryTracks] = useState<SuggestedLibraryTrack[]>([]);
  const [activeLibraryPreview, setActiveLibraryPreview] = useState<PreviewLibraryRoute | null>(
    null,
  );
  const [isPreviewLoading, setIsPreviewLoading] = useState<boolean>(false);
  const [frameLibraryPreviewSeq, setFrameLibraryPreviewSeq] = useState<number>(0);
  const [mapBounds, setMapBounds] = useState<MapBoundsBox | null>(null);
  const [mapCenter, setMapCenter] = useState<{ lat: number; lon: number }>({
    lat: 54.5,
    lon: -4.5,
  });
  const previewReqSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!isRouteLibraryOpen || libraryTab !== 'curated' || libraryIndex || isLoadingLibrary) return;
    setIsLoadingLibrary(true);
    setLibraryError(null);
    fetchLibraryIndex()
      .then((idx) => {
        setLibraryIndex(idx);
      })
      .catch((err: any) => {
        setLibraryError(err?.message || String(err));
      })
      .finally(() => {
        setIsLoadingLibrary(false);
      });
  }, [isRouteLibraryOpen, libraryTab, libraryIndex, isLoadingLibrary]);

  const savedRoutesById = useMemo(
    () => new Map<number, SavedRouteRecord>(savedRoutes.map((r) => [r.id, r])),
    [savedRoutes],
  );

  const activeSavedRoute = useMemo(
    () =>
      routing.activeSavedRouteId !== null
        ? savedRoutesById.get(routing.activeSavedRouteId) ?? null
        : null,
    [routing.activeSavedRouteId, savedRoutesById],
  );

  const savedSources = useMemo<LibrarySource[]>(() => {
    const counts = new Map<string, number>();
    for (const r of savedRoutes) {
      counts.set(r.profile, (counts.get(r.profile) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([profId, count]) => ({
      slug: profId,
      name: routing.getProfileMeta(profId).shortLabel,
      category: 'saved',
      region: '',
      url: '',
      license: '',
      count,
    }));
  }, [savedRoutes, routing.getProfileMeta]);

  const savedLibraryRoutes = useMemo(
    () => savedRoutes.map((r) => savedRouteToLibraryRoute(r, r.profile)),
    [savedRoutes],
  );

  const activeSources = useMemo(
    () => (libraryTab === 'saved' ? savedSources : libraryIndex?.sources || []),
    [libraryTab, savedSources, libraryIndex],
  );

  const sourceNamesBySlug = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of activeSources) m.set(s.slug, s.name);
    return m;
  }, [activeSources]);

  const isRouteLibraryOpenRef = useRef<boolean>(isRouteLibraryOpen);
  isRouteLibraryOpenRef.current = isRouteLibraryOpen;

  const activeBaseRoutes = useMemo(
    () => (libraryTab === 'saved' ? savedLibraryRoutes : libraryIndex?.routes || []),
    [libraryTab, savedLibraryRoutes, libraryIndex],
  );

  const filteredLibraryRoutes = useMemo(() => {
    if (!isRouteLibraryOpen) return [];
    if (libraryTab === 'curated' && !libraryIndex) return [];
    return filterAndSortLibraryRoutes(
      activeBaseRoutes,
      sourceNamesBySlug,
      libraryFilters,
      mapBounds,
      mapCenter,
    );
  }, [
    isRouteLibraryOpen,
    libraryTab,
    libraryIndex,
    activeBaseRoutes,
    sourceNamesBySlug,
    libraryFilters,
    mapBounds,
    mapCenter,
  ]);

  const resolveRouteCoordinates = useCallback(
    async (route: LibraryRoute): Promise<[number, number][]> => {
      const saved = savedRoutesById.get(route.id);
      if (saved) {
        return decodePolyline5(saved.polyline5);
      }
      return loadLibraryRouteCoordinates(route);
    },
    [savedRoutesById],
  );

  const topFiveRoutes = useMemo(
    () => (isRouteLibraryOpen ? filteredLibraryRoutes.slice(0, TOP_SUGGESTION_COUNT) : []),
    [isRouteLibraryOpen, filteredLibraryRoutes],
  );
  const topFiveKey = useMemo(
    () =>
      topFiveRoutes
        .map((r) => `${r.id}:${r.updatedAt ?? 0}`)
        .join(','),
    [topFiveRoutes],
  );

  // Dynamically load the Top 5 suggested tracks for the current map view / filter state
  useEffect(() => {
    if (!isRouteLibraryOpen || topFiveRoutes.length === 0) {
      setSuggestedLibraryTracks([]);
      return;
    }
    let cancelled = false;
    Promise.all(
      topFiveRoutes.map(async (route, idx) => {
        const coordinates = await resolveRouteCoordinates(route);
        return {
          rank: idx + 1,
          route,
          coordinates,
          color: SUGGESTION_COLORS[idx % SUGGESTION_COLORS.length],
        };
      }),
    )
      .then((tracks) => {
        if (!cancelled) setSuggestedLibraryTracks(tracks);
      })
      .catch((err: any) => {
        if (!cancelled) {
          routing.setStatus(`Could not load suggested routes: ${err?.message || String(err)}`, true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isRouteLibraryOpen, topFiveKey, resolveRouteCoordinates]);

  const selectedLibraryRoute = useMemo(
    () =>
      selectedLibraryRouteId !== null
        ? activeBaseRoutes.find((r) => r.id === selectedLibraryRouteId) || null
        : null,
    [activeBaseRoutes, selectedLibraryRouteId],
  );

  const focusedLibraryRoute = hoveredLibraryRoute ?? selectedLibraryRoute;

  // Resolve active preview track for whichever route is hovered (priority) or selected
  useEffect(() => {
    const seq = ++previewReqSeqRef.current;
    if (!isRouteLibraryOpen || !focusedLibraryRoute) {
      setActiveLibraryPreview(null);
      setIsPreviewLoading(false);
      return;
    }

    const source = activeSources.find((s) => s.slug === focusedLibraryRoute.src);
    const existingSuggestion = suggestedLibraryTracks.find(
      (t) => t.route.id === focusedLibraryRoute.id,
    );
    if (existingSuggestion) {
      setActiveLibraryPreview({
        route: existingSuggestion.route,
        source,
        coordinates: existingSuggestion.coordinates,
        color: existingSuggestion.color,
      });
      setIsPreviewLoading(false);
      return;
    }

    const rankIdx = topFiveRoutes.findIndex((r) => r.id === focusedLibraryRoute.id);
    const color =
      rankIdx >= 0 ? SUGGESTION_COLORS[rankIdx % SUGGESTION_COLORS.length] : HOVER_FALLBACK_COLOR;

    const saved = savedRoutesById.get(focusedLibraryRoute.id);
    if (saved) {
      setActiveLibraryPreview({
        route: focusedLibraryRoute,
        source,
        coordinates: decodePolyline5(saved.polyline5),
        color,
      });
      setIsPreviewLoading(false);
      return;
    }

    setIsPreviewLoading(focusedLibraryRoute.id === selectedLibraryRouteId);
    loadLibraryRouteCoordinates(focusedLibraryRoute)
      .then((coordinates) => {
        if (previewReqSeqRef.current !== seq) return;
        setActiveLibraryPreview({ route: focusedLibraryRoute, source, coordinates, color });
      })
      .catch((err: any) => {
        if (previewReqSeqRef.current !== seq) return;
        routing.setStatus(`Could not load route preview: ${err?.message || String(err)}`, true);
      })
      .finally(() => {
        if (previewReqSeqRef.current === seq) {
          setIsPreviewLoading(false);
        }
      });
  }, [
    isRouteLibraryOpen,
    focusedLibraryRoute,
    suggestedLibraryTracks,
    topFiveRoutes,
    activeSources,
    savedRoutesById,
    selectedLibraryRouteId,
  ]);

  const libraryDimLevel: SuggestionDimLevel = useMemo(() => {
    if (hoveredLibraryRoute) return 'strong';
    if (
      selectedLibraryRoute &&
      (!mapBounds || routeIntersectsBounds(selectedLibraryRoute, mapBounds))
    ) {
      return 'soft';
    }
    return 'none';
  }, [hoveredLibraryRoute, selectedLibraryRoute, mapBounds]);

  const handleChangeLibraryTab = useCallback((nextTab: RouteLibraryTab) => {
    setLibraryTab(nextTab);
    setSelectedLibraryRouteId(null);
    setHoveredLibraryRoute(null);
  }, []);

  const handleChangeLibraryFilters = useCallback(
    (patch: Partial<LibraryFilterState>) => {
      if (libraryTab === 'saved') {
        setSavedFilters((prev) => ({ ...prev, ...patch }));
      } else {
        setCuratedFilters((prev) => ({ ...prev, ...patch }));
      }
    },
    [libraryTab],
  );

  const handleSelectLibraryRoute = useCallback((route: LibraryRoute | null) => {
    if (!route) {
      setSelectedLibraryRouteId(null);
      setHoveredLibraryRoute(null);
      return;
    }
    setSelectedLibraryRouteId(route.id);
  }, []);

  const handleSelectLibraryRouteById = useCallback((routeId: number) => {
    setSelectedLibraryRouteId(routeId);
  }, []);

  const handleFrameLibraryRoute = useCallback(
    (route: LibraryRoute) => {
      setSelectedLibraryRouteId(route.id);
      if (activeLibraryPreview?.route.id === route.id && activeLibraryPreview.coordinates.length > 0) {
        setFrameLibraryPreviewSeq((s) => s + 1);
        return;
      }
      const source = activeSources.find((s) => s.slug === route.src);
      const rankIdx = topFiveRoutes.findIndex((r) => r.id === route.id);
      const color =
        rankIdx >= 0 ? SUGGESTION_COLORS[rankIdx % SUGGESTION_COLORS.length] : HOVER_FALLBACK_COLOR;
      resolveRouteCoordinates(route)
        .then((coordinates) => {
          setActiveLibraryPreview({ route, source, coordinates, color });
          setFrameLibraryPreviewSeq((s) => s + 1);
        })
        .catch((err: any) => {
          routing.setStatus(`Could not load route preview: ${err?.message || String(err)}`, true);
        });
    },
    [activeLibraryPreview, activeSources, topFiveRoutes, resolveRouteCoordinates, routing],
  );

  const handleLoadLibraryRouteIntoPlanner = useCallback(
    async (route: LibraryRoute, mode: 'current' | 'new-route') => {
      const saved = savedRoutesById.get(route.id);
      if (saved) {
        setHoveredLibraryRoute(null);
        setIsRouteLibraryOpen(false);
        if (isMobileViewport()) {
          setIsControlsCollapsed(true);
        }
        routing.loadSavedRoute(saved, mode);
        return;
      }

      const coords =
        activeLibraryPreview?.route.id === route.id
          ? activeLibraryPreview.coordinates
          : await loadLibraryRouteCoordinates(route);
      const srcName = sourceNamesBySlug.get(route.src);
      const gpx = libraryTrackToGpx(route, coords, srcName);
      if (mode === 'new-route') {
        routing.addRoute('empty');
      }
      setHoveredLibraryRoute(null);
      setIsRouteLibraryOpen(false);
      if (isMobileViewport()) {
        setIsControlsCollapsed(true);
      }
      routing.importGpxContent(gpx, 25);
    },
    [savedRoutesById, activeLibraryPreview, sourceNamesBySlug, routing],
  );

  const handleSaveCurrentRoute = useCallback(
    ({
      name,
      notes,
      mode,
    }: {
      name: string;
      notes?: string;
      mode: 'create' | 'update';
    }): boolean => {
      if (!routing.currentRoute || routing.waypoints.length < 2) return false;

      let targetProfile = routing.profile;
      let customProfileSnap =
        routing.customProfiles.find((c) => c.id === routing.profile) ||
        (routing.draftProfile?.id === routing.profile ? routing.draftProfile : undefined);

      if (targetProfile === 'custom:__draft__' && customProfileSnap) {
        const slug = (customProfileSnap.name || 'custom-profile')
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
        const promotedId = `custom:${slug || 'saved-profile'}`;
        const promoted = {
          ...customProfileSnap,
          id: promotedId,
          updatedAt: Date.now(),
        };
        routing.saveCustomProfile(promoted, false);
        routing.setSlotProfile(routing.activeSlotIdx, promotedId, false);
        targetProfile = promotedId;
        customProfileSnap = promoted;
      }

      const isUpdate = mode === 'update' && activeSavedRoute !== null;
      const targetId = isUpdate ? activeSavedRoute.id : nextSavedRouteId(savedRoutes);

      try {
        const record = buildSavedRouteRecord({
          id: targetId,
          createdAt: isUpdate ? activeSavedRoute.createdAt : undefined,
          name,
          notes,
          profile: targetProfile,
          profileLabel: routing.getProfileMeta(targetProfile).shortLabel,
          customProfile: customProfileSnap,
          waypoints: routing.waypoints,
          avoidAreas: routing.avoidAreas,
          alternativeIdx: routing.alternativeIdx,
          route: routing.currentRoute,
        });

        const nextList = isUpdate
          ? savedRoutes.map((r) => (r.id === record.id ? record : r))
          : [record, ...savedRoutes];
        nextList.sort((a, b) => b.updatedAt - a.updatedAt);

        saveRoutesToStorage(nextList);
        setSavedRoutes(nextList);
        routing.setActiveSavedRouteId(record.id);
        routing.setStatus(
          isUpdate ? `Updated "${record.name}".` : `Saved "${record.name}".`,
        );
        return true;
      } catch (err: any) {
        routing.setStatus(
          `Could not save route: ${err?.message || String(err)}`,
          true,
        );
        return false;
      }
    },
    [routing, activeSavedRoute, savedRoutes],
  );

  const handleRenameSavedRoute = useCallback(
    (id: number, name: string, notes?: string) => {
      const nextList = savedRoutes
        .map((r) =>
          r.id === id ? { ...r, name: name.trim() || r.name, notes, updatedAt: Date.now() } : r,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt);
      try {
        saveRoutesToStorage(nextList);
        setSavedRoutes(nextList);
        routing.setStatus(`Updated "${name.trim()}".`);
      } catch (err: any) {
        routing.setStatus(`Could not update route: ${err?.message || String(err)}`, true);
      }
    },
    [savedRoutes, routing],
  );

  const handleDeleteSavedRoute = useCallback(
    (id: number) => {
      const target = savedRoutesById.get(id);
      const nextList = savedRoutes.filter((r) => r.id !== id);
      try {
        saveRoutesToStorage(nextList);
        setSavedRoutes(nextList);
        routing.clearDeletedSavedRouteId(id);
        if (selectedLibraryRouteId === id) setSelectedLibraryRouteId(null);
        if (hoveredLibraryRoute?.id === id) setHoveredLibraryRoute(null);
        if (target) {
          routing.setStatus(`Deleted "${target.name}".`);
        }
      } catch (err: any) {
        routing.setStatus(`Could not delete route: ${err?.message || String(err)}`, true);
      }
    },
    [savedRoutes, savedRoutesById, selectedLibraryRouteId, hoveredLibraryRoute, routing],
  );

  const handleExportSavedJson = useCallback(async () => {
    if (savedRoutes.length === 0) return;
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `rsrouter-saved-routes-${dateStr}.json`;
    const json = serializeSavedRoutesBackup(savedRoutes);
    await downloadJsonFile(json, filename);
    routing.setStatus(`Exported ${savedRoutes.length} saved route${savedRoutes.length === 1 ? '' : 's'} as ${filename}.`);
  }, [savedRoutes, routing]);

  const importSavedJsonText = useCallback(
    (text: string) => {
      try {
        const incoming = parseSavedRoutesBackup(text);
        const { merged, addedCount, updatedCount } = mergeImportedSavedRoutes(
          savedRoutes,
          incoming,
        );
        saveRoutesToStorage(merged);

        for (const rec of incoming) {
          if (
            rec.customProfile &&
            !routing.customProfiles.some((c) => c.id === rec.customProfile!.id)
          ) {
            routing.saveCustomProfile(rec.customProfile, false);
          }
        }

        setSavedRoutes(merged);
        if (addedCount === 0 && updatedCount === 0) {
          routing.setStatus('All routes in backup are already saved.');
        } else {
          const parts: string[] = [];
          if (addedCount > 0) parts.push(`${addedCount} added`);
          if (updatedCount > 0) parts.push(`${updatedCount} updated`);
          routing.setStatus(`Imported backup: ${parts.join(', ')}.`);
        }
      } catch (err: any) {
        routing.setStatus(err?.message || String(err), true);
      }
    },
    [savedRoutes, routing],
  );

  const handleImportSavedJsonFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        importSavedJsonText(text);
      } catch (err: any) {
        routing.setStatus(err?.message || String(err), true);
      }
    },
    [importSavedJsonText, routing],
  );

  const handleOpenSavedLibrary = useCallback(() => {
    setIsProfileEditorOpen(false);
    if (isMobileViewport()) {
      setIsRouteInfoCollapsed(true);
    }
    const map = mapInstanceRef.current;
    if (map) {
      const b = map.getBounds();
      const c = map.getCenter();
      setMapBounds({
        west: b.getWest(),
        south: b.getSouth(),
        east: b.getEast(),
        north: b.getNorth(),
      });
      setMapCenter({ lat: c.lat, lon: c.lng });
    }
    setLibraryTab('saved');
    setSelectedLibraryRouteId(null);
    setHoveredLibraryRoute(null);
    setIsRouteLibraryOpen(true);
    setIsControlsCollapsed(false);
  }, []);

  const handleMapViewportChange = useCallback(
    (bounds: MapBoundsBox, center: { lat: number; lon: number }) => {
      if (!isRouteLibraryOpenRef.current) return;
      setMapBounds(bounds);
      setMapCenter(center);
    },
    [],
  );

  // Auto-open route info drawer (and auto-collapse controls panel on mobile) when route is first computed
  const hadRouteRef = useRef<boolean>(false);
  useEffect(() => {
    setHoverPosition(null);
    setSegmentHighlight(null);
    const hasRoute = !!routing.currentRoute;
    if (hasRoute && !hadRouteRef.current) {
      setIsRouteInfoCollapsed(false);
      if (isMobileViewport()) {
        setIsControlsCollapsed(true);
      }
    }
    hadRouteRef.current = hasRoute;
  }, [routing.currentRoute]);

  // Global undo/redo keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.matches('input, select, textarea')) return;

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        routing.undo();
      } else if (
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z') ||
        ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'y')
      ) {
        e.preventDefault();
        routing.redo();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [routing]);

  const handleFlyTo = useCallback((lon: number, lat: number, minZoom = 14) => {
    const map = mapInstanceRef.current;
    if (map) {
      map.flyTo({
        center: [lon, lat],
        zoom: Math.max(map.getZoom(), minZoom),
      });
    }
  }, []);

  const handleFocusRobustnessCoords = useCallback((coords: [number, number][]) => {
    const map = mapInstanceRef.current;
    if (!map || coords.length < 2) return;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of coords) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    if (!Number.isFinite(minLon)) return;
    const isNarrow = isMobileViewport();
    map.fitBounds(
      [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      {
        padding: isNarrow
          ? { top: 60, right: 36, bottom: 260, left: 36 }
          : { top: 72, right: 72, bottom: 320, left: 400 },
        maxZoom: 14.5,
        duration: 450,
      },
    );
  }, []);

  const getMapCenter = useCallback(() => {
    const map = mapInstanceRef.current;
    if (map) {
      const c = map.getCenter();
      return { lat: c.lat, lon: c.lng };
    }
    return { lat: 54.5, lon: -4.5 };
  }, []);

  const handleRequestInlineRename = useCallback((index: number) => {
    setIsControlsCollapsed(false);
    setEditingWaypointIndex(index);
  }, []);

  const handleClearEditingWaypoint = useCallback(() => {
    setEditingWaypointIndex(null);
  }, []);

  const handleMapInstance = useCallback((map: maplibregl.Map) => {
    mapInstanceRef.current = map;
  }, []);

  const cancelWalkthroughAutoStart = useCallback(() => {
    if (walkthroughAutoTimerRef.current !== null) {
      window.clearTimeout(walkthroughAutoTimerRef.current);
      walkthroughAutoTimerRef.current = null;
    }
  }, []);

  const handleOpenWalkthrough = useCallback(() => {
    cancelWalkthroughAutoStart();
    if (!isWalkthroughOpen) {
      preWalkthroughUiRef.current = {
        controlsCollapsed: isControlsCollapsed,
        profileEditorOpen: isProfileEditorOpen,
        routeLibraryOpen: isRouteLibraryOpen,
        routeInfoCollapsed: isRouteInfoCollapsed,
        hadRouteBeforeTour: hasAnyWaypointsRef.current,
      };
      walkthroughDemoActiveRef.current = false;
    }
    setIsSettingsOpen(false);
    setIsAboutOpen(false);
    setIsProfileEditorOpen(false);
    setHoveredLibraryRoute(null);
    setIsRouteLibraryOpen(false);
    setIntroDataMode(
      offline.isOfflineMode
        ? 'fully-offline'
        : settings.routingEngine === 'server'
          ? 'online'
          : 'offline-on-demand',
    );
    setIsWalkthroughOpen(true);
  }, [
    cancelWalkthroughAutoStart,
    isWalkthroughOpen,
    isControlsCollapsed,
    isProfileEditorOpen,
    isRouteLibraryOpen,
    isRouteInfoCollapsed,
    offline.isOfflineMode,
    settings.routingEngine,
  ]);

  const handleSelectIntroMode = useCallback(
    (mode: IntroDataMode) => {
      setIntroDataMode(mode);
      if (mode === 'online') {
        if (offline.isOfflineMode) offline.setOfflineMode(false);
        settings.changeRoutingEngine('server');
      } else if (mode === 'offline-on-demand') {
        if (offline.isOfflineMode) offline.setOfflineMode(false);
        settings.changeRoutingEngine('browser');
      } else {
        settings.changeRoutingEngine('browser');
      }
    },
    [offline, settings],
  );

  const handleConfirmIntroMode = useCallback(
    (mode: IntroDataMode) => {
      if (mode === 'online') {
        if (offline.isOfflineMode) offline.setOfflineMode(false);
        settings.changeRoutingEngine('server');
        return;
      }
      settings.changeRoutingEngine('browser');
      if (mode === 'offline-on-demand') {
        if (offline.isOfflineMode) offline.setOfflineMode(false);
        return;
      }
      if (offline.bundleStatus.ready) {
        offline.setOfflineMode(true);
      } else if (!offline.downloadProgress.active) {
        void offline.downloadBundle({ enableOfflineOnComplete: true });
      }
    },
    [offline, settings],
  );

  const handleCloseWalkthrough = useCallback(() => {
    markWalkthroughSeen();
    setIsWalkthroughOpen(false);
    setWalkthroughMenu(null);
    const saved = preWalkthroughUiRef.current;
    preWalkthroughUiRef.current = null;
    if (walkthroughDemoActiveRef.current) {
      walkthroughDemoActiveRef.current = false;
      routing.setWaypoints([], false, false);
    }
    if (saved) {
      setIsControlsCollapsed(saved.controlsCollapsed);
      setIsProfileEditorOpen(saved.profileEditorOpen);
      setIsRouteLibraryOpen(saved.routeLibraryOpen);
      setIsRouteInfoCollapsed(saved.routeInfoCollapsed);
    }
  }, [routing]);

  const handlePrepareWalkthroughStep = useCallback(
    (step: WalkthroughStep) => {
      setWalkthroughMenu(step.openMenu ?? null);
      if (step.demonstratesRoute) {
        const canLoadDemo = !(offline.isOfflineMode && !offline.bundleStatus.ready);
        if (
          canLoadDemo &&
          !preWalkthroughUiRef.current?.hadRouteBeforeTour &&
          !walkthroughDemoActiveRef.current
        ) {
          walkthroughDemoActiveRef.current = true;
          routing.setWaypoints(
            WALKTHROUGH_DEMO_WAYPOINTS.map((wp) => ({ ...wp })),
            false,
            true,
          );
        }
        setIsRouteInfoCollapsed(false);
      }

      if (step.requiresSidebarExpanded) {
        setIsControlsCollapsed(false);
        if (isMobileViewport()) {
          setIsRouteInfoCollapsed(true);
        }
      } else if (step.collapseSidebarOnMobile && isMobileViewport()) {
        setIsControlsCollapsed(true);
      }
    },
    [offline.isOfflineMode, offline.bundleStatus.ready, routing],
  );

  useEffect(() => {
    if (!shouldAutoStartWalkthrough()) return;
    walkthroughAutoTimerRef.current = window.setTimeout(() => {
      walkthroughAutoTimerRef.current = null;
      if (!shouldAutoStartWalkthrough()) return;
      preWalkthroughUiRef.current = {
        controlsCollapsed: false,
        profileEditorOpen: false,
        routeLibraryOpen: false,
        routeInfoCollapsed: isMobileViewport(),
        hadRouteBeforeTour: hasAnyWaypointsRef.current,
      };
      walkthroughDemoActiveRef.current = false;
      setIsWalkthroughOpen(true);
    }, 380);
    return () => {
      cancelWalkthroughAutoStart();
    };
  }, [cancelWalkthroughAutoStart]);

  useMcpBridge({
    mapRef: mapInstanceRef,
    routing,
    offline,
    settings,
    ui: {
      isControlsCollapsed,
      setIsControlsCollapsed,
      isProfileEditorOpen,
      setIsProfileEditorOpen,
      isRouteLibraryOpen,
      setIsRouteLibraryOpen,
      libraryTab,
      setLibraryTab,
      savedRoutes,
      importSavedJsonText,
      isRouteInfoCollapsed,
      setIsRouteInfoCollapsed,
      isSettingsOpen,
      setIsSettingsOpen,
      isAboutOpen,
      setIsAboutOpen,
      isWalkthroughOpen,
      setIsWalkthroughOpen,
      hoverPosition,
      setHoverPosition,
      segmentHighlight,
      setSegmentHighlight,
    },
  });

  return (
    <PopoverProvider>
      <ControlsPanel
        routing={routing}
        offline={offline}
        isCollapsed={isControlsCollapsed}
        forcedMenu={isWalkthroughOpen ? walkthroughMenu : null}
        onToggleCollapse={() => {
          setIsControlsCollapsed((prev) => {
            const next = !prev;
            if (!next && isMobileViewport()) {
              setIsRouteInfoCollapsed(true);
            }
            return next;
          });
        }}
        isProfileEditorOpen={isProfileEditorOpen}
        onToggleProfileEditor={() => {
          setIsProfileEditorOpen((prev) => {
            const next = !prev;
            if (next) {
              setHoveredLibraryRoute(null);
              setIsRouteLibraryOpen(false);
            }
            return next;
          });
          setIsControlsCollapsed(false);
        }}
        isRouteLibraryOpen={isRouteLibraryOpen}
        libraryTab={libraryTab}
        onOpenPlanner={() => {
          setHoveredLibraryRoute(null);
          setIsRouteLibraryOpen(false);
          setIsProfileEditorOpen(false);
          setIsControlsCollapsed(false);
        }}
        onToggleRouteLibrary={() => {
          setLibraryTab('curated');
          setSelectedLibraryRouteId(null);
          setHoveredLibraryRoute(null);
          setIsProfileEditorOpen(false);
          if (isMobileViewport()) {
            setIsRouteInfoCollapsed(true);
          }
          const map = mapInstanceRef.current;
          if (map) {
            const b = map.getBounds();
            const c = map.getCenter();
            setMapBounds({
              west: b.getWest(),
              south: b.getSouth(),
              east: b.getEast(),
              north: b.getNorth(),
            });
            setMapCenter({ lat: c.lat, lon: c.lng });
          }
          setIsRouteLibraryOpen(true);
          setIsControlsCollapsed(false);
        }}
        onOpenSavedLibrary={handleOpenSavedLibrary}
        savedRouteCount={savedRoutes.length}
        activeSavedRoute={activeSavedRoute}
        onSaveCurrentRoute={handleSaveCurrentRoute}
        isVariantsOpen={robustness.isOpen}
        variantsPhase={robustness.phase}
        variantsProgress={{ completed: robustness.completed, total: robustness.total }}
        variantsCount={
          robustness.visibleAnalysis
            ? robustness.viewMode === 'segments'
              ? robustness.visibleAnalysis.branches.length
              : robustness.visibleAnalysis.corridors.length
            : undefined
        }
        onToggleVariants={() => {
          const opening = !robustness.isOpen;
          robustness.toggleOpen();
          if (opening && isMobileViewport()) {
            setIsControlsCollapsed(true);
          }
        }}
        routeLibraryNode={
          <RouteLibraryPanel
            activeTab={libraryTab}
            onChangeTab={handleChangeLibraryTab}
            savedTotalCount={savedRoutes.length}
            savedRoutesById={savedRoutesById}
            onRenameSavedRoute={handleRenameSavedRoute}
            onDeleteSavedRoute={handleDeleteSavedRoute}
            onExportSavedJson={handleExportSavedJson}
            onImportSavedJsonFile={handleImportSavedJsonFile}
            isLoadingIndex={isLoadingLibrary}
            indexError={libraryError}
            sources={activeSources}
            totalCount={libraryIndex?.routes.length || 0}
            filteredRoutes={filteredLibraryRoutes}
            filters={libraryFilters}
            onChangeFilters={handleChangeLibraryFilters}
            selectedRouteId={selectedLibraryRouteId}
            hoveredRouteId={hoveredLibraryRoute?.id ?? null}
            isPreviewLoading={isPreviewLoading}
            onSelectRoute={handleSelectLibraryRoute}
            onHoverRoute={setHoveredLibraryRoute}
            onFrameRoute={handleFrameLibraryRoute}
            onLoadIntoPlanner={handleLoadLibraryRouteIntoPlanner}
            hasExistingWaypoints={routing.waypoints.length > 0}
            canAddRoute={routing.routeCount < MAX_ROUTES}
            isRoutingBusy={routing.isRouting}
            units={settings.units}
            onFlyTo={handleFlyTo}
          />
        }
        onOpenSettings={() => {
          cancelWalkthroughAutoStart();
          setIsSettingsOpen(true);
        }}
        onOpenWalkthrough={handleOpenWalkthrough}
        onOpenAbout={() => {
          cancelWalkthroughAutoStart();
          setIsAboutOpen(true);
        }}
        getMapCenter={getMapCenter}
        onFlyTo={handleFlyTo}
        editingWaypointIndex={editingWaypointIndex}
        onClearEditingWaypoint={handleClearEditingWaypoint}
      />

      <RouteInfoDrawer
        slots={routing.slots}
        activeSlotIdx={routing.activeSlotIdx}
        onSelectActiveSlot={routing.setActiveSlot}
        getProfileMeta={routing.getProfileMeta}
        statusMessage={routing.status}
        units={settings.units}
        onRemoveSlot={routing.removeProfileSlot}
        isCollapsed={isRouteInfoCollapsed}
        onToggleCollapse={() => {
          setIsRouteInfoCollapsed((prev) => {
            const next = !prev;
            if (!next && isMobileViewport()) {
              setIsControlsCollapsed(true);
            }
            return next;
          });
        }}
        hoverPosition={hoverPosition}
        onHoverPosition={setHoverPosition}
        onHighlightSegment={setSegmentHighlight}
        onFlyTo={handleFlyTo}
        onFocusRobustnessCoords={handleFocusRobustnessCoords}
        onRemoveWaypoint={routing.removeWaypoint}
        robustness={robustness}
        onUseRobustnessBranch={handleUseRobustnessBranch}
        onCompareRobustnessBranch={handleCompareRobustnessOption}
        onUseRobustnessVariant={handleUseRobustnessVariant}
        onCompareRobustnessVariant={handleCompareRobustnessOption}
        canAddCompareSlot={activeRouteSlotCount < MAX_ROUTE_SLOTS}
      />

      <MapView
        waypoints={routing.waypoints}
        avoidAreas={routing.avoidAreas}
        slots={routing.slots}
        activeSlotIdx={routing.activeSlotIdx}
        onSelectActiveSlot={routing.setActiveSlot}
        segmentHighlight={segmentHighlight}
        hoverPosition={hoverPosition}
        isOfflineMode={offline.isOfflineMode}
        basemap={settings.basemap}
        thunderforestKey={settings.thunderforestKey}
        fitBoundsSeq={routing.fitBoundsSeq}
        onAddWaypoint={routing.addWaypoint}
        onInsertWaypointAtLeg={routing.insertWaypointAtLeg}
        onMoveWaypoint={routing.moveWaypoint}
        onRemoveWaypoint={routing.removeWaypoint}
        onRenameWaypoint={routing.renameWaypoint}
        onRequestInlineRename={handleRequestInlineRename}
        onAddAvoidArea={routing.addAvoidArea}
        onRemoveAvoidArea={routing.removeAvoidArea}
        onUpdateAvoidAreaRadius={routing.updateAvoidAreaRadius}
        onHoverPosition={setHoverPosition}
        onHighlightSegment={setSegmentHighlight}
        onInspectPoint={routing.inspectPoint}
        onStatusChange={routing.setStatus}
        onMapInstance={handleMapInstance}
        isRouteLibraryOpen={isRouteLibraryOpen}
        suggestedLibraryTracks={suggestedLibraryTracks}
        activeLibraryPreview={activeLibraryPreview}
        libraryDimLevel={libraryDimLevel}
        frameLibraryPreviewSeq={frameLibraryPreviewSeq}
        onSelectLibraryRoute={handleSelectLibraryRouteById}
        onHoverLibraryRoute={setHoveredLibraryRoute}
        onMapViewportChange={handleMapViewportChange}
        isRobustnessOpen={robustness.isOpen}
        robustnessAnalysis={robustness.visibleAnalysis}
        robustnessViewMode={robustness.viewMode}
        showStabilityMap={robustness.showStabilityMap}
        focusedRobustnessCorridorId={robustness.focusedCorridorId}
        pinnedRobustnessCorridorId={robustness.pinnedCorridorId}
        canAddCompareSlot={activeRouteSlotCount < MAX_ROUTE_SLOTS}
        onHoverRobustnessBranch={robustness.setHoveredCorridorId}
        onTogglePinRobustnessBranch={(id) =>
          robustness.setPinnedCorridorId((prev) => (prev === id ? null : id))
        }
        onUseRobustnessBranch={handleUseRobustnessBranch}
        onCompareRobustnessBranch={handleCompareRobustnessOption}
        onUseRobustnessVariant={handleUseRobustnessVariant}
        onCompareRobustnessVariant={handleCompareRobustnessOption}
        gpxImportDeviations={routing.gpxImportNotice?.report?.deviations ?? []}
      />

      <SettingsSection
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        units={settings.units}
        onChangeUnits={settings.changeUnits}
        theme={settings.theme}
        onChangeTheme={settings.changeTheme}
        routingEngine={settings.routingEngine}
        onChangeRoutingEngine={settings.changeRoutingEngine}
        isOfflineMode={offline.isOfflineMode}
        onToggleOfflineMode={offline.setOfflineMode}
        bundleStatus={offline.bundleStatus}
        snapshotDate={offline.snapshotDate}
        downloadProgress={offline.downloadProgress}
        onDownloadOffline={() => void offline.downloadBundle()}
        onUpdateOffline={offline.updateBundle}
        onDeleteOffline={offline.deleteBundle}
        onRefreshOfflineStatus={offline.refreshStatus}
      />

      <AboutModal isOpen={isAboutOpen} onClose={() => setIsAboutOpen(false)} />

      <WalkthroughTour
        isOpen={isWalkthroughOpen}
        onClose={handleCloseWalkthrough}
        onPrepareStep={handlePrepareWalkthroughStep}
        selectedMode={introDataMode}
        onSelectMode={handleSelectIntroMode}
        onConfirmIntroMode={handleConfirmIntroMode}
        offlineBundleReady={offline.bundleStatus.ready}
        offlineDownloadActive={offline.downloadProgress.active}
        hasRoute={Boolean(routing.currentRoute)}
        isRouting={routing.isRouting}
        routingStatus={routing.status}
        layoutTrigger={`${Boolean(routing.currentRoute)}:${routing.isRouting}:${isRouteInfoCollapsed}:${isControlsCollapsed}:${walkthroughMenu ?? ''}:${introDataMode}`}
      />
    </PopoverProvider>
  );
};
