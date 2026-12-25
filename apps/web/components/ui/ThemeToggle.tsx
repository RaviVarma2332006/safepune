/**
 * SafePune — Light / Dark / System switch
 * FILE: apps/web/components/ui/ThemeToggle.tsx
 *
 *   variant="radio" (default): a radio group for a page (Profile).
 *   variant="menu": the same three choices as items of a <HeaderMenu>, whose
 *   arrow keys, Home, End and Escape then work on them too.
 */

'use client';

import { useId, type ReactNode } from 'react';

import HeaderMenu from '@/components/nav/HeaderMenu';
import { setThemeChoice, useTheme, type ThemeChoice } from '@/lib/theme';

const icon = (children: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
    strokeLinejoin="round" className="w-4 h-4 flex-shrink-0" aria-hidden="true">{children}</svg>
);

const SUN    = icon(<><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></>);
const MOON   = icon(<path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/>);
const SCREEN = icon(<><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></>);

const OPTIONS: { choice: ThemeChoice; label: string; icon: ReactNode }[] = [
  { choice: 'light',  label: 'Light',  icon: SUN },
  { choice: 'dark',   label: 'Dark',   icon: MOON },
  { choice: 'system', label: 'System', icon: SCREEN },
];

const LOOKS = {
  radio: {
    group: 'border border-line/10 bg-overlay/[0.04]',
    on:    'bg-accent-600 text-on-accent',
    off:   'text-ink-400 hover:text-ink-200',
    focus: 'focus-within:ring-2 focus-within:ring-accent-400',
  },
  menu: {
    group: 'border border-site-line',
    on:    'bg-brand text-on-accent',
    off:   'text-site-body hover:bg-site-hover',
    focus: 'focus:outline-none focus:ring-2 focus:ring-brand-soft',
  },
} as const;

const ITEM = 'flex items-center justify-center gap-1.5 h-9 rounded-lg text-xs font-medium transition-colors';

export default function ThemeToggle({ variant = 'radio' }: { variant?: 'radio' | 'menu' }) {
  const { choice } = useTheme();
  const name = useId();
  const look = LOOKS[variant];
  const itemClass = (on: boolean) => `${ITEM} ${look.focus} ${on ? look.on : look.off}`;

  return (
    <div role={variant === 'menu' ? 'group' : 'radiogroup'} aria-label="Theme" data-theme-ui
      className={`grid grid-cols-3 gap-1 rounded-xl p-1 ${look.group}`}>
      {OPTIONS.map((o) => {
        const on = o.choice === choice;
        return variant === 'menu' ? (
          <button key={o.choice} type="button" role="menuitemradio" aria-checked={on} tabIndex={-1}
            onClick={() => setThemeChoice(o.choice)} className={itemClass(on)}>
            {o.icon}{o.label}
          </button>
        ) : (
          <label key={o.choice} className={`relative cursor-pointer ${itemClass(on)}`}>
            <input type="radio" name={name} value={o.choice} checked={on}
              onChange={() => setThemeChoice(o.choice)} className="sr-only" />
            {o.icon}{o.label}
          </label>
        );
      })}
    </div>
  );
}

/** Icon button with only the theme choice, for headers that have no other menu. */
export function ThemeMenu() {
  const { theme } = useTheme();
  return (
    <div data-theme-ui>
      <HeaderMenu label="Theme" items={[]} footer={<ThemeToggle variant="menu" />}
        buttonClassName="w-9 h-9 rounded-lg flex items-center justify-center border border-site-line text-site-muted">
        {theme === 'light' ? SUN : MOON}
      </HeaderMenu>
    </div>
  );
}
