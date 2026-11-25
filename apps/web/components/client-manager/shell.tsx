'use client';

import {
  Briefcase,
  ExternalLink,
  LayoutDashboard,
  LogOut,
  Menu,
  ScrollText,
  Shield,
  UserCircle,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useState } from 'react';
import { PERMISSIONS } from '@asva/shared';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SheetContent,
} from '@/components/ui/overlays';
import { Badge } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';
import { useClientManagerAuth } from './auth';

const MANAGER_NAV = [
  { label: 'Dashboard', href: '/client-manager', icon: LayoutDashboard },
  { label: 'Assigned clients', href: '/client-manager/clients', icon: Users },
  { label: 'Activity log', href: '/client-manager/activity', icon: ScrollText },
  { label: 'My profile', href: '/client-manager/profile', icon: UserCircle },
] as const;

function isActive(pathname: string, href: string) {
  return href === '/client-manager' ? pathname === '/client-manager' : pathname === href || pathname.startsWith(`${href}/`);
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Client Manager portal" className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
      {MANAGER_NAV.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors',
              active ? 'bg-muted font-medium text-foreground' : 'text-neutral-600 hover:bg-muted/70 hover:text-foreground',
            )}
          >
            <item.icon className={cn('size-4 shrink-0', active ? 'text-brand' : 'text-neutral-400')} aria-hidden />
            <span className="truncate">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function ManagerBadgeCard() {
  const { user } = useClientManagerAuth();
  return (
    <div className="border-b px-5 py-4">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        <Briefcase className="size-3.5 text-brand" aria-hidden />
        <span>Client Manager Portal</span>
      </div>
      <p className="mt-1 truncate text-sm font-semibold leading-tight">{user.name}</p>
      <p className="truncate text-xs text-muted-foreground">{user.email}</p>
    </div>
  );
}

export function ClientManagerShell({ children }: { children: React.ReactNode }) {
  const { user, can, logout } = useClientManagerAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const canViewAdmin = can(PERMISSIONS.DASHBOARD_VIEW);

  return (
    <div className="min-h-dvh bg-surface">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r bg-white lg:flex">
        <div className="flex h-14 items-center border-b px-5">
          <Link href="/client-manager" aria-label="Client Manager portal home">
            <Logo tone="dark" className="h-7" />
          </Link>
        </div>
        <ManagerBadgeCard />
        <NavList />
        <div className="space-y-1 border-t p-3">
          {canViewAdmin && (
            <Link
              href="/admin"
              className="flex items-center gap-2 rounded-md px-3 py-2 text-xs text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            >
              <Shield className="size-3.5" aria-hidden />
              Admin CMS
            </Link>
          )}
          <Link
            href="/"
            className="flex items-center gap-2 rounded-md px-3 py-2 text-xs text-muted-foreground hover:bg-muted/70 hover:text-foreground"
          >
            <ExternalLink className="size-3.5" aria-hidden />
            View website
          </Link>
        </div>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-white/90 px-4 backdrop-blur sm:px-6">
          <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
            <DialogPrimitive.Trigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu">
                <Menu className="size-5" aria-hidden />
              </Button>
            </DialogPrimitive.Trigger>
            <SheetContent side="left" title="Client Manager menu" className="w-64 bg-white">
              <div className="flex h-full flex-col">
                <ManagerBadgeCard />
                <NavList onNavigate={() => setMobileOpen(false)} />
              </div>
            </SheetContent>
          </DialogPrimitive.Root>

          <div className="hidden items-center gap-2 sm:flex">
            <span className="text-sm font-medium text-foreground">Client Manager</span>
            <Badge variant="secondary">Assigned Clients Only</Badge>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-2">
                  <UserCircle className="size-4" aria-hidden />
                  <span className="hidden max-w-[12rem] truncate sm:inline">{user.name}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>
                  <span className="block truncate font-medium">{user.name}</span>
                  <span className="block truncate text-xs font-normal text-muted-foreground">{user.email}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/client-manager/profile">My profile</Link>
                </DropdownMenuItem>
                {canViewAdmin && (
                  <DropdownMenuItem asChild>
                    <Link href="/admin">Admin CMS</Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void logout()} className="text-destructive">
                  <LogOut className="size-4" aria-hidden />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
      </div>
    </div>
  );
}
