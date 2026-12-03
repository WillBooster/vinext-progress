'use client';

/* oxlint-disable jsx-a11y/prefer-tag-over-role -- <progress> cannot be styled as a fixed full-width top bar */
import * as NextNavigation from 'next/navigation';
import { Component, Suspense, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import {
  captureInteraction,
  handleDocumentClick,
  handleDocumentSubmit,
  patchAppRouter,
  setRouterReportedTracking,
  setRouterTracking,
  watchNavigationSettlement,
} from './navigationTriggers.js';
import {
  configureProgress,
  defaultProgressOptions,
  definedEntries,
  finishNavigationProgress,
  getActiveProgressPeriod,
  getProgressSnapshot,
  getProgressStartCount,
  subscribeProgress,
} from './progressStore.js';
import type { ProgressOptions } from './progressStore.js';

const { usePathname, useSearchParams } = NextNavigation;

// Patch before hydration renders anything; see patchAppRouter's JSDoc.
if (globalThis.window !== undefined) {
  patchAppRouter(NextNavigation);
  watchNavigationSettlement();
}

export interface NavigationProgressProps extends Partial<ProgressOptions> {
  /** Replaces the built-in bar during automatic or manually started progress. The element supplies its own accessible name, positioning and styling. */
  indicator?: React.ReactElement;
  /** Bar color. Any CSS color, including custom properties (e.g. `var(--brand)`). */
  color?: string;
  /** Bar height in pixels. */
  height?: number;
  zIndex?: number;
  /** Accessible name announced for the progress bar. */
  ariaLabel?: string;
  /**
   * Start the bar at interaction time on same-origin link clicks (default: true). On vinext the
   * resulting navigation still starts the bar via `trackRouterReportedNavigations`; this flag only
   * removes the earlier, click-time signal.
   */
  trackLinkClicks?: boolean;
  /**
   * Start the bar at interaction time on same-origin GET form submissions, e.g. `next/form`
   * (default: true). Same caveat as `trackLinkClicks`.
   */
  trackFormSubmits?: boolean;
  /**
   * Start the bar at call time on `router.push` / `router.replace` (vinext only; default: true).
   * Same caveat as `trackLinkClicks`.
   */
  trackRouterCalls?: boolean;
  /**
   * Start the bar whenever vinext itself reports an in-flight navigation (default: true). This
   * covers navigations with no interaction-time signal — back/forward traversals that refetch,
   * server-action redirects, `router.refresh()` — and any navigation the other listeners miss.
   * Set every `track*` prop to false for fully manual control via `useNavigationProgress`.
   */
  trackRouterReportedNavigations?: boolean;
}

/**
 * Drop this component once into the root layout. It starts the bar on link
 * clicks and router calls, and — unlike `history.pushState`-patching loaders,
 * which vinext's router deliberately bypasses — finishes it by observing the
 * URL commit through `usePathname` / `useSearchParams`.
 */
export const NavigationProgress: React.FC<NavigationProgressProps> = ({
  indicator,
  color = '#29d',
  height = 3,
  zIndex = 1600,
  ariaLabel = 'Page navigation',
  trackLinkClicks = true,
  trackFormSubmits = true,
  trackRouterCalls = true,
  trackRouterReportedNavigations = true,
  ...progressOptions
}) => {
  // Idempotent retry (module evaluation may have run before vinext's browser
  // entry installed window.next.router in an unusual chunk-evaluation order);
  // rendering from the root layout still precedes every child's first render.
  // Omitted props fall back to the documented defaults so that removing a
  // prop at runtime restores the default instead of keeping the stale value.
  const fullOptions = { ...defaultProgressOptions, ...definedEntries(progressOptions) };
  if (globalThis.window !== undefined) {
    patchAppRouter(NextNavigation);
    watchNavigationSettlement();
    // Configured during render (not only in the layout effect below): child
    // effects run before parent effects, so a child's mount-time router.push
    // would otherwise start the bar with default options or a stale tracking
    // flag. These writes are idempotent and derived only from props, so a
    // render that React replays (StrictMode) leaves the same values behind.
    configureProgress(fullOptions);
    setRouterTracking(trackRouterCalls);
    setRouterReportedTracking(trackRouterReportedNavigations);
  }

  // Re-assert the configuration on every commit: React may discard a render
  // (Suspense, errors, superseded transitions) after the render-phase writes
  // above ran with props that never commit; the next commit always lands here
  // and restores the committed configuration.
  useIsomorphicLayoutEffect(() => {
    configureProgress(fullOptions);
    setRouterTracking(trackRouterCalls);
    setRouterReportedTracking(trackRouterReportedNavigations);
  });

  useEffect(() => {
    if (!trackLinkClicks) return;
    document.addEventListener('click', captureInteraction, true);
    document.addEventListener('click', handleDocumentClick);
    return () => {
      document.removeEventListener('click', captureInteraction, true);
      document.removeEventListener('click', handleDocumentClick);
    };
  }, [trackLinkClicks]);

  useEffect(() => {
    if (!trackFormSubmits) return;
    document.addEventListener('submit', captureInteraction, true);
    document.addEventListener('submit', handleDocumentSubmit);
    return () => {
      document.removeEventListener('submit', captureInteraction, true);
      document.removeEventListener('submit', handleDocumentSubmit);
    };
  }, [trackFormSubmits]);

  const bar = (
    <ProgressBarView ariaLabel={ariaLabel} color={color} height={height} speed={fullOptions.speed} zIndex={zIndex} />
  );
  return (
    <>
      <Suspense fallback={undefined}>
        <NavigationCommitWatcher />
      </Suspense>
      {indicator === undefined ? bar : <CustomIndicator indicator={indicator} fallback={bar} />}
    </>
  );
};

/**
 * Finishes the bar when the router commits a new URL. vinext guarantees these
 * hooks update exactly once per committed navigation (including `redirect()`,
 * server actions, and back/forward), so this is the single reliable completion
 * signal that requires no monkey-patching.
 */
const NavigationCommitWatcher: React.FC = () => {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? '';
  // Read-only capture for the effect below; the value is never rendered.
  const startCountAtRender = getProgressStartCount();
  useEffect(() => {
    // Skip when a navigation started after this commit rendered: a mount-time
    // (layout) effect can push a new route before this passive effect runs, and
    // that newer navigation's in-flight bar must not be finished here — its own
    // commit or settlement finishes it. No-op while idle, so running on mount
    // is harmless. startCountAtRender is deliberately not a dependency: the
    // effect must only re-run on URL changes, never on unrelated re-renders.
    // finishNavigationProgress (not finishProgress): these hooks also update on
    // app-level history.pushState/replaceState URL rewrites, which must not
    // finish a manually started bar.
    if (getProgressStartCount() === startCountAtRender) finishNavigationProgress();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- startCountAtRender must not retrigger the effect: a re-render without a URL change would otherwise finish an in-flight bar
  }, [pathname, search]);
  // Rendering undefined is valid for the react >=18 peer range (the "nothing
  // was returned from render" invariant was removed in React 18).
  return;
};

const CustomIndicator: React.FC<{ indicator: React.ReactElement; fallback: React.ReactElement }> = ({
  indicator,
  fallback,
}) => {
  const period = useSyncExternalStore(subscribeProgress, getActiveProgressPeriod, serverProgressPeriod);
  return period ? (
    <IndicatorBoundary key={period} fallback={fallback}>
      <Suspense fallback={fallback}>{indicator}</Suspense>
    </IndicatorBoundary>
  ) : undefined;
};

class IndicatorBoundary extends Component<
  { children: React.ReactElement; fallback: React.ReactElement },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): React.ReactElement {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const serverProgressPeriod = (): number => 0;

interface ProgressBarViewProps {
  ariaLabel: string;
  color: string;
  height: number;
  speed: number;
  zIndex: number;
}

/**
 * Writes every progress change straight to the DOM instead of re-rendering: trickle ticks are
 * frequent, and a React update for each would interrupt and restart a navigation's transition
 * render, which then commits only when React expires the transition (about 5 seconds later).
 */
const ProgressBarView: React.FC<ProgressBarViewProps> = ({ ariaLabel, color, height, speed, zIndex }) => {
  const barRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  useIsomorphicLayoutEffect(() => {
    const bar = barRef.current;
    const fill = fillRef.current;
    if (!bar || !fill) return;
    const paint = (): void => {
      const { phase, value } = getProgressSnapshot();
      // Hidden elements are left out of the accessibility tree, so an idle bar is never announced.
      bar.style.display = phase === 'idle' ? 'none' : '';
      bar.setAttribute('aria-valuenow', String(Math.round(value * 100)));
      fill.style.opacity = phase === 'finishing' ? '0' : '1';
      fill.style.transition = reducedMotionQuery?.matches
        ? 'none'
        : `width ${speed}ms ease, opacity ${speed}ms ease ${speed}ms`;
      fill.style.width = `${value * 100}%`;
    };
    paint();
    const unsubscribe = subscribeProgress(paint);
    reducedMotionQuery?.addEventListener('change', paint);
    return () => {
      unsubscribe();
      reducedMotionQuery?.removeEventListener('change', paint);
    };
  }, [speed]);
  return (
    <div
      aria-label={ariaLabel}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={0}
      ref={barRef}
      role="progressbar"
      style={{
        display: 'none',
        height,
        left: 0,
        pointerEvents: 'none',
        position: 'fixed',
        top: 0,
        width: '100%',
        zIndex,
      }}
    >
      <div ref={fillRef} style={{ background: color, height: '100%' }} />
    </div>
  );
};

// `useLayoutEffect` warns when executed during server rendering (React 18), and this client
// component still renders on the server; on the server the fallback never runs anyway.
const useIsomorphicLayoutEffect = globalThis.window === undefined ? useEffect : useLayoutEffect;

// `matchMedia` is checked separately from `window`: jsdom defines `window` but not `matchMedia`,
// so consumers unit-testing their pages under jsdom would otherwise crash on this import.
const reducedMotionQuery =
  typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(prefers-reduced-motion: reduce)') : undefined;
