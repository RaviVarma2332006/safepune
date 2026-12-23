/**
 * SafePune — usePlaceSearch
 * ==========================
 * Server-side place search (GET /maps/search) for every search box.
 *   - 350 ms debounce, minimum 2 characters
 *   - a newer query aborts the in-flight request (React Query passes the
 *     AbortSignal and cancels it when the key changes)
 *   - results cached per normalised query for 10 minutes
 */

'use client';

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { searchPlaces, type PlaceResult } from '@/lib/maps-api';

export const SEARCH_DEBOUNCE_MS = 350;
export const SEARCH_MIN_CHARS   = 2;

export type PlaceSearchStatus = 'idle' | 'searching' | 'done' | 'error';

export interface PlaceSearchState {
  status:  PlaceSearchStatus;
  results: PlaceResult[];
  error:   unknown;
  /** The query the current results belong to. */
  query:   string;
  retry:   () => void;
}

function useDebouncedValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const normalise = (q: string) => q.trim().toLowerCase().replace(/\s+/g, ' ');

export function usePlaceSearch(rawQuery: string): PlaceSearchState {
  const q         = normalise(rawQuery);
  const debounced = useDebouncedValue(q, SEARCH_DEBOUNCE_MS);
  const active    = debounced.length >= SEARCH_MIN_CHARS;

  const r = useQuery({
    queryKey: ['place-search', debounced],
    queryFn:  ({ signal }) => searchPlaces(debounced, signal),
    enabled:  active,
    placeholderData: keepPreviousData,   // keep the list while the next query loads
    staleTime: 10 * 60_000,
    retry:     false,
  });

  let status: PlaceSearchStatus;
  if (q.length < SEARCH_MIN_CHARS) status = 'idle';
  else if (q !== debounced || r.isFetching) status = 'searching';
  else if (r.isError) status = 'error';
  else status = 'done';

  return {
    status,
    results: status === 'idle' ? [] : (r.data?.results ?? []),
    error:   r.error,
    query:   r.data?.query ?? debounced,
    retry:   () => void r.refetch(),
  };
}
