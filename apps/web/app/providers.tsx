// apps/web/app/providers.tsx
'use client';

import { useEffect, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ThemeSync from '@/components/ThemeSync';
import { useAuthStore } from '@/stores/auth-store';
import { prefetchBatteryLevel } from '@/stores/sos-store';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime:            60_000,
      gcTime:               5 * 60_000,
      retry:                1,
      refetchOnWindowFocus: false,
    },
  },
});

export default function Providers({ children }: { children: ReactNode }) {
  const initializeAuth = useAuthStore((s) => s.initializeAuth);

  useEffect(() => {
    // Soft init — won't block if backend is offline
    initializeAuth().catch(() => {});
    prefetchBatteryLevel().catch(() => {});
  }, [initializeAuth]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeSync />
      {children}
    </QueryClientProvider>
  );
}