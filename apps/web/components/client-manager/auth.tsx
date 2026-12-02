'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect } from 'react';
import { canUsePortal, hasPermission, isAdminPortalAccount, type AuthUser, type PermissionKey } from '@asva/shared';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api/client';

interface ClientManagerAuthContextValue {
  user: AuthUser;
  can: (permission: PermissionKey | PermissionKey[]) => boolean;
  logout: () => Promise<void>;
}

const ClientManagerAuthContext = createContext<ClientManagerAuthContextValue | null>(null);

export function useClientManagerAuth(): ClientManagerAuthContextValue {
  const ctx = useContext(ClientManagerAuthContext);
  if (!ctx) throw new Error('useClientManagerAuth must be used inside <ClientManagerAuthGate>');
  return ctx;
}

/**
 * Loads the signed-in staff user for the Client Manager portal.
 *
 * This portal is for Client Managers only: it exists so a client's own website can be managed
 * from the Asva website by the manager assigned to it. Admin CMS accounts — Administrators
 * included — are not Client Managers and are refused here, just as Client Managers are refused in
 * the Admin CMS. The API enforces the same split at sign-in and on every endpoint.
 */
export function ClientManagerAuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: user, error, isLoading, isFetching } = useQuery({
    queryKey: ['client-manager-me'],
    queryFn: () => api<AuthUser>('/auth/me'),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const toLogin = useCallback(() => {
    queryClient.clear();
    document.cookie = 'asva_session=; Max-Age=0; Path=/';
    router.replace(`/client-manager/login?next=${encodeURIComponent(pathname)}`);
  }, [pathname, queryClient, router]);

  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) toLogin();
  }, [error, toLogin]);

  useEffect(() => {
    window.addEventListener('asva:unauthenticated', toLogin);
    return () => window.removeEventListener('asva:unauthenticated', toLogin);
  }, [toLogin]);

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST', noRefresh: true }).catch(() => undefined);
    queryClient.clear();
    router.replace('/client-manager/login');
  }, [queryClient, router]);

  if (isLoading || isFetching || (error instanceof ApiError && error.status === 401)) {
    return (
      <div className="grid min-h-dvh place-items-center bg-surface" role="status">
        <Loader2 className="size-6 animate-spin text-brand" aria-hidden />
        <span className="sr-only">Loading Client Manager portal…</span>
      </div>
    );
  }

  if (error || !user) {
    return (
      <div className="grid min-h-dvh place-items-center bg-surface p-6 text-center">
        <div>
          <ShieldAlert className="mx-auto size-8 text-destructive" aria-hidden />
          <p className="mt-3 font-semibold">The Client Manager service is unavailable</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {error instanceof ApiError ? error.message : 'Please try again in a moment.'}
          </p>
        </div>
      </div>
    );
  }

  if (!canUsePortal(user.permissions, 'client-manager')) {
    const isAdminAccount = isAdminPortalAccount(user.permissions);
    return (
      <div className="grid min-h-dvh place-items-center bg-surface p-6 text-center">
        <div className="max-w-md rounded-xl border bg-white p-8">
          <ShieldAlert className="mx-auto size-8 text-destructive" aria-hidden />
          <p className="mt-3 font-semibold">Access restricted to Client Managers</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {isAdminAccount
              ? `Your account (${user.email}) is an Asva website admin account. The Client Manager portal is a separate portal with its own accounts, so admin accounts cannot be used here.`
              : `Your account (${user.email}) does not have the Client Manager role. Ask an administrator to assign the role if you need access.`}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            {isAdminAccount && (
              <Button asChild variant="outline" size="sm">
                <Link href="/admin">Go to Admin CMS</Link>
              </Button>
            )}
            <Button size="sm" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const value: ClientManagerAuthContextValue = {
    user,
    can: (p) => hasPermission(user.permissions, p),
    logout,
  };
  return <ClientManagerAuthContext.Provider value={value}>{children}</ClientManagerAuthContext.Provider>;
}
