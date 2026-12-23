/**
 * SafePune — Modal
 * ==================
 * FILE: apps/web/components/ui/Modal.tsx
 *
 * A fully accessible, portal-rendered modal dialog. Used throughout
 * SafePune for confirmations, alerts, forms, and any UI that needs to
 * temporarily take focus away from the underlying page.
 *
 * FEATURES:
 *   - React portal (renders into document.body, never inside the map layer)
 *   - Focus trap — Tab / Shift+Tab cycle within the modal only
 *   - Focus restoration — returns focus to the triggering element on close
 *   - Escape key closes the modal (unless `closeOnEscape={false}`)
 *   - Backdrop click closes the modal (unless `closeOnBackdrop={false}`)
 *   - Entry / exit animations (fade + slide-up, CSS-only, no framer-motion)
 *   - Scroll lock on <body> while the modal is open
 *   - Stacking support — multiple modals can be open simultaneously
 *     (each portal renders independently into document.body)
 *   - ARIA: role="dialog", aria-modal="true", aria-labelledby, aria-describedby
 *
 * VARIANTS:
 *   default   — standard content modal (white surface, rounded corners)
 *   alert     — destructive / confirmation (same layout, red accent border)
 *   sheet     — bottom-anchored on mobile, centred on desktop (form modals)
 *   fullscreen — fills the entire viewport (image preview, onboarding)
 *
 * SIZES (centred variants only):
 *   sm   — 360px max-width  (simple confirmations, one-line alerts)
 *   md   — 480px max-width  (default — most forms and content)
 *   lg   — 640px max-width  (multi-section content)
 *   xl   — 768px max-width  (data-heavy views)
 *   full — 100% viewport width with side gutters
 *
 * USAGE:
 *   // Uncontrolled with trigger
 *   const { open, close, isOpen } = useModal();
 *
 *   <button onClick={open}>Delete account</button>
 *   <Modal isOpen={isOpen} onClose={close} variant="alert" size="sm"
 *     title="Delete your account?"
 *     description="This action cannot be undone."
 *   >
 *     <ModalFooter>
 *       <ModalButton onClick={close}>Cancel</ModalButton>
 *       <ModalButton variant="danger" onClick={handleDelete}>Delete</ModalButton>
 *     </ModalFooter>
 *   </Modal>
 *
 *   // Controlled (external state)
 *   <Modal isOpen={showModal} onClose={() => setShowModal(false)}
 *     title="Add emergency contact"
 *   >
 *     <ContactForm onSubmit={handleSubmit} />
 *   </Modal>
 */

'use client';

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useId,
  type ReactNode,
  type MouseEvent,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type ModalVariant  = 'default' | 'alert' | 'sheet' | 'fullscreen';
export type ModalSize     = 'sm' | 'md' | 'lg' | 'xl' | 'full';

interface ModalProps {
  /** Controls visibility. */
  isOpen:              boolean;
  /** Called when the modal should close. */
  onClose:             () => void;
  /** Modal content. */
  children:            ReactNode;
  /** Title shown in the modal header. Also used for aria-labelledby. */
  title?:              string;
  /**
   * Description shown below the title in muted text.
   * Also used for aria-describedby when present.
   */
  description?:        string;
  /** Visual variant. Default: 'default'. */
  variant?:            ModalVariant;
  /** Max-width size (ignored for 'fullscreen' variant). Default: 'md'. */
  size?:               ModalSize;
  /** Hide the built-in header (title + close button). Default: false. */
  hideHeader?:         boolean;
  /** Close when Escape is pressed. Default: true. */
  closeOnEscape?:      boolean;
  /** Close when the backdrop is clicked. Default: true. */
  closeOnBackdrop?:    boolean;
  /** Show the X close button in the header. Default: true. */
  showCloseButton?:    boolean;
  /** Additional classes on the modal panel. */
  className?:          string;
  /** Additional classes on the backdrop. */
  backdropClassName?:  string;
  /** Callback fired after the enter animation completes. */
  onOpened?:           () => void;
  /** Callback fired after the exit animation completes. */
  onClosed?:           () => void;
  /**
   * Element to focus when the modal opens.
   * Defaults to the first focusable element inside the modal.
   */
  initialFocusRef?:    React.RefObject<HTMLElement | null>;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** Tailwind max-width classes per size */
const SIZE_CLASSES: Record<ModalSize, string> = {
  sm:   'max-w-sm',
  md:   'max-w-md',
  lg:   'max-w-2xl',
  xl:   'max-w-3xl',
  full: 'max-w-full mx-4',
};

/** Accent border colour per variant */
const VARIANT_BORDER: Record<ModalVariant, string> = {
  default:    'border-white/[0.08]',
  alert:      'border-red-500/25',
  sheet:      'border-white/[0.08]',
  fullscreen: 'border-transparent',
};

/** Query string for all focusable elements */
const FOCUSABLE_SELECTORS = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  'details > summary',
].join(', ');

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SCROLL LOCK COUNTER
// Multiple modals can be open at once — only remove the lock when ALL
// modals have closed, not when the first one closes.
// ─────────────────────────────────────────────────────────────────────────────

