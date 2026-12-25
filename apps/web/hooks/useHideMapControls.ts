/**
 * Hide the map's zoom controls while an opaque full-screen page (profile,
 * report, SOS) is open, so they don't draw on top of it. Restored on unmount.
 */

import { useEffect } from 'react';

import { useMapStore } from '@/stores/map-store';

export function useHideMapControls(): void {
  const setMapControlsHidden = useMapStore((s) => s.setMapControlsHidden);
  useEffect(() => {
    setMapControlsHidden(true);
    return () => setMapControlsHidden(false);
  }, [setMapControlsHidden]);
}
