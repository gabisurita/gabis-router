import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  clampSpotlightRect,
  computeWalkthroughCardLayout,
  INTRO_DATA_MODES,
  WALKTHROUGH_DESKTOP_CARD_WIDTH,
  WALKTHROUGH_STEPS,
  type IntroDataMode,
  type RectBox,
  type WalkthroughStep,
} from '../utils/walkthrough.ts';
import { Icon } from './common/Icon.tsx';
import { WalkthroughDemo } from './WalkthroughDemos.tsx';

interface WalkthroughTourProps {
  isOpen: boolean;
  onClose: () => void;
  onPrepareStep?: (step: WalkthroughStep) => void;
  selectedMode?: IntroDataMode;
  onSelectMode?: (mode: IntroDataMode) => void;
  onConfirmIntroMode?: (mode: IntroDataMode) => void;
  offlineBundleReady?: boolean;
  offlineDownloadActive?: boolean;
  hasRoute?: boolean;
  isRouting?: boolean;
  routingStatus?: string;
  layoutTrigger?: string;
}

function readViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  const root = document.getElementById('root');
  return {
    width: root?.clientWidth || window.innerWidth,
    height: root?.clientHeight || window.innerHeight,
  };
}

function findVisibleTargetRect(
  selector: string | undefined,
  viewport: { width: number; height: number },
  padding: number,
  scrollIntoView: boolean,
): RectBox | null {
  if (!selector || typeof document === 'undefined') return null;
  const elements = Array.from(document.querySelectorAll<HTMLElement>(selector));
  if (elements.length === 0) return null;

  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  let visibleCount = 0;

  for (const el of elements) {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      continue;
    }

    if (scrollIntoView && visibleCount === 0) {
      try {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch {
        // Ignore scroll errors on detached nodes
      }
    }

    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= viewport.width ||
      rect.top >= viewport.height
    ) {
      continue;
    }

    minLeft = Math.min(minLeft, rect.left);
    minTop = Math.min(minTop, rect.top);
    maxRight = Math.max(maxRight, rect.right);
    maxBottom = Math.max(maxBottom, rect.bottom);
    visibleCount += 1;
  }

  if (visibleCount === 0) return null;

  return clampSpotlightRect(
    {
      left: minLeft,
      top: minTop,
      width: maxRight - minLeft,
      height: maxBottom - minTop,
    },
    viewport,
    padding,
  );
}

function measureSidebarWidth(): number {
  if (typeof document === 'undefined') return 0;
  const el = document.getElementById('controls');
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 ? rect.width : 0;
}

