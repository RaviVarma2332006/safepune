/**
 * SafePune — BottomSheet
 * ========================
 * FILE: apps/web/components/ui/BottomSheet.tsx
 *
 * A mobile-first draggable bottom sheet panel with snap-point support.
 * Used on the dashboard (score detail), SOS page (contact panel), and
 * any other view that needs a panel to slide up from the bottom of the
 * screen without fully covering the map behind it.
 *
 * SNAP POINTS:
 *   The sheet snaps to one of three positions after the user finishes
 *   dragging, controlled by the `snapPoints` prop:
 *
 *     collapsed  — sheet is hidden (height 0). Used to fully close.
 *     peek       — partial view (default ~200px). Shows key info.
 *     expanded   — tall view (~70vh). Shows full detail.
 *
 *   Snap behaviour:
 *     - Drag UP  by > threshold → advance to next snap (peek → expanded)
 *     - Drag DOWN by > threshold → retreat to previous snap (expanded → peek → collapsed)
 *     - Drag below collapsed threshold → calls onClose()
 *     - Snap transitions are CSS-animated (300ms ease-out) for smoothness
 *
 * INTERACTION MODES:
 *   Touch  — touchstart / touchend on the drag handle
 *   Mouse  — mousedown / mouseup on the drag handle (desktop testing)
 *   Click  — clicking the handle toggles between peek and expanded
 *   Keyboard — Enter/Space on the handle toggles; Escape collapses
 *
 * ACCESSIBILITY:
 *   - role="dialog" with aria-modal="true"
 *   - aria-labelledby points to the sheet's visible heading (if provided)
 *   - Focus is trapped inside the sheet when expanded (via focusTrap)
 *   - Escape key collapses the sheet (calls onClose)
 *   - Drag handle has role="button" with an aria-label describing its action
 *
 * BACKDROP:
 *   An optional semi-transparent backdrop is rendered behind the sheet
 *   in expanded state. Clicking it calls onClose(). Can be disabled.
 *
 * PORTAL:
 *   The sheet renders in a React portal so it always sits above the map
 *   and navigation, regardless of where in the component tree it is used.
 *   Portal target: document.body (created if absent).
 *
 * USAGE:
 *   <BottomSheet
 *     isOpen={isOpen}
 *     onClose={() => setIsOpen(false)}
 *     snapPoints={['collapsed', 'peek', 'expanded']}
 *     initialSnap="peek"
 *     label="Location safety detail"
 *   >
 *     <ScoreDetail location={selected} />
 *   </BottomSheet>
 */

'use client';

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
  type KeyboardEvent,
  type TouchEvent,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type SnapPoint = 'collapsed' | 'peek' | 'expanded';

interface SnapConfig {
  /** CSS height value for this snap point */
  height:     string;
  /** Minimum upward drag (px) required to advance past this snap */
  upThreshold: number;
  /** Minimum downward drag (px) required to retreat past this snap */
  downThreshold: number;
}

