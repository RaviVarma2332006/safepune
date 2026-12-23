// apps/web/tailwind.config.js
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

  theme: {
    extend: {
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