export const WalkthroughTour: React.FC<WalkthroughTourProps> = ({
  isOpen,
  onClose,
  onPrepareStep,
  selectedMode = 'offline-on-demand',
  onSelectMode,
  onConfirmIntroMode,
  offlineBundleReady = false,
  offlineDownloadActive = false,
  hasRoute = false,
  isRouting = false,
  routingStatus,
  layoutTrigger = '',
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState<'next' | 'prev'>('next');
  const [viewport, setViewport] = useState(readViewport);
  const [spotlightRect, setSpotlightRect] = useState<RectBox | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(0);
  const [cardSize, setCardSize] = useState({ width: WALKTHROUGH_DESKTOP_CARD_WIDTH, height: 430 });
  const [transitionsEnabled, setTransitionsEnabled] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextBtnRef = useRef<HTMLButtonElement | null>(null);
  const onPrepareStepRef = useRef(onPrepareStep);
  onPrepareStepRef.current = onPrepareStep;

  const totalSteps = WALKTHROUGH_STEPS.length;
  const step = WALKTHROUGH_STEPS[stepIndex] ?? WALKTHROUGH_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;

  // Reset to step 0 when opened
  useEffect(() => {
    if (!isOpen) {
      setTransitionsEnabled(false);
      return;
    }
    setStepIndex(0);
    setDirection('next');
  }, [isOpen]);

  const measureCurrentStep = useCallback(
    (scrollIntoView: boolean) => {
      const vp = readViewport();
      setViewport(vp);
      setSidebarWidth(measureSidebarWidth());
      const card = cardRef.current;
      if (card) {
        const cr = card.getBoundingClientRect();
        if (cr.width > 0 && cr.height > 0) {
          setCardSize((prev) =>
            Math.abs(prev.width - cr.width) < 1 && Math.abs(prev.height - cr.height) < 1
              ? prev
              : { width: cr.width, height: cr.height },
          );
        }
      }
      const rect = findVisibleTargetRect(
        step.targetSelector,
        vp,
        step.spotlightPadding ?? 8,
        scrollIntoView,
      );
      setSpotlightRect(rect);
    },
    [step],
  );

  const isMobileViewportNow = viewport.width <= 860;

  // Prepare panels and sample route for the active step
  useLayoutEffect(() => {
    if (!isOpen) return;
    onPrepareStepRef.current?.(step);
  }, [isOpen, step, isMobileViewportNow]);

  // Measure target geometry whenever the step or live route layout updates
  useLayoutEffect(() => {
    if (!isOpen) return;
    measureCurrentStep(true);

    const raf1 = requestAnimationFrame(() => {
      measureCurrentStep(true);
      requestAnimationFrame(() => {
        setTransitionsEnabled(true);
      });
    });
    const t1 = window.setTimeout(() => measureCurrentStep(false), 185);
    const t2 = window.setTimeout(() => measureCurrentStep(false), 360);

    return () => {
      cancelAnimationFrame(raf1);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [isOpen, step, layoutTrigger, measureCurrentStep]);

  // Track viewport resize, scrolling, DOM mutations, and live target/card size changes
  useEffect(() => {
    if (!isOpen) return;

    let rafPending: number | null = null;
    const scheduleMeasure = () => {
      if (rafPending !== null) return;
      rafPending = requestAnimationFrame(() => {
        rafPending = null;
        measureCurrentStep(false);
      });
    };

    window.addEventListener('resize', scheduleMeasure);
    window.addEventListener('scroll', scheduleMeasure, true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        const card = cardRef.current;
        if (card) {
          const r = card.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            setCardSize((prev) =>
              Math.abs(prev.width - r.width) < 1 && Math.abs(prev.height - r.height) < 1
                ? prev
                : { width: r.width, height: r.height },
            );
          }
        }
        scheduleMeasure();
      });
      if (cardRef.current) ro.observe(cardRef.current);
      const controlsEl = document.getElementById('controls');
      if (controlsEl) ro.observe(controlsEl);
      const routeInfoEl = document.getElementById('route-info');
      if (routeInfoEl) ro.observe(routeInfoEl);
      if (step.targetSelector) {
        const targetEls = Array.from(document.querySelectorAll<HTMLElement>(step.targetSelector));
        for (const targetEl of targetEls) {
          if (targetEl !== controlsEl && targetEl !== routeInfoEl) {
            ro.observe(targetEl);
          }
        }
      }
    }

    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      const routeInfoEl = document.getElementById('route-info');
      if (routeInfoEl) {
        mo = new MutationObserver(scheduleMeasure);
        mo.observe(routeInfoEl, { childList: true, subtree: true, attributes: true });
      }
    }

    return () => {
      if (rafPending !== null) cancelAnimationFrame(rafPending);
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure, true);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [isOpen, step, layoutTrigger, measureCurrentStep]);

  // Focus primary action when opening
  useEffect(() => {
    if (!isOpen) return;
    const raf = requestAnimationFrame(() => {
      nextBtnRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  const handleGoToStep = useCallback(
    (nextIdx: number) => {
      const clamped = Math.max(0, Math.min(totalSteps - 1, nextIdx));
      if (clamped === stepIndex) return;
      if (stepIndex === 0 && clamped > 0 && step.asksRoutingMode) {
        onConfirmIntroMode?.(selectedMode);
      }
      setDirection(clamped > stepIndex ? 'next' : 'prev');
      setStepIndex(clamped);
    },
    [onConfirmIntroMode, selectedMode, step.asksRoutingMode, stepIndex, totalSteps],
  );

  const handleNext = useCallback(() => {
    if (isLast) {
      onClose();
    } else {
      if (isFirst && step.asksRoutingMode) {
        onConfirmIntroMode?.(selectedMode);
      }
      setDirection('next');
      setStepIndex((i) => Math.min(totalSteps - 1, i + 1));
    }
  }, [isFirst, isLast, onClose, onConfirmIntroMode, selectedMode, step.asksRoutingMode, totalSteps]);

  const handlePrev = useCallback(() => {
    if (!isFirst) {
      setDirection('prev');
      setStepIndex((i) => Math.max(0, i - 1));
    }
  }, [isFirst]);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        handleNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        handlePrev();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose, handleNext, handlePrev]);

  const layout = useMemo(
    () =>
      computeWalkthroughCardLayout({
        viewport,
        targetRect: spotlightRect,
        preferredPlacement: step.preferredPlacement,
        cardSize: {
          width: viewport.width > 860 ? WALKTHROUGH_DESKTOP_CARD_WIDTH : cardSize.width,
          height: cardSize.height,
        },
        sidebarWidth,
      }),
    [viewport, spotlightRect, step.preferredPlacement, cardSize, sidebarWidth],
  );

  if (!isOpen) return null;

  const spotlightStyle: React.CSSProperties = spotlightRect
    ? {
        left: `${spotlightRect.left}px`,
        top: `${spotlightRect.top}px`,
        width: `${spotlightRect.width}px`,
        height: `${spotlightRect.height}px`,
      }
    : {
        left: `${layout.left + layout.width / 2}px`,
        top: `${layout.top + cardSize.height / 2}px`,
        width: '0px',
        height: '0px',
      };

  const arrowStyle: React.CSSProperties | undefined =
    layout.arrowSide === 'left' || layout.arrowSide === 'right'
      ? { top: `${layout.arrowOffset}px` }
      : layout.arrowSide === 'top' || layout.arrowSide === 'bottom'
        ? { left: `${layout.arrowOffset}px` }
        : undefined;

  const showSampleLoading = Boolean(step.demonstratesRoute && isRouting && !hasRoute);
  const nextLabel = isLast
    ? 'Start planning'
    : isFirst && step.asksRoutingMode
      ? selectedMode === 'fully-offline' && !offlineBundleReady && !offlineDownloadActive
        ? 'Download & continue'
        : 'Continue'
      : 'Next';

  return (
    <div
      id="walkthrough-overlay"
      className={`wt-overlay ${transitionsEnabled ? 'wt-animated' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`wt-spotlight ${spotlightRect ? 'has-target' : 'no-target'}`}
        style={spotlightStyle}
        aria-hidden="true"
      />

      <div
        ref={cardRef}
        id="walkthrough-card"
        className="wt-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="walkthrough-title"
        aria-describedby="walkthrough-desc"
        style={{
          width: `${layout.width}px`,
          transform: `translate3d(${layout.left}px, ${layout.top}px, 0)`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {layout.arrowSide !== 'none' && (
          <span
            className={`wt-card-arrow wt-arrow-${layout.arrowSide}`}
            style={arrowStyle}
            aria-hidden="true"
          />
        )}

        <div className="wt-card-top">
          <div className="wt-step-meta">
            <span className="wt-step-count">
              {stepIndex + 1} / {totalSteps}
            </span>
            <div className="wt-step-dots" role="tablist" aria-label="Walkthrough steps">
              {WALKTHROUGH_STEPS.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === stepIndex}
                  aria-label={`Step ${idx + 1}: ${s.title}`}
                  title={s.title}
                  className={`wt-step-dot ${idx === stepIndex ? 'active' : ''} ${idx < stepIndex ? 'done' : ''}`}
                  onClick={() => handleGoToStep(idx)}
                />
              ))}
            </div>
          </div>

          <button
            id="btn-walkthrough-close"
            type="button"
            className="wt-close-btn"
            aria-label="Close walkthrough"
            title="Close (Esc)"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div key={`${step.id}-${direction}`} className={`wt-step-content wt-enter-${direction}`}>
          <div className="wt-demo-stage">
            <WalkthroughDemo stepId={step.id} />
          </div>

          <div className="wt-copy">
            {showSampleLoading ? (
              <span className="wt-missing-note wt-loading-note" role="status" aria-live="polite">
                <span className="status-spinner status-spinner-sm" aria-hidden="true" />
                <span>{routingStatus || 'Loading sample route...'}</span>
              </span>
            ) : (
              step.missingTargetNote &&
              !spotlightRect && <span className="wt-missing-note">{step.missingTargetNote}</span>
            )}
            <h3 id="walkthrough-title">{step.title}</h3>
            <p id="walkthrough-desc">{step.body}</p>
            {step.asksRoutingMode && (
              <div className="wt-mode-picker" role="radiogroup" aria-label="Routing mode">
                {INTRO_DATA_MODES.map((opt) => {
                  const isSelected = selectedMode === opt.id;
                  const summary =
                    opt.id === 'fully-offline'
                      ? offlineBundleReady
                        ? 'UK offline data is already downloaded on this device.'
                        : offlineDownloadActive
                          ? 'Downloading UK offline data in the background...'
                          : opt.summary
                      : opt.summary;
                  return (
                    <button
                      key={opt.id}
                      id={`btn-wt-mode-${opt.id}`}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      data-mode={opt.id}
                      className={`wt-mode-option ${isSelected ? 'selected' : ''}`}
                      onClick={() => onSelectMode?.(opt.id)}
                    >
                      <span className="wt-mode-radio" aria-hidden="true" />
                      <span className="wt-mode-body">
                        <span className="wt-mode-head">
                          <span className="wt-mode-title">{opt.title}</span>
                          {opt.recommended && (
                            <span className="wt-mode-badge">Recommended</span>
                          )}
                        </span>
                        <span className="wt-mode-desc">{summary}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {step.regionNotice && (
              <div className="wt-region-notice">
                <Icon name="info" size={14} className="wt-region-notice-icon" />
                <div className="wt-region-notice-text">
                  <span>{step.regionNotice}</span>
                  {!hasRoute && step.downloadConsentNote && (
                    <strong> {step.downloadConsentNote}</strong>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="wt-footer">
          <div className="wt-footer-left">
            {!isLast ? (
              <button
                id="btn-walkthrough-skip"
                type="button"
                className="wt-skip-btn"
                onClick={onClose}
              >
                Skip tour
              </button>
            ) : (
              <span className="wt-reopen-hint">Reopen anytime via Menu</span>
            )}
          </div>

          <div className="wt-footer-actions">
            {!isFirst && (
              <button
                id="btn-walkthrough-prev"
                type="button"
                className="btn btn-outline btn-action-compact wt-nav-btn"
                onClick={handlePrev}
              >
                Back
              </button>
            )}
            <button
              ref={nextBtnRef}
              id="btn-walkthrough-next"
              type="button"
              className="btn btn-primary btn-action-compact wt-nav-btn"
              onClick={handleNext}
            >
              {nextLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
