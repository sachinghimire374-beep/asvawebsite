'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldAlert } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect } from 'react';
import { hasCapability, type ClientAuthUser, type ClientCapability } from '@asva/shared';
import { ApiError, clientApi, CLIENT_UNAUTHENTICATED_EVENT } from '@/lib/api/client-portal';

interface ClientAuthContextValue {
  user: ClientAuthUser;
  /** Account-level check. Per-site capabilities come from the site record itself. */
  can: (capability: ClientCapability | ClientCapability[]) => boolean;
  logout: () => Promise<void>;
}

const ClientAuthContext = createContext<ClientAuthContextValue | null>(null);

export function useClientAuth(): ClientAuthContextValue {
  const ctx = useContext(ClientAuthContext);
  if (!ctx) throw new Error('useClientAuth must be used inside <ClientAuthGate>');
  return ctx;
}

/** Loads the signed-in client; redirects to the portal login when the session is missing. */
export function ClientAuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: user, error, isLoading } = useQuery({
    queryKey: ['client-me'],
    queryFn: () => clientApi<ClientAuthUser>('/auth/me'),
    staleTime: 60_000,
  });

  const toLogin = useCallback(() => {
    queryClient.clear();
    document.cookie = 'asva_client_session=; Max-Age=0; Path=/';
    router.replace(`/client/login?next=${encodeURIComponent(pathname)}`);
  }, [pathname, queryClient, router]);

  useEffect(() => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) toLogin();
  }, [error, toLogin]);

  useEffect(() => {
    window.addEventListener(CLIENT_UNAUTHENTICATED_EVENT, toLogin);
    return () => window.removeEventListener(CLIENT_UNAUTHENTICATED_EVENT, toLogin);
  }, [toLogin]);

  const logout = useCallback(async () => {
    await clientApi('/auth/logout', { method: 'POST', noRefresh: true }).catch(() => undefined);
    queryClient.clear();
    router.replace('/client/login');
  }, [queryClient, router]);

  if (isLoading || (error instanceof ApiError && [401, 403].includes(error.status))) {
    return (
      <div className="grid min-h-dvh place-items-center bg-surface" role="status">
        <Loader2 className="size-6 animate-spin text-brand" aria-hidden />
        <span className="sr-only">Loading your portal…</span>
      </div>
    );
  }
  if (error || !user) {
    return (
      <div className="grid min-h-dvh place-items-center bg-surface p-6 text-center">
        <div>
          <ShieldAlert className="mx-auto size-8 text-destructive" aria-hidden />
          <p className="mt-3 font-semibold">The client portal is unavailable</p>
          <p className="mt-1 text-sm text-muted-foreground">{error instanceof ApiError ? error.message : 'Please try again in a moment.'}</p>
        </div>
      </div>
    );
  }

  const value: ClientAuthContextValue = {
    user,
    can: (c) => hasCapability(user.capabilities, c),
    logout,
  };
  return <ClientAuthContext.Provider value={value}>{children}</ClientAuthContext.Provider>;
}
 