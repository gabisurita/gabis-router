import React from 'react';
import type { WalkthroughStepId } from '../utils/walkthrough.ts';

interface WalkthroughDemoProps {
  stepId: WalkthroughStepId;
}

const RoutingDemo: React.FC = () => (
  <svg
    className="wt-demo-svg wt-demo-routing"
    viewBox="0 0 340 154"
    fill="none"
    role="img"
    aria-label="Animated preview of plotting a route and bending it around an avoid area"
  >
    {/* Subtle map grid & land patches */}
    <rect x="0" y="0" width="340" height="154" className="wt-map-bg" />
    <path d="M210 0 L340 0 L340 58 C300 62 252 44 210 0 Z" className="wt-map-park" />
    <path d="M0 112 C48 118 82 132 104 154 L0 154 Z" className="wt-map-park" />
    <path d="M242 154 C264 120 296 104 340 96 L340 154 Z" className="wt-map-water" />

    {/* Background road lines */}
    <g className="wt-map-roads">
      <path d="M0 44 L340 28" />
      <path d="M0 96 L340 82" />
      <path d="M108 0 L126 154" />
      <path d="M224 0 L204 154" />
      <path d="M54 108 C110 100 144 78 174 75 C210 72 246 54 286 46" />
      <path d="M54 108 C100 92 126 38 176 36 C224 34 246 48 286 46" />
    </g>

    {/* Initial direct route that yields when avoid area appears */}
    <path
      d="M54 108 C110 100 144 78 174 75 C210 72 246 54 286 46"
      className="wt-r-route-initial"
      pathLength={100}
    />

    {/* Avoid area circle */}
    <g className="wt-r-avoid">
      <circle cx="174" cy="75" r="22" className="wt-r-avoid-fill" />
      <circle cx="174" cy="75" r="22" className="wt-r-avoid-ring" />
      <line x1="167" y1="68" x2="181" y2="82" className="wt-r-avoid-x" />
      <line x1="181" y1="68" x2="167" y2="82" className="wt-r-avoid-x" />
      <rect x="148" y="102" width="52" height="17" rx="8.5" className="wt-chip-danger-bg" />
      <text x="174" y="113.5" textAnchor="middle" className="wt-chip-danger-text">
        Avoid
      </text>
    </g>

    {/* Rerouted curve bypassing avoid circle */}
    <path
      d="M54 108 C100 92 126 38 176 36 C224 34 246 48 286 46"
      className="wt-r-route-detour-casing"
      pathLength={100}
    />
    <path
      d="M54 108 C100 92 126 38 176 36 C224 34 246 48 286 46"
      className="wt-r-route-detour"
      pathLength={100}
    />

    {/* Via drag handle */}
    <circle cx="176" cy="36" r="5" className="wt-r-via-dot" />

    {/* Pin A */}
    <g className="wt-r-pin-a">
      <circle cx="54" cy="108" r="14" className="wt-r-pulse-a" />
      <circle cx="54" cy="108" r="9.5" fill="#16a34a" stroke="#ffffff" strokeWidth="2.2" />
      <text x="54" y="111.5" textAnchor="middle" className="wt-pin-label">
        A
      </text>
    </g>

    {/* Pin B */}
    <g className="wt-r-pin-b">
      <circle cx="286" cy="46" r="14" className="wt-r-pulse-b" />
      <circle cx="286" cy="46" r="9.5" fill="#dc2626" stroke="#ffffff" strokeWidth="2.2" />
      <text x="286" y="49.5" textAnchor="middle" className="wt-pin-label">
        B
      </text>
    </g>
  </svg>
);

