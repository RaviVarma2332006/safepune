/**
 * SafePune — emergency contacts (GET /users/me/contacts), shared by /profile
 * and /sos through one React Query cache key. Only runs when logged in.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { fetchContacts, type ContactsResponse } from '@/lib/users-api';
import { useAuthStore } from '@/stores/auth-store';

export const CONTACTS_QUERY_KEY = ['me', 'contacts'] as const;

export function useContacts() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const query = useQuery<ContactsResponse>({
    queryKey:  CONTACTS_QUERY_KEY,
    queryFn:   ({ signal }) => fetchContacts(signal),
    enabled:   isAuthenticated,
    staleTime: 30_000,
    retry:     1,
  });
  return { ...query, isAuthenticated };
}

export function useInvalidateContacts() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: CONTACTS_QUERY_KEY });
}
