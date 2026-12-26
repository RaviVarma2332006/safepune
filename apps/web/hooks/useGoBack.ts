/**
 * SafePune — where "Back" goes on a map screen
 * FILE: apps/web/hooks/useGoBack.ts
 *
 * One step back when the previous page is another map screen, otherwise to
 * /dashboard. So Back never leaves the app (search engine, landing page,
 * login) and never stays on the same screen (/routes?a -> /routes?b).
 */

'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';

import { isMapShellPath } from '@/lib/access';

/** The parts of the browser's Navigation API used here (not in TypeScript's DOM types yet). */
interface NavigationLike {
  currentEntry: { index: number } | null;
  entries(): { url: string | null }[];
}

/**
 * Path of the previous history entry, or null when there is none, it belongs to
 * another site, or the browser has no Navigation API (then Back = /dashboard).
 */
function previousPath(): string | null {
  const nav = (window as Window & { navigation?: NavigationLike }).navigation;
  if (!nav?.currentEntry) return null;
  const url = nav.entries()[nav.currentEntry.index - 1]?.url;
  return url ? new URL(url).pathname : null;
}

export function useGoBack(): () => void {
  const router = useRouter();
  return useCallback(() => {
    const prev = previousPath();
    if (prev && prev !== window.location.pathname && isMapShellPath(prev)) router.back();
    else router.push('/dashboard');
  }, [router]);
}