const ProfileEditorDemo: React.FC = () => (
  <svg
    className="wt-demo-svg wt-demo-editor"
    viewBox="0 0 340 154"
    fill="none"
    role="img"
    aria-label="Animated preview of profile editor sliders updating a route live"
  >
    <rect x="0" y="0" width="340" height="154" className="wt-stage-bg" />

    {/* Left sliders panel */}
    <rect x="12" y="12" width="152" height="130" rx="8" className="wt-subcard" />
    <text x="24" y="30" className="wt-mini-heading">
      Profile sliders
    </text>

    {/* Slider 1: Avoid traffic */}
    <text x="24" y="49" className="wt-slider-label">
      Traffic penalty
    </text>
    <line x1="24" y1="57" x2="152" y2="57" className="wt-slider-track-line" />
    <line x1="24" y1="57" x2="152" y2="57" pathLength={100} className="wt-slider-fill-line wt-e-fill-1" />
    <circle cx="24" cy="57" r="5.5" className="wt-slider-thumb wt-e-thumb-1" />

    {/* Slider 2: Gravel surface */}
    <text x="24" y="83" className="wt-slider-label">
      Gravel comfort
    </text>
    <line x1="24" y1="91" x2="152" y2="91" className="wt-slider-track-line" />
    <line x1="24" y1="91" x2="152" y2="91" pathLength={100} className="wt-slider-fill-line wt-e-fill-2" />
    <circle cx="24" cy="91" r="5.5" className="wt-slider-thumb wt-e-thumb-2" />

    {/* Slider 3: Climb cost */}
    <text x="24" y="117" className="wt-slider-label">
      Hill avoidance
    </text>
    <line x1="24" y1="125" x2="152" y2="125" className="wt-slider-track-line" />
    <line x1="24" y1="125" x2="152" y2="125" pathLength={100} className="wt-slider-fill-line wt-e-fill-3" />
    <circle cx="24" cy="125" r="5.5" className="wt-slider-thumb wt-e-thumb-3" />

    {/* Right live map preview */}
    <defs>
      <clipPath id="wt-editor-map-clip">
        <rect x="174" y="12" width="154" height="130" rx="8" />
      </clipPath>
    </defs>
    <rect x="174" y="12" width="154" height="130" rx="8" className="wt-map-bg wt-subcard-border" />
    <g clipPath="url(#wt-editor-map-clip)">
      <path d="M174 12 L328 12 L328 66 C284 72 224 58 174 74 Z" className="wt-map-park" />
      {/* Busy road */}
      <line x1="174" y1="98" x2="328" y2="98" className="wt-e-busy-road" />
      <text x="251" y="114" textAnchor="middle" className="wt-map-micro-label">
        Busy main road
      </text>
      {/* Quiet lane */}
      <path d="M196 98 C214 54 286 42 308 98" className="wt-e-quiet-road" />
      <text x="252" y="42" textAnchor="middle" className="wt-map-micro-label">
        Quiet lane
      </text>

      {/* Active route switching from main road to quiet lane */}
      <line x1="196" y1="98" x2="308" y2="98" className="wt-e-route-fast" />
      <path d="M196 98 C214 54 286 42 308 98" pathLength={100} className="wt-e-route-quiet" />

      <circle cx="196" cy="98" r="6" fill="#16a34a" stroke="#ffffff" strokeWidth="1.8" />
      <circle cx="308" cy="98" r="6" fill="#dc2626" stroke="#ffffff" strokeWidth="1.8" />

      {/* Live pill */}
      <rect x="250" y="120" width="70" height="16" rx="8" className="wt-chip-accent-bg" />
      <text x="285" y="131" textAnchor="middle" className="wt-chip-accent-text">
        Live update
      </text>
    </g>
    <rect x="174" y="12" width="154" height="130" rx="8" className="wt-frame-stroke" />
  </svg>
);

