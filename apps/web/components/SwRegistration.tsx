// apps/web/components/SwRegistration.tsx
'use client';
import { useEffect } from 'react';

/**
 * Production: register /sw.js.
 * Development: unregister every service worker for this origin and delete
 * its caches. A worker left over from a production build (or an older dev
 * session) otherwise keeps serving stale bundles: "my change isn't showing".
 */
export default function SwRegistration() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    if (process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch(console.error);
      return;
    }

    void (async () => {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((r) => r.unregister()));
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if (registrations.length > 0) {
          console.info(`[sw] dev: unregistered ${registrations.length} service worker(s) and cleared caches`);
        }
      } catch (err) {
        console.warn('[sw] dev cleanup failed:', err);
      }
    })();
  }, []);
  return null;
}
