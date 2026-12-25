/**
 * SafePune — keeps the browser's UI colour (<meta name="theme-color">) in step
 * FILE: apps/web/components/ThemeSync.tsx
 *
 * The two tags in the page follow the system setting. When the user picks the
 * other theme, both must carry the chosen theme's colour.
 */

'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

import { useTheme } from '@/lib/theme';
import { THEME_COLOR } from '@/lib/theme-script';

export default function ThemeSync() {
  const { theme, choice } = useTheme();
  const pathname = usePathname();   // Next.js may write the tags again on navigation

  useEffect(() => {
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((tag) => {
      const own = tag.media.includes('light') ? 'light' : 'dark';
      tag.content = THEME_COLOR[choice === 'system' ? own : theme];
    });
  }, [theme, choice, pathname]);

  return null;
}