const RouteInspectorDemo: React.FC = () => (
  <svg
    className="wt-demo-svg wt-demo-inspector"
    viewBox="0 0 340 154"
    fill="none"
    role="img"
    aria-label="Animated preview of elevation chart scrubbing and surface, traffic, and noise breakdown bars"
  >
    <rect x="0" y="0" width="340" height="154" className="wt-stage-bg" />

    {/* Elevation chart box */}
    <rect x="14" y="10" width="312" height="64" rx="8" className="wt-subcard" />
    <g className="wt-chart-grid">
      <line x1="24" y1="26" x2="316" y2="26" />
      <line x1="24" y1="44" x2="316" y2="44" />
      <line x1="24" y1="62" x2="316" y2="62" />
    </g>

    {/* Elevation area + stroke */}
    <path
      d="M24 65 L56 61 L94 55 L132 58 L172 44 L214 33 L252 43 L286 54 L316 58 L316 69 L24 69 Z"
      className="wt-ele-area"
    />
    <path
      d="M24 65 L56 61 L94 55 L132 58 L172 44 L214 33 L252 43 L286 54 L316 58"
      className="wt-ele-line"
    />

    {/* Warning pill at crest */}
    <g className="wt-i-warn">
      <rect x="185" y="13" width="58" height="14" rx="7" className="wt-chip-warn-bg" />
      <text x="214" y="23" textAnchor="middle" className="wt-chip-warn-text">
        Steep 11%
      </text>
    </g>

    {/* Animated scrub line + marker */}
    <g className="wt-i-scrub">
      <line x1="0" y1="15" x2="0" y2="70" className="wt-scrub-line" />
      <circle cx="0" cy="0" r="4.5" className="wt-scrub-dot" />
    </g>

    {/* Breakdown bars */}
    <g>
      <text x="16" y="95.5" className="wt-bar-label">
        Surface
      </text>
      <g transform="translate(72, 85)">
        <rect x="0" y="0" width="112" height="14" rx="3" fill="#3b82f6" className="wt-i-seg wt-i-seg-1" />
        <rect x="114" y="0" width="62" height="14" rx="3" fill="#f59e0b" className="wt-i-seg wt-i-seg-2" />
        <rect x="178" y="0" width="76" height="14" rx="3" fill="#10b981" className="wt-i-seg wt-i-seg-3" />
      </g>

      <text x="16" y="116.5" className="wt-bar-label">
        Traffic
      </text>
      <g transform="translate(72, 106)">
        <rect x="0" y="0" width="84" height="14" rx="3" fill="#22c55e" className="wt-i-seg wt-i-seg-1" />
        <rect x="86" y="0" width="96" height="14" rx="3" fill="#38bdf8" className="wt-i-seg wt-i-seg-2" />
        <rect x="184" y="0" width="70" height="14" rx="3" fill="#f97316" className="wt-i-seg wt-i-seg-3" />
      </g>

      <text x="16" y="137.5" className="wt-bar-label">
        Noise
      </text>
      <g transform="translate(72, 127)">
        <rect x="0" y="0" width="122" height="14" rx="3" fill="#10b981" className="wt-i-seg wt-i-seg-1" />
        <rect x="124" y="0" width="74" height="14" rx="3" fill="#eab308" className="wt-i-seg wt-i-seg-2" />
        <rect x="200" y="0" width="54" height="14" rx="3" fill="#ef4444" className="wt-i-seg wt-i-seg-3" />
      </g>
    </g>
  </svg>
);

