import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { useRouting } from '../hooks/useRouting.ts';
import type { useOffline } from '../hooks/useOffline.ts';
import {
  getSlotColor,
  MAX_ROUTE_SLOTS,
  MAX_ROUTES,
  PROFILE_INFO,
  PROFILE_ORDER,
  ROUTE_COLOR_PALETTE,
  type LatLon,
  type ProfileName,
} from '../types.ts';
import { formatDistance } from '../format.ts';
import { routeToGpx, downloadGpxFile } from '../utils/gpx.ts';
import {
  isLoopCoordinates,
  suggestSavedRouteName,
  type SavedRouteRecord,
} from '../utils/saved-routes.ts';
import { getShareableRouteUrl, isNativePlatform } from '../platform.ts';
import type { WalkthroughOpenMenu } from '../utils/walkthrough.ts';
import { Header } from './Header.tsx';
import { WaypointList } from './WaypointList.tsx';
import { ProfileEditorPanel } from './ProfileEditorPanel.tsx';
import { Icon } from './common/Icon.tsx';

interface ControlsPanelProps {
  routing: ReturnType<typeof useRouting>;
  offline: ReturnType<typeof useOffline>;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  forcedMenu?: WalkthroughOpenMenu | null;
  isProfileEditorOpen: boolean;
  onToggleProfileEditor: () => void;
  isRouteLibraryOpen: boolean;
  libraryTab?: 'curated' | 'saved';
  onOpenPlanner?: () => void;
  onToggleRouteLibrary: () => void;
  onOpenSavedLibrary?: () => void;
  savedRouteCount?: number;
  activeSavedRoute?: SavedRouteRecord | null;
  onSaveCurrentRoute?: (params: {
    name: string;
    notes?: string;
    mode: 'create' | 'update';
  }) => boolean;
  routeLibraryNode?: React.ReactNode;
  isVariantsOpen?: boolean;
  variantsPhase?: 'idle' | 'running' | 'done' | 'error';
  variantsProgress?: { completed: number; total: number };
  variantsCount?: number;
  onToggleVariants?: () => void;
  onOpenSettings: () => void;
  onOpenWalkthrough: () => void;
  onOpenAbout: () => void;
  getMapCenter?: () => { lat: number; lon: number };
  onFlyTo?: (lon: number, lat: number) => void;
  editingWaypointIndex?: number | null;
  onClearEditingWaypoint?: () => void;
}

type FooterMenuKind = 'compare' | 'export' | null;

function computePopoverStyle(
  btn: HTMLElement,
  align: 'left' | 'right',
): React.CSSProperties {
  const rect = btn.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const popWidth = Math.min(268, vw - 20);
  const openUpward = rect.bottom > vh * 0.56;

  // Align left menu with its left edge and right menu with its right edge
  // so both stay inside the sidebar on desktop and within the viewport on mobile.
  const rawLeft = align === 'right' ? rect.right - popWidth : rect.left;
  const left = Math.max(10, Math.min(rawLeft, vw - popWidth - 10));

  if (openUpward) {
    return {
      width: `${popWidth}px`,
      left: `${Math.round(left)}px`,
      bottom: `${Math.max(10, Math.round(vh - rect.top + 6))}px`,
    };
  }
  return {
    width: `${popWidth}px`,
    left: `${Math.round(left)}px`,
    top: `${Math.round(rect.bottom + 6)}px`,
  };
}

