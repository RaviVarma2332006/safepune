/**
 * SafePune — HeaderMenu
 * FILE: apps/web/components/nav/HeaderMenu.tsx
 *
 * Small dropdown for page headers (account menu, mobile nav, theme).
 * Closes on outside click, Escape and Tab; arrow keys, Home and End move
 * between items. Opaque on purpose: no blur, no transparency.
 */

'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface HeaderMenuItem {
  label:      string;
  href?:      string;
  onSelect?:  () => void;
  /** Extra classes, e.g. to show an item on small screens only. */
  className?: string;
}

interface HeaderMenuProps {
  /** Accessible name of the button. */
  label:            string;
  /** Button content. */
  children:         ReactNode;
  buttonClassName?: string;
  /** Read-only block above the items. */
  header?:          ReactNode;
  items:            HeaderMenuItem[];
  /** More menu items below a line (<ThemeToggle variant="menu">). */
  footer?:          ReactNode;
}

const ITEM_CLASS = `block w-full text-left px-4 py-2.5 text-sm text-site-fg
  hover:bg-site-hover focus:bg-site-hover focus:outline-none`;

export default function HeaderMenu({ label, children, buttonClassName = '', header, items, footer }: HeaderMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef   = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef   = useRef<HTMLDivElement>(null);
  const menuId    = useId();

  /** Items hidden at this screen size are skipped. */
  const visibleItems = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])
      .filter((el) => el.offsetParent !== null);

  useEffect(() => {
    if (!open) return;
    visibleItems()[0]?.focus({ preventScroll: true });
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const close = () => { setOpen(false); buttonRef.current?.focus(); };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab')    { setOpen(false); return; }

    const list = visibleItems();
    const at   = list.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'ArrowDown' ? (at + 1) % list.length
      : e.key === 'ArrowUp' ? (at <= 0 ? list.length : at) - 1
      : e.key === 'Home'    ? 0
      : e.key === 'End'     ? list.length - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    list[next]?.focus();
  };

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={`focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft ${buttonClassName}`}
      >
        {children}
      </button>

      {open && (
        <div
          ref={menuRef}
          className="absolute right-0 top-full mt-2 w-60 overflow-hidden rounded-xl
            border border-site-line bg-site-card shadow-2xl"
        >
          {header && <div className="border-b border-site-line px-4 py-3">{header}</div>}
          <div id={menuId} role="menu" aria-label={label} className="py-1">
            {items.map(({ label: text, href, onSelect, className = '' }) => href ? (
              <a key={text} role="menuitem" tabIndex={-1} href={href} className={`${ITEM_CLASS} ${className}`}>{text}</a>
            ) : (
              <button key={text} type="button" role="menuitem" tabIndex={-1}
                onClick={() => { close(); onSelect?.(); }} className={`${ITEM_CLASS} ${className}`}>
                {text}
              </button>
            ))}
            {footer && (
              <div className={`px-3 py-2 ${items.length ? 'mt-1 border-t border-site-line pt-3' : ''}`} role="none" data-theme-ui>{footer}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