const VariantsDemo: React.FC = () => (
  <svg
    className="wt-demo-svg wt-demo-variants"
    viewBox="0 0 340 154"
    fill="none"
    role="img"
    aria-label="Animated preview of route variants fanning out into alternative detours"
  >
    <rect x="0" y="0" width="340" height="154" className="wt-map-bg" />
    <path d="M124 0 L238 0 L226 42 C180 48 152 38 124 0 Z" className="wt-map-park" />

    <g className="wt-map-roads">
      <path d="M0 80 L340 76" />
      <path d="M104 0 L108 154" />
      <path d="M236 0 L232 154" />
    </g>

    {/* Faint perturbation probe threads */}
    <g className="wt-v-probes">
      <path d="M104 80 C138 56 200 54 236 76" pathLength={100} />
      <path d="M104 80 C142 96 198 98 236 76" pathLength={100} />
      <path d="M104 80 C128 32 208 32 236 76" pathLength={100} />
    </g>

    {/* Upper alternative branch (Orange) */}
    <path
      d="M104 80 C134 38 206 36 236 76"
      className="wt-v-branch wt-v-branch-1"
      stroke="#ea580c"
      pathLength={100}
    />
    {/* Lower alternative branch (Cyan) */}
    <path
      d="M104 80 C138 118 204 116 236 76"
      className="wt-v-branch wt-v-branch-2"
      stroke="#0891b2"
      pathLength={100}
    />

    {/* Base route spine */}
    <path d="M38 84 L104 80" className="wt-v-spine" />
    <path d="M104 80 Q170 78 236 76" className="wt-v-mid" />
    <path d="M236 76 L302 72" className="wt-v-spine" />

    {/* Divergence nodes */}
    <circle cx="104" cy="80" r="4" className="wt-v-node" />
    <circle cx="236" cy="76" r="4" className="wt-v-node" />

    {/* Endpoints */}
    <circle cx="38" cy="84" r="8" fill="#16a34a" stroke="#ffffff" strokeWidth="2" />
    <text x="38" y="87.2" textAnchor="middle" className="wt-pin-label wt-pin-label-sm">
      A
    </text>
    <circle cx="302" cy="72" r="8" fill="#dc2626" stroke="#ffffff" strokeWidth="2" />
    <text x="302" y="75.2" textAnchor="middle" className="wt-pin-label wt-pin-label-sm">
      B
    </text>

    {/* Branch tags */}
    <g className="wt-v-tag wt-v-tag-1">
      <rect x="122" y="16" width="96" height="18" rx="9" className="wt-pill-card" />
      <circle cx="133" cy="25" r="3.5" fill="#ea580c" />
      <text x="142" y="28.5" className="wt-mono-pill-text">
        +0.6 km quiet
      </text>
    </g>

    <g className="wt-v-tag wt-v-tag-2">
      <rect x="124" y="121" width="94" height="18" rx="9" className="wt-pill-card" />
      <circle cx="135" cy="130" r="3.5" fill="#0891b2" />
      <text x="144" y="133.5" className="wt-mono-pill-text">
        -24 m climb
      </text>
    </g>

    {/* Top-left scenarios pill */}
    <rect x="12" y="12" width="92" height="18" rx="9" className="wt-chip-accent-bg" />
    <text x="58" y="24" textAnchor="middle" className="wt-chip-accent-text">
      40 scenarios
    </text>
  </svg>
);

