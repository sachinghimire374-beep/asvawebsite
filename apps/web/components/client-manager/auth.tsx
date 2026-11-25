'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect } from 'react';
import { hasPermission, PERMISSIONS, type AuthUser, type PermissionKey } from '@asva/shared';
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
 * Redirects unauthenticated visitors to `/client-manager/login` and blocks users who do not hold
 * the `assigned-clients.manage` permission.
 */
export function ClientManagerAuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: user, error, isLoading } = useQuery({
    queryKey: ['me'],
    queryFn: () => api<AuthUser>('/auth/me'),
    staleTime: 60_000,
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

  if (isLoading || (error instanceof ApiError && error.status === 401)) {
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

  if (!hasPermission(user.permissions, PERMISSIONS.ASSIGNED_CLIENTS_MANAGE)) {
    return (
      <div className="grid min-h-dvh place-items-center bg-surface p-6 text-center">
        <div className="max-w-md rounded-xl border bg-white p-8">
          <ShieldAlert className="mx-auto size-8 text-destructive" aria-hidden />
          <p className="mt-3 font-semibold">Access restricted to Client Managers</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Your account ({user.email}) does not have the Client Manager role. Ask an administrator to assign the role if you need access.
          </p>
          <div className="mt-5 flex justify-center gap-2">
            {hasPermission(user.permissions, PERMISSIONS.DASHBOARD_VIEW) && (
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