let scrollLockCount = 0;

function lockScroll() {
  scrollLockCount++;
  if (scrollLockCount === 1) {
    const scrollY = window.scrollY;
    document.body.style.position   = 'fixed';
    document.body.style.top        = `-${scrollY}px`;
    document.body.style.left       = '0';
    document.body.style.right      = '0';
    document.body.style.overflowY  = 'scroll'; // Prevent layout shift
  }
}

function unlockScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0) {
    const scrollY = parseInt(document.body.style.top || '0') * -1;
    document.body.style.position  = '';
    document.body.style.top       = '';
    document.body.style.left      = '';
    document.body.style.right     = '';
    document.body.style.overflowY = '';
    window.scrollTo(0, scrollY);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — ANIMATION STATE
// CSS-class-based enter/exit animation without any animation library.
// ─────────────────────────────────────────────────────────────────────────────

type AnimationState = 'entering' | 'entered' | 'exiting' | 'exited';

function useAnimationState(
  isOpen:    boolean,
  onOpened?: () => void,
  onClosed?: () => void,
): AnimationState {
  const [state, setState] = useState<AnimationState>(
    isOpen ? 'entered' : 'exited',
  );

  useEffect(() => {
    if (isOpen) {
      setState('entering');
      const t = setTimeout(() => {
        setState('entered');
        onOpened?.();
      }, 10); // Next frame — lets the browser paint 'entering' classes first
      return () => clearTimeout(t);
    } else {
      setState('exiting');
      const t = setTimeout(() => {
        setState('exited');
        onClosed?.();
      }, 200); // Must match the CSS transition duration below
      return () => clearTimeout(t);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  return state;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — MODAL COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function Modal({
  isOpen,
  onClose,
  children,
  title,
  description,
  variant          = 'default',
  size             = 'md',
  hideHeader       = false,
  closeOnEscape    = true,
  closeOnBackdrop  = true,
  showCloseButton  = true,
  className,
  backdropClassName,
  onOpened,
  onClosed,
  initialFocusRef,
}: ModalProps) {
  // ── IDs for ARIA attributes ────────────────────────────────────────────────
  const uid        = useId();
  const titleId    = `${uid}-title`;
  const descId     = `${uid}-desc`;

  // ── Refs ──────────────────────────────────────────────────────────────────
  const panelRef          = useRef<HTMLDivElement>(null);
  const triggerRef        = useRef<Element | null>(null);

  // ── Animation ─────────────────────────────────────────────────────────────
  const animState = useAnimationState(isOpen, onOpened, onClosed);
  const isMounted = animState !== 'exited';

  // ── Capture trigger element (to restore focus on close) ───────────────────
  useEffect(() => {
    if (isOpen) {
      triggerRef.current = document.activeElement;
    }
  }, [isOpen]);

  // ── Scroll lock ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (isOpen) {
      lockScroll();
      return () => unlockScroll();
    }
  }, [isOpen]);

  // ── Focus management ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen || !isMounted) return;

    const panel = panelRef.current;
    if (!panel) return;

    // Small delay ensures the panel is fully painted before we focus into it
    const t = setTimeout(() => {
      if (initialFocusRef?.current) {
        initialFocusRef.current.focus();
      } else {
        const focusable = panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS);
        focusable[0]?.focus();
      }
    }, 20);

    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, isMounted]);

  // Restore focus to the trigger element when the modal closes
  useEffect(() => {
    if (!isOpen && animState === 'exited') {
      if (
        triggerRef.current &&
        typeof (triggerRef.current as HTMLElement).focus === 'function'
      ) {
        (triggerRef.current as HTMLElement).focus();
      }
    }
  }, [isOpen, animState]);

  // ── Focus trap ────────────────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && closeOnEscape) {
      e.stopPropagation();
      onClose();
      return;
    }

    if (e.key !== 'Tab') return;

    const panel    = panelRef.current;
    if (!panel) return;

    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS),
    ).filter((el) => !el.closest('[hidden]') && el.offsetParent !== null);

    if (focusable.length === 0) { e.preventDefault(); return; }

    const first = focusable[0];
    const last  = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first || document.activeElement === panel) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }, [closeOnEscape, onClose]);

  // ── Backdrop click ────────────────────────────────────────────────────────
  const handleBackdropClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (closeOnBackdrop && e.target === e.currentTarget) {
      onClose();
    }
  }, [closeOnBackdrop, onClose]);

  // ── Portal target ─────────────────────────────────────────────────────────
  const [portalTarget, setPortalTarget] = useState<Element | null>(null);

  useEffect(() => { setPortalTarget(document.body); }, []);

  if (!portalTarget || !isMounted) return null;

  // ── Derived animation classes ─────────────────────────────────────────────
  const isFullscreen = variant === 'fullscreen';
  const isSheet      = variant === 'sheet';

  // Backdrop opacity
  const backdropVisible =
    animState === 'entered' || animState === 'entering';

  // Panel transform / opacity
  const panelVisible =
    animState === 'entered' || animState === 'entering';

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return createPortal(
    <>
      <style>{`
        /* Modal enter/exit animations */
        @keyframes modal-backdrop-in  { from { opacity: 0; } to { opacity: 1; } }
        @keyframes modal-backdrop-out { from { opacity: 1; } to { opacity: 0; } }
        @keyframes modal-panel-in {
          from { opacity: 0; transform: scale(0.95) translateY(8px); }
          to   { opacity: 1; transform: scale(1)    translateY(0);   }
        }
        @keyframes modal-panel-out {
          from { opacity: 1; transform: scale(1)    translateY(0);   }
          to   { opacity: 0; transform: scale(0.95) translateY(8px); }
        }
        @keyframes modal-sheet-in {
          from { opacity: 0; transform: translateY(100%); }
          to   { opacity: 1; transform: translateY(0);    }
        }
        @keyframes modal-sheet-out {
          from { opacity: 1; transform: translateY(0);    }
          to   { opacity: 0; transform: translateY(100%); }
        }

        .modal-backdrop-enter { animation: modal-backdrop-in  0.2s ease forwards; }
        .modal-backdrop-exit  { animation: modal-backdrop-out 0.2s ease forwards; }

        .modal-panel-enter        { animation: modal-panel-in  0.2s cubic-bezier(.2,.8,.4,1) forwards; }
        .modal-panel-exit         { animation: modal-panel-out 0.18s ease forwards; }
        .modal-panel-sheet-enter  { animation: modal-sheet-in  0.25s cubic-bezier(.2,.8,.4,1) forwards; }
        .modal-panel-sheet-exit   { animation: modal-sheet-out 0.2s ease forwards; }
      `}</style>

      {/* ── Backdrop ──────────────────────────────────────────────────────── */}
      <div
        aria-hidden="true"
        className={cn(
          'fixed inset-0 z-[60]',
          backdropVisible ? 'modal-backdrop-enter' : 'modal-backdrop-exit',
          backdropClassName,
        )}
        style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(2px)' }}
      />

      {/* ── Positioning wrapper (click-outside target) ────────────────────── */}
      <div
        className={cn(
          'fixed inset-0 z-[61] overflow-y-auto',
          isSheet
            ? 'flex items-end justify-center'
            : isFullscreen
            ? 'flex items-center justify-center'
            : 'flex items-center justify-center p-4',
        )}
        onClick={handleBackdropClick}
        onKeyDown={handleKeyDown}
        // Not role="presentation" because the keydown handler lives here
      >
        {/* ── Modal panel ─────────────────────────────────────────────────── */}
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-describedby={description ? descId : undefined}
          tabIndex={-1}  // Allows the panel itself to receive focus as fallback
          className={cn(
            // Layout
            'relative flex flex-col w-full',
            // Fullscreen
            isFullscreen ? 'min-h-screen max-h-screen' : undefined,
            // Sheet (bottom-anchored on mobile)
            isSheet ? [
              'rounded-t-3xl max-h-[90vh]',
              'sm:rounded-3xl sm:mb-4',
              SIZE_CLASSES[size],
            ] : undefined,
            // Default / alert (centred)
            !isFullscreen && !isSheet ? [
              'rounded-3xl',
              SIZE_CLASSES[size],
              'max-h-[90vh]',
            ] : undefined,
            // Surface
            'bg-[#0E1117]',
            'border',
            VARIANT_BORDER[variant],
            // Shadow
            'shadow-[0_24px_80px_rgba(0,0,0,0.6)]',
            // Alert accent
            variant === 'alert' ? 'shadow-[0_24px_80px_rgba(224,92,92,0.12)]' : undefined,
            // Animation
            panelVisible
              ? (isSheet ? 'modal-panel-sheet-enter' : 'modal-panel-enter')
              : (isSheet ? 'modal-panel-sheet-exit'  : 'modal-panel-exit'),
            // Focus ring (accessible, not distracting)
            'outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
            className,
          )}
          onClick={(e) => e.stopPropagation()} // Don't bubble to backdrop
        >

          {/* ── Header ────────────────────────────────────────────────────── */}
          {!hideHeader && (title || showCloseButton) && (
            <ModalHeader
              titleId={titleId}
              descId={descId}
              title={title}
              description={description}
              showCloseButton={showCloseButton}
              onClose={onClose}
              variant={variant}
            />
          )}

          {/* ── Hidden description for screen readers (if no visible desc) ── */}
          {description && hideHeader && (
            <span id={descId} className="sr-only">{description}</span>
          )}

          {/* ── Scrollable body ───────────────────────────────────────────── */}
          <div className="flex-1 overflow-y-auto overscroll-contain min-h-0">
            {children}
          </div>

        </div>
      </div>
    </>,
    portalTarget,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — INTERNAL HEADER
// ─────────────────────────────────────────────────────────────────────────────

interface ModalHeaderProps {
  titleId:         string;
  descId:          string;
  title?:          string;
  description?:    string;
  showCloseButton: boolean;
  onClose:         () => void;
  variant:         ModalVariant;
}

function ModalHeader({
  titleId,
  descId,
  title,
  description,
  showCloseButton,
  onClose,
  variant,
}: ModalHeaderProps) {
  return (
    <div className={cn(
      'flex items-start gap-4 px-6 py-5',
      'border-b border-white/[0.06]',
      'flex-shrink-0',
    )}>

      {/* Alert icon */}
      {variant === 'alert' && (
        <div className="w-10 h-10 rounded-full bg-red-500/10 border border-red-500/20
          flex items-center justify-center flex-shrink-0 mt-0.5">
          <svg viewBox="0 0 24 24" fill="none" stroke="#E05C5C"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-5 h-5" aria-hidden="true">
            <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
            <line x1="12" y1="9"  x2="12" y2="13"/>
            <line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
        </div>
      )}

      {/* Title + description */}
      <div className="flex-1 min-w-0">
        {title && (
          <h2
            id={titleId}
            className="text-base font-semibold text-white leading-snug"
          >
            {title}
          </h2>
        )}
        {description && (
          <p
            id={descId}
            className="text-sm text-gray-500 mt-1 leading-relaxed"
          >
            {description}
          </p>
        )}
      </div>

      {/* Close button */}
      {showCloseButton && (
        <button
          onClick={onClose}
          aria-label="Close"
          className={cn(
            'w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0',
            'bg-white/[0.05] hover:bg-white/10 transition-colors',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
          )}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round"
            className="w-4 h-4 text-gray-500" aria-hidden="true">
            <line x1="18" y1="6"  x2="6"  y2="18"/>
            <line x1="6"  y1="6"  x2="18" y2="18"/>
          </svg>
        </button>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — SUB-COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Padding wrapper for the main content area of a modal.
 *
 * @example
 * <Modal isOpen={isOpen} onClose={onClose} title="Confirm action">
 *   <ModalBody>
 *     <p className="text-gray-400">Are you sure?</p>
 *   </ModalBody>
 *   <ModalFooter>…</ModalFooter>
 * </Modal>
 */
export function ModalBody({
  children,
  className,
  noPadding = false,
}: {
  children:   ReactNode;
  className?: string;
  noPadding?: boolean;
}) {
  return (
    <div className={cn(noPadding ? undefined : 'px-6 py-5', className)}>
      {children}
    </div>
  );
}

/**
 * Footer row for action buttons, pinned to the bottom of the modal.
 *
 * @example
 * <ModalFooter>
 *   <ModalButton onClick={onClose}>Cancel</ModalButton>
 *   <ModalButton variant="danger" onClick={handleDelete}>Delete</ModalButton>
 * </ModalFooter>
 */
export function ModalFooter({
  children,
  className,
  /** Stack buttons vertically (default on mobile anyway via flex-col sm:flex-row) */
  stack = false,
}: {
  children:   ReactNode;
  className?: string;
  stack?:     boolean;
}) {
  return (
    <div
      className={cn(
        'flex gap-3 px-6 py-4',
        'border-t border-white/[0.06] flex-shrink-0',
        stack ? 'flex-col' : 'flex-col-reverse sm:flex-row sm:justify-end',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A standardised button for use inside ModalFooter.
 * Extends a native <button> with SafePune-specific variants.
 */
export type ModalButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function ModalButton({
  children,
  variant  = 'secondary',
  loading  = false,
  disabled = false,
  onClick,
  type     = 'button',
  className,
}: {
  children:   ReactNode;
  variant?:   ModalButtonVariant;
  loading?:   boolean;
  disabled?:  boolean;
  onClick?:   () => void;
  type?:      'button' | 'submit' | 'reset';
  className?: string;
}) {
  const BASE = cn(
    'inline-flex items-center justify-center gap-2',
    'h-10 px-4 rounded-xl text-sm font-medium',
    'transition-all duration-150',
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
    'focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E1117]',
    (disabled || loading) ? 'opacity-50 cursor-not-allowed pointer-events-none' : undefined,
  );

  const VARIANT_STYLES: Record<ModalButtonVariant, string> = {
    primary:   'bg-violet-600 hover:bg-violet-500 text-white active:scale-[0.98]',
    secondary: 'bg-white/[0.05] hover:bg-white/10 border border-white/10 hover:border-white/20 text-gray-300',
    danger:    'bg-red-600 hover:bg-red-500 text-white shadow-lg shadow-red-600/20 active:scale-[0.98]',
    ghost:     'text-gray-400 hover:text-white hover:bg-white/[0.05]',
  };

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={cn(BASE, VARIANT_STYLES[variant], className)}
    >
      {loading && (
        <svg className="w-3.5 h-3.5 animate-spin" viewBox="0 0 24 24"
          fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="10" stroke="currentColor"
            strokeWidth="3" strokeDasharray="31.4"
            strokeDashoffset="10" strokeLinecap="round"/>
        </svg>
      )}
      {children}
    </button>
  );
}

/**
 * A horizontal divider for separating sections inside a modal body.
 */
export function ModalDivider({ className }: { className?: string }) {
  return (
    <div
      className={cn('w-full h-px bg-white/[0.06] my-1', className)}
      aria-hidden="true"
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — useModal HOOK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convenience hook for managing modal open/close state without an external
 * useState declaration in every component that uses a modal.
 *
 * @example
 * const deleteModal = useModal();
 *
 * <button onClick={deleteModal.open}>Delete</button>
 * <Modal isOpen={deleteModal.isOpen} onClose={deleteModal.close} variant="alert"
 *   title="Delete account?"
 * >
 *   <ModalBody>…</ModalBody>
 *   <ModalFooter>
 *     <ModalButton onClick={deleteModal.close}>Cancel</ModalButton>
 *     <ModalButton variant="danger" onClick={handleDelete}>Confirm</ModalButton>
 *   </ModalFooter>
 * </Modal>
 */
export function useModal(initialOpen = false) {
  const [isOpen, setIsOpen] = useState(initialOpen);

  const open  = useCallback(() => setIsOpen(true),  []);
  const close = useCallback(() => setIsOpen(false), []);
  const toggle = useCallback(() => setIsOpen((v) => !v), []);

  return { isOpen, open, close, toggle } as const;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — CONFIRM MODAL (specialised pre-built pattern)
// ─────────────────────────────────────────────────────────────────────────────

interface ConfirmModalProps {
  isOpen:          boolean;
  onClose:         () => void;
  onConfirm:       () => void | Promise<void>;
  title:           string;
  description?:    string;
  confirmLabel?:   string;
  cancelLabel?:    string;
  confirmVariant?: ModalButtonVariant;
  loading?:        boolean;
}

/**
 * A pre-composed confirmation modal with Cancel + Confirm buttons.
 * Handles the common "are you sure?" pattern without boilerplate.
 *
 * @example
 * <ConfirmModal
 *   isOpen={isOpen}
 *   onClose={close}
 *   onConfirm={handleDelete}
 *   title="Delete contact?"
 *   description="This will remove the contact from your emergency list."
 *   confirmLabel="Delete"
 *   confirmVariant="danger"
 *   loading={isDeleting}
 * />
 */
export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel   = 'Confirm',
  cancelLabel    = 'Cancel',
  confirmVariant = 'primary',
  loading        = false,
}: ConfirmModalProps) {
  const [busy, setBusy] = useState(false);

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      description={description}
      variant={confirmVariant === 'danger' ? 'alert' : 'default'}
      size="sm"
      closeOnBackdrop={!busy && !loading}
      closeOnEscape={!busy && !loading}
    >
      <ModalFooter>
        <ModalButton
          onClick={onClose}
          disabled={busy || loading}
        >
          {cancelLabel}
        </ModalButton>
        <ModalButton
          variant={confirmVariant}
          onClick={handleConfirm}
          loading={busy || loading}
        >
          {confirmLabel}
        </ModalButton>
      </ModalFooter>
    </Modal>
  );
}