const SaveExportDemo: React.FC = () => (
  <svg
    className="wt-demo-svg wt-demo-library"
    viewBox="0 0 340 154"
    fill="none"
    role="img"
    aria-label="Animated preview of exporting GPX, saving locally, and copying a share link"
  >
    <rect x="0" y="0" width="340" height="154" className="wt-stage-bg" />

    {/* Left route preview card */}
    <defs>
      <clipPath id="wt-save-map-clip">
        <rect x="12" y="14" width="144" height="94" rx="8" />
      </clipPath>
    </defs>
    <rect x="12" y="14" width="144" height="94" rx="8" className="wt-map-bg" />
    <g clipPath="url(#wt-save-map-clip)">
      <path d="M12 14 L104 14 C90 42 54 48 12 58 Z" className="wt-map-park" />
      <path d="M28 96 C66 80 110 98 156 76 L156 108 L12 108 Z" className="wt-map-water" />
      <path
        d="M30 82 C54 64 78 44 104 48 C120 50 132 36 142 32"
        stroke="var(--accent)"
        strokeWidth="3.5"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="30" cy="82" r="5.5" fill="#1f5e3b" stroke="#faf7f0" strokeWidth="1.8" />
      <circle cx="142" cy="32" r="5.5" fill="#c84b24" stroke="#faf7f0" strokeWidth="1.8" />
    </g>
    <rect x="12" y="14" width="144" height="94" rx="8" className="wt-frame-stroke" />

    <rect x="12" y="114" width="144" height="26" rx="7" className="wt-subcard" />
    <text x="22" y="130.5" className="wt-card-title">
      Tooting → Richmond
    </text>

    {/* Right Save & export menu items */}
    <g className="wt-l-card wt-l-card-1">
      <rect x="166" y="14" width="162" height="38" rx="7" className="wt-subcard" />
      <circle cx="180" cy="33" r="4" fill="var(--accent)" />
      <text x="191" y="30" className="wt-card-title">
        Export GPX
      </text>
      <text x="191" y="43" className="wt-card-meta">
        Track file for bike GPS
      </text>
    </g>

    <g className="wt-l-card wt-l-card-2">
      <rect x="166" y="58" width="162" height="38" rx="7" className="wt-subcard" />
      <circle cx="180" cy="77" r="4" fill="#059669" />
      <text x="191" y="74" className="wt-card-title">
        Save to library
      </text>
      <text x="191" y="87" className="wt-card-meta">
        Stored locally on device
      </text>
    </g>

    <g className="wt-l-card wt-l-card-3">
      <rect x="166" y="102" width="162" height="38" rx="7" className="wt-subcard" />
      <circle cx="180" cy="121" r="4" fill="#db2777" />
      <text x="191" y="118" className="wt-card-title">
        Copy share link
      </text>
      <text x="191" y="131" className="wt-card-meta">
        Opens this exact route
      </text>
    </g>
  </svg>
);

const LibraryDemo: React.FC = () => (
  <svg
    className="wt-demo-svg wt-demo-library"
    viewBox="0 0 340 154"
    fill="none"
    role="img"
    aria-label="Animated preview of filtering routes in the library and previewing tracks on the map"
  >
    <rect x="0" y="0" width="340" height="154" className="wt-stage-bg" />

    {/* Left route cards */}
    <g className="wt-l-card wt-l-card-1">
      <rect x="12" y="14" width="136" height="36" rx="7" className="wt-subcard" />
      <circle cx="25" cy="28" r="4" fill="var(--accent)" />
      <text x="35" y="31" className="wt-card-title">
        Surrey Loop
      </text>
      <text x="35" y="43" className="wt-card-meta">
        64 km · Road
      </text>
    </g>

    <g className="wt-l-card wt-l-card-2">
      <rect x="12" y="58" width="136" height="36" rx="7" className="wt-subcard" />
      <circle cx="25" cy="72" r="4" fill="#d97706" />
      <text x="35" y="75" className="wt-card-title">
        Chilterns
      </text>
      <text x="35" y="87" className="wt-card-meta">
        48 km · Gravel
      </text>
    </g>

    <g className="wt-l-card wt-l-card-3">
      <rect x="12" y="102" width="136" height="36" rx="7" className="wt-subcard" />
      <circle cx="25" cy="116" r="4" fill="#059669" />
      <text x="35" y="119" className="wt-card-title">
        Thames Path
      </text>
      <text x="35" y="131" className="wt-card-meta">
        32 km · Traffic-free
      </text>
    </g>

    {/* Right map preview */}
    <defs>
      <clipPath id="wt-lib-map-clip">
        <rect x="158" y="14" width="170" height="94" rx="8" />
      </clipPath>
    </defs>
    <rect x="158" y="14" width="170" height="94" rx="8" className="wt-map-bg" />
    <g clipPath="url(#wt-lib-map-clip)">
      <path d="M158 14 L256 14 C242 42 204 46 158 58 Z" className="wt-map-park" />
      <path d="M168 92 C206 76 264 98 328 74 L328 108 L158 108 Z" className="wt-map-water" />

      {/* Track 1: Loop */}
      <path
        d="M196 36 C214 22 246 28 244 48 C242 66 208 68 192 56 C182 48 186 42 196 36 Z"
        stroke="var(--accent)"
        className="wt-l-track wt-l-track-1"
      />
      {/* Track 2: Hills (Amber) */}
      <path
        d="M242 28 C264 36 274 62 308 42"
        stroke="#d97706"
        className="wt-l-track wt-l-track-2"
      />
      {/* Track 3: River path (Emerald) */}
      <path
        d="M170 86 C206 74 260 92 316 70"
        stroke="#059669"
        className="wt-l-track wt-l-track-3"
      />
    </g>
    <rect x="158" y="14" width="170" height="94" rx="8" className="wt-frame-stroke" />

    {/* Bottom multi-select filter chips */}
    <rect x="158" y="116" width="46" height="22" rx="6" className="wt-pill-accent" />
    <text x="181" y="130" textAnchor="middle" className="wt-pill-accent-text">
      Road
    </text>

    <rect x="209" y="116" width="70" height="22" rx="6" className="wt-pill-accent" />
    <text x="244" y="130" textAnchor="middle" className="wt-pill-accent-text">
      Gravel
    </text>

    <rect x="284" y="116" width="44" height="22" rx="6" className="wt-pill-card" />
    <text x="306" y="130" textAnchor="middle" className="wt-pill-text">
      Loop
    </text>
  </svg>
);