interface BottomSheetProps {
  /** Controls whether the sheet is mounted and visible. */
  isOpen:         boolean;
  /** Called when the sheet should close (drag below collapsed, backdrop click, Escape). */
  onClose:        () => void;
  /** Which snap points are enabled. Default: all three. */
  snapPoints?:    SnapPoint[];
  /** Which snap point to open at. Default: 'peek'. */
  initialSnap?:   SnapPoint;
  /** The current snap point — pass to control the snap externally. */
  snap?:          SnapPoint;
  /** Called when the snap point changes (for controlled mode). */
  onSnapChange?:  (snap: SnapPoint) => void;
  /** Sheet content. */
  children:       ReactNode;
  /** Optional sheet heading for aria-labelledby. */
  label?:         string;
  /** id for the sheet heading element — used by aria-labelledby. */
  labelId?:       string;
  /** Show a backdrop behind the sheet in expanded state. Default: true. */
  backdrop?:      boolean;
  /** Close when backdrop is clicked. Default: true. */
  closeOnBackdrop?: boolean;
  /** Additional classes on the sheet panel itself. */
  className?:     string;
  /** Additional classes on the drag handle wrapper. */
  handleClassName?: string;
  /** Disable drag interaction (sheet still snaps programmatically). */
  disableDrag?:   boolean;
  /** Height values for each snap point — override the defaults. */
  snapHeights?: Partial<Record<SnapPoint, string>>;
  /** z-index for the sheet (default 40). */
  zIndex?:        number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DEFAULT SNAP CONFIGURATIONS
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_SNAP_HEIGHTS: Record<SnapPoint, string> = {
  collapsed: '0px',
  peek:      '200px',
  expanded:  '72vh',
};

const SNAP_CONFIG: Record<SnapPoint, SnapConfig> = {
  collapsed: { height: '0px',   upThreshold: 40,  downThreshold: 999 },
  peek:      { height: '200px', upThreshold: 50,  downThreshold: 40  },
  expanded:  { height: '72vh',  upThreshold: 999, downThreshold: 60  },
};

const SNAP_ORDER: SnapPoint[] = ['collapsed', 'peek', 'expanded'];

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — FOCUS TRAP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Trap keyboard focus within the sheet when it is expanded.
 * Returns all focusable elements and handles Tab / Shift+Tab cycling.
 */
function useFocusTrap(
  ref:     React.RefObject<HTMLElement | null>,
  active:  boolean,
) {
  useEffect(() => {
    if (!active || !ref.current) return;

    const el   = ref.current;
    const focusable = el.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), ' +
      'select:not([disabled]), textarea:not([disabled]), ' +
      '[tabindex]:not([tabindex="-1"])',
    );

    const first = focusable[0];
    const last  = focusable[focusable.length - 1];

    function handleTab(e: globalThis.KeyboardEvent) {
      if (e.key !== 'Tab' || focusable.length === 0) return;

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }

    el.addEventListener('keydown', handleTab);
    // Move focus into the sheet when it expands
    first?.focus();

    return () => el.removeEventListener('keydown', handleTab);
  }, [active, ref]);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — BOTTOM SHEET COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function BottomSheet({
  isOpen,
  onClose,
  snapPoints     = ['collapsed', 'peek', 'expanded'],
  initialSnap    = 'peek',
  snap:          controlledSnap,
  onSnapChange,
  children,
  label,
  labelId,
  backdrop       = true,
  closeOnBackdrop = true,
  className,
  handleClassName,
  disableDrag    = false,
  snapHeights,
  zIndex         = 40,
}: BottomSheetProps) {

  // ── Snap state (uncontrolled default; controlled if `snap` prop is passed) ─
  const [internalSnap, setInternalSnap] = useState<SnapPoint>(
    isOpen ? initialSnap : 'collapsed',
  );

  const activeSnap   = controlledSnap ?? internalSnap;
  const isControlled = controlledSnap !== undefined;

  const setSnap = useCallback((next: SnapPoint) => {
    if (!isControlled) setInternalSnap(next);
    onSnapChange?.(next);
    if (next === 'collapsed') onClose();
  }, [isControlled, onSnapChange, onClose]);

  // ── Sync with isOpen ──────────────────────────────────────────────────────
  useEffect(() => {
    if (isOpen && activeSnap === 'collapsed') {
      setSnap(initialSnap);
    } else if (!isOpen && activeSnap !== 'collapsed') {
      setSnap('collapsed');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // ── Refs ──────────────────────────────────────────────────────────────────
  const sheetRef     = useRef<HTMLDivElement>(null);
  const dragStartY   = useRef<number | null>(null);
  const isDragging   = useRef(false);

  // ── Focus trap (active when expanded) ────────────────────────────────────
  useFocusTrap(sheetRef, activeSnap === 'expanded');

  // ── Resolved heights ──────────────────────────────────────────────────────
  const heights: Record<SnapPoint, string> = {
    collapsed: snapHeights?.collapsed ?? DEFAULT_SNAP_HEIGHTS.collapsed,
    peek:      snapHeights?.peek      ?? DEFAULT_SNAP_HEIGHTS.peek,
    expanded:  snapHeights?.expanded  ?? DEFAULT_SNAP_HEIGHTS.expanded,
  };

  const currentHeight = heights[activeSnap];

  // ── Helper: advance or retreat the snap ──────────────────────────────────
  const advanceSnap = useCallback(() => {
    const idx     = SNAP_ORDER.indexOf(activeSnap);
    const allowed = SNAP_ORDER.filter((s) => snapPoints.includes(s));
    const current = allowed.indexOf(activeSnap);
    const next    = allowed[Math.min(current + 1, allowed.length - 1)];
    if (next && next !== activeSnap) setSnap(next);
  }, [activeSnap, snapPoints, setSnap]);

  const retreatSnap = useCallback(() => {
    const allowed = SNAP_ORDER.filter((s) => snapPoints.includes(s));
    const current = allowed.indexOf(activeSnap);
    const prev    = allowed[Math.max(current - 1, 0)];
    if (prev && prev !== activeSnap) setSnap(prev);
    else if (current === 0) { setSnap('collapsed'); }
  }, [activeSnap, snapPoints, setSnap]);

  // ── Drag: touch ───────────────────────────────────────────────────────────
  const handleTouchStart = useCallback((e: TouchEvent) => {
    if (disableDrag) return;
    dragStartY.current = e.touches[0].clientY;
    isDragging.current = true;
  }, [disableDrag]);

  const handleTouchEnd = useCallback((e: TouchEvent) => {
    if (!isDragging.current || dragStartY.current === null) return;
    isDragging.current = false;

    const dy = dragStartY.current - e.changedTouches[0].clientY;
    dragStartY.current = null;

    const cfg = SNAP_CONFIG[activeSnap];
    if (dy > cfg.upThreshold)   advanceSnap();
    else if (dy < -cfg.downThreshold) retreatSnap();
  }, [activeSnap, advanceSnap, retreatSnap]);

  // ── Drag: mouse (for desktop testing) ────────────────────────────────────
  const handleMouseDown = useCallback((e: MouseEvent) => {
    if (disableDrag) return;
    dragStartY.current = e.clientY;
    isDragging.current = true;
  }, [disableDrag]);

  const handleMouseUp = useCallback((e: MouseEvent) => {
    if (!isDragging.current || dragStartY.current === null) return;
    isDragging.current = false;

    const dy = dragStartY.current - e.clientY;
    dragStartY.current = null;

    const cfg = SNAP_CONFIG[activeSnap];
    if (dy > cfg.upThreshold)   advanceSnap();
    else if (dy < -cfg.downThreshold) retreatSnap();
  }, [activeSnap, advanceSnap, retreatSnap]);

  // ── Click handle: toggle between peek and expanded ────────────────────────
  const handleHandleClick = useCallback(() => {
    if (activeSnap === 'expanded') setSnap('peek');
    else                            advanceSnap();
  }, [activeSnap, setSnap, advanceSnap]);

  // ── Keyboard ──────────────────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setSnap('collapsed');
    }
  }, [setSnap]);

  const handleHandleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleHandleClick();
    }
    if (e.key === 'ArrowUp')   { e.preventDefault(); advanceSnap(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); retreatSnap(); }
    if (e.key === 'Escape')    { e.preventDefault(); setSnap('collapsed'); }
  }, [handleHandleClick, advanceSnap, retreatSnap, setSnap]);

  // ── Backdrop click ────────────────────────────────────────────────────────
  const handleBackdropClick = useCallback(() => {
    if (closeOnBackdrop) setSnap('collapsed');
  }, [closeOnBackdrop, setSnap]);

  // ── Portal target ─────────────────────────────────────────────────────────
  const [portalTarget, setPortalTarget] = useState<Element | null>(null);

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  // Don't render on the server or before portal target is ready
  if (!portalTarget) return null;

  const handleLabel =
    activeSnap === 'expanded' ? 'Collapse panel' : 'Expand panel';

  const isVisible = activeSnap !== 'collapsed' && isOpen;

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return createPortal(
    <>
      {/* ── Backdrop ──────────────────────────────────────────────────────── */}
      {backdrop && (
        <div
          aria-hidden="true"
          onClick={handleBackdropClick}
          className={cn(
            'fixed inset-0 transition-opacity duration-300',
            activeSnap === 'expanded' && isOpen
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none',
          )}
          style={{
            zIndex:     zIndex - 1,
            background: 'rgba(0,0,0,0.45)',
          }}
        />
      )}

      {/* ── Sheet panel ───────────────────────────────────────────────────── */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal={activeSnap === 'expanded'}
        aria-label={!labelId ? label : undefined}
        aria-labelledby={labelId}
        aria-hidden={!isVisible}
        onKeyDown={handleKeyDown}
        className={cn(
          // Position
          'fixed left-0 right-0 bottom-0',
          // Shape
          'rounded-t-3xl overflow-hidden',
          // Surface
          'bg-[#0E1117]/98 backdrop-blur-xl',
          'border-t border-white/[0.08]',
          'shadow-[0_-8px_40px_rgba(0,0,0,0.5)]',
          // Transition
          'transition-[height] duration-300 ease-out',
          // When fully collapsed, hide from AT
          activeSnap === 'collapsed' ? 'pointer-events-none' : undefined,
          className,
        )}
        style={{
          height: currentHeight,
          zIndex,
        }}
      >
        {/* ── Drag handle ─────────────────────────────────────────────────── */}
        <div
          role="button"
          tabIndex={isVisible ? 0 : -1}
          aria-label={handleLabel}
          aria-expanded={activeSnap === 'expanded'}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onClick={handleHandleClick}
          onKeyDown={handleHandleKeyDown}
          className={cn(
            'flex justify-center items-center pt-3 pb-2',
            'select-none touch-none',
            disableDrag ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
            'focus:outline-none',
            handleClassName,
          )}
        >
          {/* Visible pill */}
          <div
            className={cn(
              'w-10 h-1 rounded-full transition-all duration-200',
              activeSnap === 'expanded'
                ? 'bg-white/20 w-12'
                : 'bg-white/10',
            )}
            aria-hidden="true"
          />
        </div>

        {/* ── Scrollable content area ──────────────────────────────────────── */}
        {/*
          overflow-y-auto lets the content scroll independently of the
          drag handle. height: calc(100% - 32px) accounts for the 32px
          handle (padding-top 12px + pill 4px + padding-bottom 8px + gap).
        */}
        <div
          className="overflow-y-auto overscroll-contain"
          style={{ height: 'calc(100% - 32px)' }}
        >
          {children}
        </div>
      </div>
    </>,
    portalTarget,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — SUB-COMPONENTS
// Convenience wrappers for common content patterns inside the sheet.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A standardised header section for BottomSheet content.
 * Provides consistent padding and an optional close button.
 *
 * @example
 * <BottomSheet isOpen={isOpen} onClose={onClose}>
 *   <BottomSheetHeader title="Koregaon Park" subtitle="Ward 15" onClose={onClose} />
 *   <BottomSheetBody>…</BottomSheetBody>
 * </BottomSheet>
 */
export function BottomSheetHeader({
  title,
  subtitle,
  onClose,
  children,
  className,
}: {
  title?:     string;
  subtitle?:  string;
  onClose?:   () => void;
  children?:  ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-3 px-5 py-4 border-b border-white/[0.06]',
        className,
      )}
    >
      <div className="flex-1 min-w-0">
        {title && (
          <h2 className="text-base font-semibold text-white truncate">
            {title}
          </h2>
        )}
        {subtitle && (
          <p className="text-xs text-gray-500 mt-0.5">{subtitle}</p>
        )}
        {children}
      </div>

      {onClose && (
        <button
          onClick={onClose}
          aria-label="Close panel"
          className={cn(
            'w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0',
            'bg-white/[0.05] hover:bg-white/10 transition-colors',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
          )}
        >
          <svg
            viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round"
            className="w-3.5 h-3.5 text-gray-500"
            aria-hidden="true"
          >
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      )}
    </div>
  );
}

/**
 * Standard body wrapper with consistent padding and spacing.
 *
 * @example
 * <BottomSheetBody>
 *   <p className="text-gray-400">Sheet content here</p>
 * </BottomSheetBody>
 */
export function BottomSheetBody({
  children,
  className,
  noPadding = false,
}: {
  children:   ReactNode;
  className?: string;
  noPadding?: boolean;
}) {
  return (
    <div className={cn(noPadding ? undefined : 'px-5 py-4', className)}>
      {children}
    </div>
  );
}

/**
 * A footer section pinned to the bottom of the sheet with action buttons.
 *
 * @example
 * <BottomSheetFooter>
 *   <button className="btn-primary w-full">Confirm</button>
 * </BottomSheetFooter>
 */
export function BottomSheetFooter({
  children,
  className,
}: {
  children:   ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'px-5 py-4 border-t border-white/[0.06] mt-auto',
        'flex flex-col gap-3',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A divider rule between sections inside the sheet.
 */
export function BottomSheetDivider({ className }: { className?: string }) {
  return (
    <div
      className={cn('w-full h-px bg-white/[0.05]', className)}
      aria-hidden="true"
    />
  );
}