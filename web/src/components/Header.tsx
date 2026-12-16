import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PROFILE_INFO, type ProfileName } from '../types.ts';
import { Icon } from './common/Icon.tsx';

interface HeaderProps {
  profile: ProfileName;
  profileLabel?: string;
  compareCount?: number;
  isOfflineMode?: boolean;
  isBusy?: boolean;
  statusMessage?: string;
  isCollapsed: boolean;
  isRouteLibraryOpen?: boolean;
  isProfileEditorOpen?: boolean;
  forceMenuOpen?: boolean;
  libraryTab?: 'curated' | 'saved';
  savedRouteCount?: number;
  onToggleCollapse: () => void;
  onOpenPlanner?: () => void;
  onOpenLibrary: () => void;
  onOpenSavedLibrary?: () => void;
  onUploadGpx: () => void;
  onOpenSettings: () => void;
  onOpenWalkthrough: () => void;
  onOpenAbout: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  profile,
  profileLabel,
  compareCount = 0,
  isOfflineMode,
  isBusy = false,
  statusMessage,
  isCollapsed,
  isRouteLibraryOpen = false,
  isProfileEditorOpen = false,
  forceMenuOpen = false,
  libraryTab = 'curated',
  savedRouteCount = 0,
  onToggleCollapse,
  onOpenPlanner,
  onOpenLibrary,
  onOpenSavedLibrary,
  onUploadGpx,
  onOpenSettings,
  onOpenWalkthrough,
  onOpenAbout,
}) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuPopRef = useRef<HTMLDivElement | null>(null);

  const profileMeta = PROFILE_INFO[profile];
  const badgeLabel = `${profileLabel || profileMeta?.shortLabel || profile}${compareCount > 0 ? ` +${compareCount}` : ''}`;
  const shortBusyLabel =
    statusMessage && /locat/i.test(statusMessage)
      ? 'Locating…'
      : statusMessage && /download|fetch/i.test(statusMessage)
        ? 'Loading…'
        : statusMessage && /init|lookup|profile/i.test(statusMessage)
          ? 'Starting…'
          : 'Routing…';

  const effectiveMenuOpen = isMenuOpen || forceMenuOpen;

  const measureMenuPosition = () => {
    const btn = menuBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const isDesktopRail = isCollapsed && window.innerWidth > 860;
    if (isDesktopRail) {
      setMenuStyle({
        left: `${Math.round(rect.right + 8)}px`,
        bottom: `${Math.max(12, Math.round(window.innerHeight - rect.bottom))}px`,
      });
    } else {
      setMenuStyle({
        top: `${Math.round(rect.bottom + 6)}px`,
        right: `${Math.max(10, Math.round(window.innerWidth - rect.right))}px`,
      });
    }
  };

  useLayoutEffect(() => {
    if (!effectiveMenuOpen) return;
    measureMenuPosition();
    const raf = requestAnimationFrame(measureMenuPosition);
    return () => cancelAnimationFrame(raf);
  }, [effectiveMenuOpen, isCollapsed]);

  useEffect(() => {
    if (!isMenuOpen || forceMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuBtnRef.current?.contains(target) || menuPopRef.current?.contains(target)) {
        return;
      }
      setIsMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsMenuOpen(false);
      }
    };
    const handleResize = () => setIsMenuOpen(false);

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [isMenuOpen, forceMenuOpen]);

  const handleToggleMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (forceMenuOpen) return;
    if (isMenuOpen) {
      setIsMenuOpen(false);
      return;
    }
    measureMenuPosition();
    setIsMenuOpen(true);
  };

  const runMenuAction = (fn?: () => void) => {
    setIsMenuOpen(false);
    fn?.();
  };

  return (
    <div
      className="header"
      onClick={() => {
        if (isCollapsed) onToggleCollapse();
      }}
    >
      <div className="header-top">
        <div className="header-title-wrap">
          <h1
            title={isCollapsed ? "Gabi's Router: click to expand" : undefined}
            onClick={(e) => {
              if (isCollapsed) {
                e.stopPropagation();
                onToggleCollapse();
              }
            }}
          >
            <span className="header-logo" aria-hidden="true">
              <img src="/favicon.svg" alt="" className="header-logo-img" />
            </span>
            <span className="header-brand-text">Gabi&apos;s Router</span>
          </h1>
          {isCollapsed && (
            <span id="header-profile-badge" className="header-profile-badge">
              {badgeLabel}
            </span>
          )}
          {isOfflineMode && (
            <span className="header-offline-pill" title="Offline Mode Active">
              Offline
            </span>
          )}
          {isBusy && (
            <span
              className="header-busy-pill"
              role="status"
              aria-live="polite"
              title={statusMessage || 'Calculating route...'}
            >
              <span className="status-spinner status-spinner-sm" aria-hidden="true" />
              <span>{shortBusyLabel}</span>
            </span>
          )}
        </div>
        <div className="header-actions">
          <button
            ref={menuBtnRef}
            id="btn-menu"
            type="button"
            className={`collapse-btn header-menu-btn ${effectiveMenuOpen ? 'active' : ''}`}
            title="Menu: planner, library, saved routes, GPX, settings, walkthrough"
            aria-label="Open menu"
            aria-haspopup="menu"
            aria-expanded={effectiveMenuOpen}
            onClick={handleToggleMenu}
          >
            <Icon name="menu" size={15} />
            <span className="header-menu-label">Menu</span>
          </button>
          <button
            id="btn-toggle-collapse"
            type="button"
            className="collapse-btn"
            title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={isCollapsed ? 'Expand panel' : 'Collapse panel'}
            aria-expanded={!isCollapsed}
            onClick={(e) => {
              e.stopPropagation();
              setIsMenuOpen(false);
              onToggleCollapse();
            }}
          >
            <Icon
              className="sidebar-collapse-icon"
              name={isCollapsed ? 'panel-left-open' : 'panel-left-close'}
              size={16}
            />
            <Icon
              id="collapse-icon"
              className="mobile-collapse-icon"
              name="chevron-up"
              size={16}
            />
          </button>
        </div>
      </div>

      {effectiveMenuOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuPopRef}
            id="app-menu"
            className="panel-popover-menu app-menu-popover"
            role="menu"
            aria-label="App menu"
            style={menuStyle}
            onClick={(e) => e.stopPropagation()}
          >
            {onOpenPlanner && (
              <button
                id="btn-menu-planner"
                type="button"
                role="menuitem"
                className={`panel-menu-item ${!isRouteLibraryOpen && !isProfileEditorOpen ? 'is-active' : ''}`}
                onClick={() => runMenuAction(onOpenPlanner)}
              >
                <Icon name="bike" size={14} className="panel-menu-icon" />
                <span className="panel-menu-copy">
                  <span className="panel-menu-label">Route planner</span>
                  <span className="panel-menu-desc">Plan and edit routes on the map</span>
                </span>
              </button>
            )}
            <button
              id="btn-menu-library"
              type="button"
              role="menuitem"
              className={`panel-menu-item ${isRouteLibraryOpen && libraryTab === 'curated' ? 'is-active' : ''}`}
              onClick={() => runMenuAction(onOpenLibrary)}
            >
              <Icon name="book" size={14} className="panel-menu-icon" />
              <span className="panel-menu-copy">
                <span className="panel-menu-label">Route library</span>
                <span className="panel-menu-desc">Curated UK and Ireland rides</span>
              </span>
            </button>
            {onOpenSavedLibrary && (
              <button
                id="btn-menu-saved"
                type="button"
                role="menuitem"
                className={`panel-menu-item ${isRouteLibraryOpen && libraryTab === 'saved' ? 'is-active' : ''}`}
                onClick={() => runMenuAction(onOpenSavedLibrary)}
              >
                <Icon name="save" size={14} className="panel-menu-icon" />
                <span className="panel-menu-copy">
                  <span className="panel-menu-label">
                    Saved routes
                    {savedRouteCount > 0 && (
                      <span className="panel-menu-badge">{savedRouteCount}</span>
                    )}
                  </span>
                  <span className="panel-menu-desc">Routes stored on this device</span>
                </span>
              </button>
            )}
            <button
              id="btn-menu-upload-gpx"
              type="button"
              role="menuitem"
              className="panel-menu-item"
              onClick={() => runMenuAction(onUploadGpx)}
            >
              <Icon name="upload" size={14} className="panel-menu-icon" />
              <span className="panel-menu-copy">
                <span className="panel-menu-label">Upload GPX</span>
                <span className="panel-menu-desc">Import a track as an editable route</span>
              </span>
            </button>

            <div className="panel-menu-divider" role="separator" />

            <button
              id="btn-settings"
              type="button"
              role="menuitem"
              className="panel-menu-item panel-menu-item-compact"
              onClick={() => runMenuAction(onOpenSettings)}
            >
              <Icon name="settings" size={14} className="panel-menu-icon" />
              <span className="panel-menu-label">Settings &amp; offline data</span>
            </button>
            <button
              id="btn-help"
              type="button"
              role="menuitem"
              className="panel-menu-item panel-menu-item-compact"
              onClick={() => runMenuAction(onOpenWalkthrough)}
            >
              <Icon name="help" size={14} className="panel-menu-icon" />
              <span className="panel-menu-label">Feature walkthrough</span>
            </button>
            <button
              id="btn-about"
              type="button"
              role="menuitem"
              className="panel-menu-item panel-menu-item-compact"
              onClick={() => runMenuAction(onOpenAbout)}
            >
              <Icon name="info" size={14} className="panel-menu-icon" />
              <span className="panel-menu-label">About Gabi&apos;s Router</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
};