const MapOfflineDemo: React.FC = () => (
  <div
    className="wt-demo-map3d-wrap"
    role="img"
    aria-label="Animated preview of 3D terrain toggle and offline UK routing readiness"
  >
    <div className="wt-map3d-stage">
      <div className="wt-map3d-plane">
        <svg viewBox="0 0 184 114" fill="none" className="wt-map3d-svg">
          <rect x="0" y="0" width="184" height="114" rx="8" className="wt-map-bg" />
          <path d="M0 0 L92 0 C74 34 46 44 0 54 Z" className="wt-map-park" />
          <path d="M114 114 C132 76 154 68 184 62 L184 114 Z" className="wt-map-park" />
          {/* Contours */}
          <g className="wt-m-contours">
            <ellipse cx="106" cy="54" rx="54" ry="30" />
            <ellipse cx="106" cy="54" rx="36" ry="19" />
            <ellipse cx="106" cy="54" rx="18" ry="9.5" />
          </g>
          {/* NCN & RCN cycle routes */}
          <path d="M10 88 C58 76 106 38 174 28" className="wt-m-ncn" />
          <path d="M22 22 C66 44 102 82 162 96" className="wt-m-rcn" />
          {/* Active route */}
          <path d="M18 82 C68 72 96 42 164 36" className="wt-m-route" />
          <rect x="0.5" y="0.5" width="183" height="113" rx="7.5" className="wt-frame-stroke" />
        </svg>
        <div className="wt-map3d-peak" aria-hidden="true" />
      </div>
    </div>

    <div className="wt-map3d-sidebar">
      <div className="wt-map3d-toggle-row">
        <span className="wt-mini-toggle wt-m-chip-2d">Dense</span>
        <span className="wt-mini-toggle wt-m-chip-3d">3D</span>
      </div>
      <div className="wt-offline-badge-card">
        <span className="wt-offline-check-dot" aria-hidden="true">
          ✓
        </span>
        <div className="wt-offline-badge-copy">
          <strong>Offline ready</strong>
          <span>UK data · Local</span>
        </div>
      </div>
    </div>
  </div>
);

export const WalkthroughDemo: React.FC<WalkthroughDemoProps> = ({ stepId }) => {
  switch (stepId) {
    case 'routing':
      return <RoutingDemo />;
    case 'route-inspector':
      return <RouteInspectorDemo />;
    case 'compare-tune':
      return <VariantsDemo />;
    case 'profile-editor':
      return <ProfileEditorDemo />;
    case 'save-export':
      return <SaveExportDemo />;
    case 'menu-library':
      return <LibraryDemo />;
    case 'map-offline':
      return <MapOfflineDemo />;
    default:
      return null;
  }
};
