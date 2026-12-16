// Map control button to switch NCN/RCN/LCN/MTB cycle network display (Thin, Wide, or Off).

import type maplibregl from 'maplibre-gl';
import { getBasemap, onBasemapChange, type Basemap } from './basemap.ts';
import {
  applyCycleRouteDisplayMode,
  type CycleRouteDisplayMode,
} from './utils/map-styles.ts';

const STORAGE_KEY = 'rsrouter_cycle_route_mode';
const LEGACY_STORAGE_KEY = 'rsrouter_show_cycle_routes';

const OPTIONS: ReadonlyArray<{ id: CycleRouteDisplayMode; label: string; desc: string }> = [
  { id: 'thin', label: 'Thin', desc: 'Slimmer cycle route strokes' },
  { id: 'wide', label: 'Wide', desc: 'Bold cycle route halos' },
  { id: 'off', label: 'Off', desc: 'Hide cycle route overlays' },
];

function loadInitialMode(): CycleRouteDisplayMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'thin' || raw === 'wide' || raw === 'off') return raw;
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy === '0' || legacy === 'false') return 'off';
  } catch {
    // ignore storage errors
  }
  return 'thin';
}

export class CycleRoutesControl implements maplibregl.IControl {
  private map?: maplibregl.Map;
  private container?: HTMLElement;
  private button?: HTMLButtonElement;
  private menu?: HTMLElement;
  private unsubBasemap?: () => void;
  private mode: CycleRouteDisplayMode = loadInitialMode();
  private isOpen = false;

  getMode(): CycleRouteDisplayMode {
    return this.mode;
  }

  onAdd(map: maplibregl.Map): HTMLElement {
    this.map = map;
    this.container = document.createElement('div');
    this.container.className = 'maplibregl-ctrl maplibregl-ctrl-group cycle-routes-ctrl';

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'maplibregl-ctrl-cycle-routes';
    this.button.setAttribute('aria-haspopup', 'true');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.innerHTML =
      '<svg class="cycle-routes-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/></svg>';

    this.menu = document.createElement('div');
    this.menu.className = 'tile-picker-menu cycle-routes-menu';
    this.menu.hidden = true;
    this.menu.setAttribute('role', 'menu');
    this.renderMenu();

    this.button.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMenu();
    });

    document.addEventListener('click', this.onDocClick);
    document.addEventListener('keydown', this.onKeyDown);

    this.unsubBasemap = onBasemapChange(() => {
      this.syncBasemap(getBasemap());
    });

    this.updateButtonState();
    this.container.appendChild(this.button);
    this.container.appendChild(this.menu);
    this.syncBasemap(getBasemap());
    return this.container;
  }

  onRemove(): void {
    document.removeEventListener('click', this.onDocClick);
    document.removeEventListener('keydown', this.onKeyDown);
    this.unsubBasemap?.();
    this.unsubBasemap = undefined;
    this.button = undefined;
    this.menu = undefined;
    this.container?.remove();
    this.map = undefined;
  }

  private onDocClick = (e: MouseEvent) => {
    if (!this.isOpen) return;
    if (this.container && !this.container.contains(e.target as Node)) {
      this.closeMenu();
    }
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.isOpen) {
      this.closeMenu();
    }
  };

  toggleMenu() {
    if (this.isOpen) this.closeMenu();
    else this.openMenu();
  }

  openMenu() {
    if (!this.menu || !this.button) return;
    this.isOpen = true;
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.button.classList.add('menu-open');
  }

  closeMenu() {
    if (!this.menu || !this.button) return;
    this.isOpen = false;
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    this.button.classList.remove('menu-open');
  }

  setMode(next: CycleRouteDisplayMode) {
    this.mode = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    this.updateButtonState();
    this.updateMenuSelection();
    if (this.map) {
      applyCycleRouteDisplayMode(this.map, this.mode);
    }
  }

  syncWithStyle(map: maplibregl.Map) {
    this.map = map;
    applyCycleRouteDisplayMode(map, this.mode);
  }

  syncBasemap(basemap: Basemap) {
    if (!this.container) return;
    const isVector = basemap === 'standard' || basemap === 'dense';
    if (!isVector) {
      this.closeMenu();
      this.container.style.display = 'none';
      return;
    }
    this.container.style.display = '';
  }

  private renderMenu() {
    if (!this.menu) return;
    this.menu.innerHTML = `
      <div class="tile-picker-header">Cycle Routes</div>
      ${OPTIONS.map((opt) => {
        const isActive = this.mode === opt.id;
        return `
          <button
            type="button"
            class="tile-picker-opt ${isActive ? 'active' : ''}"
            data-cycle-mode="${opt.id}"
            role="menuitemradio"
            aria-checked="${isActive}"
          >
            <div class="tile-opt-info">
              <span class="tile-opt-label">${opt.label}</span>
              <span class="tile-opt-desc">${opt.desc}</span>
            </div>
            <svg class="tile-opt-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="${isActive ? '' : 'display:none;'}">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </button>
        `;
      }).join('')}
    `;

    this.menu.querySelectorAll<HTMLButtonElement>('.tile-picker-opt').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const mode = btn.dataset.cycleMode as CycleRouteDisplayMode | undefined;
        if (mode) {
          this.setMode(mode);
          this.closeMenu();
        }
      });
    });
  }

  private updateMenuSelection() {
    if (!this.menu) return;
    this.menu.querySelectorAll<HTMLButtonElement>('.tile-picker-opt').forEach((btn) => {
      const isActive = btn.dataset.cycleMode === this.mode;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', String(isActive));
      const check = btn.querySelector<SVGElement>('.tile-opt-check');
      if (check) check.style.display = isActive ? '' : 'none';
    });
  }

  private updateButtonState() {
    if (!this.button) return;
    const modeLabel = this.mode === 'wide' ? 'Wide' : this.mode === 'off' ? 'Off' : 'Thin';
    const label = `Cycle routes: ${modeLabel}`;
    this.button.classList.toggle('active', this.mode !== 'off');
    this.button.title = label;
    this.button.setAttribute('aria-label', label);
  }
}

export const cycleRoutesControl = new CycleRoutesControl();
