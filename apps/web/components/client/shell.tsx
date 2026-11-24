'use client';

import { ExternalLink, Globe, LayoutDashboard, LifeBuoy, LogOut, Menu, UserCircle } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useState } from 'react';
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
import { cn } from '@/lib/utils';
import { useClientAuth } from './auth';

const NAV = [
  { label: 'Overview', href: '/client', icon: LayoutDashboard },
  { label: 'My websites', href: '/client/sites', icon: Globe },
  { label: 'Get help', href: '/client/support', icon: LifeBuoy },
  { label: 'My account', href: '/client/profile', icon: UserCircle },
];

function isActive(pathname: string, href: string) {
  return href === '/client' ? pathname === '/client' : pathname === href || pathname.startsWith(`${href}/`);
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Client portal" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4">
      {NAV.map((item) => {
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

function AccountCard() {
  const { user } = useClientAuth();
  return (
    <div className="border-b px-5 py-4">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Client account</p>
      <p className="mt-1 truncate font-semibold leading-tight">{user.account.name}</p>
    </div>
  );
}

/**
 * The portal frame: a fixed sidebar on desktop, a sheet on mobile, and a header carrying the
 * signed-in client's menu. Visually a sibling of the admin shell but a separate component, so
 * changes to the staff CMS cannot alter what clients see.
 */
export function ClientShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useClientAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-dvh bg-surface">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r bg-white lg:flex">
        <div className="flex h-14 items-center border-b px-5">
          <Link href="/client" aria-label="Client portal home">
            <Logo tone="dark" className="h-7" />
          </Link>
        </div>
        <AccountCard />
        <NavList />
        <div className="border-t p-3">
          <Link href="/" className="flex items-center gap-2 rounded-md px-3 py-2 text-xs text-muted-foreground hover:bg-muted/70 hover:text-foreground">
            <ExternalLink className="size-3.5" aria-hidden />
            asva.com.np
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
            <SheetContent side="left" title="Client portal menu" className="w-64 bg-white">
              <div className="flex h-full flex-col">
                <AccountCard />
                <NavList onNavigate={() => setMobileOpen(false)} />
              </div>
            </SheetContent>
          </DialogPrimitive.Root>

          <p className="hidden text-sm text-muted-foreground sm:block">Client portal</p>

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
                  <Link href="/client/profile">My account</Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void logout()}>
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
