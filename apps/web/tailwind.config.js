// apps/web/tailwind.config.js
/**
 * Colour tokens. Their dark and light values are in app/globals.css, which is
 * the only place to change a colour. Names, not values, so a class works in
 * both themes (don't name one after a text size: "base" would clash with
 * text-base). Use these instead of Tailwind's own palette (npm run check:colors).
 */
const TOKENS = [
  'canvas', 'surface', 'raised', 'overlay', 'line', 'danger-panel', 'warn-panel',
  'body', 'ink', 'ink-100', 'ink-200', 'ink-300', 'ink-400', 'ink-500', 'ink-600', 'ink-700', 'on-accent',
  'accent-200', 'accent-300', 'accent-400', 'accent-500', 'accent-600',
  'danger-200', 'danger-300', 'danger-400', 'danger-500', 'danger-600', 'danger-label',
  'warn-200', 'warn-300', 'warn-400', 'warn-500', 'warn-600',
  'ok-300', 'ok-400', 'ok-500', 'info-400', 'info-500',
  'track', 'dot', 'icon', 'heat-pink',
  'site-base', 'site-card', 'site-line', 'site-hover', 'site-fg', 'site-body', 'site-muted',
  'site-teal', 'site-red', 'site-red-soft', 'brand', 'brand-soft', 'brand-hover',
];

/** @type {import('tailwindcss').Config} */
module.exports = {
  // 1. Content paths — tells Tailwind which files to scan for class names.
  //    Missing or wrong paths = Tailwind generates NO CSS.
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './features/**/*.{js,ts,jsx,tsx,mdx}',
    './hooks/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
    './stores/**/*.{js,ts,jsx,tsx,mdx}',
  ],

  // Set by THEME_SCRIPT (lib/theme.ts). Prefer tokens to dark: variants.
  darkMode: ['class', '[data-theme="dark"]'],

  theme: {
    extend: {
      colors: Object.fromEntries(TOKENS.map((t) => [t, `rgb(var(--${t}) / <alpha-value>)`])),
      boxShadow: { nav: 'var(--nav-shadow)' },

      // 2. Font family tokens — must match the CSS variable names from
      //    next/font above. Without these, font-display / font-mono
      //    classes produce no output.
      fontFamily: {
        display: ['var(--font-display)', 'sans-serif'],
        sans:    ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono:    ['var(--font-mono)', 'Menlo', 'monospace'],
      },

      // 3. Safe-area padding — required for iOS notch / Android gesture bar.
      //    The pb-safe class in BottomNav depends on this.
      padding: {
        safe: 'env(safe-area-inset-bottom, 0px)',
      },
    },
  },

  plugins: [],
};