export const ControlsPanel: React.FC<ControlsPanelProps> = ({
  routing,
  offline,
  isCollapsed,
  onToggleCollapse,
  forcedMenu = null,
  isProfileEditorOpen,
  onToggleProfileEditor,
  isRouteLibraryOpen,
  libraryTab = 'curated',
  onOpenPlanner,
  onToggleRouteLibrary,
  onOpenSavedLibrary,
  savedRouteCount = 0,
  activeSavedRoute,
  onSaveCurrentRoute,
  routeLibraryNode,
  isVariantsOpen = false,
  variantsPhase = 'idle',
  variantsProgress,
  variantsCount,
  onToggleVariants,
  onOpenSettings,
  onOpenWalkthrough,
  onOpenAbout,
  getMapCenter,
  onFlyTo,
  editingWaypointIndex,
  onClearEditingWaypoint,
}) => {
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const routeSectionRef = useRef<HTMLDivElement | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const saveNameInputRef = useRef<HTMLInputElement | null>(null);
  const compareBtnRef = useRef<HTMLButtonElement | null>(null);
  const exportBtnRef = useRef<HTMLButtonElement | null>(null);
  const footerPopRef = useRef<HTMLDivElement | null>(null);
  const isLocatingRef = useRef(false);

  const [locatingRowKey, setLocatingRowKey] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [openColorSlotIdx, setOpenColorSlotIdx] = useState<number | null>(null);
  const [openFooterMenu, setOpenFooterMenu] = useState<FooterMenuKind>(null);
  const [footerMenuStyle, setFooterMenuStyle] = useState<React.CSSProperties>({});
  const [isSaveFormOpen, setIsSaveFormOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveNotes, setSaveNotes] = useState('');
  const [saveCopied, setSaveCopied] = useState(false);

  useEffect(() => {
    if (!routing.currentRoute && isSaveFormOpen) {
      setIsSaveFormOpen(false);
    }
  }, [routing.currentRoute, isSaveFormOpen]);

  useEffect(() => {
    const hasRoute =
      routing.slots.some((s) => s.waypoints.length >= 2) || routing.slots.length > 1;
    if (!hasRoute && openFooterMenu === 'export') {
      setOpenFooterMenu(null);
    }
  }, [routing.slots, openFooterMenu]);

  useEffect(() => {
    if (isSaveFormOpen && saveNameInputRef.current) {
      saveNameInputRef.current.focus();
      saveNameInputRef.current.select();
    }
  }, [isSaveFormOpen]);

  useEffect(() => {
    if (openColorSlotIdx === null) return;
    const onDocClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest('.profile-color-picker-wrap')) {
        setOpenColorSlotIdx(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenColorSlotIdx(null);
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openColorSlotIdx]);

  const forcedFooterMenu: FooterMenuKind =
    forcedMenu === 'compare' || forcedMenu === 'export' ? forcedMenu : null;
  const effectiveFooterMenu: FooterMenuKind = forcedFooterMenu ?? openFooterMenu;

  useLayoutEffect(() => {
    if (!effectiveFooterMenu || isCollapsed) return;
    const measure = () => {
      const btn = effectiveFooterMenu === 'export' ? exportBtnRef.current : compareBtnRef.current;
      if (btn) {
        setFooterMenuStyle(
          computePopoverStyle(btn, effectiveFooterMenu === 'export' ? 'right' : 'left'),
        );
      }
    };
    measure();
    const raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [
    effectiveFooterMenu,
    isCollapsed,
    routing.waypoints.length,
    routing.slots.length,
    routing.status,
  ]);

  useEffect(() => {
    if (!openFooterMenu || forcedFooterMenu) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        footerPopRef.current?.contains(target) ||
        compareBtnRef.current?.contains(target) ||
        exportBtnRef.current?.contains(target)
      ) {
        return;
      }
      setOpenFooterMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenFooterMenu(null);
      }
    };
    const onResize = () => setOpenFooterMenu(null);

    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [openFooterMenu, forcedFooterMenu]);

  const handleToggleFooterMenu = (kind: Exclude<FooterMenuKind, null>, btn: HTMLElement | null) => {
    if (forcedFooterMenu) return;
    if (openFooterMenu === kind) {
      setOpenFooterMenu(null);
      return;
    }
    setIsSaveFormOpen(false);
    if (btn) {
      setFooterMenuStyle(computePopoverStyle(btn, kind === 'export' ? 'right' : 'left'));
    }
    setOpenFooterMenu(kind);
  };

  const handleImportFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      routing.importGpxFile(file);
    }
    e.target.value = '';
  };

  const handleUseMyLocationAt = (onResolved: (point: LatLon) => void, rowKey = 'default') => {
    if (isLocatingRef.current) return;
    if (!('geolocation' in navigator)) {
      routing.setStatus('This browser cannot find your location.', true);
      return;
    }
    isLocatingRef.current = true;
    setLocatingRowKey(rowKey);
    routing.setStatus('Finding your location...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        isLocatingRef.current = false;
        setLocatingRowKey(null);
        onResolved({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          name: 'My location',
        });
      },
      (err) => {
        isLocatingRef.current = false;
        setLocatingRowKey(null);
        const GEOLOCATION_ERRORS: Record<number, string> = {
          1: 'Location permission was denied. Allow it in browser settings and try again.',
          2: 'Your location is not available right now.',
          3: 'Finding your location took too long. Try again.',
        };
        routing.setStatus(
          GEOLOCATION_ERRORS[err.code] ?? `Could not find your location: ${err.message}`,
          true,
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    );
  };

  const handleSetWaypointAt = (
    index: number,
    point: LatLon,
    mode: 'replace' | 'insert-start' | 'append',
  ) => {
    if (mode === 'replace') {
      routing.moveWaypoint(index, point);
    } else if (mode === 'insert-start') {
      routing.insertWaypointAtLeg(point, 0);
    } else {
      routing.addWaypoint(point, 'append');
    }
  };

  const handleShare = async () => {
    setOpenFooterMenu(null);
    const url = getShareableRouteUrl();
    try {
      if (typeof window !== 'undefined' && window.AndroidNative?.shareText) {
        if (window.AndroidNative.shareText("Gabi's Router route", url)) {
          return;
        }
      }
      if (navigator.share && (isNativePlatform() || window.matchMedia('(pointer: coarse)').matches)) {
        await navigator.share({ title: "Gabi's Router route", url });
      } else {
        await navigator.clipboard.writeText(url);
        setShareCopied(true);
        routing.setStatus('Link copied. Anyone who opens it sees this route.');
        setTimeout(() => setShareCopied(false), 2000);
      }
    } catch (err: any) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      routing.setStatus(`Could not share: ${err.message || String(err)}`, true);
    }
  };

  const handleExportGpx = async () => {
    setOpenFooterMenu(null);
    if (!routing.currentRoute) return;
    const startName = routing.waypoints[0]?.name;
    const endName = routing.waypoints[routing.waypoints.length - 1]?.name;
    const profileTag = routing.profile.startsWith('custom:')
      ? routing.getProfileMeta(routing.profile).shortLabel
      : routing.profile;
    const trackName =
      startName && endName ? `${startName} to ${endName}` : `${profileTag}_route`;
    const filename = `${trackName.replace(/[/\\?%*:|"<>]/g, '_')}.gpx`;
    await downloadGpxFile(routeToGpx(routing.currentRoute, trackName), filename);
    routing.setStatus(`Route exported as ${filename}`);
  };

  const handleOpenSaveForm = () => {
    setOpenFooterMenu(null);
    if (!routing.currentRoute || routing.waypoints.length < 2) return;
    if (activeSavedRoute) {
      setSaveName(activeSavedRoute.name);
      setSaveNotes(activeSavedRoute.notes || '');
    } else {
      const feat = routing.currentRoute.features?.[0];
      const coords = (feat?.geometry as GeoJSON.LineString | undefined)?.coordinates || [];
      const distM = Number((feat?.properties as Record<string, unknown> | undefined)?.['track-length']) || 0;
      const loop = isLoopCoordinates(coords, distM);
      setSaveName(
        suggestSavedRouteName(
          routing.waypoints,
          loop,
          routing.getProfileMeta(routing.profile).shortLabel,
        ),
      );
      setSaveNotes('');
    }
    setIsSaveFormOpen(true);
  };

  const handleSubmitSave = (mode: 'create' | 'update') => {
    if (!onSaveCurrentRoute) return;
    const ok = onSaveCurrentRoute({
      name: saveName,
      notes: saveNotes,
      mode,
    });
    if (!ok) return;
    setIsSaveFormOpen(false);
    setSaveCopied(true);
    setTimeout(() => setSaveCopied(false), 2400);
  };

  const isLocating = locatingRowKey !== null;
  const isBusy = routing.isRouting || offline.downloadProgress.active || isLocating;
  const activeRouteSlots = routing.slots
    .map((slot, slotIdx) => ({ slot, slotIdx }))
    .filter(({ slot }) => (slot.routeIdx ?? 0) === routing.activeRouteIdx);

  const hasWaypointsOrAvoids = routing.waypoints.length > 0 || routing.avoidAreas.length > 0;
  const hasActionableRoute =
    routing.slots.some((s) => s.waypoints.length >= 2) || routing.slots.length > 1;
  const showColorDot = routing.slots.length > 1 || routing.waypoints.length >= 2;

  const isIdleDefaultStatus = Boolean(
    routing.status && /^Router ready\b/i.test(routing.status.trim()),
  );
  const showStatusBar =
    isBusy ||
    routing.isError ||
    saveCopied ||
    shareCopied ||
    (Boolean(routing.status) && !isIdleDefaultStatus);
  const showFooterOnMobile = isSaveFormOpen || showStatusBar || hasActionableRoute;

  const compareBadgeCount = routing.slots.length > 1 ? routing.slots.length : 0;
  const canAddCompareProfile = activeRouteSlots.length < MAX_ROUTE_SLOTS;
  const canAddAnotherRoute = routing.routeCount < MAX_ROUTES;

  const inlineWaypointActions = hasWaypointsOrAvoids ? (
    <div className="wp-inline-tools">
      {routing.canUndo && (
        <button
          id="btn-undo"
          type="button"
          className="wp-inline-tool-btn"
          title="Undo (Cmd+Z / Ctrl+Z)"
          aria-label="Undo"
          onClick={routing.undo}
        >
          <Icon name="undo" size={13} />
        </button>
      )}
      {routing.canRedo && (
        <button
          id="btn-redo"
          type="button"
          className="wp-inline-tool-btn"
          title="Redo (Cmd+Shift+Z / Ctrl+Y)"
          aria-label="Redo"
          onClick={routing.redo}
        >
          <Icon name="redo" size={13} />
        </button>
      )}
      <button
        id="btn-clear-route"
        type="button"
        className="wp-inline-tool-btn wp-inline-tool-danger"
        title="Clear route and avoid areas"
        aria-label="Clear route"
        onClick={routing.clearRoute}
      >
        <Icon name="trash" size={12} />
        <span>Clear</span>
      </button>
    </div>
  ) : undefined;

  return (
    <div
      id="controls"
      ref={controlsRef}
      className={`${isCollapsed ? 'collapsed' : ''} ${!isCollapsed && isProfileEditorOpen ? 'editor-open' : ''} ${!isCollapsed && isRouteLibraryOpen ? 'library-open' : ''}`}
    >
      <div className="controls-main-col">
        <input
          ref={importFileInputRef}
          type="file"
          id="input-import-gpx"
          accept=".gpx"
          style={{ display: 'none' }}
          onChange={handleImportFileChange}
        />

        <Header
          profile={routing.profile}
          profileLabel={routing.getProfileMeta(routing.profile).shortLabel}
          compareCount={Math.max(0, routing.slots.length - 1)}
          isOfflineMode={offline.isOfflineMode}
          isBusy={isBusy}
          statusMessage={routing.status || offline.downloadProgress.message}
          isCollapsed={isCollapsed}
          isRouteLibraryOpen={isRouteLibraryOpen}
          isProfileEditorOpen={isProfileEditorOpen}
          forceMenuOpen={forcedMenu === 'app'}
          libraryTab={libraryTab}
          savedRouteCount={savedRouteCount}
          onToggleCollapse={onToggleCollapse}
          onOpenPlanner={onOpenPlanner}
          onOpenLibrary={onToggleRouteLibrary}
          onOpenSavedLibrary={onOpenSavedLibrary}
          onUploadGpx={() => importFileInputRef.current?.click()}
          onOpenSettings={onOpenSettings}
          onOpenWalkthrough={onOpenWalkthrough}
          onOpenAbout={onOpenAbout}
        />

        {isCollapsed && (
          <div
            className="sidebar-rail-body"
            title="Expand sidebar"
            onClick={onToggleCollapse}
          >
            <button
              id="btn-rail-route-library"
              type="button"
              className="rail-action-btn"
              title="Browse route library"
              aria-label="Browse route library"
              onClick={(e) => {
                e.stopPropagation();
                onToggleRouteLibrary();
              }}
            >
              <Icon name="book" size={16} />
            </button>
            <span className="sidebar-rail-divider" aria-hidden="true" />
            <div className="sidebar-rail-slots">
              {routing.slots.map((slot, slotIdx) => {
                const slotColor = getSlotColor(slot, slotIdx);
                const slotMeta = routing.getProfileMeta(slot.profile);
                const slotLabel =
                  routing.routeCount > 1
                    ? `R${(slot.routeIdx ?? 0) + 1} · ${slotMeta.shortLabel}`
                    : slotMeta.shortLabel;
                const isSlotActive = slotIdx === routing.activeSlotIdx;
                return (
                  <button
                    key={slotIdx}
                    type="button"
                    className={`rail-slot-btn ${isSlotActive ? 'active' : ''}`}
                    title={
                      routing.slots.length > 1
                        ? `${slotLabel} (click to focus)`
                        : `${slotLabel} (click to expand)`
                    }
                    aria-label={slotLabel}
                    onClick={(e) => {
                      if (routing.slots.length > 1) {
                        e.stopPropagation();
                        routing.setActiveSlot(slotIdx);
                      }
                    }}
                  >
                    <span
                      className={`rail-slot-dot ${slot.isRouting ? 'is-routing' : ''}`}
                      style={{ backgroundColor: slotColor.line }}
                    />
                  </button>
                );
              })}
            </div>

            {routing.waypoints.length > 0 && (
              <div className="sidebar-rail-waypoints">
                <span className="sidebar-rail-divider" aria-hidden="true" />
                <span
                  className="rail-wp-badge rail-wp-start"
                  title={`Start: ${routing.waypoints[0].name || `${routing.waypoints[0].lat.toFixed(4)}, ${routing.waypoints[0].lon.toFixed(4)}`}`}
                >
                  A
                </span>
                {routing.waypoints.length >= 2 && (
                  <>
                    <span className="rail-wp-stem" aria-hidden="true" />
                    {routing.waypoints.length > 2 && (
                      <>
                        <span
                          className="rail-wp-via"
                          title={`${routing.waypoints.length - 2} intermediate waypoint${routing.waypoints.length - 2 > 1 ? 's' : ''}`}
                        >
                          +{routing.waypoints.length - 2}
                        </span>
                        <span className="rail-wp-stem" aria-hidden="true" />
                      </>
                    )}
                    <span
                      className="rail-wp-badge rail-wp-end"
                      title={`End: ${routing.waypoints[routing.waypoints.length - 1].name || `${routing.waypoints[routing.waypoints.length - 1].lat.toFixed(4)}, ${routing.waypoints[routing.waypoints.length - 1].lon.toFixed(4)}`}`}
                    >
                      B
                    </span>
                  </>
                )}
              </div>
            )}

            {(isBusy || offline.isOfflineMode) && (
              <div className="sidebar-rail-status">
                {isBusy && (
                  <span
                    className="status-spinner status-spinner-sm"
                    title={routing.status || 'Calculating route...'}
                  />
                )}
                {offline.isOfflineMode && (
                  <span className="rail-offline-tag" title="Offline Mode Active">
                    OFF
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        <div className="route-section" ref={routeSectionRef}>
          {routing.routeCount > 1 && (
            <div className="route-tabs-bar" role="tablist" aria-label="Routes">
              <div className="route-tabs-list">
                {Array.from({ length: routing.routeCount }).map((_, rIdx) => {
                  const rSlots = routing.slots
                    .map((slot, slotIdx) => ({ slot, slotIdx }))
                    .filter(({ slot }) => (slot.routeIdx ?? 0) === rIdx);
                  const isRouteActive = rIdx === routing.activeRouteIdx;
                  const isRouteRouting = rSlots.some(({ slot }) => slot.isRouting);
                  const primaryEntry = rSlots[0];
                  const primaryColor = primaryEntry
                    ? getSlotColor(primaryEntry.slot, primaryEntry.slotIdx)
                    : ROUTE_COLOR_PALETTE[0];
                  const wpCount = primaryEntry?.slot.waypoints.length ?? 0;
                  return (
                    <div
                      key={rIdx}
                      className={`route-tab ${isRouteActive ? 'active' : ''}`}
                      style={
                        isRouteActive
                          ? ({ '--route-tab-color': primaryColor.line } as React.CSSProperties)
                          : undefined
                      }
                    >
                      <button
                        id={`btn-route-tab-${rIdx}`}
                        type="button"
                        role="tab"
                        aria-selected={isRouteActive}
                        className="route-tab-btn"
                        title={`Switch to Route ${rIdx + 1} (${wpCount} points)`}
                        onClick={() => routing.setActiveRoute(rIdx)}
                      >
                        <span
                          className={`route-tab-dot ${isRouteRouting ? 'is-routing' : ''}`}
                          style={{ backgroundColor: primaryColor.line }}
                        />
                        <span>Route {rIdx + 1}</span>
                      </button>
                      <button
                        id={`btn-remove-route-${rIdx}`}
                        type="button"
                        className="route-tab-close"
                        title={`Remove Route ${rIdx + 1}`}
                        aria-label={`Remove Route ${rIdx + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          routing.removeRoute(rIdx);
                        }}
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="field profile-field">
            <div className="profile-slots-list">
              {activeRouteSlots.map(({ slot, slotIdx }, localIdx) => {
                const slotColor = getSlotColor(slot, slotIdx);
                const isPickerOpen = openColorSlotIdx === slotIdx;
                const slotMeta = routing.getProfileMeta(slot.profile);
                return (
                  <div
                    key={slotIdx}
                    className={`profile-slot-row ${slot.isRouting ? 'is-routing' : ''}`}
                  >
                    {showColorDot && (
                      <div className="profile-color-picker-wrap">
                        <button
                          type="button"
                          className={`profile-slot-dot profile-slot-dot-btn ${isPickerOpen ? 'active' : ''} ${slot.isRouting ? 'is-routing' : ''}`}
                          style={{ backgroundColor: slotColor.line }}
                          title={`Colour: ${slotColor.name} (click to change)`}
                          aria-label={`Change colour (${slotColor.name})`}
                          aria-expanded={isPickerOpen}
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenColorSlotIdx(isPickerOpen ? null : slotIdx);
                          }}
                        />
                        {isPickerOpen && (
                          <div className="profile-color-popover" role="menu" aria-label="Select route colour">
                            {ROUTE_COLOR_PALETTE.map((c) => {
                              const isSelected = c.id === slotColor.id;
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  className={`profile-color-swatch ${isSelected ? 'selected' : ''}`}
                                  style={{ backgroundColor: c.line }}
                                  title={c.name}
                                  aria-label={c.name}
                                  aria-checked={isSelected}
                                  role="menuitemradio"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    routing.setSlotColor(slotIdx, c.id);
                                    setOpenColorSlotIdx(null);
                                  }}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                    <select
                      id={localIdx === 0 ? 'profile-select' : `profile-select-${localIdx}`}
                      aria-label={localIdx === 0 ? 'Routing profile' : `Compared profile ${localIdx + 1}`}
                      value={slot.profile}
                      title={slotMeta.summary}
                      onChange={(e) => {
                        routing.setSlotProfile(slotIdx, e.target.value as ProfileName);
                        if (slotIdx !== routing.activeSlotIdx) {
                          routing.setActiveSlot(slotIdx);
                        }
                      }}
                    >
                      {routing.ephemeralProfiles.some((ep) => ep.id === slot.profile) && (
                        <optgroup label="Temporary Profile">
                          <option value={slot.profile}>{slotMeta.label}</option>
                        </optgroup>
                      )}
                      {(slot.profile === 'custom:__draft__' || routing.customProfiles.length > 0) && (
                        <optgroup label="Custom Profiles">
                          {slot.profile === 'custom:__draft__' && (
                            <option value="custom:__draft__">{slotMeta.label}</option>
                          )}
                          {routing.customProfiles.map((cp) => (
                            <option key={cp.id} value={cp.id}>
                              {routing.getProfileMeta(cp.id).label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="Built-in Profiles">
                        {PROFILE_ORDER.map((key) => (
                          <option key={key} value={key}>
                            {PROFILE_INFO[key].label}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    {activeRouteSlots.length > 1 && (
                      <button
                        id={`btn-remove-profile-${localIdx}`}
                        type="button"
                        className="wp-btn wp-btn-remove profile-slot-remove"
                        title="Remove compared profile"
                        aria-label={`Remove profile ${localIdx + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          routing.removeProfileSlot(slotIdx);
                        }}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="waypoints-section">
            {routing.gpxImportNotice && (
              <div
                id="gpx-import-notice"
                className="gpx-import-notice"
                role="alert"
              >
                <div className="gpx-import-notice-header">
                  <span className="gpx-import-notice-title">
                    <Icon name="warning" size={13} />
                    <span>
                      {routing.gpxImportNotice.failed
                        ? 'GPX could not be matched'
                        : routing.gpxImportNotice.report?.hasForbiddenSections
                          ? 'Uploaded GPX uses forbidden sections'
                          : routing.gpxImportNotice.report?.hasOffNetworkSections
                            ? 'Uploaded GPX goes off mapped roads'
                            : 'Matched route differs from GPX'}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="collapse-btn"
                    title="Dismiss notice"
                    aria-label="Dismiss GPX import notice"
                    onClick={routing.dismissGpxImportNotice}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>

                <div className="gpx-import-notice-body">
                  {routing.gpxImportNotice.failed ? (
                    <span>
                      {routing.getProfileMeta(routing.gpxImportNotice.profileId).shortLabel} blocked
                      routing along parts of this track.
                    </span>
                  ) : routing.gpxImportNotice.report ? (
                    <>
                      <span>
                        Max deviation {formatDistance(routing.gpxImportNotice.report.maxDeviationM)}
                        {' · '}
                        {(() => {
                          const d =
                            routing.gpxImportNotice.report.matchedDistanceM -
                            routing.gpxImportNotice.report.originalDistanceM;
                          if (Math.abs(d) < 25) return 'same distance';
                          return `${d > 0 ? '+' : '-'}${formatDistance(Math.abs(d))}`;
                        })()}
                        {routing.gpxImportNotice.report.deviations.length > 0
                          ? ` (${routing.gpxImportNotice.report.deviations.length} ${
                              routing.gpxImportNotice.report.deviations.length === 1
                                ? 'section'
                                : 'sections'
                            })`
                          : ''}
                      </span>
                      {routing.gpxImportNotice.report.deviations.length > 0 && (
                        <div className="gpx-import-dev-list">
                          {routing.gpxImportNotice.report.deviations.slice(0, 4).map((dev, i) => (
                            <button
                              key={`${dev.fromM}-${i}`}
                              type="button"
                              className="gpx-import-dev-chip"
                              title={`Zoom to bypassed section at km ${(dev.fromM / 1000).toFixed(1)} (${dev.detail})`}
                              onClick={() => onFlyTo?.(dev.lon, dev.lat)}
                            >
                              <span>km {(dev.fromM / 1000).toFixed(1)}</span>
                              <span className="gpx-import-dev-detail">{dev.detail}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  ) : null}
                </div>

                <div className="gpx-import-notice-actions">
                  {!routing.gpxImportNotice.isRelaxedAttempt && (
                    <button
                      id="btn-relax-gpx-profile"
                      type="button"
                      className="btn btn-primary btn-action-compact"
                      title="Create a temporary relaxed profile that allows forbidden ways/crossings with a high penalty and re-match this GPX"
                      onClick={() => void routing.relaxAndReimportGpx()}
                    >
                      Relax profile
                    </button>
                  )}
                  <button
                    id="btn-load-original-gpx"
                    type="button"
                    className="btn-toolbar-mini"
                    title="Load the exact uploaded GPX track geometry as-is without rerouting"
                    onClick={routing.loadOriginalGpxTrack}
                  >
                    Load original
                  </button>
                </div>
              </div>
            )}

            <WaypointList
              waypoints={routing.waypoints}
              avoidAreas={routing.avoidAreas}
              isOfflineMode={offline.isOfflineMode}
              editingWaypointIndex={editingWaypointIndex}
              onClearEditingWaypoint={onClearEditingWaypoint}
              getMapCenter={getMapCenter}
              onSetWaypointAt={handleSetWaypointAt}
              onUseMyLocationAt={handleUseMyLocationAt}
              locatingRowKey={locatingRowKey}
              onReorder={routing.reorderWaypoints}
              onReverse={routing.reverseRoute}
              onRemove={routing.removeWaypoint}
              onRename={routing.renameWaypoint}
              onRemoveAvoidArea={routing.removeAvoidArea}
              onUpdateAvoidAreaRadius={routing.updateAvoidAreaRadius}
              onClearAvoidAreas={routing.clearAvoidAreas}
              onFlyTo={onFlyTo}
              inlineActions={inlineWaypointActions}
            />

            {!hasWaypointsOrAvoids && (
              <div className="empty-starter-strip">
                <div className="empty-starter-links">
                  <button
                    id="btn-open-route-library"
                    type="button"
                    className="starter-link-btn"
                    onClick={onToggleRouteLibrary}
                  >
                    <Icon name="book" size={12} />
                    <span>Browse library</span>
                  </button>
                  <span className="starter-sep" aria-hidden="true">
                    ·
                  </span>
                  <button
                    id="btn-import-gpx"
                    type="button"
                    className="starter-link-btn"
                    onClick={() => importFileInputRef.current?.click()}
                  >
                    <Icon name="upload" size={12} />
                    <span>Upload GPX</span>
                  </button>
                </div>
                {routing.canUndo && (
                  <button
                    id="btn-undo"
                    type="button"
                    className="wp-inline-tool-btn"
                    title="Undo (Cmd+Z / Ctrl+Z)"
                    aria-label="Undo"
                    onClick={routing.undo}
                  >
                    <Icon name="undo" size={12} />
                    <span>Undo</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div
          className={`route-section-footer ${!showFooterOnMobile ? 'is-empty-mobile-hidden' : ''}`}
        >
            {isSaveFormOpen && routing.currentRoute && (
              <form
                id="save-route-form"
                className="save-route-popover"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSubmitSave(activeSavedRoute ? 'update' : 'create');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setIsSaveFormOpen(false);
                  }
                }}
              >
                <div className="save-route-popover-header">
                  <span>{activeSavedRoute ? 'Update saved route' : 'Save route locally'}</span>
                  <button
                    type="button"
                    className="save-route-close-btn"
                    aria-label="Close save form"
                    onClick={() => setIsSaveFormOpen(false)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
                <input
                  ref={saveNameInputRef}
                  id="input-save-route-name"
                  type="text"
                  className="save-route-input"
                  value={saveName}
                  placeholder="Route name"
                  aria-label="Route name"
                  onChange={(e) => setSaveName(e.target.value)}
                />
                <input
                  id="input-save-route-notes"
                  type="text"
                  className="save-route-input"
                  value={saveNotes}
                  placeholder="Optional note"
                  aria-label="Optional route note"
                  onChange={(e) => setSaveNotes(e.target.value)}
                />
                <div className="save-route-actions">
                  {activeSavedRoute ? (
                    <>
                      <button
                        id="btn-confirm-update-route"
                        type="submit"
                        className="btn btn-primary btn-action-compact save-route-btn"
                      >
                        <span>Update</span>
                      </button>
                      <button
                        id="btn-confirm-save-new-route"
                        type="button"
                        className="btn btn-outline btn-action-compact save-route-btn"
                        onClick={() => handleSubmitSave('create')}
                      >
                        <span>Save as new</span>
                      </button>
                    </>
                  ) : (
                    <button
                      id="btn-confirm-save-route"
                      type="submit"
                      className="btn btn-primary btn-action-compact save-route-btn"
                    >
                      <span>Save route</span>
                    </button>
                  )}
                </div>
              </form>
            )}

            {showStatusBar && (
              <div
                id="status"
                className={`status-bar ${isBusy ? 'is-busy' : ''} ${routing.isError ? 'is-error' : ''}`}
                role="status"
                aria-live="polite"
              >
                {isBusy && <span className="status-spinner" aria-hidden="true" />}
                {routing.status && <span className="status-text">{routing.status}</span>}
                {saveCopied && onOpenSavedLibrary && !isBusy && !routing.isError && (
                  <button
                    id="btn-status-view-saved"
                    type="button"
                    className="status-inline-link"
                    onClick={onOpenSavedLibrary}
                  >
                    View saved
                  </button>
                )}
              </div>
            )}

            <div
              className={`route-primary-actions route-primary-actions-unified ${
                !hasActionableRoute ? 'is-empty-mobile-hidden' : ''
              }`}
            >
              <button
                ref={compareBtnRef}
                id="btn-compare"
                type="button"
                className={`btn btn-outline btn-action-compact btn-unified-trigger ${
                  effectiveFooterMenu === 'compare' || isVariantsOpen || isProfileEditorOpen ? 'active' : ''
                }`}
                aria-haspopup="menu"
                aria-expanded={effectiveFooterMenu === 'compare'}
                title="Find variants, compare profiles, add routes, or edit profile"
                onClick={() => handleToggleFooterMenu('compare', compareBtnRef.current)}
              >
                {variantsPhase === 'running' ? (
                  <span className="status-spinner status-spinner-sm" aria-hidden="true" />
                ) : (
                  <Icon name="compare" size={13} />
                )}
                <span>
                  {compareBadgeCount > 0 ? `Compare (${compareBadgeCount})` : 'Compare & tune'}
                </span>
                <Icon name="chevron-down" size={12} className="btn-unified-caret" />
              </button>

              <button
                ref={exportBtnRef}
                id="btn-save-export"
                type="button"
                className={`btn btn-primary btn-action-compact btn-unified-trigger ${
                  effectiveFooterMenu === 'export' ? 'active' : ''
                }`}
                disabled={!hasActionableRoute}
                aria-haspopup="menu"
                aria-expanded={effectiveFooterMenu === 'export'}
                title={
                  hasActionableRoute
                    ? 'Export GPX, save locally, or share link'
                    : 'Plot a route to export, save, or share'
                }
                onClick={() => handleToggleFooterMenu('export', exportBtnRef.current)}
              >
                <Icon name={saveCopied || shareCopied ? 'check' : 'download'} size={13} />
                <span>
                  {saveCopied ? 'Saved' : shareCopied ? 'Copied' : 'Save & export'}
                </span>
                <Icon name="chevron-down" size={12} className="btn-unified-caret" />
              </button>
            </div>
          </div>
      </div>

      {!isCollapsed && isProfileEditorOpen && (
        <ProfileEditorPanel routing={routing} onClose={onToggleProfileEditor} />
      )}
      {!isCollapsed && isRouteLibraryOpen && routeLibraryNode}

      {effectiveFooterMenu &&
        !isCollapsed &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={footerPopRef}
            id={effectiveFooterMenu === 'compare' ? 'compare-menu' : 'export-menu'}
            className="panel-popover-menu footer-action-popover"
            role="menu"
            aria-label={effectiveFooterMenu === 'compare' ? 'Compare options' : 'Save and export options'}
            style={footerMenuStyle}
            onClick={(e) => e.stopPropagation()}
          >
            {effectiveFooterMenu === 'compare' ? (
              <>
                {onToggleVariants && (
                  <button
                    id="btn-compare-variants"
                    type="button"
                    role="menuitem"
                    className={`panel-menu-item ${isVariantsOpen ? 'is-active' : ''}`}
                    disabled={!routing.currentRoute}
                    onClick={() => {
                      setOpenFooterMenu(null);
                      onToggleVariants();
                    }}
                  >
                    {variantsPhase === 'running' ? (
                      <span className="status-spinner status-spinner-sm panel-menu-icon" aria-hidden="true" />
                    ) : (
                      <Icon name="compare" size={14} className="panel-menu-icon" />
                    )}
                    <span className="panel-menu-copy">
                      <span className="panel-menu-label">
                        {variantsPhase === 'running' && variantsProgress
                          ? `Finding variants (${variantsProgress.completed}/${variantsProgress.total})`
                          : typeof variantsCount === 'number' && variantsCount > 0
                            ? `Variants (${variantsCount})`
                            : 'Find variants'}
                      </span>
                      <span className="panel-menu-desc">
                        {!routing.currentRoute
                          ? 'Plot a route first to test alternatives'
                          : isVariantsOpen
                            ? 'Shown in route drawer · click to hide'
                            : 'Auto-discover alternative detours and routes'}
                      </span>
                    </span>
                  </button>
                )}

                {canAddCompareProfile && (
                  <button
                    id="btn-add-compare-profile"
                    type="button"
                    role="menuitem"
                    className="panel-menu-item"
                    onClick={() => {
                      setOpenFooterMenu(null);
                      routing.addProfileSlot();
                    }}
                  >
                    <Icon name="sliders" size={14} className="panel-menu-icon" />
                    <span className="panel-menu-copy">
                      <span className="panel-menu-label">Compare another profile</span>
                      <span className="panel-menu-desc">Same waypoints, different cycling profile</span>
                    </span>
                  </button>
                )}

                {canAddAnotherRoute && (
                  <button
                    id="btn-clone-route"
                    type="button"
                    role="menuitem"
                    className="panel-menu-item"
                    disabled={routing.waypoints.length < 1}
                    onClick={() => {
                      setOpenFooterMenu(null);
                      routing.addRoute('clone');
                    }}
                  >
                    <Icon name="copy" size={14} className="panel-menu-icon" />
                    <span className="panel-menu-copy">
                      <span className="panel-menu-label">Clone into new route</span>
                      <span className="panel-menu-desc">
                        {routing.waypoints.length < 1
                          ? 'Add waypoints first to branch off'
                          : 'Duplicate waypoints to branch off'}
                      </span>
                    </span>
                  </button>
                )}

                {canAddAnotherRoute && (
                  <button
                    id="btn-add-route"
                    type="button"
                    role="menuitem"
                    className="panel-menu-item"
                    onClick={() => {
                      setOpenFooterMenu(null);
                      routing.addRoute('empty');
                    }}
                  >
                    <Icon name="plus" size={14} className="panel-menu-icon" />
                    <span className="panel-menu-copy">
                      <span className="panel-menu-label">Add empty route</span>
                      <span className="panel-menu-desc">Start a separate route on this map</span>
                    </span>
                  </button>
                )}

                <div className="panel-menu-divider" role="separator" />

                <button
                  id="btn-open-profile-editor"
                  type="button"
                  role="menuitem"
                  className={`panel-menu-item ${isProfileEditorOpen ? 'is-active' : ''}`}
                  onClick={() => {
                    setOpenFooterMenu(null);
                    onToggleProfileEditor();
                  }}
                >
                  <Icon name="sliders" size={14} className="panel-menu-icon" />
                  <span className="panel-menu-copy">
                    <span className="panel-menu-label">
                      {isProfileEditorOpen ? 'Close profile editor' : 'Edit profile'}
                    </span>
                    <span className="panel-menu-desc">
                      {isProfileEditorOpen
                        ? 'Profile editor open · click to close'
                        : 'Tune road, surface, and hill scoring manually'}
                    </span>
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  id="btn-export-gpx"
                  type="button"
                  role="menuitem"
                  className="panel-menu-item"
                  disabled={!routing.currentRoute}
                  onClick={handleExportGpx}
                >
                  <Icon name="download" size={14} className="panel-menu-icon" />
                  <span className="panel-menu-copy">
                    <span className="panel-menu-label">Export GPX</span>
                    <span className="panel-menu-desc">Download .gpx track for your device</span>
                  </span>
                </button>

                {onSaveCurrentRoute && (
                  <button
                    id="btn-save-route"
                    type="button"
                    role="menuitem"
                    className="panel-menu-item"
                    disabled={!routing.currentRoute || routing.waypoints.length < 2}
                    onClick={handleOpenSaveForm}
                  >
                    <Icon name="save" size={14} className="panel-menu-icon" />
                    <span className="panel-menu-copy">
                      <span className="panel-menu-label">
                        {activeSavedRoute ? 'Update saved route' : 'Save to library'}
                      </span>
                      <span className="panel-menu-desc">Store locally in Saved routes</span>
                    </span>
                  </button>
                )}

                <button
                  id="btn-share"
                  type="button"
                  role="menuitem"
                  className="panel-menu-item"
                  disabled={!routing.slots.some((s) => s.waypoints.length >= 2)}
                  onClick={handleShare}
                >
                  <Icon name="share" size={14} className="panel-menu-icon" />
                  <span className="panel-menu-copy">
                    <span className="panel-menu-label">Copy share link</span>
                    <span className="panel-menu-desc">URL that opens this exact route</span>
                  </span>
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
};
